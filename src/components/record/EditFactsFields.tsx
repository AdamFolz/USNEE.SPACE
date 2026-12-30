import type { ConsumptionEntry } from '../../types';
import { SUBSTANCES } from '../../constants/substances';
import { editUnits, type EditFacts } from '../../domain/entryEdit';

const field = 'mt-1 block min-h-12 w-full min-w-0 rounded-lg bg-usnee-bg px-3 text-base font-normal';
export function EditFactsFields({entry, draft, change, lostLink}: {
  entry: ConsumptionEntry; draft: EditFacts; change: (value: EditFacts) => void; lostLink?: boolean
}) {
  if (lostLink) return <p className="text-sm text-usnee-text2">Исходная связь с партией недоступна. Можно изменить время и заметку.</p>;
  if (entry.batchId) return <p className="text-sm text-usnee-text2">Запись связана с партией. Здесь можно изменить время и заметку.</p>;
  const known = SUBSTANCES.some(s => s.id === entry.substanceId) || entry.substanceId === 'custom';
  return <>
    <label className="block min-w-0 font-bold">Вещество
      <select className={field} value={draft.substance} onChange={e=>change({...draft,substance:e.target.value})}>
        {!known && <option value={entry.substanceId}>{entry.substanceName || entry.substanceId}</option>}
        {SUBSTANCES.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
        <option value="custom">Свой вариант</option>
      </select>
    </label>
    {draft.substance === 'custom' && <label className="block font-bold">Название
      <input className={field} value={draft.name} maxLength={200} onChange={e=>change({...draft,name:e.target.value})}/>
    </label>}
    <div className="grid grid-cols-2 gap-3">
      <label className="min-w-0 font-bold">Количество
        <input className={field} inputMode="decimal" value={draft.amount} onChange={e=>change({...draft,amount:e.target.value})}/>
      </label>
      <label className="min-w-0 font-bold">Единица
        <select className={field} value={draft.unit} onChange={e=>change({...draft,unit:e.target.value})}>
          {[...new Set([entry.doseUnit,...editUnits])].map(unit=><option key={unit}>{unit}</option>)}
        </select>
      </label>
    </div>
    {entry.doseUnit !== draft.unit && <p className="text-sm text-usnee-text2">Единица изменена. Проверь число, автоматического пересчёта нет.</p>}
  </>;
}
