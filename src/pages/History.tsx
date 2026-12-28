import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Search, Trash2, X } from 'lucide-react';
import type { EntrySyncRecord } from '../contracts';
import type { Batch, ConsumptionEntry, SiteZoneId } from '../types';
import { RecordedZoneMap, entryHistoryZone, type HistoryZone } from '../components/record/RecordedZoneMap';
import { getBatches, getEntries, getEntrySyncRecords, getInjectionSites, updateEntryDetailsTransaction } from '../utils/db';
import { formatDateTime } from '../utils/date';
import { formatCountRu, RECORD_FORMS } from '../utils/pluralize';
import { reverseEntryById } from '../services/entryActions';
import { trackEvent } from '../integrations/analytics';
import { lastRecordContextFromEntry } from '../domain/record';
import { recordedSiteName, siteZoneLabel } from '../domain/injectionSites';
import { useAppStore } from '../stores/appStore';
import { SUBSTANCES } from '../constants/substances';
import { BottomSheet, Button, Dialog, InlineNotice, StatusBadge, Surface, TopBar } from '../components/ui';
import { RecordSummary, HistoryDashboard } from '../components/record';

const normalizeSearch = (value: string) => value.normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').trim();
const recordedName = (entry: ConsumptionEntry) =>
  entry.substanceName || SUBSTANCES.find((item) => item.id === entry.substanceId)?.name || entry.substanceId;

function toLocalDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function History() {
  const [entries, setEntries] = useState<ConsumptionEntry[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [syncById, setSyncById] = useState<Record<string, EntrySyncRecord>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const [selected, setSelected] = useState<ConsumptionEntry | null>(null);
  const [siteNames, setSiteNames] = useState<Record<string, string>>({});
  const [siteZones, setSiteZones] = useState<Record<string, SiteZoneId>>({});
  const [zoneFilter, setZoneFilter] = useState<HistoryZone | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [searchNotes, setSearchNotes] = useState(false);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery('');
    setSearchNotes(false);
  }, []);
  // No persistence or telemetry. App unmounts History on PIN lock and on navigation.
  useEffect(() => {
    const onVisibility = () => { if (document.hidden) closeSearch(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [closeSearch]);
  const [editing, setEditing] = useState<ConsumptionEntry | null>(null);
  const [deleteEntry, setDeleteEntry] = useState<ConsumptionEntry | null>(null);
  const [editTime, setEditTime] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const setLastRecordContext = useAppStore((state) => state.setLastRecordContext);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [records, sync, batchList, siteList] = await Promise.all([getEntries(), getEntrySyncRecords(), getBatches(), getInjectionSites()]);
      const sorted = [...records].sort((a, b) => b.timestamp - a.timestamp);
      setEntries(sorted.filter(entry => !entry.reversedAt));
      setBatches(batchList);
      setSyncById(Object.fromEntries(sync.map((item) => [item.entityId, item])));
      // Справочник точек читаем один раз: подпись нужна и в строке списка, и в карточке.
      setSiteNames(Object.fromEntries(siteList.map((site) => [site.id, site.label || siteZoneLabel(site.zoneId)])));
      const zones = Object.fromEntries(siteList.map(site => [site.id, site.zoneId]));
      setSiteZones(zones);
      setZoneFilter(previous => previous && sorted.some(entry => !entry.reversedAt && entryHistoryZone(entry, zones) === previous) ? previous : null);
      setReadFailed(false);
      return sorted;
    } catch {
      setReadFailed(true);
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener('usnee:sync-changed', refresh);
    return () => window.removeEventListener('usnee:sync-changed', refresh);
  }, [load]);

  // Место инъекции хранится ссылкой (entry.siteId) на справочник точек — подпись уже в siteNames.

  const openEdit = (entry: ConsumptionEntry) => {
    setEditing(entry);
    setEditTime(toLocalDateTime(entry.timestamp));
    setEditNotes(entry.notes ?? '');
  };

  const saveEdit = async () => {
    if (!editing || busy) return;
    setBusy(true);
    setError('');
    try {
      await updateEntryDetailsTransaction(editing.id, new Date(editTime).getTime(), editNotes);
      setEditing(null);
      await load();
    } catch {
      setError('Не удалось сохранить изменения. Исходная запись не потеряна.');
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (!deleteEntry || busy) return;
    setBusy(true);
    setError('');
    try {
      if (!syncById[deleteEntry.id]?.createOperationId) throw new Error('LEGACY_ENTRY');
      await reverseEntryById(deleteEntry.id);
      trackEvent('record_undone');
      setDeleteEntry(null);
      setSelected(null);
      const remaining = await load();
      setLastRecordContext(lastRecordContextFromEntry(remaining[0] ?? null));
    } catch {
      setError('Эту старую запись нельзя безопасно удалить в текущей версии.');
    } finally {
      setBusy(false);
    }
  };

  const zoneEntries = useMemo(() => {
    const matching = zoneFilter ? entries.filter(entry => entryHistoryZone(entry, siteZones) === zoneFilter) : entries;
    return matching.length ? matching : entries;
  }, [entries, siteZones, zoneFilter]);
  const normalizedQuery = normalizeSearch(query);
  const visibleEntries = useMemo(() => !normalizedQuery ? zoneEntries : zoneEntries.filter(entry =>
    normalizeSearch(recordedName(entry)).includes(normalizedQuery) ||
    (searchNotes && normalizeSearch(entry.notes ?? '').includes(normalizedQuery))
  ), [zoneEntries, normalizedQuery, searchNotes]);
  const content = useMemo(() => {
    if (loading) {
      return <div role="status" className="h-40 animate-pulse rounded-card bg-usnee-surface motion-reduce:animate-none" />;
    }
    if (readFailed) return null;
    if (!entries.length) {
      return (
        <Surface className="p-6 text-center">
          <p className="display text-title-md">Пока пусто</p>
          <p className="mt-1 text-body-sm text-usnee-text2">Первая запись — как первая строка. Дальше будет проще.</p>
          <Link
            to="/add"
            className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-usnee-border bg-usnee-surface2 px-4 text-body-sm font-bold text-usnee-text transition-colors hover:border-usnee-borderStrong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
          >
            Сделать запись
          </Link>
        </Surface>
      );
    }
    if (normalizedQuery && !visibleEntries.length) {
      return (
        <Surface className="p-4 text-center">
          <p className="text-body-md font-bold">Ничего не найдено</p>
          <p className="mt-1 text-body-sm text-usnee-text2">Измени запрос или сними фильтр карты.</p>
        </Surface>
      );
    }
    return (
      <div className="space-y-3">
        {visibleEntries.map((entry) => {
          const recordedSite = recordedSiteName(entry, siteNames);
          const sync = syncById[entry.id];
          const diverged = Boolean(sync?.divergedAt);
          const tone =
            sync?.state === 'failed'
              ? 'failed'
              : sync?.state === 'synced'
                ? 'synced'
                : sync?.state === 'conflicted'
                  ? 'warning'
                  : diverged
                    ? 'warning'
                    : sync
                      ? 'pending'
                      : 'offline';
          const label =
            sync?.state === 'failed'
              ? 'Ошибка отправки'
              : sync?.state === 'synced' && !diverged
                ? 'Синхронизировано'
                : sync?.state === 'synced'
                  ? 'Расходится с сервером'
                  : sync?.state === 'conflicted'
                    ? 'Конфликт'
                    : diverged
                      ? 'Расходится с сервером'
                      : sync?.state === 'syncing'
                        ? 'Отправляется'
                        : sync
                          ? 'На устройстве'
                          : 'Только на устройстве';
          const substance = recordedName(entry);
          const color = SUBSTANCES.find((item) => item.id === entry.substanceId)?.color ?? 'var(--color-brand-primary)';
          return (
            <Surface key={entry.id} className="overflow-hidden p-0">
              <div className="flex items-stretch">
                <span className="w-1.5 shrink-0" style={{ backgroundColor: color }} aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setSelected(entry)}
                  className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
                  aria-label={`Открыть запись: ${substance}`}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-body-md font-bold">{substance}</span>
                    <span className="shrink-0 text-caption tabular-nums text-usnee-text3">{formatDateTime(entry.timestamp)}</span>
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-caption tabular-nums text-usnee-text2">
                      {entry.dose} {entry.doseUnit} · {entry.methodName || entry.methodId}
                      {recordedSite ? ` · ${recordedSite}` : ''}
                    </span>
                    <StatusBadge tone={tone} className="min-h-6 shrink-0 px-2 text-[10px]">{label}</StatusBadge>
                  </span>
                  {diverged && (
                    <span className="text-caption text-usnee-text3">Измени запись, чтобы отправить заново.</span>
                  )}
                </button>
                <div className="flex items-start gap-0.5 pr-1.5 pt-2">
                  <button
                    type="button"
                    onClick={() => openEdit(entry)}
                    aria-label="Изменить"
                    className="grid h-11 w-11 place-items-center rounded-md text-usnee-text3 transition-colors hover:bg-usnee-surface2 hover:text-usnee-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
                  >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={!sync?.createOperationId}
                    onClick={() => setDeleteEntry(entry)}
                    aria-label="Удалить"
                    className="grid h-11 w-11 place-items-center rounded-md text-usnee-text3 transition-colors hover:bg-usnee-surface2 hover:text-usnee-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus disabled:opacity-40"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </Surface>
          );
        })}
      </div>
    );
  }, [entries, visibleEntries, loading, readFailed, syncById, siteNames, normalizedQuery]);

  const eyebrow = loading ? 'Загрузка…' : readFailed ? 'Данные недоступны' : formatCountRu(entries.length, RECORD_FORMS);
  const notice = readFailed && !loading ? 'Не удалось прочитать локальную историю' : error;

  return (
    <div className="space-y-4 pb-8">
      <TopBar title="Журнал" eyebrow={eyebrow} />
      {notice && (
        <InlineNotice tone="danger" title="Ошибка">
          {notice}
        </InlineNotice>
      )}
      {readFailed && !loading && <Button variant="secondary" className="w-full" onClick={() => void load()}>Повторить загрузку</Button>}
      {!readFailed && entries.length > 0 && <HistoryDashboard entries={entries} batches={batches} />}
      {!loading && !readFailed && !error && <RecordedZoneMap entries={entries} siteZones={siteZones} selected={zoneFilter} onSelect={setZoneFilter} />}
      {!loading && !readFailed && !error && entries.length > 0 && (
        searchOpen ? (
          <Surface className="space-y-2 p-3">
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-usnee-border bg-usnee-bg px-3 focus-within:ring-2 focus-within:ring-usnee-focus">
                <Search className="h-4 w-4 shrink-0 text-usnee-text3" aria-hidden="true" />
                <input type="text" aria-label="Поиск по журналу" placeholder="Часть названия" value={query} autoFocus
                  autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
                  onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') closeSearch(); }}
                  className="min-h-11 w-full min-w-0 bg-transparent text-body-sm text-usnee-text outline-none focus-visible:!outline-none" />
              </div>
              <Button variant="ghost" iconOnly aria-label="Закрыть поиск" onClick={closeSearch}><X className="h-4 w-4" aria-hidden="true" /></Button>
            </div>
            <label className="flex min-h-11 items-center gap-2 text-body-sm text-usnee-text2">
              <input type="checkbox" className="h-4 w-4 accent-usnee-accent" checked={searchNotes} onChange={event => setSearchNotes(event.target.checked)} />
              Искать и в заметках
            </label>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <p role="status" className="text-body-sm text-usnee-text2">
                {normalizedQuery ? `Найдено: ${visibleEntries.length} из ${zoneEntries.length}` : zoneFilter ? 'По всем датам выбранной зоны' : 'По всем датам'}
              </p>
              {query && <Button variant="ghost" size="sm" onClick={() => setQuery('')}>Очистить запрос</Button>}
            </div>
          </Surface>
        ) : (
          <Button variant="secondary" className="w-full justify-start" onClick={() => setSearchOpen(true)}>
            <Search className="h-4 w-4" aria-hidden="true" /> Поиск по журналу
          </Button>
        )
      )}
      {content}
      <BottomSheet open={Boolean(selected)} onClose={() => setSelected(null)} title="Запись">
        {selected && (
          <div className="space-y-3">
            <RecordSummary entry={selected} siteName={recordedSiteName(selected, siteNames)} />
          </div>
        )}
      </BottomSheet>
      <BottomSheet
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title="Изменить запись"
        description="Количество и вещество в этой фазе не изменяются."
        footer={
          <Button loading={busy} className="w-full" onClick={saveEdit}>
            Сохранить изменения
          </Button>
        }
      >
        <div className="space-y-4">
          <label className="block text-body-sm font-bold" htmlFor="history-time">
            Время
          </label>
          <input
            id="history-time"
            type="datetime-local"
            value={editTime}
            onChange={(event) => setEditTime(event.target.value)}
            className="min-h-12 w-full rounded-lg bg-usnee-bg px-3"
          />
          <label className="block text-body-sm font-bold" htmlFor="history-note">
            Заметка
          </label>
          <textarea
            id="history-note"
            rows={4}
            value={editNotes}
            onChange={(event) => setEditNotes(event.target.value)}
            className="w-full rounded-lg bg-usnee-bg p-3"
          />
        </div>
      </BottomSheet>
      <Dialog
        open={Boolean(deleteEntry)}
        onClose={() => setDeleteEntry(null)}
        title="Удалить запись?"
        description="Запись будет отменена локальной компенсирующей операцией."
        footer={
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setDeleteEntry(null)}>
              Оставить
            </Button>
            <Button variant="danger" loading={busy} className="flex-1" onClick={confirmRemove}>
              Удалить
            </Button>
          </div>
        }
      >
        <p className="text-body-sm text-usnee-text2">
          История операции сохранится для целостности локальных данных.
        </p>
      </Dialog>
    </div>
  );
}

export default History;
