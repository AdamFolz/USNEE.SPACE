import { useEffect, useMemo, useRef, useState } from 'react';
import { buildObservationHistory, type ObservationInput, type ObservationLayer, type ObservationSource, type FoodCounts } from '../../domain/observationHistory';
import type { StatsPeriod } from '../../domain/stats';
import { summarizeRecordedWater } from '../../domain/waterHistory';
import { Button, Surface } from '../ui';

const layers: Record<ObservationLayer, string> = { journal: 'Журнал', sleep: 'Сон', mood: 'Самочувствие', notes: 'Заметки', water: 'Вода', food: 'Еда' };
const totals: Record<ObservationLayer, string> = { journal: 'Всего записей', sleep: 'Сон в среднем за дни с данными', mood: 'Отметок самочувствия', notes: 'Заметок в записях', water: 'Вода · учтено в мл', food: 'Отметок о еде' };
const moods = { euphoric: 'Эйфория', good: 'Хорошо', neutral: 'Нейтрально', irritable: 'Раздражение', depressed: 'Депрессия', anxious: 'Тревога' };
const DAY_PAGE = 30;
const SOURCE_PAGE = 50;
type View = 'list' | 'chart';
interface Props { input: ObservationInput; period: StatsPeriod; now: number; unavailable?: readonly ObservationLayer[]; onRetry?: () => void; }

function dateLabel(day: string) { return day.slice(-2) + '.' + day.slice(-5, -3) + '.' + day.slice(0, -6); }
function valueLabel(value: number | null, layer: ObservationLayer) {
  if (value === null) return '—';
  if (layer === 'water') return String(value) + ' мл';
  if (layer !== 'sleep') return String(value);
  if (value > 0 && value < 1) return '<1 мин';
  const minutes = Math.round(value);
  return Math.floor(minutes / 60) + ' ч ' + String(minutes % 60).padStart(2, '0') + ' мин';
}
function foodLabel(counts: FoodCounts) {
  return 'Ел: ' + counts.ate + ' · Не ел: ' + counts.notAte + (counts.unresolved ? ' · Не указано: ' + counts.unresolved : '');
}
function sourceLabel(row: ObservationSource, layer: ObservationLayer) {
  if (row.kind === 'sleep') return row.durationMinutes === null ? 'Длительность не указана' : valueLabel(row.durationMinutes, 'sleep');
  if (row.kind === 'mood') return moods[row.mood] || 'Отметка самочувствия';
  if (row.kind === 'water') {
    const known = summarizeRecordedWater([row], -Infinity, Infinity).knownCount;
    if (!known) return 'Без значения в мл' + (Number.isFinite(row.amount) ? ' · записано ' + row.amount + ' ' + row.unit : '');
    return valueLabel(row.amount, 'water');
  }
  if (row.kind === 'food') return (row.ate === null ? 'Не указано' : row.ate ? 'Отметка «Ел»' : 'Отметка «Не ел»') + (row.description ? ' · ' + row.description : '');
  return layer === 'notes' ? row.note || 'Запись без заметки' : row.note ? 'Запись дневника · есть заметка' : 'Запись дневника';
}

export function ObservationHistory(props: Props) {
  const [layer, setLayer] = useState<ObservationLayer>('journal');
  const [view, setView] = useState<View>('list');
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-1" role="group" aria-label="Слой истории">
      {(Object.keys(layers) as ObservationLayer[]).map(id => (
        <Button key={id} size="sm" variant={layer === id ? 'primary' : 'glass'} aria-pressed={layer === id} onClick={() => setLayer(id)}>{layers[id]}</Button>
      ))}
    </div>
    <p className="text-caption text-usnee-text3">Сон, самочувствие, вода и еда — локальные отметки на этом устройстве. Только сохранённые факты, без выводов о причинах.</p>
    {!!props.unavailable?.length && <Surface className="space-y-2 p-3" role="status">
      <p className="text-body-sm">Не удалось прочитать: {props.unavailable.map(id => layers[id]).join(', ')}.</p>
      {props.period === 'all' && <p className="text-caption text-usnee-text2">Границы «Всё время» рассчитаны только по доступным источникам.</p>}
      {props.onRetry && <Button variant="secondary" size="sm" onClick={props.onRetry}>Повторить чтение источников</Button>}
    </Surface>}
    {props.unavailable?.includes(layer) ? <Surface className="p-4 text-body-sm">Источник «{layers[layer]}» недоступен. Итоги и график не рассчитаны.</Surface> :
      <PeriodHistory key={props.period + ':' + layer} {...props} layer={layer} view={view} setView={setView} />}
  </div>;
}

