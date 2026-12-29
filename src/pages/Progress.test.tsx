import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBatches, getEntries, getMoods, getSleep, getWater, getFood } from '../utils/db';
import { Progress } from './Progress';

vi.mock('../utils/db', () => ({
  getEntries: vi.fn(),
  getMoods: vi.fn(),
  getSleep: vi.fn(),
  getWater: vi.fn(),
  getFood: vi.fn(),
  getBatches: vi.fn()
}));
vi.mock('../integrations/analytics', () => ({ trackEvent: vi.fn() }));

const mockedEntries = vi.mocked(getEntries);
const mockedMoods = vi.mocked(getMoods);
const mockedSleep = vi.mocked(getSleep);
const mockedWater = vi.mocked(getWater);
const mockedFood = vi.mocked(getFood);
const mockedBatches = vi.mocked(getBatches);

beforeEach(() => {
  vi.clearAllMocks();
  mockedMoods.mockResolvedValue([]);
  mockedSleep.mockResolvedValue([]);
  mockedWater.mockResolvedValue([]);
  mockedFood.mockResolvedValue([]);
  mockedBatches.mockResolvedValue([]);
});

const baseEntry = { methodId: 'inject', dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1 };

function renderProgress() {
  return render(<MemoryRouter><Progress /></MemoryRouter>);
}

