import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsumptionEntry } from '../../types';
import { HistoryDashboard } from './HistoryDashboard';

// Synthetic inventory-like observations: no actual substances or real records.
const NOW = Date.UTC(2026, 8, 2, 12);
const DAY = 24 * 60 * 60 * 1000;
const observation = (id: string, label: string, dose: number, doseUnit: string, timestamp = NOW - DAY): ConsumptionEntry => ({
  id, substanceId: 'custom', substanceName: label, methodId: 'synthetic', timestamp,
  dose, doseUnit, methodDetails: {}, alone: true, createdAt: timestamp, updatedAt: timestamp
});
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)); });
afterEach(() => vi.useRealTimers());

const row = (label: string) => screen.getByText(label, { exact: true }).parentElement!;

describe('recorded quantities (retrospective only)', () => {
  it('uses the displayed 30-day history, excluding out-of-period, future and cancelled records', () => {
    const start = new Date(NOW); start.setDate(start.getDate() - 29); start.setHours(0, 0, 0, 0);
    const entries = [observation('current', 'SYNTH-A', 2, 'мг', start.getTime()),
      observation('older', 'SYNTH-A', 5, 'мг', start.getTime() - 1),
      observation('future', 'SYNTH-A', 6, 'мг', NOW + 1),
      { ...observation('cancelled', 'SYNTH-A', 8, 'мг'), reversedAt: NOW }];
    const before = JSON.stringify(entries);
    render(<HistoryDashboard entries={entries} batches={[]} />);
    expect(row('SYNTH-A')).toHaveTextContent('2 мг');
    expect(row('SYNTH-A')).not.toHaveTextContent(/5 мг|6 мг|8 мг/);
    expect(JSON.stringify(entries)).toBe(before);
  });

  it('keeps entered units separate even when another unit is unrecognised', () => {
    const entries = [observation('a', 'SYNTH-MIX', 2, 'мг'), observation('b', 'SYNTH-MIX', 3, 'мл'),
      observation('c', 'SYNTH-MIX', 4, 'г'), observation('d', 'SYNTH-MIX', 5, 'opaque'), observation('e', 'SYNTH-MIX', 1, 'мг')];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    const summary = row('SYNTH-MIX');
    expect(summary).toHaveTextContent('3 мг');
    expect(summary).toHaveTextContent('3 мл');
    expect(summary).toHaveTextContent('4 г');
    expect(summary).toHaveTextContent('Неучтённые количества: 1 запись');
  });

  it('does not combine different user-entered names under the same custom id', () => {
    const entries = [observation('a', 'SYNTH-A', 2, 'г'), observation('b', 'SYNTH-B', 1, 'г')];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    expect(row('SYNTH-A')).toHaveTextContent('2 г');
    expect(row('SYNTH-B')).toHaveTextContent('1 г');
  });
});