function PeriodHistory({ input, period, now, layer, view, setView }: Props & { layer: ObservationLayer; view: View; setView: (view: View) => void }) {
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const [openDay, setOpenDay] = useState<string | null | undefined>(undefined);
  const [sourcePage, setSourcePage] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const base = useMemo(() => buildObservationHistory(input, period, layer, now), [input, period, layer, now]);
  const result = useMemo(() => excluded.size ? buildObservationHistory(input, period, layer, now, excluded) : base,
    [input, period, layer, now, excluded, base]);
  useEffect(() => { if (openDay !== undefined) heading.current?.focus(); }, [openDay]);

  function openSources(day: string | null, button: HTMLButtonElement) {
    trigger.current = button; setOpenDay(day); setSourcePage(0);
  }
  function toggle(id: string) {
    setExcluded(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  if (result.status !== 'ok' || base.status !== 'ok') {
    return <Surface className="p-4 text-body-sm" role="status">Диапазон слишком велик для дневного графика. Выбери последние 7 или 30 дней.</Surface>;
  }
  const end = result.days.length - page * DAY_PAGE;
  const visible = result.days.slice(Math.max(0, end - DAY_PAGE), end).reverse();
  const max = [...result.days, ...base.days].reduce((n, d) => Math.max(n, d.value ?? 0), 1);
  const sources = [...base.days].reverse().filter(d => openDay === null || d.day === openDay).flatMap(d => d.sources);
  const sourceRows = sources.slice(sourcePage * SOURCE_PAGE, (sourcePage + 1) * SOURCE_PAGE);
  const coverage = (days: number) => days + ' из ' + result.dayCount + (layer === 'water' ? ' дней со значением в мл' : ' дней с данными');

  return <>
    {result.firstDay && <p className="text-caption text-usnee-text3">{dateLabel(result.firstDay)} — {dateLabel(result.lastDay)} · календарные дни</p>}
    <Surface className="space-y-2 p-4">
      <div aria-live="polite">
        <p className="text-caption uppercase text-usnee-text3">{totals[layer]}</p>
        <div className="flex items-baseline justify-between gap-2">
          <strong className="text-title-xl tabular-nums">{valueLabel(result.total, layer)}</strong>
          <span className="text-caption text-usnee-text2">{coverage(result.coverageDays)}</span>
        </div>
        <p className="text-caption text-usnee-text3">Источников: {result.sourceCount}</p>
        {result.water && <p className="text-caption text-usnee-text2">Дней с любыми отметками: {result.recordedDays}. Без значения в мл: {result.water.unresolvedCount}.</p>}
        {result.food && <p className="text-caption text-usnee-text2">{foodLabel(result.food)}</p>}
        {result.coverageDays === 0 && <p className="text-caption text-usnee-text2">{result.sourceCount ? 'Есть отметки без известного значения показателя.' : 'Нет данных для этого показателя за выбранный период.'}</p>}
        {excluded.size > 0 && <p className="text-body-sm">Пробный расчёт · исключено {excluded.size}. Исходно: {valueLabel(base.total, layer)} · {coverage(base.coverageDays)}.{base.water ? ' Без значения в мл: ' + base.water.unresolvedCount + '.' : ''}{base.food ? ' ' + foodLabel(base.food) + '.' : ''}</p>}
      </div>
      {excluded.size > 0 && <Button variant="glass" className="w-full" onClick={() => setExcluded(new Set())}>Вернуть все отметки</Button>}
      <Button variant="secondary" className="w-full" aria-expanded={openDay !== undefined} onClick={e => openSources(null, e.currentTarget)}>Из чего сложилось</Button>
    </Surface>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-caption uppercase text-usnee-text3">По дням</h3>
      <div className="flex gap-1" role="group" aria-label="Вид истории">
        <Button size="sm" variant={view === 'list' ? 'primary' : 'glass'} aria-pressed={view === 'list'} onClick={() => setView('list')}>Список</Button>
        <Button size="sm" variant={view === 'chart' ? 'primary' : 'glass'} aria-pressed={view === 'chart'} onClick={() => setView('chart')}>График</Button>
      </div>
    </div>
    {layer === 'notes' && <p className="text-caption text-usnee-text3">0 — есть запись без заметки; прочерк — нет записей.</p>}
    {layer === 'water' && <p className="text-caption text-usnee-text3">Учитываются только записанные значения в мл; остальные единицы не пересчитываются.</p>}
    {layer === 'food' && <p className="text-caption text-usnee-text3">Число отметок, а не количество еды или приёмов пищи.</p>}
    <Surface className="divide-y divide-usnee-borderSubtle px-3" role="group" aria-label="Дни выбранного периода">
      {visible.map(day => {
        const value = day.food && day.sources.length ? foodLabel(day.food) :
          day.value === null ? day.sources.length ? layer === 'water' ? 'Без значения в мл' : 'Не указано' : 'Нет отметки' :
            valueLabel(day.value, layer) + (day.water?.unresolvedCount ? ' · без мл: ' + day.water.unresolvedCount : '');
        return <button key={day.day} type="button" className="flex min-h-12 w-full items-center gap-2 py-2 text-left text-body-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus" aria-label={dateLabel(day.day) + ': ' + value} aria-pressed={openDay === day.day} onClick={e => openSources(day.day, e.currentTarget)}>
          <span className="text-caption">{dateLabel(day.day)}</span>
          {view === 'chart' && <span className="h-1.5 min-w-0 flex-1" aria-hidden="true">{day.value !== null && <span data-chart-bar className="block h-full rounded-sm bg-usnee-accent" style={{ width: day.value / max * 100 + '%' }} />}</span>}
          <strong className="ml-auto text-right tabular-nums">{day.value === null ? '— ' + value : value}</strong>
        </button>;
      })}
      {!visible.length && <p className="py-3 text-body-sm text-usnee-text2">Нет отметок за этот период.</p>}
    </Surface>
    {result.dayCount > DAY_PAGE && <div className="flex flex-wrap items-center justify-between gap-1">
      <Button variant="glass" size="sm" disabled={end <= DAY_PAGE} onClick={() => setPage(v => v + 1)}>Раньше</Button>
      <span className="text-caption">{visible.length ? dateLabel(visible[visible.length - 1].day) + ' — ' + dateLabel(visible[0].day) : ''}</span>
      <Button variant="glass" size="sm" disabled={!page} onClick={() => setPage(v => v - 1)}>Позже</Button>
    </div>}
    {openDay !== undefined && <Surface className="space-y-3 p-3" role="region" aria-label="Источники расчёта">
      <div className="flex items-center justify-between gap-2">
        <h3 ref={heading} tabIndex={-1} className="text-title-md">{openDay === null ? 'Источники периода' : 'Источники · ' + dateLabel(openDay)}</h3>
        <Button variant="ghost" size="sm" onClick={() => { setOpenDay(undefined); trigger.current?.focus(); }}>Закрыть</Button>
      </div>
      <p className="text-caption text-usnee-text2">Временно исключай отметки только из расчёта. Записи в дневнике остаются как есть.</p>
      {layer === 'sleep' && <p className="text-caption text-usnee-text3">Учитывается указанная длительность завершённого сна. Дни с неизвестной длительностью не входят в среднее.</p>}
      {sourceRows.map(row => <div key={row.id} className="flex items-center gap-2 border-t border-usnee-borderSubtle py-2">
        <div className="min-w-0 flex-1 break-words text-body-sm"><p>{sourceLabel(row, layer)}</p><p className="text-caption text-usnee-text3">{new Date(row.timestamp).toLocaleString('ru-RU')}</p>
          {excluded.has(row.id) && <p className="text-caption text-usnee-text2">Временно исключено</p>}
        </div>
        <Button variant="glass" size="sm" aria-pressed={excluded.has(row.id)} aria-label={(excluded.has(row.id) ? 'Вернуть' : 'Исключить') + ' · ' + sourceLabel(row, layer) + ' · ' + new Date(row.timestamp).toLocaleString('ru-RU')} onClick={() => toggle(row.id)}>{excluded.has(row.id) ? 'Вернуть' : 'Исключить'}</Button>
      </div>)}
      {!sources.length && <p className="text-body-sm text-usnee-text2">Нет первичных отметок для этой даты.</p>}
      {sources.length > SOURCE_PAGE && <div className="flex flex-wrap items-center justify-between gap-2"><Button variant="glass" size="sm" disabled={!sourcePage} onClick={() => setSourcePage(v => v - 1)}>Назад</Button><span className="text-caption">{sourcePage * SOURCE_PAGE + 1}–{Math.min(sources.length, (sourcePage + 1) * SOURCE_PAGE)} из {sources.length}</span><Button variant="glass" size="sm" disabled={(sourcePage + 1) * SOURCE_PAGE >= sources.length} onClick={() => setSourcePage(v => v + 1)}>Дальше</Button></div>}
      {openDay !== null && <Button variant="glass" className="w-full" onClick={() => { setOpenDay(null); setSourcePage(0); }}>Все источники периода</Button>}
    </Surface>}
  </>;
}
