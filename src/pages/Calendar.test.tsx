import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEntriesBetween, getInjectionSites } from '../utils/db';
import type { ConsumptionEntry } from '../types';
import { Calendar } from './Calendar';

vi.mock('../utils/db', () => ({ getEntriesBetween: vi.fn(), getInjectionSites: vi.fn() }));

const mockedBetween = vi.mocked(getEntriesBetween);
const mockedSites = vi.mocked(getInjectionSites);

const base = {
  substanceId: 'meph',
  substanceName: 'Мефедрон',
  methodId: 'inject',
  methodName: 'Инъекция',
  dose: 1,
  doseUnit: 'мл',
  methodDetails: {},
  alone: true,
  createdAt: 1,
  updatedAt: 1,
};

function flush() {
  return act(async () => {});
}

// Сетка месяца строится от «сегодня» — фиксируем часы, иначе дрейф по календарю.
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-02T18:00:00'));
});
afterEach(() => vi.useRealTimers());

describe('Calendar', () => {
  it('marks a restored entry without reopening the calendar', async () => {
    mockedBetween.mockResolvedValue([]);
    render(<Calendar />);
    await flush();
    mockedBetween.mockResolvedValue([{ ...base, id: 'restored', timestamp: new Date(2026, 8, 15, 12).getTime() }]);
    fireEvent(window, new Event('usnee:restored'));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^15\b/ }));
    expect(screen.getByText('Мефедрон')).toBeInTheDocument();
  });

  it('renders month grid with caption and weekday headers', async () => {
    mockedBetween.mockResolvedValue([]);
    render(<Calendar />);
    await flush();
    expect(screen.getByText('сентябрь 2026')).toBeInTheDocument();
    ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].forEach((wd) =>
      expect(screen.getByText(wd)).toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: /^15\b/ })).toBeInTheDocument();
    expect(mockedBetween).toHaveBeenCalledWith(
      new Date(2026, 7, 31).getTime(),
      new Date(2026, 9, 4, 23, 59, 59, 999).getTime()
    );
  });

  it('marks a day that has an entry and opens day details', async () => {
    const ts = new Date(2026, 8, 15, 12).getTime();
    mockedBetween.mockResolvedValue([{ ...base, id: 'e1', siteId: 's1', timestamp: ts } as ConsumptionEntry]);
    mockedSites.mockResolvedValue([{ id: 's1', zoneId: 'upper-arms', label: 'левое плечо', createdAt: 1, updatedAt: 1 }]);
    const { container } = render(<Calendar />);
    await flush();

    const day15 = screen.getByRole('button', { name: /^15\b/ });
    expect(day15.querySelector('span.bg-usnee-text\\/85')).not.toBeNull();
    expect(day15.style.backgroundColor).not.toBe('rgb(30, 30, 30)');

    const day31 = screen.getByRole('button', { name: /^31\b/ });
    expect(day31.querySelector('span')).toBeNull();
    expect(day31.style.backgroundColor).toBe('rgb(30, 30, 30)');

    fireEvent.click(day15);
    expect(screen.getByText('15 сентября')).toBeInTheDocument();
    expect(screen.getByText('1 запись')).toBeInTheDocument();
    expect(screen.getByText('Мефедрон')).toBeInTheDocument();
    // Место инъекции видно в дне так же, как в Журнале.
    expect(screen.getByText('левое плечо')).toBeInTheDocument();
    expect(container).toBeDefined();
  });

  it('displays stored legacy labels and unresolved historical places without inventing zones', async () => {
    const timestamp = new Date(2026, 8, 15, 12).getTime();
    mockedSites.mockResolvedValue([]);
    mockedBetween.mockResolvedValue([
      { ...base, id: 'legacy', siteId: 'gone', injectionSite: 'SYNTH-LABEL', timestamp } as ConsumptionEntry,
      { ...base, id: 'unresolved', siteId: 'gone2', timestamp } as ConsumptionEntry
    ]);
    render(<Calendar />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^15\b/ }));
    expect(screen.getByText('SYNTH-LABEL')).toBeInTheDocument();
    expect(screen.getByText('Место вне справочника')).toBeInTheDocument();
  });
  it('includes adjacent midnight without adding it to this month', async () => {
    const timestamp = new Date(2026, 7, 31).getTime();
    mockedBetween.mockImplementation(async (start, end) => timestamp >= start && timestamp <= end
      ? [{ ...base, id: 'edge', timestamp }] : []);
    render(<Calendar />);
    await flush();
    expect(screen.getByText('За месяц нет записей')).toBeVisible();
    expect(screen.getByRole('button', { name: /31 августа 2026, есть записи/ })).toBeVisible();
    fireEvent.click(screen.getByLabelText('Предыдущий месяц'));
    await flush();
    expect(screen.getByText('1 запись за месяц')).toBeVisible();
    expect(screen.getByRole('button', { name: /31 августа 2026, есть записи/ })).toBeVisible();
  });

  it('offers retry instead of empty days on read failure', async () => {
    mockedBetween.mockRejectedValueOnce(new Error('read')).mockResolvedValue([]);
    render(<Calendar />);
    await flush();
    expect(screen.queryByLabelText(/записей нет/)).toBeNull();
    fireEvent.click(screen.getByText('Повторить'));
    await flush();
    expect(screen.getByText('За месяц нет записей')).toBeVisible();
  });

  it('empty month does not crash and shows neutral summary', async () => {
    mockedBetween.mockResolvedValue([]);
    render(<Calendar />);
    await flush();
    expect(screen.getByText(/За месяц нет записей/)).toBeInTheDocument();
    const day15 = screen.getByRole('button', { name: /^15\b/ });
    expect(day15.querySelector('span')).toBeNull();
    expect(day15.style.backgroundColor).toBe('rgb(30, 30, 30)');
  });
});
