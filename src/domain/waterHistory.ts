import type { WaterEntry } from '../types';

// A factual total of the already recorded millilitre values only. Other units and
// malformed quantities remain recorded, but are not silently labelled millilitres.
export function summarizeRecordedWater(entries: WaterEntry[], from: number, now = Date.now()) {
  let totalMl = 0;
  let knownCount = 0;
  let unresolvedCount = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.timestamp) || entry.timestamp < from || entry.timestamp > now) continue;
    if (entry.unit !== 'мл' || !Number.isFinite(entry.amount) || entry.amount < 0 || !Number.isFinite(totalMl + entry.amount)) {
      unresolvedCount++;
    } else {
      totalMl += entry.amount;
      knownCount++;
    }
  }
  return { totalMl, knownCount, unresolvedCount };
}