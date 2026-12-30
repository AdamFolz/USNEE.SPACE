import type { ConsumptionEntry } from '../types';
import { SUBSTANCES } from '../constants/substances';
import { parseRecordAmount } from './record';

export const editUnits = ['мг', 'г', 'мл', 'шт', 'доза'];
export type EditFacts = { amount: string; unit: string; substance: string; name: string };
export function initialFacts(entry: ConsumptionEntry): EditFacts {
  return { amount: String(entry.dose), unit: entry.doseUnit, substance: entry.substanceId,
    name: entry.substanceId === 'custom' ? entry.substanceName ?? '' : '' };
}

// Only changed fields enter the update. Legacy records can still receive note edits.
export function changedFacts(entry: ConsumptionEntry, draft: EditFacts) {
  const local: Partial<Pick<ConsumptionEntry,'dose'|'doseUnit'|'substanceId'|'substanceName'>> = {};
  const payload: Record<string, unknown> = {};
  if (draft.amount !== String(entry.dose) || draft.unit !== entry.doseUnit) {
    const amount = parseRecordAmount(draft.amount, draft.unit);
    if (!amount.valid || amount.value === undefined || !draft.unit ||
        (draft.unit !== entry.doseUnit && !editUnits.includes(draft.unit))) throw new Error('EDIT_AMOUNT');
    local.dose = amount.value;
    local.doseUnit = draft.unit;
    payload.amount = { value: amount.value, unit: draft.unit, calculatedMassMg: amount.calculatedMassMg };
  }
  if (draft.substance !== entry.substanceId || (draft.substance === 'custom' && draft.name !== (entry.substanceName ?? ''))) {
    const name = draft.substance === 'custom' ? draft.name.trim() : SUBSTANCES.find(s => s.id === draft.substance)?.name;
    if (!name || name.length > 200) throw new Error('EDIT_SUBSTANCE');
    local.substanceId = draft.substance;
    local.substanceName = name;
    payload.substanceId = draft.substance;
    payload.substanceName = name;
  }
  if (entry.batchId && Object.keys(local).length) throw new Error('EDIT_BATCH');
  return { local, payload };
}
