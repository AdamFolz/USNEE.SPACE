import { expect, it } from 'vitest';
import { cleanStreak } from './stats';
import type { ConsumptionEntry } from '../types';

it('counts local calendar days across both DST boundaries and ignores future dates', () => {
  const count = (start: string, end: string) => cleanStreak(
    [{ timestamp: Date.parse(start + 'T12:00:00') } as ConsumptionEntry],
    Date.parse(end + 'T12:00:00')
  );
  expect(count('2026-10-18', '2026-12-17')).toBe(60);
  expect(count('2026-03-28', '2026-03-30')).toBe(2);
  expect(count('2026-12-18', '2026-12-17')).toBe(0);
  expect(count('bad', '2026-12-17')).toBe(0);
});
