import { describe, expect, it } from 'vitest';
import type { ConsumptionEntry, InjectionSite, SiteZoneId } from '../types';
import {
  SITE_ZONES,
  SITE_STATE_WINDOWS,
  deriveLastUsedBySite,
  deriveSiteState,
  deriveSiteUsage,
  deriveSiteUsages,
  getSiteZone,
  isSiteZoneId,
  siteZoneLabel,
  zoneFromLegacySite
} from './injectionSites';

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const HOUR = 3600_000;

function entry(overrides: Partial<ConsumptionEntry> & { id: string }): ConsumptionEntry {
  return {
    substanceId: 'meph', methodId: 'inject', timestamp: NOW - HOUR, dose: 1, doseUnit: 'мл',
    methodDetails: {}, alone: true, createdAt: NOW, updatedAt: NOW, ...overrides
  } as ConsumptionEntry;
}

describe('зоны карты мест', () => {
  it('список зон покрывает SiteZoneId без дублей и с непустыми подписями', () => {
    const ids = SITE_ZONES.map((zone) => zone.id);
    expect(new Set(ids).size).toBe(ids.length);
    const all: SiteZoneId[] = ['forearms', 'elbows', 'hands', 'upper-arms', 'thighs', 'glutes', 'legs', 'neck', 'groin', 'feet', 'other'];
    expect([...all].sort()).toEqual([...ids].sort());
    for (const zone of SITE_ZONES) {
      expect(zone.label.trim().length).toBeGreaterThan(0);
      expect(zone.label).toBe(zone.label.toLowerCase());
    }
  });

  it('группировка — fact о месте на теле, без оценочных подписей', () => {
    // Никаких «грязная/чистая/опасная» в словарных подписях зон.
    const banned = ['грязн', 'чист', 'опасн', 'нельзя', 'избегай', 'плох'];
    for (const zone of SITE_ZONES) {
      const label = zone.label.toLowerCase();
      for (const word of banned) expect(label).not.toContain(word);
    }
  });

  it('битый id зоны не роняет подпись и не проходит как валидная зона', () => {
    expect(isSiteZoneId('elbows')).toBe(true);
    expect(isSiteZoneId('elbows-2')).toBe(false);
    expect(isSiteZoneId(undefined)).toBe(false);
    expect(getSiteZone('nope' as SiteZoneId)).toBeUndefined();
    expect(siteZoneLabel('nope' as SiteZoneId)).toBe('nope');
    expect(siteZoneLabel(undefined)).toBe('');
    expect(siteZoneLabel('neck')).toBe('шея');
  });

  it('старые свободные тексты места маппятся в зону (ре prefill экрана)', () => {
    expect(zoneFromLegacySite('Вена локтя')).toBe('elbows');
    expect(zoneFromLegacySite(' вена кисти ')).toBe('hands');
    expect(zoneFromLegacySite('Дельта (Плечо)')).toBe('upper-arms');
    expect(zoneFromLegacySite('Другое')).toBeUndefined();
    expect(zoneFromLegacySite(undefined)).toBeUndefined();
  });
});

describe('siteState — механический вывод из интервалов', () => {
  it('нет последней записи → never-used (в т.ч. на NaN/undefined)', () => {
    expect(deriveSiteState(undefined, NOW)).toBe('never-used');
    expect(deriveSiteState(Number.NaN, NOW)).toBe('never-used');
  });

  it('границы окон включаются в меньшее состояние', () => {
    expect(deriveSiteState(NOW, NOW)).toBe('just-used');
    expect(deriveSiteState(NOW - SITE_STATE_WINDOWS.justUsedMs, NOW)).toBe('just-used');
    expect(deriveSiteState(NOW - SITE_STATE_WINDOWS.justUsedMs - 1, NOW)).toBe('resting');
    expect(deriveSiteState(NOW - SITE_STATE_WINDOWS.restingMs, NOW)).toBe('resting');
    expect(deriveSiteState(NOW - SITE_STATE_WINDOWS.restingMs - 1, NOW)).toBe('long-resting');
  });

  it('запись из будущего не даёт отрицательного возраста', () => {
    expect(deriveSiteState(NOW + 10 * DAY(), NOW)).toBe('just-used');
  });
});

