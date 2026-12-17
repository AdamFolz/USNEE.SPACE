import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import type { InjectionSite, SiteZoneId } from '../types';
import {
  SITE_ZONES,
  createInjectionSite,
  deriveSiteUsages,
  listInjectionSites,
  siteZoneLabel,
  type SiteState,
  type SiteUsage
} from '../domain/injectionSites';
import { getEntries } from '../utils/db';
import { formatDateTime } from '../utils/date';
import { Button, InlineNotice, StatusBadge, Surface, TopBar } from '../components/ui';

// Подписи состояний: механический факт интервала, не вердикт (docs/ui-terms.md, запреты 1-2).
const STATE_TEXT: Record<SiteState, { label: string; tone: 'offline' | 'warning' | 'pending' | 'synced' }> = {
  'never-used': { label: 'не отмечалась', tone: 'offline' },
  'just-used': { label: 'была недавно', tone: 'warning' },
  resting: { label: 'отдыхает', tone: 'pending' },
  'long-resting': { label: 'давно не была', tone: 'synced' }
};

export default function InjectionMap() {
  const navigate = useNavigate();
  const [zone, setZone] = useState<SiteZoneId>('forearms');
  const [sites, setSites] = useState<InjectionSite[]>([]);
  const [usages, setUsages] = useState<Map<string, SiteUsage>>(new Map());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [siteList, entries] = await Promise.all([listInjectionSites(), getEntries()]);
      const stamp = Date.now();
      setSites(siteList);
      setUsages(deriveSiteUsages(entries, stamp));
      setError('');
    } catch {
      setError('Не удалось прочитать карту мест');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const inZone = useMemo(
    () =>
      sites
        .filter((site) => site.zoneId === zone)
        .sort((left, right) => (usages.get(right.id)?.lastUsedAt ?? 0) - (usages.get(left.id)?.lastUsedAt ?? 0)),
    [sites, usages, zone]
  );

  const addSite = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await createInjectionSite({ zoneId: zone });
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 pb-8">
      <TopBar title="Карта мест" eyebrow="КУДА КОЛОЛ" onBack={() => navigate('/settings')} />
      {error && (
        <InlineNotice tone="danger" title="Ошибка">
          {error}
        </InlineNotice>
      )}

      <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Зоны">
        {SITE_ZONES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={zone === item.id}
            onClick={() => setZone(item.id)}
            className={`min-h-9 shrink-0 rounded-full px-3 text-xs font-semibold transition-colors ${
              zone === item.id ? 'bg-usnee-brand text-usnee-bg' : 'bg-usnee-surface2 text-usnee-text2 hover:text-usnee-text'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="text-body-sm text-usnee-text2">Загрузка…</p>
      ) : inZone.length === 0 ? (
        <Surface className="p-4">
          <p className="text-body-sm text-usnee-text2">В этой зоне точек пока нет.</p>
        </Surface>
      ) : (
        <div className="space-y-2">
          {inZone.map((site) => {
            const usage = usages.get(site.id);
            const state = STATE_TEXT[usage?.state ?? 'never-used'];
            return (
              <Surface key={site.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="truncate text-body-sm font-semibold text-usnee-text">{site.label || siteZoneLabel(site.zoneId)}</p>
                  <p className="text-caption text-usnee-text3">
                    {usage?.lastUsedAt
                      ? `последний раз: ${formatDateTime(usage.lastUsedAt)} · ${usage.uses} записей`
                      : 'ещё не отмечалась в записях'}
                  </p>
                </div>
                <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
              </Surface>
            );
          })}
        </div>
      )}

      <Button variant="secondary" onClick={() => void addSite()} loading={busy} className="w-full">
        <Plus className="h-4 w-4" aria-hidden="true" />
        Добавить точку в «{siteZoneLabel(zone)}»
      </Button>

      <p className="text-center text-caption text-usnee-text3">
        Состояния считаются по времени с прошлой записи: это арифметика, а не медицинская рекомендация.
      </p>
    </div>
  );
}
