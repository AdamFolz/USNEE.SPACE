import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryDashboard } from './HistoryDashboard';
import type { ConsumptionEntry } from '../../types';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date(2026, 8, 2, 18).getTime();

// Компонент зовёт Date.now() напрямую (стрики, 30д-окно) — фиксируем время,
// иначе тесты дрейфуют по календарю.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
});
afterEach(() => vi.useRealTimers());

function entry(id: string, substanceId: string, ts: number, dose = 1, doseUnit = 'мл', batchId?: string): ConsumptionEntry {
  return {
    id, substanceId, substanceName: substanceId === 'meph' ? 'Мефедрон' : 'Тест',
    methodId: 'inject', methodName: 'Инъекция',
    timestamp: ts, dose, doseUnit,
    methodDetails: {}, alone: true, createdAt: ts, updatedAt: ts,
    batchId,
  };
}

describe('HistoryDashboard', () => {
  it('renders streak numbers', () => {
    const entries = [
      entry('1', 'meph', now),
      entry('2', 'meph', now - DAY),
    ];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    const streakValues = screen.getAllByText('2');
    expect(streakValues.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('подряд')).toBeInTheDocument();
    expect(screen.getByText('без записей')).toBeInTheDocument();
    expect(screen.getByText('всего / 30д')).toBeInTheDocument();
  });

  it('renders heatmap with activity header and total count', () => {
    const entries = [entry('1', 'meph', now)];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    expect(screen.getByText(/Активность/)).toBeInTheDocument();
    expect(screen.getAllByText('1 запись').length).toBeGreaterThanOrEqual(1);
  });

  it('labels the heatmap with the count actually drawn, including the first partial week', () => {
    const first = new Date(now); first.setDate(first.getDate() - 83); first.setHours(0, 0, 0, 0);
    const rows = [entry('first', 'demo', first.getTime()), entry('current', 'demo', now), entry('older', 'demo', first.getTime() - 1)];
    render(<HistoryDashboard entries={rows} batches={[]} />);
    const heatmap = screen.getByLabelText('Тепловая карта активности по дням');
    const values = [...heatmap.querySelectorAll('[title]')].map(e => Number(e.getAttribute('title')?.split(':')[1]));
    expect(values.reduce((a,b) => a+b, 0)).toBe(2);
    expect(heatmap.parentElement).toHaveTextContent('2 записи');
    expect(heatmap.parentElement).not.toHaveTextContent('3 записи');
  });

  it('renders heatmap cells with aria-labels', () => {
    const entries = [entry('1', 'meph', now)];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    const heatmap = screen.getByLabelText('Тепловая карта активности по дням');
    expect(heatmap).toBeInTheDocument();
    const cells = heatmap.querySelectorAll('[aria-label]');
    expect(cells.length).toBeGreaterThan(70); // 84 days + Mon padding (~84-90)
  });

  it('shows the recorded volume without deriving mass', () => {
    const entries = [{ ...entry('s', 'custom', now - DAY, 2, 'мл'), substanceName: 'Synthetic volume' }];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    expect(screen.getByText('Synthetic volume').parentElement).toHaveTextContent('2 мл');
  });

  it('counts unrecognised quantities rather than guessing a unit', () => {
    const entries = [{ ...entry('s', 'custom', now - DAY, 2, 'opaque'), substanceName: 'Synthetic unknown' }];
    render(<HistoryDashboard entries={entries} batches={[]} />);
    expect(screen.getByText('Synthetic unknown').parentElement).toHaveTextContent('Неучтённые количества: 1 запись');
  });
  it('shows empty state gracefully', () => {
    render(<HistoryDashboard entries={[]} batches={[]} />);
    expect(screen.getByText('0 записей')).toBeInTheDocument();
    // No dose summary section when empty
    expect(screen.queryByText('Суммы доз')).not.toBeInTheDocument();
  });
});
