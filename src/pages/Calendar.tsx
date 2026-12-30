import { registerTelegramBackHandler } from '../integrations/telegram';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  format,
  addMonths,
  subMonths,
  startOfMonth,
  endOfMonth, startOfWeek, endOfWeek,
  eachDayOfInterval,
  isSameMonth,
  getDay
} from 'date-fns';
import { ru } from 'date-fns/locale';
import {
  ChevronLeft,
  ChevronRight,
  X,
  Clock,
  Pill,
  HeartPulse,
  Zap,
  MapPin
} from 'lucide-react';
import { getEntriesBetween, getInjectionSites } from '../utils/db';
import { recordedSiteName, siteZoneLabel } from '../domain/injectionSites';
import { formatCountRu, RECORD_FORMS } from '../utils/pluralize';
import { SUBSTANCES } from '../constants/substances';
import { METHODS } from '../constants/methods';
import { TRIGGERS } from '../constants/triggers';
import { ConsumptionEntry } from '../types';

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getDayStart(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

type JournalView = { records: ConsumptionEntry[]; day: Date | null; select: (day: Date | null) => void };

function Calendar({ journal }: { journal?: JournalView } = {}) {
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [loaded, setEntries] = useState<ConsumptionEntry[]>([]);
  const entries = journal?.records ?? loaded;
  const embedded = Boolean(journal);
  const [siteNames, setSiteNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  useEffect(() => selectedDay ? registerTelegramBackHandler(() => setSelectedDay(null)) : undefined, [selectedDay]);
  const loadRequest = useRef(0);
  const invalidateLoad = useCallback(() => { loadRequest.current++; }, []);

  const loadEntries = useCallback(async () => {
    const current = ++loadRequest.current;
    setLoading(true);
    setLoadError(false);
    const start = startOfWeek(startOfMonth(currentMonth), { weekStartsOn: 1 }).getTime();
    const end = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 }).getTime();
    try {
      const data = await getEntriesBetween(start, end);
      if (current !== loadRequest.current) return;
      setEntries(data);
      // Справочник точек: без него запись показывается без подписи места, но не пропадает.
      try {
        const sites = await getInjectionSites();
        if (current !== loadRequest.current) return;
        setSiteNames(Object.fromEntries(sites.map((site) => [site.id, site.label || siteZoneLabel(site.zoneId)])));
      } catch {
        if (current === loadRequest.current) setSiteNames({});
      }
    } catch {
      if (current !== loadRequest.current) return;
      setSelectedDay(null);
      setEntries([]);
      setLoadError(true);
    } finally {
      if (current === loadRequest.current) setLoading(false);
    }
  }, [currentMonth]);

  useEffect(() => {
    if (embedded) return;
    void loadEntries();
    window.addEventListener('usnee:restored', loadEntries);
    return () => {
      invalidateLoad();
      window.removeEventListener('usnee:restored', loadEntries);
    };
  }, [embedded, invalidateLoad, loadEntries]);

  const calendarDays = useMemo(() => {
    const start = startOfMonth(currentMonth);
    const end = endOfMonth(currentMonth);

    // Adjust to start on Monday
    const startDayOfWeek = getDay(start); // 0=Sun, 1=Mon...
    const daysBeforeStart = (startDayOfWeek + 6) % 7;
    const calendarStart = new Date(start);
    calendarStart.setDate(calendarStart.getDate() - daysBeforeStart);

    // Adjust to end on Sunday
    const endDayOfWeek = getDay(end); // 0=Sun, 1=Mon...
    const daysAfterEnd = (7 - endDayOfWeek) % 7;
    const calendarEnd = new Date(end);
    calendarEnd.setDate(calendarEnd.getDate() + daysAfterEnd);

    return eachDayOfInterval({ start: calendarStart, end: calendarEnd });
  }, [currentMonth]);

  const dayCounts = useMemo(() => {
    const map = new Map<number, { count: number; entries: ConsumptionEntry[]; color: string }>();

    entries.forEach((entry) => {
      const dayStart = getDayStart(entry.timestamp);
      const existing = map.get(dayStart);
      if (existing) {
        existing.count += 1;
        existing.entries.push(entry);
      } else {
        const sub = SUBSTANCES.find((s) => s.id === entry.substanceId);
        map.set(dayStart, {
          count: 1,
          entries: [entry],
          color: sub?.color || '#e63946',
        });
      }
    });

    return map;
  }, [entries]);

  const getDayStyle = (day: Date) => {
    const dayStart = day.getTime();
    const info = dayCounts.get(dayStart);

    if (!info || info.count === 0) {
      return { backgroundColor: '#1e1e1e' };
    }

    const alpha = info.count === 1 ? 0.3 : info.count <= 3 ? 0.6 : 1.0;
    return { backgroundColor: hexToRgba(info.color, alpha) };
  };

  const monthCount = useMemo(() => embedded ? 0 :
    entries.filter(entry => isSameMonth(entry.timestamp, currentMonth)).length, [embedded, entries, currentMonth]);

  const selectedDayEntries = useMemo(() => {
    if (!selectedDay) return [];
    const start = getDayStart(selectedDay.getTime());
    const info = dayCounts.get(start);
    return info?.entries || [];
  }, [selectedDay, dayCounts]);

  const getSubstanceName = (substanceId: string, fallback?: string) => {
    const s = SUBSTANCES.find((sub) => sub.id === substanceId);
    return s?.name || fallback || substanceId;
  };

  const getMethodName = (methodId: string, fallback?: string) => {
    const m = METHODS.find((me) => me.id === methodId);
    return m?.name || fallback || methodId;
  };

  const getTriggerName = (triggerId?: string) => {
    if (!triggerId) return null;
    const t = TRIGGERS.find((tr) => tr.id === triggerId);
    return t?.name || triggerId;
  };

  const weekDays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

  const year = currentMonth.getFullYear();
  const years = useMemo(() => {
    const values = new Set([year, new Date().getFullYear()]);
    for (const entry of entries) values.add(new Date(entry.timestamp).getFullYear());
    return [...values].sort((a, b) => b - a);
  }, [year, entries]);
  const activeDay = journal?.day;
  useEffect(() => {
    if (activeDay) setCurrentMonth(month => isSameMonth(month, activeDay) ? month : startOfMonth(activeDay));
  }, [activeDay]);
  const changeMonth = (next: Date) => {
    journal?.select(null);
    setCurrentMonth(startOfMonth(next));
  };
  const today = getDayStart(Date.now());
  const monthTitle = format(currentMonth, 'LLLL yyyy', { locale: ru });

  return (
    <div className="press-calendar space-y-4">
      {/* Header */}
      <div className="press-month flex items-center gap-1">
        <button
          onClick={() => changeMonth(subMonths(currentMonth, 1))}
          aria-label="Предыдущий месяц"
          className="min-h-11 min-w-11 shrink-0 rounded-lg bg-usnee-surface p-3 text-usnee-text2 transition-colors hover:text-usnee-text active:scale-95"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <span className="sr-only">{monthTitle}</span>
        <select aria-label="Месяц" className="min-h-11 min-w-0 flex-1 rounded-lg bg-usnee-surface px-1 text-base capitalize max-[350px]:text-sm"
          value={currentMonth.getMonth()} onChange={event => changeMonth(new Date(year, Number(event.target.value), 1))}>
          {Array.from({ length: 12 }, (_, i) =>
            <option key={i} value={i}>{format(new Date(year, i, 1), 'LLLL', { locale: ru })}</option>)}
        </select>
        <select aria-label="Год" className="min-h-11 rounded-lg bg-usnee-surface px-1 text-base"
          value={year} onChange={event => changeMonth(new Date(Number(event.target.value), currentMonth.getMonth(), 1))}>
          {years.map(value => <option key={value}>{value}</option>)}
        </select>
        <button
          onClick={() => changeMonth(addMonths(currentMonth, 1))}
          aria-label="Следующий месяц"
          className="min-h-11 min-w-11 shrink-0 rounded-lg bg-usnee-surface p-3 text-usnee-text2 transition-colors hover:text-usnee-text active:scale-95"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {!embedded && loading ? (
        <div className="flex justify-center py-12">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-usnee-accent border-t-transparent" />
        </div>
      ) : loadError ? (
        <div role="alert" className="rounded-lg bg-usnee-surface p-4 text-center">
          Не удалось прочитать записи.
          <button type="button" className="mt-2 min-h-11 w-full rounded-lg bg-usnee-surface2" onClick={loadEntries}>Повторить</button>
        </div>
      ) : (
        <>
          {/* Weekday headers */}
          <div className="press-weekdays grid grid-cols-7 gap-1">
            {weekDays.map((wd) => (
              <div key={wd} className="text-center text-xs font-medium text-usnee-text2">
                {wd}
              </div>
            ))}
          </div>

          {/* Calendar grid */}
          <div className="grid grid-cols-7 gap-1">
            {calendarDays.map((day) => {
              const isCurrentMonth = isSameMonth(day, currentMonth);
              const dayStyle = getDayStyle(day);
              const hasEntries = dayCounts.has(day.getTime());

              return (
                <button
                  key={day.toISOString()}
                  type="button"
                  aria-current={today === day.getTime() ? 'date' : undefined}
                  aria-pressed={journal ? journal.day?.getTime() === day.getTime() : undefined}
                  onClick={() => journal ? journal.select(day) : setSelectedDay(day)}
                  aria-label={`${format(day, 'd MMMM yyyy', { locale: ru })}${hasEntries ? ', есть записи' : ', записей нет'}`}
                  data-adjacent-month={!isCurrentMonth || undefined}
                  data-recorded={hasEntries || undefined}
                  className={`press-date relative flex min-h-10 aria-[pressed=true]:ring-2 aria-[pressed=true]:ring-usnee-focus aria-[current=date]:underline items-center justify-center rounded-lg text-sm font-medium transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus ${
                    isCurrentMonth ? 'text-usnee-text' : 'text-usnee-text2'
                  }`}
                  style={dayStyle}
                >
                  {day.getDate()}
                  {hasEntries && (
                    <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-usnee-text/85" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          {!embedded && <p className="text-center text-sm text-usnee-text2">
            {monthCount ? formatCountRu(monthCount, RECORD_FORMS) + ' за месяц' : 'За месяц нет записей'}
          </p>}
        </>
      )}

      {/* Day detail modal */}
      {selectedDay && !loading && !loadError && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-usnee-void/80 p-4 sm:items-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Записи за день"
            className="w-full max-w-md rounded-card bg-usnee-bg p-4"
          >
            {/* Modal header */}
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-usnee-text">
                  {format(selectedDay, 'dd MMMM', { locale: ru })}
                </h3>
                <p className="text-xs text-usnee-text2">
                  {formatCountRu(selectedDayEntries.length, RECORD_FORMS)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDay(null)}
                aria-label="Закрыть"
                className="grid min-h-11 min-w-11 place-items-center rounded-lg bg-usnee-surface p-2 text-usnee-text2 transition-colors hover:text-usnee-text active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Entries for day */}
            {selectedDayEntries.length > 0 ? (
              <div className="max-h-80 space-y-3 overflow-y-auto">
                {selectedDayEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-lg bg-usnee-surface p-3"
                  >
      <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Clock className="h-4 w-4 text-usnee-text2" />
                        <span className="text-sm font-medium text-usnee-text">
                          {format(new Date(entry.timestamp), 'HH:mm')}
                        </span>
                      </div>
                      <span
                        className="rounded-md px-2 py-0.5 text-xs font-medium text-white"
                        style={{
                          backgroundColor:
                            SUBSTANCES.find((s) => s.id === entry.substanceId)?.color || '#a0a0a0',
                        }}
                      >
                        {getSubstanceName(entry.substanceId, entry.substanceName)}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span className="text-sm text-usnee-text">
                        <span className="font-medium">{entry.dose}</span>{' '}
                        <span className="text-usnee-text2">{entry.doseUnit}</span>
                      </span>
                      <span className="text-xs text-usnee-text2">
                        {getMethodName(entry.methodId, entry.methodName)}
                      </span>
                      {recordedSiteName(entry, siteNames) && (
                        <span className="flex items-center gap-1 rounded-md bg-usnee-surface2 px-2 py-0.5 text-xs text-usnee-text2">
                          <MapPin className="h-3 w-3" />
                          {recordedSiteName(entry, siteNames)}
                        </span>
                      )}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {entry.triggerId && (
                        <span className="flex items-center gap-1 rounded-md bg-usnee-surface2 px-2 py-0.5 text-xs text-usnee-text2">
                          <Zap className="h-3 w-3" />
                          {getTriggerName(entry.triggerId) || entry.customTrigger}
                        </span>
                      )}
                      {entry.pulse && (
                        <span className="flex items-center gap-1 rounded-md bg-usnee-surface2 px-2 py-0.5 text-xs text-usnee-danger">
                          <HeartPulse className="h-3 w-3" />
                          {entry.pulse} bpm
                        </span>
                      )}
                    </div>

                    {entry.notes && (
                      <p className="mt-2 text-xs text-usnee-text2">{entry.notes}</p>
                    )}

                    {entry.missedShot && (
                      <p className="mt-1 text-xs text-usnee-danger">Промах</p>
                    )}
                    {entry.fentanylTestResult && (
                      <p className="mt-1 text-xs text-usnee-warning">
                        Фентанил-тест: {entry.fentanylTestResult === 'positive' ? 'положительно' : entry.fentanylTestResult === 'negative' ? 'отрицательно' : 'неоднозначно'}
                      </p>
                    )}
                    {entry.qualityNote && (
                      <p className="mt-1 text-xs text-usnee-success">Заметка: {entry.qualityNote}</p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg bg-usnee-surface p-6 text-center">
                <Pill className="mx-auto mb-2 h-8 w-8 text-usnee-text2" />
                <p className="text-sm text-usnee-text2">Нет записей за этот день.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default Calendar;
export { Calendar };
