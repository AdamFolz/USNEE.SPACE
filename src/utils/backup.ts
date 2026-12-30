import { accountKey } from '../integrations/account';
import { decryptData } from './crypto';
/**
 * Экспорт/импорт данных USNEE — единственный бэкап пользователя.
 *
 * Инвариант формата: новая версия только ДОБАВЛЯЕТ читателей — файл v1
 * обязан читаться этим кодом всегда, v2 отличается только составом сторов.
 */
import type { OutboxOperation } from '../contracts/sync';
import type { ConsumptionEntry, LocalAccount, AccountSnapshot } from '../types';
import { SNAPSHOT_STORES, USER_DATA_STORES, getDB, isConsumptionEntry } from './db';
import { SUBSTANCES } from '../constants/substances';
import { METHODS } from '../constants/methods';
import { trackEvent } from '../integrations/analytics';

export const EXPORT_FORMAT = 'usnee-export';
export const EXPORT_VERSION = 2;

/** Сторы, чьи строки уходят в дамп «как есть» (ключ = keyPath). */
export const EXPORTED_PAYLOAD_STORES = [
  'batches', 'sleep', 'mood', 'food', 'water', 'nors', 'outbox', 'batchMovements', 'injectionSites'
] as const;

export const MAX_IMPORT_ITEMS_PER_STORE = 10_000;
/** Границы timestamp: 2000-01-01 .. +10 лет. */
const MIN_TS = Date.UTC(2000, 0, 1);
const MAX_TS = Date.now() + 10 * 365 * 24 * 3600 * 1000;
const MAX_ID_LENGTH = 128;
const CLEAN_DAYS_KEY = accountKey('usnee-clean-days');
const MAX_CLEAN_DAYS = 3660; // 10 лет дневных отметок

const VALID_SUBSTANCE_IDS = new Set(SUBSTANCES.map((s) => s.id));
const CUSTOM_SUBSTANCE_ID = 'custom'; // see QuickRecordScreen handleSubstanceSelect
const VALID_METHOD_IDS = new Set(METHODS.map((m) => m.id));

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  v: number;
  exportedAt: number;
  entries: ConsumptionEntry[];
  entriesByStore: Partial<Record<(typeof EXPORTED_PAYLOAD_STORES)[number], unknown[]>>;
  accounts: LocalAccount[];
  accountSnapshots: AccountSnapshot[];
  /** Только публичные настройки; PIN и пароль экспорта никогда не покидают устройство. */
  settings?: Record<string, unknown>;
  /** Дни без записей (localStorage вне IndexedDB): без поля не переживают переезд устройства. */
  cleanDays?: number[];
}

export interface ImportReport {
  accepted: number;
  applied: number;
  skipped: number;
  duplicates: number;
  perStore: Record<string, { accepted: number; skipped: number; duplicates: number }>;
  problems: string[];
}

export interface BackupMeta {
  lastBackupAt?: number;
}

export function buildBackupMetaKey(): string {
  return accountKey('usnee-last-backup-at');
}

export function readBackupMeta(): BackupMeta {
  try {
    const raw = localStorage.getItem(buildBackupMetaKey());
    if (!raw) return {};
    const value = Number(raw);
    return Number.isFinite(value) ? { lastBackupAt: value } : {};
  } catch {
    return {};
  }
}

export function writeBackupMeta(at: number): void {
  try {
    localStorage.setItem(buildBackupMetaKey(), String(at));
  } catch {
    // localStorage недоступен (private mode) — баннер просто не покажется.
  }
}

export function daysSinceLastBackup(now: number = Date.now()): number | undefined {
  const meta = readBackupMeta();
  if (!meta.lastBackupAt) return undefined;
  return Math.floor((now - meta.lastBackupAt) / 86_400_000);
}

