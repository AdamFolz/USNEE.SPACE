import { fireEvent, render, screen, within } from '@testing-library/react';
import { vi, it, expect } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { Progress } from './Progress';
import { getEntries } from '../utils/db';
import type { ConsumptionEntry } from '../types';

vi.mock('../utils/db', () => ({
  getEntries: vi.fn(), getSleep: vi.fn(async () => []), getMoods: vi.fn(async () => []),
  getWater: vi.fn(async () => []), getBatches: vi.fn(async () => []), getFood: vi.fn(async () => [])
}));
vi.mock('../integrations/analytics', () => ({ trackEvent: vi.fn() }));

it('uses one calendar period for the visible entry count, active days and rhythm', async () => {
  const now = new Date(2026, 11, 29, 12).getTime();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
    const row = (id: string, timestamp: number, rev?: number): ConsumptionEntry => ({
      id, timestamp, createdAt: timestamp, updatedAt: timestamp, substanceId: 'custom',
      substanceName: 'Тест', methodId: 'fixture', methodDetails: {}, dose: 1, doseUnit: 'fixture',
      alone: false, ...(rev === undefined ? {} : { reversedAt: rev })
    });
    vi.mocked(getEntries).mockResolvedValue([
      row('a', at(29, 9)), row('b', at(29, 10)), row('c', at(29, 11)), row('d', at(23, 0)),
      row('outside', at(22, 23)), row('older', at(1, 0)), row('future', now + 60_000),
      row('a', at(29, 9)), row('cancelled', at(26, 10)), row('cancelled', at(26, 10), now)
    ]);
    render(<MemoryRouter><Progress /></MemoryRouter>);
    const rhythm = await screen.findByRole('region', { name: 'Ритм записей' });
    const picker = screen.getByRole('group', { name: 'Период статистики' });
    expect(screen.queryByRole('group', { name: 'Окно инсайтов' })).not.toBeInTheDocument();
    for (const button of within(picker).getAllByRole('button')) expect(button).toHaveClass('min-h-11');
    expect(within(rhythm).getByText('4 записи')).toBeInTheDocument();
    expect(within(rhythm).getByText('2 дня с записями')).toBeInTheDocument();
    const counts = () => [...rhythm.querySelectorAll('[data-count]')].map(n => Number(n.getAttribute('data-count')));
    expect(counts()).toEqual([1, 0, 0, 0, 0, 0, 3]);
    fireEvent.click(within(picker).getByRole('button', { name: '30 дней' }));
    expect(within(rhythm).getByText('6 записей')).toBeInTheDocument();
    expect(within(rhythm).getByText('4 дня с записями')).toBeInTheDocument();
    expect(counts()).toHaveLength(30);
    expect(counts().reduce((a,b) => a + b, 0)).toBe(6);
    fireEvent.click(within(picker).getByRole('button', { name: 'Всё время' }));
    expect(within(rhythm).getByText('6 записей')).toBeInTheDocument();
    const secondary = screen.getByText('Дополнительные показатели').closest('details')!;
    expect(secondary.open).toBe(false);
    expect(rhythm.compareDocumentPosition(secondary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rhythm.compareDocumentPosition(screen.getByRole('heading', { name: 'По веществам' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally { clock.mockRestore(); }
});
