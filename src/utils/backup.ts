/**
 * Экспорт/импорт данных USNEE — единственный бэкап пользователя.
 *
 * Инвариант формата: новая версия только ДОБАВЛЯЕТ читателей — файл v1
 * обязан читаться этим кодом всегда, v2 отличается только составом сторов.
 */
import type { ConsumptionEntry, LocalAccount, AccountSnapshot } from '../types';
import type { SyncState } from '../contracts/sync';
import { USER_DATA_STORES, getDB, isConsumptionEntry } from './db';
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
const CLEAN_DAYS_KEY = 'usnee-clean-days';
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
  return 'usnee-last-backup-at';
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
  for (const store of USER_DATA_STORES) {
    const rows = (await database.getAll(store)) as unknown[];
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
  if (publicSettings) file.settings = publicSettings;
  const cleanDays = readCleanDays();
  if (cleanDays.length) file.cleanDays = cleanDays;
  writeBackupMeta(file.exportedAt);
  trackEvent('backup_export_created', { entries: file.entries.length });
  return file;
}

export function serializeExport(file: ExportFile): string {
  return JSON.stringify(file, null, 2);
}

// ---------- Импорт ----------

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
    const id = saneString((row as Record<string, unknown>).id, MAX_ID_LENGTH);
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

  const entrySyncStore = database.transaction(['entrySync'], 'readonly');
  let existingSameOp = 0;
  const existingStates = new Map<string, string>();
  for (const { entry } of entryPlans.values()) {
    const syncRow = await entrySyncStore.objectStore('entrySync').get(entry.id);
    if (syncRow) {
      existingStates.set(entry.id, (syncRow as { state?: string }).state ?? '');
      existingSameOp++;
    }
  }
  await entrySyncStore.done;

  let entriesApplied = 0;
  if (entryPlans.size > 0) {
    // Одна транзакция: чтение entrySync и запись entries+entrySync атомарны.
    const tx = database.transaction(['entries', 'entrySync', 'outbox'], 'readwrite');
    const entriesOs = tx.objectStore('entries');
    const syncOs = tx.objectStore('entrySync');
    const outboxOs = tx.objectStore('outbox');
    for (const { entry, operationId } of entryPlans.values()) {
      const existing = await syncOs.get(entry.id);
      const currentState = (existing as { state?: string } | undefined)?.state;
      await entriesOs.put(entry);
      // Никогда не понижаем synced → local-only.
      const nextState: SyncState =
        currentState === 'synced' || currentState === 'pending' || currentState === 'syncing'
          ? currentState
          : 'local-only';
      await syncOs.put({
        ...(existing as object),
        entityId: entry.id,
        operationId,
        createOperationId: (existing as { createOperationId?: string } | undefined)?.createOperationId ?? operationId,
        state: nextState,
        revision: Number((existing as { revision?: number } | undefined)?.revision ?? 0),
        errorCode: undefined
      });
      entriesApplied++;
      void outboxOs;
    }
    await tx.done;
  }

  report.perStore['entries'] = {
    accepted: entryPlans.size,
    skipped: entriesSkipped,
    duplicates: existingSameOp
  };
  report.accepted += entryPlans.size;
  report.skipped += entriesSkipped;
  report.duplicates += existingSameOp;
  report.applied += entriesApplied;

  // --- прочие сторы: id-keyed put, дубли по id не размножаются ---
  const genericStores: Array<[string, unknown[] | undefined]> = [
    ['batches', file.entriesByStore?.batches],
    ['sleep', file.entriesByStore?.sleep],
    ['mood', file.entriesByStore?.mood],
    ['food', file.entriesByStore?.food],
    ['water', file.entriesByStore?.water],
    ['nors', file.entriesByStore?.nors],
    ['outbox', file.entriesByStore?.outbox],
    ['batchMovements', file.entriesByStore?.batchMovements],
    // Читатель injectionSites добавлен в v2 аддитивно: файлы без ключа импортируются как раньше.
    ['injectionSites', file.entriesByStore?.injectionSites]
  ];
  for (const [store, rows] of genericStores) {
    if (!rows || !Array.isArray(rows)) continue;
    const plan = planGenericStore(store, rows, problems);
    if (plan.records.length === 0) {
      report.perStore[store] = { accepted: 0, skipped: plan.skipped, duplicates: 0 };
      continue;
    }
    const tx = database.transaction([store as never], 'readwrite');
    for (const { record } of plan.records) {
      await tx.objectStore(store as never).put(record as never);
    }
    await tx.done;
    report.perStore[store] = { accepted: plan.records.length, skipped: plan.skipped, duplicates: 0 };
    report.accepted += plan.records.length;
    report.skipped += plan.skipped;
    report.applied += plan.records.length;
  }

  // --- accounts / snapshots ---
  const plansA = planGenericStore('accounts', Array.isArray(file.accounts) ? file.accounts : [], problems);
  const plansS = planGenericStore('accountSnapshots', Array.isArray(file.accountSnapshots) ? file.accountSnapshots : [], problems);
  if (plansA.records.length > 0 || plansS.records.length > 0) {
    const tx = database.transaction(['accounts', 'accountSnapshots'], 'readwrite');
    for (const { record } of plansA.records) await tx.objectStore('accounts').put(record as never);
    for (const { record } of plansS.records) await tx.objectStore('accountSnapshots').put(record as never);
    await tx.done;
  }
  report.perStore['accounts'] = { accepted: plansA.records.length, skipped: plansA.skipped, duplicates: 0 };
  report.perStore['accountSnapshots'] = { accepted: plansS.records.length, skipped: plansS.skipped, duplicates: 0 };
  report.accepted += plansA.records.length + plansS.records.length;
  report.skipped += plansA.skipped + plansS.skipped;
  report.applied += plansA.records.length + plansS.records.length;

  // Дни без записей: объединение с локальными, не перезапись (импорт — мерж-дополнение).
  mergeCleanDays(Array.isArray(file.cleanDays) ? file.cleanDays : []);

  trackEvent('backup_import_done', { accepted: report.accepted, skipped: report.skipped });
  return report;
}

export function formatImportReport(report: ImportReport): string {
  const parts = [
    `Принято: ${report.accepted}`,
    `Прописано: ${report.applied}`,
    `Пропущено: ${report.skipped}`
  ];
  if (report.duplicates > 0) parts.push(`Уже было (перезаписано без дублей): ${report.duplicates}`);
  const tail = report.problems.slice(0, 5).join('; ');
  if (tail) parts.push(`Детали: ${tail}${report.problems.length > 5 ? '…' : ''}`);
  return parts.join('. ');
}
