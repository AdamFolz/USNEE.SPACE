import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, MapPin, Pencil, Plus, Trash2 } from 'lucide-react';
import type { InjectionRoute, SiteZoneId } from '../types';
import {
  SITE_ZONES,
  SITE_ZONES_BY_ROUTE,
  INJECTION_ROUTES,
  createInjectionSite,
  getSiteBoard,
  getSiteHistory,
  removeInjectionSite,
  renameInjectionSite,
  siteZoneLabel,
  type SiteBoard,
  type SiteCard,
  type SiteHistory,
  type SiteState
} from '../domain/injectionSites';
import { formatDateTime } from '../utils/date';
import { BottomSheet, Button, InlineNotice, StatusBadge, Surface, TopBar } from '../components/ui';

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
  const [route, setRoute] = useState<InjectionRoute | 'legacy'>('iv');
  const [board, setBoard] = useState<SiteBoard | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [historyCard, setHistoryCard] = useState<SiteCard | null>(null);
  const [history, setHistory] = useState<SiteHistory | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setBoard(await getSiteBoard());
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

  const zoneBoard = board?.zones.find((item) => item.zone.id === zone);
  const archived = board?.zones.filter(({ zone, sites }) =>
    sites.length && !INJECTION_ROUTES.some(({ id }) => SITE_ZONES_BY_ROUTE[id].includes(zone.id))
  ) ?? [];
  const visibleZones = route === 'legacy' ? archived.map(({ zone }) => zone)
    : SITE_ZONES_BY_ROUTE[route].map(id => SITE_ZONES.find(({ id: zoneId }) => zoneId === id)!);
  // Свежие точки сверху: экран отвечает на «куда я колол в последнее время».
  const cards = (zoneBoard?.sites ?? []).filter(({ site }) => route === 'legacy' || !site.route || site.route === route)
    .sort((left, right) => (right.usage.lastUsedAt ?? 0) - (left.usage.lastUsedAt ?? 0));
  const lastCard = cards.find((card) => card.usage.lastUsedAt);

  const addSite = async () => {
    if (busy || route === 'legacy') return;
    setBusy(true);
    try {
      await createInjectionSite({ zoneId: zone, route });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const startRename = (card: SiteCard) => {
    setRenamingId(card.site.id);
    setRenameDraft(card.site.label ?? '');
  };

  const openHistory = async (card: SiteCard) => {
    setHistoryCard(card);
    setHistory(null);
    setHistoryError('');
    try {
      setHistory(await getSiteHistory(card.site.id));
    } catch {
      setHistoryError('Не удалось прочитать историю точки');
    }
  };

  const saveRename = async (card: SiteCard) => {
    if (busy) return;
    setBusy(true);
    try {
      await renameInjectionSite(card.site.id, renameDraft);
      setRenamingId(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const deleteSite = async (card: SiteCard) => {
    if (busy) return;
    const referencing = card.usage.uses;
    const question = referencing > 0
      ? `Удалить точку «${card.displayLabel}»? ${referencing} записей ссылаются на неё: в записях ссылка останется, из карты точка пропадёт.`
      : `Удалить точку «${card.displayLabel}»?`;
    if (!window.confirm(question)) return;
    setBusy(true);
    try {
      await removeInjectionSite(card.site.id);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 pb-8">
      <TopBar title="Карта мест" onBack={() => navigate('/settings')} />
      {error && (
        <InlineNotice tone="danger" title="Ошибка">
          {error}
        </InlineNotice>
      )}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Способ инъекции">
        {INJECTION_ROUTES.map(({ id, label }) => (
          <Button key={id} size="sm" variant={route === id ? 'primary' : 'secondary'} aria-pressed={route === id}
            onClick={() => { setRoute(id); setZone(SITE_ZONES_BY_ROUTE[id][0]); }}>{label}</Button>
        ))}
        {archived.length > 0 && (
          <Button size="sm" variant="secondary" aria-pressed={route === 'legacy'}
            onClick={() => { setRoute('legacy'); setZone(archived[0].zone.id); }}>Старые зоны</Button>
        )}
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Зоны">
        {visibleZones.map((item) => (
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

      {zoneBoard && (
        <p className="text-caption text-usnee-text3">
          {cards.reduce((sum, { usage }) => sum + usage.uses, 0)} записей в зоне
          {lastCard ? ` · последняя: ${lastCard.displayLabel}` : ''}
        </p>
      )}

      {loading ? (
        <p className="text-body-sm text-usnee-text2">Загрузка…</p>
      ) : cards.length === 0 ? (
        <Surface className="flex flex-col items-center gap-2 p-6 text-center">
          <MapPin className="h-8 w-8 text-usnee-text3" aria-hidden="true" />
          <p className="text-body-sm font-semibold text-usnee-text">В этой зоне ещё нет точек</p>
          <p className="text-caption text-usnee-text2">Добавь точку ниже, чтобы отмечать её в записях.</p>
        </Surface>
      ) : (
        <div className="space-y-2">
          {cards.map((card, index) => {
            const state = STATE_TEXT[card.usage.state];
            return (
              <Surface
                key={card.site.id}
                className="animate-stagger-in space-y-2 p-3"
                style={{ animationDelay: `${Math.min(index, 8) * 40}ms` }}
              >
                <div className="flex items-center justify-between gap-2">
                  {renamingId === card.site.id ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void saveRename(card);
                          if (event.key === 'Escape') setRenamingId(null);
                        }}
                        aria-label="Название точки"
                        placeholder={siteZoneLabel(card.site.zoneId)}
                        className="min-h-9 w-full min-w-0 rounded-md border border-usnee-border bg-usnee-surface2 px-2 text-body-sm text-usnee-text"
                      />
                      <button
                        type="button"
                        onClick={() => void saveRename(card)}
                        aria-label="Сохранить название"
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-usnee-text2 hover:bg-usnee-surface2 hover:text-usnee-text"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void openHistory(card)}
                        className="min-w-0 flex-1 truncate text-left text-body-sm font-semibold text-usnee-text"
                      >
                        {card.displayLabel}
                      </button>
                      <button
                        type="button"
                        onClick={() => startRename(card)}
                        aria-label={`Переименовать ${card.displayLabel}`}
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-usnee-text3 transition-colors hover:bg-usnee-surface2 hover:text-usnee-text"
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSite(card)}
                        aria-label={`Удалить ${card.displayLabel}`}
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-usnee-text3 transition-colors hover:bg-usnee-surface2 hover:text-usnee-danger"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-caption text-usnee-text3">
                    {card.usage.lastUsedAt
                      ? `последний раз: ${formatDateTime(card.usage.lastUsedAt)} · ${card.usage.uses} записей`
                      : 'ещё не отмечалась в записях'}
                  </p>
                  <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                </div>
              </Surface>
            );
          })}
        </div>
      )}

      {route !== 'legacy' && <Button variant="secondary" onClick={() => void addSite()} loading={busy} className="w-full">
        <Plus className="h-4 w-4" aria-hidden="true" />
        Добавить точку в «{siteZoneLabel(zone)}»
      </Button>}

      {board && board.orphanUsages.length > 0 && (
        <Surface className="space-y-1 p-3">
          <p className="text-caption uppercase text-usnee-text3">Точки вне справочника</p>
          <p className="text-caption text-usnee-text2">Эти точки удалены, но записи на них ссылаются:</p>
          {board.orphanUsages.map((usage) => (
            <p key={usage.siteId} className="text-caption text-usnee-text2">
              {usage.uses} записей{usage.lastUsedAt ? ` · последний раз ${formatDateTime(usage.lastUsedAt)}` : ''}
            </p>
          ))}
        </Surface>
      )}

      <p className="text-center text-caption text-usnee-text3">
        Состояния считаются по времени с прошлой записи: это арифметика, а не медицинская рекомендация.
      </p>

      <BottomSheet
        open={Boolean(historyCard)}
        onClose={() => {
          setHistoryCard(null);
          setHistory(null);
          setHistoryError('');
        }}
        title={historyCard?.displayLabel ?? 'Точка'}
      >
        {historyError ? (
          <p className="text-body-sm text-usnee-danger">{historyError}</p>
        ) : !history ? (
          <p className="text-body-sm text-usnee-text2">Загрузка…</p>
        ) : (
          <div className="space-y-2">
            <p className="text-caption text-usnee-text2">
              {history.usage.uses} записей на точке · {history.totalLiveEntries} всего в дневнике
            </p>
            {history.entries.length === 0 ? (
              <p className="text-body-sm text-usnee-text2">Записей с этой точкой нет.</p>
            ) : (
              history.entries.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 text-body-sm">
                  <span className="text-usnee-text2">{formatDateTime(item.timestamp)}</span>
                  <span className="font-semibold tabular-nums text-usnee-text">
                    {item.dose} {item.doseUnit}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
