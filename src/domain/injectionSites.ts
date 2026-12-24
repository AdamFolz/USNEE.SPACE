/**
 * Карта мест — слой данных (шаг 1). Без UI.
 *
 * Модель:
 * - `injectionSites` (стор, keyPath `id`) — справочник точек, привязанных к зоне.
 * - `entry.siteId` — необязательная ссылка записи на точку.
 * - `lastUsedBySite`, `uses`, `siteState` — ПРОИЗВОДНЫЕ от entries, нигде не хранятся.
 *
 * `siteState` — механический факт об интервалах (сколько раз и когда точка попадала
 * в записи). Это не вердикт «чистая/грязная», не медицинская оценка и не рейтинг:
 * состояние нельзя перевести в совет «избегай» — формулировки для экрана выбираются
 * по `docs/ui-terms.md` («Новая сущность»), запрет 1 и запрет 2.
 */
import type { ConsumptionEntry, InjectionRoute, InjectionSite, SiteZoneId } from '../types';
import {
  deleteInjectionSite,
  getEntries,
  getInjectionSite,
  getInjectionSites,
  getInjectionSitesByZone,
  putInjectionSite
} from '../utils/db';
import { createUuid } from '../utils/ids';

// ---------- Зоны ----------

export interface SiteZone {
  id: SiteZoneId;
  /** Подпись-кандидат для экрана (шаг 11). До строки в ui-terms.md считать черновиком. */
  label: string;
}

/** Порядок = порядок табов на экране выбора. */
export const SITE_ZONES: readonly SiteZone[] = [
  { id: 'forearms', label: 'предплечья' },
  { id: 'elbows', label: 'локтевые сгибы' },
  { id: 'hands', label: 'кисти' },
  { id: 'upper-arms', label: 'плечи' },
  { id: 'thighs', label: 'бёдра' },
  { id: 'glutes', label: 'ягодицы' },
  { id: 'legs', label: 'ноги' },
  { id: 'neck', label: 'шея' },
  { id: 'groin', label: 'пах' },
  { id: 'feet', label: 'стопы' },
  { id: 'other', label: 'другое' }
];

export const SITE_ZONES_BY_ROUTE: Record<InjectionRoute, readonly SiteZoneId[]> = {
  iv: ['forearms', 'elbows', 'hands', 'legs', 'other'],
  im: ['glutes', 'upper-arms', 'thighs', 'other']
};

export const SITE_OPTIONS: Partial<Record<SiteZoneId, readonly string[]>> = {
  glutes: ['Левая ягодица', 'Правая ягодица'],
  'upper-arms': ['Левое плечо', 'Правое плечо'],
  thighs: ['Левое бедро', 'Правое бедро']
};

export const INJECTION_ROUTES = [
  { id: 'iv', label: 'В/В', value: 'в/в (внутривенно)' },
  { id: 'im', label: 'В/М', value: 'в/м (внутримышечно)' }
] as const;

const ZONE_BY_ID = new Map<SiteZoneId, SiteZone>(SITE_ZONES.map((zone) => [zone.id, zone]));

export function isSiteZoneId(value: unknown): value is SiteZoneId {
  return typeof value === 'string' && ZONE_BY_ID.has(value as SiteZoneId);
}

export function getSiteZone(id: SiteZoneId | undefined | null): SiteZone | undefined {
  return id ? ZONE_BY_ID.get(id) : undefined;
}

/** Подпись зоны; неизвестный id отдаёт id как есть — экран не падает на битых данных. */
export function siteZoneLabel(id: SiteZoneId | string | undefined | null): string {
  if (!id) return '';
  return ZONE_BY_ID.get(id as SiteZoneId)?.label ?? String(id);
}

/** Read-only подпись исторической записи: не создаёт точку и не угадывает зону. */
export function recordedSiteName(entry: ConsumptionEntry, names: Record<string, string>): string {
  const known = entry.siteId ? names[entry.siteId] : undefined;
  if (typeof known === 'string' && known.trim()) return known;
  if (typeof entry.injectionSite === 'string' && entry.injectionSite.trim()) return entry.injectionSite;
  return entry.siteId ? 'Место вне справочника' : '';
}
/** Старые свободные тексты места (`methodDetails.site`) → зона, для предвыбора таба. */
const LEGACY_SITE_ZONES: Record<string, SiteZoneId> = {
  'вена локтя': 'elbows',
  'вена кисти': 'hands',
  'вена стопы': 'feet',
  'бедро': 'thighs',
  'ягодица': 'glutes',
  'дельта (плечо)': 'upper-arms',
  'живот': 'other',
  'рука': 'forearms'
};