describe('Progress summary', () => {
  it('updates the visible summary when entries are restored', async () => {
    mockedEntries.mockResolvedValue([]);
    renderProgress();
    await screen.findByText('Недостаточно данных. Добавь первую запись.');
    mockedEntries.mockResolvedValue([{ ...baseEntry, id: 'restored', substanceId: 'meph', timestamp: Date.now() }]);
    fireEvent(window, new Event('usnee:restored'));
    expect(await screen.findByText('Мефедрон')).toBeInTheDocument();
  });

  it('renders simple totals by days and substances', async () => {
    mockedEntries.mockResolvedValue([
      { ...baseEntry, id: '1', substanceId: 'meph', timestamp: Date.now() },
      { ...baseEntry, id: '2', substanceId: 'meph', timestamp: Date.now(), dose: 20, doseUnit: 'мг' }
    ]);
    renderProgress();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(within(summary).getByText('2 записи')).toBeInTheDocument();
    expect(within(summary).getByText('1 день с записями')).toBeInTheDocument();
    expect(within(summary).getByRole('region', {name:'По веществам'})).toHaveTextContent('Мефедрон2');
    expect(within(summary).getByText('Мефедрон')).toBeInTheDocument();
  });

  it('distinguishes a read failure from an empty diary and keeps available neutral observations', async () => {
    mockedEntries.mockRejectedValueOnce(new Error('fixture-read-failure'));
    mockedWater.mockResolvedValue([{ id: 'fixture-water', timestamp: Date.now(), amount: 2, unit: 'мл' }]);
    renderProgress();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось прочитать');
    expect(screen.getByText('Вода: 2 мл')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Ритм записей' })).not.toBeInTheDocument();
    expect(screen.queryByText('Недостаточно данных. Добавь первую запись.')).not.toBeInTheDocument();
    mockedEntries.mockResolvedValueOnce([]);
    await userEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText('Недостаточно данных. Добавь первую запись.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renders neutral empty state', async () => {
    mockedEntries.mockResolvedValue([]);
    renderProgress();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(within(summary).getByText('Недостаточно данных. Добавь первую запись.')).toBeInTheDocument();
  });

  it('switches between recent and all-time periods', async () => {
    mockedEntries.mockResolvedValue([
      { ...baseEntry, id: 'recent', substanceId: 'meph', timestamp: Date.now() },
      { ...baseEntry, id: 'old', substanceId: 'mdma', timestamp: Date.now() - 60 * 24 * 60 * 60 * 1000 }
    ]);
    renderProgress();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(within(summary).getByText('Мефедрон')).toBeInTheDocument();
    expect(within(summary).queryByText('MDMA')).not.toBeInTheDocument();
    await userEvent.click(within(summary).getByRole('button', { name: 'Всё время' }));
    expect(within(summary).getByText('MDMA')).toBeInTheDocument();
  });

  it('shows a period-specific empty state', async () => {
    mockedEntries.mockResolvedValue([
      { ...baseEntry, id: 'old', substanceId: 'mdma', timestamp: Date.now() - 60 * 24 * 60 * 60 * 1000 }
    ]);
    renderProgress();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(within(summary).getByText('За выбранный период записей нет.')).toBeInTheDocument();
  });

  it('does not present weekly water marks with unmatched units or future dates as millilitres', async () => {
    const now = Date.now();
    mockedWater.mockResolvedValue([
      { id: 'synthetic-ml', timestamp: now, amount: 2, unit: 'мл' },
      { id: 'synthetic-other', timestamp: now, amount: 3, unit: 'opaque' },
      { id: 'synthetic-future', timestamp: now + 60_000, amount: 5, unit: 'мл' }
    ]);
    mockedEntries.mockResolvedValue([]);
    renderProgress();
    const note = await screen.findByText(/Неучтённые количества воды: 1 запись/);
    expect(note.parentElement).toHaveTextContent('2');
  });
  it('excludes future clock-skew observations from the selected 30-day history', async () => {
    mockedEntries.mockResolvedValue([{ ...baseEntry, id: 'synthetic-future', substanceId: 'custom',
      substanceName: 'SYNTH-FUTURE', methodId: 'synthetic', timestamp: Date.now() + 60_000 }]);
    renderProgress();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    await userEvent.click(within(summary).getByRole('button', { name: '30 дней' }));
    expect(await within(summary).findByText('За выбранный период записей нет.')).toBeInTheDocument();
    expect(within(summary).queryByText('SYNTH-FUTURE')).not.toBeInTheDocument();
  });
  it('renders the insights section with an honest note when data is poor', async () => {
    mockedEntries.mockResolvedValue([]);
    renderProgress();
    const insights = await screen.findByRole('region', { name: 'Инсайты' });
    expect(within(insights).getByText(/за 7 дней недостаточно сопоставимых отметок/)).toBeInTheDocument();
  });

  it('surfaces a mood correlation from stored entries and moods', async () => {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    mockedEntries.mockResolvedValue([
      { ...baseEntry, id: 'e1', substanceId: 'meph', timestamp: now - DAY, triggerId: 'stress' },
      { ...baseEntry, id: 'e2', substanceId: 'meph', timestamp: now - 2 * DAY, triggerId: 'stress' },
      { ...baseEntry, id: 'e3', substanceId: 'meph', timestamp: now - 3 * DAY, triggerId: 'boredom' },
      { ...baseEntry, id: 'e4', substanceId: 'meph', timestamp: now - 4 * DAY }
    ]);
    mockedMoods.mockResolvedValue([
      { id: 'm1', timestamp: now - DAY, mood: 'depressed', intensity: 3 },
      { id: 'm2', timestamp: now - 2 * DAY, mood: 'anxious', intensity: 3 },
      { id: 'm3', timestamp: now - 5 * DAY, mood: 'good', intensity: 3 },
      { id: 'm4', timestamp: now - 6 * DAY, mood: 'neutral', intensity: 3 }
    ]);
    renderProgress();
    const insights = await screen.findByRole('region', { name: 'Инсайты' });
    expect(within(insights).getByText('В дни с записью самочувствие по отметкам ниже, чем в дни без.')).toBeInTheDocument();
    expect(within(insights).getByText(/Что совпало в твоих отметках/)).toBeInTheDocument();
  });

  it('never shows a rating or moral verdict in insights', async () => {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    mockedEntries.mockResolvedValue(
      Array.from({ length: 40 }, (_, i) => ({
        ...baseEntry,
        id: `e${i}`,
        substanceId: 'meph',
        timestamp: now - i * 0.4 * DAY,
        triggerId: i % 3 === 0 ? 'stress' : 'boredom'
      }))
    );
    mockedMoods.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, timestamp: now - i * 0.8 * DAY, mood: 'depressed' as const, intensity: 2 }))
    );
    mockedSleep.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({
        id: `s${i}`,
        startTime: now - i * DAY - 8 * 60 * 60 * 1000,
        endTime: now - i * DAY,
        duration: (i % 2 === 0 ? 4 : 9) * 60 * 60 * 1000
      }))
    );
    renderProgress();
    const insights = await screen.findByRole('region', { name: 'Инсайты' });
    const text = insights.textContent ?? '';
    for (const banned of ['плохо', 'молодец', 'сорвал', 'трезв', 'тебе стоит', 'поможет', 'безопасн', 'NaN', 'Infinity']) {
      expect(text.toLowerCase()).not.toContain(banned.toLowerCase());
    }
  });


  it('uses the same calendar days for the summary, preserves original substances and clears trial on restore', async () => {
    const current = Date.now();
    const previousWindow = new Date(current);
    previousWindow.setDate(previousWindow.getDate() - 7);
    previousWindow.setHours(23, 59, 0, 0);
    mockedEntries.mockResolvedValue([
      { ...baseEntry, id: 'shown', substanceId: 'meph', timestamp: current },
      { ...baseEntry, id: 'before', substanceId: 'custom', substanceName: 'PAST-WINDOW', timestamp: previousWindow.getTime() }
    ]);
    renderProgress();
    const user = userEvent.setup();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(within(summary).getByText('Мефедрон')).toBeInTheDocument();
    expect(within(summary).queryByText('PAST-WINDOW')).not.toBeInTheDocument();
    await user.click(within(summary).getByRole('button', { name: 'Дни и исходные записи' }));
    await user.click(within(summary).getByRole('button', { name: 'Из чего сложилось' }));
    await user.click(within(summary).getByRole('button', { name: /^Исключить ·/ }));
    expect(within(summary).getByText(/Пробный расчёт/)).toBeInTheDocument();
    expect(within(summary).getByText('Мефедрон')).toBeInTheDocument();
    fireEvent(window, new Event('usnee:restored'));
    await screen.findByText('Мефедрон');
    expect(screen.queryByText(/Пробный расчёт/)).not.toBeInTheDocument();
  });

  it('keeps local observation layers reachable when the journal has no entries', async () => {
    mockedEntries.mockResolvedValue([]);
    mockedMoods.mockResolvedValue([{ id: 'fixture-mood', timestamp: Date.now(), mood: 'neutral', intensity: 1 }]);
    renderProgress();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    await userEvent.click(within(summary).getByRole('button', { name: 'Дни и исходные записи' }));
    await userEvent.click(within(summary).getByRole('button', { name: 'Самочувствие' }));
    expect(within(summary).getByText('1 из 7 дней с данными')).toBeInTheDocument();
    expect(within(summary).getByText(/локальные отметки на этом устройстве/)).toBeInTheDocument();
  });

  it('keeps successfully read layers reachable when water fails and retries the failed source without false zero', async () => {
    mockedEntries.mockResolvedValue([]);
    mockedWater.mockRejectedValueOnce(new Error('fixture-water-read-failure'));
    mockedFood.mockResolvedValue([{ id: 'fixture-food', timestamp: Date.now(), ate: false }]);
    renderProgress();
    const user = userEvent.setup();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(screen.getByRole('alert')).toHaveTextContent('Недоступно: Вода');
    await user.click(within(summary).getByRole('button', { name: 'Дни и исходные записи' }));
    await user.click(within(summary).getByRole('button', { name: 'Вода' }));
    expect(within(summary).getByText(/Источник «Вода» недоступен/)).toBeInTheDocument();
    expect(within(summary).queryByRole('group', { name: 'Дни выбранного периода' })).not.toBeInTheDocument();
    await user.click(within(summary).getByRole('button', { name: 'Еда' }));
    expect(within(summary).getByText('Ел: 0 · Не ел: 1', { selector: 'p' })).toBeInTheDocument();
    mockedWater.mockResolvedValueOnce([{ id: 'known-zero', timestamp: Date.now(), amount: 0, unit: 'мл' }]);
    await user.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    const reread = await screen.findByRole('region', { name: 'Сводка' });
    await user.click(within(reread).getByRole('button', { name: 'Вода' }));
    expect(within(reread).getByText('1 из 7 дней со значением в мл')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('handles food-only read failure without hiding existing Progress cards and offers source retry', async () => {
    mockedEntries.mockResolvedValue([]);
    mockedFood.mockRejectedValueOnce(new Error('fixture-food-read-failure'));
    renderProgress();
    const user = userEvent.setup();
    const summary = await screen.findByRole('region', { name: 'Сводка' });
    expect(screen.getByRole('region', { name: 'Инсайты' })).toBeInTheDocument();
    await user.click(within(summary).getByRole('button', { name: 'Дни и исходные записи' }));
    expect(within(summary).getByText('Не удалось прочитать: Еда.')).toBeInTheDocument();
    await user.click(within(summary).getByRole('button', { name: 'Еда' }));
    expect(within(summary).getByText(/Источник «Еда» недоступен/)).toBeInTheDocument();
    mockedFood.mockResolvedValueOnce([{ id: 'fixture-food', timestamp: Date.now(), ate: true }]);
    await user.click(within(summary).getByRole('button', { name: 'Повторить чтение источников' }));
    const reread = await screen.findByRole('region', { name: 'Сводка' });
    await user.click(within(reread).getByRole('button', { name: 'Еда' }));
    expect(within(reread).getByText('Ел: 1 · Не ел: 0', { selector: 'p' })).toBeInTheDocument();
    expect(within(reread).queryByText(/Не удалось прочитать/)).not.toBeInTheDocument();
  });
});