/** Детерминированный 64-бит хеш FNV-1a (BigInt), 16 hex — устойчив к числовым суффиксам и одинаковым префиксам. */
export function deterministicHash(input: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

/** operationId стабильный: тот же контент → тот же id → повторный импорт не плодит дубли/операции. */
export function importOperationId(entityId: string, kind: string, contentHash: string): string {
  return `imp-${deterministicHash(`${entityId}:${kind}:${contentHash}`)}`;
}

export function contentHashOf(record: unknown): string {
  // Стабилизируем ключи: stringify отсортированных ключей верхнего уровня достаточно,
  // т.к. вложенные структуры в наших сторах простые.
  const record_ = record as Record<string, unknown>;
  if (!record_ || typeof record_ !== 'object') return deterministicHash(JSON.stringify(record) ?? '');
  const keys = Object.keys(record_).sort();
  const canonical = keys.map((k) => `${k}=${JSON.stringify(record_[k])}`).join('|');
  return deterministicHash(canonical);
}

// ---------- Санитайзер: отчёт «принято / прописано / пропущено» вместо молчаливого filter ----------

export interface SanitizedRecords<T> {
  accepted: T[];
  skipped: number;
  reasons: string[];
}

function clampTimestamp(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_TS, Math.max(MIN_TS, num));
}

function saneString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.slice(0, maxLength);
}

export function sanitizeConsumptionEntry(value: unknown): ConsumptionEntry | undefined {
  if (!isConsumptionEntry(value)) return undefined;
  const entry = value as ConsumptionEntry;
  // 'custom' - legal enum value from QuickRecordScreen (name lives in substanceName);
  // it is not in SUBSTANCES dictionary and must not be dropped on import.
  if (entry.substanceId !== CUSTOM_SUBSTANCE_ID && VALID_SUBSTANCE_IDS.size > 0 && !VALID_SUBSTANCE_IDS.has(entry.substanceId)) return undefined;
  if (VALID_METHOD_IDS.size > 0 && !VALID_METHOD_IDS.has(entry.methodId)) return undefined;
  return {
    ...entry,
    timestamp: clampTimestamp(entry.timestamp, Date.now()),
    createdAt: clampTimestamp(entry.createdAt, Date.now()),
    updatedAt: clampTimestamp(entry.updatedAt, Date.now()),
    // Необязательная ссылка на точку: чистим мусорные значения, отсутствие — норма (файлы v1/v2 без поля).
    ...(entry.siteId ? { siteId: saneString(entry.siteId, MAX_ID_LENGTH) } : {}),
    id: (saneString(entry.id, MAX_ID_LENGTH) ?? '').trim() || undefined as never
  };
}

function mergeCleanDays(incoming: number[]): number {
  if (!incoming.length) return 0;
  const merged = sanitizeCleanDays([...readCleanDays(), ...incoming]);
  try {
    localStorage.setItem(CLEAN_DAYS_KEY, JSON.stringify(merged));
  } catch {
    return 0;
  }
  return merged.length;
}

export function sanitizeCleanDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const days = value
    .filter((item): item is number => typeof item === 'number' && Number.isFinite(item) && item >= MIN_TS && item <= MAX_TS)
    .slice(0, MAX_CLEAN_DAYS);
  return [...new Set(days)].sort((a, b) => a - b);
}