export function zoneFromLegacySite(site: string | undefined | null): SiteZoneId | undefined {
  if (!site) return undefined;
  return LEGACY_SITE_ZONES[site.trim().toLowerCase()];
}

// ---------- Состояние точки: вывод из интервалов ----------

/**
 * 'never-used' — в записях точка не встречалась;
 * 'just-used' — последняя запись не старше `justUsedMs`;
 * 'resting' — не старше `restingMs`;
 * 'long-resting' — старше `restingMs`.
 * Пороги — чистая арифметика времени, не рекомендация.
 */
export type SiteState = 'never-used' | 'just-used' | 'resting' | 'long-resting';

export const SITE_STATE_WINDOWS = {
  justUsedMs: 2 * 24 * 3600_000,
  restingMs: 14 * 24 * 3600_000
} as const;

export interface SiteUsage {
  siteId: string;
  /** Живые записи (без reversedAt), отметившие точку. */
  uses: number;
  firstUsedAt?: number;
  lastUsedAt?: number;
  /** Запись, давшая lastUsedAt — для ссылки «открыть запись». */
  lastEntryId?: string;
  state: SiteState;
}

/** Записанное употребление: снятая запись (reversedAt) не считается. */
function isLiveUse(entry: ConsumptionEntry): boolean {
  return !entry.reversedAt && typeof entry.siteId === 'string' && entry.siteId.length > 0 && Number.isFinite(entry.timestamp);
}

export function deriveSiteState(lastUsedAt: number | undefined, now: number = Date.now()): SiteState {
  if (lastUsedAt === undefined || !Number.isFinite(lastUsedAt)) return 'never-used';
  const age = Math.max(0, now - lastUsedAt);
  if (age <= SITE_STATE_WINDOWS.justUsedMs) return 'just-used';
  if (age <= SITE_STATE_WINDOWS.restingMs) return 'resting';
  return 'long-resting';
}

/** Последняя живая запись на каждую точку. Один проход по записям, без хранения. */
export function deriveLastUsedBySite(entries: readonly ConsumptionEntry[]): Map<string, { entryId: string; timestamp: number }> {
  const latest = new Map<string, { entryId: string; timestamp: number }>();
  for (const entry of entries) {
    if (!isLiveUse(entry)) continue;
    const siteId = entry.siteId as string;
    const current = latest.get(siteId);
    if (!current || entry.timestamp >= current.timestamp) latest.set(siteId, { entryId: entry.id, timestamp: entry.timestamp });
  }
  return latest;
}

/** Сводка по точкам: uses / first / last / state. Пустой вход → пустая карта. */
export function deriveSiteUsages(entries: readonly ConsumptionEntry[], now: number = Date.now()): Map<string, SiteUsage> {
  const acc = new Map<string, SiteUsage>();
  for (const entry of entries) {
    if (!isLiveUse(entry)) continue;
    const siteId = entry.siteId as string;
    const row = acc.get(siteId) ?? { siteId, uses: 0, state: 'never-used' as SiteState };
    row.uses += 1;
    if (row.firstUsedAt === undefined || entry.timestamp < row.firstUsedAt) row.firstUsedAt = entry.timestamp;
    if (row.lastUsedAt === undefined || entry.timestamp >= row.lastUsedAt) {
      row.lastUsedAt = entry.timestamp;
      row.lastEntryId = entry.id;
    }
    acc.set(siteId, row);
  }
  for (const row of acc.values()) row.state = deriveSiteState(row.lastUsedAt, now);
  return acc;
}

/** Одна точка: агрегатор для истории/инсайта шага 12. */
export function deriveSiteUsage(siteId: string, entries: readonly ConsumptionEntry[], now: number = Date.now()): SiteUsage {
  return deriveSiteUsages(entries, now).get(siteId) ?? { siteId, uses: 0, state: 'never-used' };
}

// ---------- Публичный API для экрана (шаг 11) и истории (шаг 12) ----------

export async function listInjectionSites(): Promise<InjectionSite[]> {
  return getInjectionSites();
}

export async function listInjectionSitesByZone(zoneId: SiteZoneId): Promise<InjectionSite[]> {
  return getInjectionSitesByZone(zoneId);
}

export async function findInjectionSite(id: string | undefined | null): Promise<InjectionSite | undefined> {
  if (!id) return undefined;
  return getInjectionSite(id);
}

