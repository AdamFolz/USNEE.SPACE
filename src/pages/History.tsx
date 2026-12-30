import { EditFactsFields } from '../components/record/EditFactsFields';
import { initialFacts, changedFacts, type EditFacts } from '../domain/entryEdit';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format, isSameDay, startOfDay } from 'date-fns';
import { ru } from 'date-fns/locale';
import { Calendar } from './Calendar';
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
  const [day, setDay] = useState<Date | null>(null);
  const dayTitle = useRef<HTMLHeadingElement>(null);
  const focusDay = useRef(false);
  useEffect(() => {
    if (focusDay.current && !loading && dayTitle.current) {
      focusDay.current = false;
      dayTitle.current.focus({ preventScroll: true });
      dayTitle.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, [day, loading]);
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
  const [facts, setFacts] = useState<EditFacts | null>(null);
  const saving = useRef(false);
  const [editTime, setEditTime] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const setLastRecordContext = useAppStore((state) => state.setLastRecordContext);

  const latestLoad = useRef(0);
  const invalidateLoad = useCallback(() => { latestLoad.current++; }, []);
  const load = useCallback(async () => {
    const request = ++latestLoad.current;
    setLoading(true);
    setError('');
    try {
      const [records, sync, batchList, siteList] = await Promise.all([getEntries(), getEntrySyncRecords(), getBatches(), getInjectionSites()]);
      const sorted = [...records].sort((a, b) => b.timestamp - a.timestamp);
      if (request !== latestLoad.current) return sorted;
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
      if (request === latestLoad.current) setReadFailed(true);
      return [];
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener('usnee:sync-changed', refresh);
    window.addEventListener('usnee:restored', refresh);
    return () => {
      invalidateLoad();
      window.removeEventListener('usnee:sync-changed', refresh);
      window.removeEventListener('usnee:restored', refresh);
    };
  }, [load, invalidateLoad]);

  // Место инъекции хранится ссылкой (entry.siteId) на справочник точек — подпись уже в siteNames.

  const openEdit = (entry: ConsumptionEntry) => {
    setError('');
    setFacts(initialFacts(entry));
    setEditing(entry);
    setEditTime(toLocalDateTime(entry.timestamp));
    setEditNotes(entry.notes ?? '');
  };

  const saveEdit = async () => {
    if (!editing || !facts || busy || saving.current) return;
    const timestamp = editTime === toLocalDateTime(editing.timestamp)
      ? editing.timestamp : new Date(editTime).getTime();
    if (!Number.isFinite(timestamp) || timestamp > Date.now() + 300_000 || toLocalDateTime(timestamp) !== editTime) {
      setError('Проверь дату и время записи.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const { local } = changedFacts(editing, facts);
      if (!Object.keys(local).length && timestamp === editing.timestamp && editNotes === (editing.notes ?? '')) {
        setEditing(null);
        return;
      }
      await updateEntryDetailsTransaction(editing.id, timestamp, editNotes, {facts, expectedUpdatedAt:editing.updatedAt});
      if (day) {
        focusDay.current = true;
        setDay(startOfDay(timestamp));
      }
      setEditing(null);
      await load();
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : '';
      setError(code === 'EDIT_AMOUNT' ? 'Проверь количество и единицу.' :
        code === 'EDIT_SUBSTANCE' ? 'Укажи название вещества.' :
        code === 'EDIT_BATCH' ? 'Связь с партией недоступна или требует отдельной коррекции. Можно изменить время и заметку.' :
        code === 'EDIT_STALE' ? 'Запись уже изменилась. Сверь изменения перед повторной правкой.' :
        'Не удалось сохранить изменения. Введённые данные остались в форме.');
    } finally {
      saving.current = false;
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

  const periodEntries = useMemo(() => day ? entries.filter(e => isSameDay(e.timestamp,day)) : entries, [entries,day]);
  const normalizedQuery = normalizeSearch(query);
  const searched = useMemo(() => !normalizedQuery ? periodEntries : periodEntries.filter(entry =>
    normalizeSearch(recordedName(entry)).includes(normalizedQuery) ||
    (searchNotes && normalizeSearch(entry.notes ?? '').includes(normalizedQuery))
  ), [periodEntries, normalizedQuery, searchNotes]);
  const visibleEntries = useMemo(() => zoneFilter
    ? searched.filter(entry => entryHistoryZone(entry, siteZones) === zoneFilter) : searched,
    [searched, siteZones, zoneFilter]);
  const availableCount = zoneFilter ? periodEntries.filter(e=>entryHistoryZone(e,siteZones)===zoneFilter).length : periodEntries.length;
  const content = useMemo(() => {
    if (loading) {
      return <div role="status" className="h-40 animate-pulse rounded-card bg-usnee-surface motion-reduce:animate-none" />;
    }
    if (readFailed) return null;
    if (day && !visibleEntries.length) return <p role="status">За этот день нет записей</p>;
    if (!entries.length) return <Surface className="p-6 text-center">Пока пусто</Surface>;
    if (normalizedQuery && !visibleEntries.length) {
      return (
        <Surface className="p-4 text-center">
          <p className="text-body-md font-bold">Ничего не найдено</p>
          <p className="mt-1 text-body-sm text-usnee-text2">Измени запрос или сними фильтр карты.</p>
        </Surface>
      );
    }
    const currentYear = new Date().getFullYear();
    return (
      <div className="press-entries space-y-3">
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
            <Surface key={entry.id} className="press-entry overflow-hidden p-0">
              <div className="flex items-stretch">
                <span className="press-entry-mark w-1.5 shrink-0" style={{ backgroundColor: color }} aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setSelected(entry)}
                  className="press-entry-open flex min-w-0 flex-1 flex-col gap-1 px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
                  aria-label={`Открыть запись: ${substance}`}
                >
                  <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2">
                    <span className="min-w-0 break-words [overflow-wrap:anywhere] text-body-md font-bold">{substance}</span>
                    <span className="shrink-0 text-caption tabular-nums text-usnee-text3">{new Date(entry.timestamp).getFullYear() === currentYear
                      ? formatDateTime(entry.timestamp) : format(entry.timestamp, 'dd MMM yyyy, HH:mm', { locale: ru })}</span>
                  </span>
                  <span className="flex w-full flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 [overflow-wrap:anywhere] text-caption tabular-nums text-usnee-text2">
                      {entry.dose} {entry.doseUnit} · {entry.methodName || entry.methodId}
                      {recordedSite ? ` · ${recordedSite}` : ''}
                    </span>
                    <StatusBadge tone={tone} className="min-h-6 shrink-0 px-2 text-[10px]">{label}</StatusBadge>
                  </span>
                  {diverged && (
                    <span className="text-caption text-usnee-text3">Измени запись, чтобы отправить заново.</span>
                  )}
                </button>
                <div className="press-entry-actions flex items-start gap-0.5 pr-1.5 pt-2">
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
  }, [day, entries, visibleEntries, loading, readFailed, syncById, siteNames, normalizedQuery]);

  const eyebrow = loading ? 'Загрузка…' : readFailed ? 'Данные недоступны' : formatCountRu(entries.length, RECORD_FORMS);
  const notice = readFailed && !loading ? 'Не удалось прочитать локальную историю' : error;

  return (
    <div className={day ? "space-y-4 pb-20" : "space-y-4 pb-8"}>
      <TopBar title="Журнал" eyebrow={eyebrow} className="presshead" />
      {notice && !editing && (
        <InlineNotice tone="danger" title="Ошибка">
          {notice}
        </InlineNotice>
      )}
      {readFailed && !loading && <Button variant="secondary" className="w-full" onClick={() => void load()}>Повторить загрузку</Button>}
      {!readFailed && <div hidden={loading}>
        <Calendar journal={{ records: entries, day, select: value => {
          closeSearch();
          setZoneFilter(null);
          focusDay.current = Boolean(value);
          setDay(value);
        } }} />
      </div>}
      {!loading && !readFailed && day && (
        <div className="flex items-center justify-between gap-2">
          <h2 ref={dayTitle} tabIndex={-1} aria-live="polite" className="scroll-mb-44 min-[360px]:scroll-mb-52 font-bold">{format(day, 'd MMMM yyyy', { locale: ru })}</h2>
          <Button variant="ghost" onClick={() => setDay(null)}>Все даты</Button>
        </div>
      )}
      {!day && !loading && !readFailed && !error && searched.some(e => entryHistoryZone(e, siteZones) !== 'unknown') && <RecordedZoneMap entries={searched} siteZones={siteZones} selected={zoneFilter} onSelect={setZoneFilter} />}
      {zoneFilter && !loading && !readFailed && !visibleEntries.length &&
        <Button onClick={()=>setZoneFilter(null)}>Сбросить фильтр зоны</Button>}
      {!loading && !readFailed && !error && !day && entries.length > 0 && (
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
                {normalizedQuery ? `Найдено: ${visibleEntries.length} из ${availableCount}` : zoneFilter ? 'По всем датам выбранной зоны' : 'По всем датам'}
              </p>
              {query && <Button variant="ghost" size="sm" onClick={() => setQuery('')}>Очистить запрос</Button>}
            </div>
          </Surface>
        ) : (
          <Button variant="secondary" className="press-journal-search w-full justify-start" onClick={() => setSearchOpen(true)}>
            <Search className="h-4 w-4" aria-hidden="true" /> Поиск по журналу
          </Button>
        )
      )}
      {content}
      {!day && !loading && !readFailed && entries.length > 0 && <HistoryDashboard entries={entries} batches={batches} />}
      <BottomSheet open={Boolean(selected)} onClose={() => setSelected(null)} title="Запись">
        {selected && (
          <div className="space-y-3">
            <RecordSummary entry={selected} siteName={recordedSiteName(selected, siteNames)} />
          </div>
        )}
      </BottomSheet>
      <BottomSheet
        open={Boolean(editing)}
        onClose={() => { if (!busy) { setEditing(null); setError(''); } }}
        title="Изменить запись"
        description={editing ? `${recordedName(editing).slice(0, 40)} · ${editing.dose} ${editing.doseUnit}` : undefined}
        footer={<>
          {error && <p role="alert" className="mb-2 text-sm text-usnee-danger">{error}</p>}
          <Button loading={busy} className="w-full" onClick={saveEdit}>
            Сохранить изменения
          </Button>
        </>}
      >
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {editing && facts && <EditFactsFields entry={editing} lostLink={Boolean(syncById[editing.id]?.batchLostAt)} draft={facts} change={next => { setFacts(next); setError(''); }} />}
          <label className="block text-body-sm font-bold" htmlFor="history-time">
            Время
          </label>
          <input
            id="history-time"
            type="datetime-local"
            value={editTime}
            onChange={(event) => { setEditTime(event.target.value); setError(''); }}
            className="block min-h-12 w-full min-w-0 max-w-full rounded-lg bg-usnee-bg px-3 text-base"
          />
          <label className="block text-body-sm font-bold" htmlFor="history-note">
            Заметка
          </label>
          <textarea
            id="history-note"
            rows={4}
            value={editNotes}
            onChange={(event) => setEditNotes(event.target.value)}
            className="w-full rounded-lg bg-usnee-bg p-3 text-base"
          />
        </fieldset>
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