describe('производные от записей (lastUsedBySite и usage)', () => {
  it('записи без siteId и снятые в расчёт не идут', () => {
    const entries = [
      entry({ id: 'no-site' }),
      entry({ id: 'reversed', siteId: 's1', timestamp: NOW, reversedAt: NOW }),
      entry({ id: 'live', siteId: 's1', timestamp: NOW - 5 * HOUR }),
      entry({ id: 'empty-site', siteId: '' })
    ];
    const last = deriveLastUsedBySite(entries);
    expect([...last.keys()]).toEqual(['s1']);
    expect(last.get('s1')).toEqual({ entryId: 'live', timestamp: NOW - 5 * HOUR });

    const usage = deriveSiteUsages(entries, NOW);
    expect(usage.get('s1')).toMatchObject({ uses: 1, lastEntryId: 'live', state: 'just-used' });
  });

  it('несколько точек: своя последняя запись и свои состояния', () => {
    const entries = [
      entry({ id: 'a1', siteId: 'sa', timestamp: NOW - HOUR }),
      entry({ id: 'a2', siteId: 'sa', timestamp: NOW - 10 * DAY() }),
      entry({ id: 'b1', siteId: 'sb', timestamp: NOW - 3 * DAY() }),
      entry({ id: 'c1', siteId: 'sc', timestamp: NOW - 60 * DAY(), reversedAt: NOW })
    ];
    const last = deriveLastUsedBySite(entries);
    expect(last.get('sa')?.entryId).toBe('a1');
    expect(last.get('sb')?.entryId).toBe('b1');
    expect(last.has('sc')).toBe(false);

    const usage = deriveSiteUsages(entries, NOW);
    expect(usage.get('sa')).toMatchObject({ uses: 2, firstUsedAt: NOW - 10 * DAY(), lastUsedAt: NOW - HOUR, state: 'just-used' });
    expect(usage.get('sb')).toMatchObject({ uses: 1, state: 'resting' });
    expect(usage.has('sc')).toBe(false);
  });

  it('пустой вход → пустые производные, без исключений', () => {
    expect(deriveLastUsedBySite([]).size).toBe(0);
    expect(deriveSiteUsages([]).size).toBe(0);
    expect(deriveSiteUsages([entry({ id: 'x' })]).size).toBe(0);
  });

  it('deriveSiteUsage на неизвестную точку — never-used с нулём', () => {
    expect(deriveSiteUsage('ghost', [], NOW)).toEqual({ siteId: 'ghost', uses: 0, state: 'never-used' });
  });

  it('одинаковые timestamps: побеждает более поздняя по ходу прохода (устойчиво)', () => {
    const ts = NOW - 2 * DAY();
    const usage = deriveSiteUsages([entry({ id: 'one', siteId: 's', timestamp: ts }), entry({ id: 'two', siteId: 's', timestamp: ts })], NOW);
    expect(usage.get('s')?.lastEntryId).toBe('two');
    expect(usage.get('s')?.uses).toBe(2);
  });
});

function DAY(): number { return 24 * HOUR; }

describe('справочник и производные не зависят друг от друга', () => {
  it('точка без записей остаётся never-used, а не выпадает из модели', () => {
    const site: InjectionSite = { id: 's1', zoneId: 'groin', createdAt: NOW, updatedAt: NOW };
    expect(deriveSiteUsages([], NOW).has(site.id)).toBe(false);
    expect(deriveSiteUsage(site.id, [], NOW).state).toBe('never-used');
  });

  it('висячий siteId (точку удалили) даёт usage без строки справочника', () => {
    const usage = deriveSiteUsages([entry({ id: 'e1', siteId: 'deleted', timestamp: NOW - HOUR })], NOW);
    expect(usage.get('deleted')).toMatchObject({ uses: 1, state: 'just-used' });
  });
});