export interface CreateInjectionSiteInput {
  zoneId: SiteZoneId;
  route?: InjectionRoute;
  label?: string;
  /** Для детерминированных тестов и будущего sync: id создаётся до записи (ADR 0001 §1). */
  id?: string;
  now?: number;
}

export async function createInjectionSite(input: CreateInjectionSiteInput): Promise<InjectionSite> {
  if (!isSiteZoneId(input.zoneId)) throw new Error('UNKNOWN_SITE_ZONE');
  const now = input.now ?? Date.now();
  const site: InjectionSite = {
    id: input.id ?? createUuid(),
    zoneId: input.zoneId,
    ...(input.route ? { route: input.route } : {}),
    label: input.label?.trim() || undefined,
    createdAt: now,
    updatedAt: now
  };
  await putInjectionSite(site);
  return site;
}

/** Переименование точки. Нет строки — ничего не пишем, возвращаем undefined. */
export async function renameInjectionSite(id: string, label: string, now: number = Date.now()): Promise<InjectionSite | undefined> {
  const site = await getInjectionSite(id);
  if (!site) return undefined;
  const updated: InjectionSite = { ...site, label: label.trim() || undefined, updatedAt: now };
  await putInjectionSite(updated);
  return updated;
}

export async function removeInjectionSite(id: string): Promise<{ removed: boolean; entriesStillReferencing: number }> {
  return deleteInjectionSite(id);
}

export interface SiteCard {
  site: InjectionSite;
  /** Подпись для экрана: своя label, иначе подпись зоны. */
  displayLabel: string;
  usage: SiteUsage;
}

export interface SiteZoneBoard {
  zone: SiteZone;
  sites: SiteCard[];
  /** Живые записи, попавшие в зону (сумма по точкам). */
  uses: number;
  /** Есть ли в зоне хоть одна использованная точка. */
  anyUsed: boolean;
}

export interface SiteBoard {
  zones: SiteZoneBoard[];
  /** Точки, которых нет в справочнике (справочник почистили), но записи на них ссылаются. */
  orphanUsages: SiteUsage[];
}

/**
 * Один вызов для экрана выбора: зоны → точки → производные состояния.
 * Пустой справочник — не пустой результат: все зоны возвращаются с `sites: []`,
 * чтобы табы были на экране с первого запуска.
 */
export async function getSiteBoard(now: number = Date.now()): Promise<SiteBoard> {
  const [sites, entries] = await Promise.all([getInjectionSites(), readEntriesForSites()]);
  const usages = deriveSiteUsages(entries, now);
  const known = new Set<string>();
  const zones: SiteZoneBoard[] = SITE_ZONES.map((zone) => {
    const cards = sites
      // Битая зона из чужого файла импорта не роняет точку: она падает в «другое».
      .filter((site) => (isSiteZoneId(site.zoneId) ? site.zoneId : 'other') === zone.id)
      .map((site) => {
        known.add(site.id);
        const usage = usages.get(site.id) ?? { siteId: site.id, uses: 0, state: deriveSiteState(undefined, now) };
        return { site, displayLabel: site.label?.trim() || zone.label, usage };
      });
    return { zone, sites: cards, uses: cards.reduce((sum, card) => sum + card.usage.uses, 0), anyUsed: cards.some((card) => card.usage.uses > 0) };
  });
  const orphanUsages = [...usages.values()].filter((usage) => !known.has(usage.siteId)).sort((a, b) => b.uses - a.uses);
  return { zones, orphanUsages };
}

/** История одной точки: справочник + агрегат + записи (новые сверху). */
export interface SiteHistory {
  site?: InjectionSite;
  usage: SiteUsage;
  entries: ConsumptionEntry[];
  /** Всего живых записей (знаменатель «N из M»). */
  totalLiveEntries: number;
}

export async function getSiteHistory(siteId: string, now: number = Date.now()): Promise<SiteHistory> {
  const [site, entries] = await Promise.all([getInjectionSite(siteId), readEntriesForSites()]);
  const live = entries.filter((entry) => !entry.reversedAt);
  return {
    site,
    usage: deriveSiteUsage(siteId, entries, now),
    entries: live.filter((entry) => entry.siteId === siteId).sort((a, b) => b.timestamp - a.timestamp),
    totalLiveEntries: live.length
  };
}

/** Живые записи для производных: снятые (reversedAt) в расчёт не идут. */
async function readEntriesForSites(): Promise<ConsumptionEntry[]> {
  return getEntries();
}