export function readCleanDays(): number[] {
  try {
    const raw = localStorage.getItem(CLEAN_DAYS_KEY);
    return raw ? sanitizeCleanDays(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

// ---------- Экспорт: все USER_DATA_STORES + accounts ----------

// A runtime settings object may still hold unknown legacy keys (including plaintext PIN).
// Never copy it wholesale; keep only portable preferences and no consent/session state.
function portableSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of ['darkTheme', 'notifications', 'reminderEat', 'reminderWater', 'reminderBreak', 'onboardingCompleted']) {
    if (typeof settings[key] === 'boolean') result[key] = settings[key];
  }
  if (settings.language === 'ru' || settings.language === 'en') result.language = settings.language;
  if (typeof settings.dailyLimit === 'number' && Number.isFinite(settings.dailyLimit)) result.dailyLimit = settings.dailyLimit;
  if (typeof settings.limitSubstance === 'string') result.limitSubstance = settings.limitSubstance;
  return result;
}


export async function buildBackupExport(publicSettings?: Record<string, unknown>): Promise<ExportFile> {
  const database = await getDB();
  const file: ExportFile = {
    format: EXPORT_FORMAT,
    v: EXPORT_VERSION,
    exportedAt: Date.now(),
    entries: [],
    entriesByStore: {},
    accounts: [],
    accountSnapshots: []
  };
  const snapshot = database.transaction([...USER_DATA_STORES], 'readonly');
  for (const store of USER_DATA_STORES) {
    const rows = (await snapshot.objectStore(store).getAll()) as unknown[];
    if (store === 'entries') {
      file.entries = rows as ConsumptionEntry[];
    } else if (store === 'accounts') {
      file.accounts = rows as LocalAccount[];
    } else if (store === 'accountSnapshots') {
      file.accountSnapshots = rows as AccountSnapshot[];
    } else {
      file.entriesByStore![store as (typeof EXPORTED_PAYLOAD_STORES)[number]] = rows;
    }
  }
  await snapshot.done;
  if (publicSettings) file.settings = portableSettings(publicSettings);
  const cleanDays = readCleanDays();
  if (cleanDays.length) file.cleanDays = cleanDays;
  return file;
}

/** Отмечаем запуск скачивания, а не неподтверждённое сохранение файла на диске. */
export function markBackupExportStarted(file: ExportFile): void {
  writeBackupMeta(file.exportedAt);
  trackEvent('backup_export_created', { entries: file.entries.length });
}

export function serializeExport(file: ExportFile): string {
  return JSON.stringify(file, null, 2);
}

// ---------- Импорт ----------

/** A protected export is itself JSON. Inspect its envelope, never guess from a parse error. */
export async function readBackupImport(text: string): Promise<ExportFile | null> {
  const payload = text.replace(/^\uFEFF/, '');
  let parsed: unknown;
  try { parsed = JSON.parse(payload); } catch { throw new Error('Файл повреждён или не является JSON'); }
  if (isRecord(parsed) && parsed.format === 'usnee-export-aes') {
    if (parsed.v !== 1) throw new Error('Неподдерживаемая версия защищённой копии');
    const password = window.prompt('Файл зашифрован. Введи пароль:');
    if (!password) return null;
    try {
      parsed = JSON.parse(await decryptData(payload, password));
    } catch {
      throw new Error('Не удалось расшифровать файл: неверный пароль или файл повреждён');
    }
  }
  return parseBackupImport(parsed);
}

/** Валидация и нормализация файла. Бросает понятную ошибку — UI показывает её как есть. */
export function parseBackupImport(parsed: unknown): ExportFile {
  const file = parsed as ExportFile;
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw new Error('Файл не распознан: это не JSON-объект');
  }
  if (file.format !== EXPORT_FORMAT) {
    // v1-файлы (только entries, без format) читаем: инвариант «формат только добавляет читателей».
    if (!Array.isArray((file as { entries?: unknown }).entries)) {
      throw new Error('Формат файла не usnee-export');
    }
  }
  if (typeof file.v === 'number' && file.v > EXPORT_VERSION) {
    throw new Error(`Файл из более новой версии приложения (v${file.v}); обнови приложение`);
  }
  // Мусор в необязательном поле не должен ломать импорт основных данных.
  if (file.cleanDays !== undefined) file.cleanDays = sanitizeCleanDays(file.cleanDays);
  return file;
}

