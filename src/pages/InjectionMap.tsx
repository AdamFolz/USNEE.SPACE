import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ConsumptionEntry, InjectionSite, SiteZoneId } from '../types';
import {
  SITE_ZONES,
  createInjectionSite,
  deriveSiteUsages,
  listInjectionSites,
  removeInjectionSite,
  renameInjectionSite,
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
  const [entries, setEntries] = useState<ConsumptionEntry[]>([]);
  const [usages, setUsages] = useState<Map<string, SiteUsage>>(new Map());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [siteList, entryList] = await Promise.all([listInjectionSites(), getEntries()]);
      const stamp = Date.now();
      setSites(siteList);
      setEntries(entryList);
      setUsages(deriveSiteUsages(entryList, stamp));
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

  const startRename = (site: InjectionSite) => {
    setRenamingId(site.id);
    setRenameDraft(site.label ?? '');
  };

  const saveRename = async (site: InjectionSite) => {
    if (busy) return;
    setBusy(true);
    try {
      await renameInjectionSite(site.id, renameDraft);
      setRenamingId(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const deleteSite = async (site: InjectionSite) => {
    if (busy) return;
    const referencing = entries.filter((entry) => entry.siteId === site.id).length;
    const name = site.label || siteZoneLabel(site.zoneId);
    const question = referencing > 0
      ? `Удалить точку «${name}»? ${referencing} записей ссылаются на неё: в записях ссылка останется, из карты точка пропадёт.`
      : `Удалить точку «${name}»?`;
    if (!window.confirm(question)) return;
    setBusy(true);
    try {
      await removeInjectionSite(site.id);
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
            const name = site.label || siteZoneLabel(site.zoneId);
            return (
              <Surface key={site.id} className="space-y-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  {renamingId === site.id ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void saveRename(site);
                          if (event.key === 'Escape') setRenamingId(null);
                        }}
                        aria-label="Название точки"
                        placeholder={siteZoneLabel(site.zoneId)}
                        className="min-h-9 w-full min-w-0 rounded-md border border-usnee-border bg-usnee-surface2 px-2 text-body-sm text-usnee-text"
                      />
                      <button
                        type="button"
                        onClick={() => void saveRename(site)}
                        aria-label="Сохранить название"
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-usnee-text2 hover:bg-usnee-surface2 hover:text-usnee-text"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="min-w-0 flex-1 truncate text-body-sm font-semibold text-usnee-text">{name}</p>
                      <button
                        type="button"
                        onClick={() => startRename(site)}
                        aria-label={`Переименовать ${name}`}
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-usnee-text3 transition-colors hover:bg-usnee-surface2 hover:text-usnee-text"
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSite(site)}
                        aria-label={`Удалить ${name}`}
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-usnee-text3 transition-colors hover:bg-usnee-surface2 hover:text-usnee-danger"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-caption text-usnee-text3">
                    {usage?.lastUsedAt
                      ? `последний раз: ${formatDateTime(usage.lastUsedAt)} · ${usage.uses} записей`
                      : 'ещё не отмечалась в записях'}
                  </p>
                  <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                </div>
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