interface EntityPlan {
  store: string;
  records: Array<{ id: string; record: unknown }>;
  skipped: number;
  reasons: string[];
  duplicatesExisting: number;
  duplicatesInFile: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// A folder snapshot is restored as a unit. Do not install a partial copy and call it usable.
function validFolderRecord(store: 'accounts' | 'accountSnapshots', data: Record<string, unknown>): boolean {
  if (!Number.isFinite(data.createdAt)) return false;
  if (store === 'accounts') return hasText(data.name) && Number.isFinite(data.updatedAt);
  const { counts, payload } = data;
  if (!hasText(data.accountId) || typeof data.label !== 'string' || !isRecord(counts) || !isRecord(payload)) return false;
  return SNAPSHOT_STORES.every(name => {
    const rows = payload[name];
    if (!Array.isArray(rows) || counts[name] !== rows.length) return false;
    const ids = new Set<string>();
    for (const row of rows) {
      if (!isRecord(row) || !hasText(row.id) || ids.has(row.id)) return false;
      ids.add(row.id);
    }
    return true;
  });
}

function planGenericStore(
  store: string,
  rows: unknown[],
  problems: string[]
): EntityPlan {
  const byId = new Map<string, { id: string; record: unknown }>();
  let skipped = 0;
  const capped = Array.isArray(rows) ? rows.slice(0, MAX_IMPORT_ITEMS_PER_STORE) : [];
  const overflowSkipped = Array.isArray(rows) ? Math.max(0, rows.length - capped.length) : 0;
  if (overflowSkipped > 0) {
    problems.push(`${store}: превышен лимит ${MAX_IMPORT_ITEMS_PER_STORE} строк, принято ${capped.length}, отброшено ${overflowSkipped}`);
  }
  for (const row of capped) {
    if (!row || typeof row !== 'object') { skipped++; problems.push(`${store}: строка не объект`); continue; }
    const data = row as Record<string, unknown>;
    if ((store === 'accounts' || store === 'accountSnapshots') && !validFolderRecord(store, data)) {
      skipped++;
      problems.push(store === 'accounts' ? 'Пропущена повреждённая папка' : 'Пропущена неполная или повреждённая копия папки');
      continue;
    }
    const localWellness = store === 'water' || store === 'food';
    // Ключ сравнения должен точно совпадать с ключом сохраняемой строки.
    // Прежние полные ID из локальных файлов не обрезаем и не нормализуем.
    const id = typeof data.id === 'string' && data.id.length > 0 && (!localWellness || Boolean(data.id.trim()))
      ? data.id : undefined;
    if (localWellness && (typeof data.timestamp !== 'number' || !Number.isFinite(data.timestamp)
      || (store === 'water' && (typeof data.amount !== 'number' || !Number.isFinite(data.amount) || typeof data.unit !== 'string'))
      || (store === 'food' && (typeof data.ate !== 'boolean' || (data.description !== undefined && typeof data.description !== 'string'))))) {
      skipped++; problems.push(`${store}: строка не прошла проверку структуры`); continue;
    }
    if (!id) { skipped++; problems.push(`${store}: без id`); continue; }
    if (byId.has(id)) { skipped++; problems.push(`${store}: дубликат id '${id}' внутри файла`); continue; }
    byId.set(id, { id, record: row });
  }
  return { store, records: [...byId.values()], skipped, reasons: problems, duplicatesExisting: 0, duplicatesInFile: skipped };
}

export async function runBackupImport(file: ExportFile): Promise<ImportReport> {
  const problems: string[] = [];
  if (!file || typeof file !== 'object') throw new Error('Файл не распознан: это не JSON-объект');
  if (file.format !== EXPORT_FORMAT) {
    // v1-файлы (только entries) читаем: инвариант «формат только добавляет читателей».
    if (!Array.isArray((file as { entries?: unknown }).entries)) {
      throw new Error('Формат файла не usnee-export');
    }
  }

  const report: ImportReport = {
    accepted: 0, applied: 0, skipped: 0, duplicates: 0,
    perStore: {}, problems
  };

  const database = await getDB();

  // --- entries: операционная модель (entrySync), одна readwrite-транзакция ---
  const rawEntries = Array.isArray(file.entries) ? file.entries.slice(0, MAX_IMPORT_ITEMS_PER_STORE) : [];
  if (Array.isArray(file.entries) && file.entries.length > rawEntries.length) {
    problems.push(`entries: превышен лимит ${MAX_IMPORT_ITEMS_PER_STORE}, остальные пропущены`);
  }
  const entryPlans = new Map<string, { entry: ConsumptionEntry; operationId: string }>();
  let entriesSkipped = 0;
  for (const raw of rawEntries) {
    const entry = sanitizeConsumptionEntry(raw);
    if (!entry) {
      entriesSkipped++;
      problems.push('entries: запись не прошла валидацию (схема/substanceId/methodId)');
      continue;
    }
    const contentHash = contentHashOf(entry);
    const operationId = importOperationId(entry.id, 'entry:create', contentHash);
    if (entryPlans.has(operationId)) { entriesSkipped++; continue; }
    entryPlans.set(operationId, { entry, operationId });
  }

  const tx = database.transaction([...USER_DATA_STORES], 'readwrite');
  const imported = new Set<string>();
  try {
    const entries = tx.objectStore('entries');
    const sync = tx.objectStore('entrySync');
    for (const { entry, operationId } of entryPlans.values()) {
      if (!entry.id) { entriesSkipped++; continue; }
      if (await entries.getKey(entry.id) !== undefined || await sync.getKey(entry.id) !== undefined
        || await tx.objectStore('outbox').index('by-entity-id').getKey(entry.id) !== undefined) continue;
      await entries.add(entry);
      await sync.add({ entityId: entry.id, operationId, createOperationId: operationId, state: 'local-only', revision: 0 });
      imported.add(entry.id);
    }
    const accepted = [...entryPlans.values()].filter(plan => plan.entry.id).length;
    const duplicates = accepted - imported.size;
    report.perStore.entries = { accepted, skipped: entriesSkipped, duplicates };
    report.accepted += accepted;
    report.skipped += entriesSkipped;
    report.duplicates += duplicates;
    report.applied += imported.size;
    for (const name of USER_DATA_STORES) {
      if (name === 'entries' || name === 'entrySync' || name === 'outbox') continue;
      const rows = name === 'accounts' || name === 'accountSnapshots' ? file[name] : file.entriesByStore?.[name];
      if (!Array.isArray(rows)) continue;
      const plan = planGenericStore(name, rows, problems);
      const store = tx.objectStore(name);
      let existing = 0;
      for (const { id, record } of plan.records) {
        if (await store.getKey(id) !== undefined) { existing++; continue; }
        await store.add(record as never);
      }
      report.perStore[name] = { accepted: plan.records.length, skipped: plan.skipped, duplicates: existing };
      report.accepted += plan.records.length;
      report.skipped += plan.skipped;
      report.duplicates += existing;
      report.applied += plan.records.length - existing;
    }
    // A portable backup does not prove ownership of the current Telegram session.
    const queue = file.entriesByStore?.outbox;
    if (Array.isArray(queue) && queue.length) {
      const outbox = tx.objectStore('outbox');
      let restored = 0;
      for (const raw of queue.slice(0, MAX_IMPORT_ITEMS_PER_STORE)) {
        const op = raw as OutboxOperation;
        if (!op || op.entityType !== 'entry' || !imported.has(op.entityId)
          || typeof op.operationId !== 'string' || !op.operationId.trim() || op.operationId.length > MAX_ID_LENGTH
          || typeof op.createdAt !== 'string' || !Number.isFinite(Date.parse(op.createdAt))
          || !['create', 'update', 'delete', 'reverse'].includes(op.kind)
          || !Number.isSafeInteger(op.baseRevision) || op.baseRevision < 0
          || !op.payload || typeof op.payload !== 'object' || Array.isArray(op.payload)
          || (('entryId' in op.payload || op.kind === 'create' || op.kind === 'reverse')
            && (op.payload as { entryId?: string }).entryId !== op.entityId)
          || await outbox.getKey(op.operationId) !== undefined) continue;
        const blocked = { blockedAt: new Date().toISOString(), errorCode: 'IMPORT_REVIEW' };
        await outbox.add({ ...op, attempts: 0, nextAttemptAt: undefined, blocked });
        const prev = await sync.get(op.entityId);
        await sync.put({ entityId: op.entityId, operationId: op.operationId,
          createOperationId: op.kind === 'create' ? op.operationId : prev?.createOperationId,
          revision: op.baseRevision, state: 'blocked', errorCode: blocked.errorCode });
        restored++;
      }
      const skipped = queue.length - restored;
      report.perStore.outbox = { accepted: restored, skipped, duplicates: 0 };
      report.skipped += skipped;
      report.accepted += restored;
      report.applied += restored;
      if (restored) problems.push('Операции из файла приостановлены до подтверждения в настройках синхронизации');
      if (skipped) problems.push('Операции без новой связанной записи, дубли или некорректные данные пропущены');
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => undefined);
    throw error;
  }

  const days = sanitizeCleanDays(Array.isArray(file.cleanDays) ? file.cleanDays : []);
  if (days.length) {
    const before = readCleanDays().length;
    const after = mergeCleanDays(days);
    if (after) {
      report.accepted += days.length;
      report.applied += Math.max(0, after - before);
    } else {
      report.skipped += days.length;
      problems.push('Не удалось сохранить дни без записей');
    }
  }

  window.dispatchEvent(new Event('usnee:sync-changed'));
  trackEvent('backup_import_done', { accepted: report.accepted, skipped: report.skipped });
  return report;
}

export function formatImportReport(report: ImportReport): string {
  const parts = [
    `Принято: ${report.accepted}`,
    `Добавлено: ${report.applied}`,
    `Пропущено: ${report.skipped}`
  ];
  if (report.duplicates > 0) parts.push(`Сохранены текущие данные: ${report.duplicates}`);
  const tail = report.problems.slice(0, 5).join('; ');
  if (tail) parts.push(`Детали: ${tail}${report.problems.length > 5 ? '…' : ''}`);
  return parts.join('. ');
}
