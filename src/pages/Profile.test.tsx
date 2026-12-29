import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addFood,
  addMood,
  addSleep,
  addWater,
  getBatches,
  getEntries,
  getFood,
  getMoods,
  getSleep,
  getWater,
  listAccounts
} from '../utils/db';
import Profile from './Profile';

vi.mock('../utils/db', () => ({
  getEntries: vi.fn(),
  getMoods: vi.fn(),
  getSleep: vi.fn(),
  getFood: vi.fn(),
  getWater: vi.fn(),
  getBatches: vi.fn(),
  addMood: vi.fn(),
  addSleep: vi.fn(),
  addFood: vi.fn(),
  addWater: vi.fn(),
  listAccounts: vi.fn()
}));

const store = vi.hoisted(() => ({
  current: {
    settings: { activeAccountId: undefined as string | undefined },
    timers: [] as unknown[],
    addTimer: vi.fn(),
    removeTimer: vi.fn()
  }
}));

vi.mock('../stores/appStore', () => ({
  useAppStore: (selector: (state: typeof store.current) => unknown) => selector(store.current)
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(getEntries).mockResolvedValue([]);
  vi.mocked(getMoods).mockResolvedValue([]);
  vi.mocked(getSleep).mockResolvedValue([]);
  vi.mocked(getFood).mockResolvedValue([]);
  vi.mocked(getWater).mockResolvedValue([]);
  vi.mocked(getBatches).mockResolvedValue([]);
  vi.mocked(addMood).mockResolvedValue(undefined);
  vi.mocked(addSleep).mockResolvedValue(undefined);
  vi.mocked(addFood).mockResolvedValue(undefined);
  vi.mocked(addWater).mockResolvedValue(undefined);
  vi.mocked(listAccounts).mockResolvedValue([]);
});

function renderProfile() {
  return render(
    <MemoryRouter>
      <Profile />
    </MemoryRouter>
  );
}

describe('Profile', () => {
  it('puts the journal history first and keeps optional content collapsed until requested', async () => {
    renderProfile();
    const history = await screen.findByRole('heading', { name: 'Записи по неделям · 30 дней' });
    const optional = screen.getByText('Дополнительные отметки').closest('details')!;
    const achievements = screen.getByText('Достижения').closest('details')!;
    expect(history.compareDocumentPosition(optional) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(optional.open).toBe(false);
    expect(achievements.open).toBe(false);
    await userEvent.click(screen.getByText('Дополнительные отметки'));
    expect(optional.open).toBe(true);
    expect(within(optional).getByRole('button', { name: 'Я ложусь спать' })).toBeVisible();
    expect(achievements.open).toBe(false);
  });

  it('does not count zero-length sleep and shows a short completed mark in minutes', async () => {
    const now = Date.now();
    vi.mocked(getSleep).mockResolvedValue([{ id: 'zero', startTime: now - 60_000, endTime: now - 60_000, duration: 0 },
      { id: 'short', startTime: now - 120_000, endTime: now - 60_000, duration: 60_000 }]);
    renderProfile();
    await userEvent.click(screen.getByText('Дополнительные отметки'));
    expect(await screen.findByText('За неделю: 1 сон')).toBeInTheDocument();
    expect(screen.getByText('Среднее: 1 мин')).toBeInTheDocument();
    expect(screen.queryByText('0ч')).not.toBeInTheDocument();
  });

  it('renders every section without data', async () => {
    renderProfile();
    expect(screen.getByRole('heading', { name: 'Самоконтроль' })).toBeInTheDocument();
    expect(await screen.findByText('Трекер сна')).toBeInTheDocument();
    expect(screen.getByText('Дневник настроения')).toBeInTheDocument();
    expect(screen.getByText('Питание и вода')).toBeInTheDocument();
    expect(screen.getByText('Таймер до следующего')).toBeInTheDocument();
    expect(await screen.findByText(/За последние 30 дней записей нет/)).toBeInTheDocument();
  });

  it('shows loading and handles a read failure without claiming empty observations; retries safely', async () => {
    const error = new DOMException('fixture', 'SecurityError');
    vi.mocked(getWater).mockRejectedValueOnce(error).mockResolvedValue([{ id: 'fixture-water', timestamp: Date.now(), amount: 125, unit: 'мл' }]);
    renderProfile();
    expect(screen.getByRole('status')).toHaveTextContent('Загружаем записи');
    expect(screen.queryByText('Сегодня: нет отметок о воде')).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось прочитать записи');
    expect(screen.queryByText(/нет отметок/)).not.toBeInTheDocument();
    expect(screen.queryByText('Первая запись')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+250 мл' })).not.toBeInTheDocument();
    expect(screen.getByText('Дни без записей')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText('Сегодня: 125 мл')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(getWater).toHaveBeenCalledTimes(2);
    expect(addWater).not.toHaveBeenCalled();
  });

  it('shows self-care controls on empty lists', async () => {
    renderProfile();
    expect(await screen.findByRole('button', { name: 'Я ложусь спать' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Хорошо' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Тревога' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Я поел' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+250 мл' })).toBeInTheDocument();
    expect(screen.getByText('Сегодня: нет отметок о воде')).toBeInTheDocument();
    expect(screen.getByText('Сегодня: нет отметок о питании')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Что поел?')).toBeInTheDocument();
  });

  it('reports the weekly average of completed historical sleep in hours', async () => {
    const now = Date.now();
    const hour = 3600000;
    vi.mocked(getSleep).mockResolvedValue([
      { id: 'completed', startTime: now - 8 * hour, endTime: now - 2 * hour, duration: 6 * hour },
      { id: 'future', startTime: now + hour, endTime: now + 9 * hour, duration: 8 * hour },
      { id: 'older', startTime: now - 200 * hour, endTime: now - 190 * hour, duration: 10 * hour }
    ]);
    renderProfile();
    expect(await screen.findByText('Среднее: 6 ч')).toBeInTheDocument();
  });

  it('refreshes weekly sleep statistics as soon as the active session is ended', async () => {
    const now = Date.now();
    const hour = 3600000;
    vi.mocked(getSleep).mockResolvedValue([
      { id: 'completed', startTime: now - 16 * hour, endTime: now - 10 * hour, duration: 6 * hour },
      { id: 'active', startTime: now - 4 * hour }
    ]);
    renderProfile();
    await userEvent.click(await screen.findByRole('button', { name: 'Я проснулся' }));
    expect(await screen.findByText('Среднее: 5 ч')).toBeInTheDocument();
  });

  it('marks a typed food note as unsaved until it is stored', async () => {
    renderProfile();
    const note = await screen.findByPlaceholderText('Что поел?');
    await userEvent.type(note, 'fixture');
    expect(note).toHaveAttribute('data-usnee-unsaved', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Я поел' }));
    expect(note).toHaveAttribute('data-usnee-unsaved', 'false');
  });

  it('counts only past affirmative food marks for the current day', async () => {
    const now = Date.now();
    const rows = [
      { id: 'meal', timestamp: now, ate: true },
      { id: 'negative', timestamp: now, ate: false },
      { id: 'future', timestamp: now + 60000, ate: true }
    ];
    vi.mocked(getFood).mockResolvedValue(rows);
    renderProfile();
    expect(await screen.findByText('Сегодня: 1 приём')).toBeInTheDocument();
  });

  it('distinguishes explicit zero water from an absent observation', async () => {
    vi.mocked(getWater).mockResolvedValue([{ id: 'zero', timestamp: Date.now(), amount: 0, unit: 'мл' }]);
    renderProfile();
    expect(await screen.findByText('Сегодня: 0 мл')).toBeInTheDocument();
    expect(screen.queryByText('Сегодня: нет отметок о воде')).not.toBeInTheDocument();
  });

  it('keeps saved water units distinct and retains the actual saved row after adding a local mark', async () => {
    const now = Date.now();
    const observations = [
      { id: 'synthetic-ml', timestamp: now, amount: 2, unit: 'мл' },
      { id: 'synthetic-other', timestamp: now, amount: 3, unit: 'opaque' },
      { id: 'synthetic-future', timestamp: now + 60_000, amount: 5, unit: 'мл' }
    ];
    const before = JSON.stringify(observations); vi.mocked(getWater).mockResolvedValue(observations);
    renderProfile();
    expect(await screen.findByText('Сегодня: 2 мл')).toBeInTheDocument();
    expect(screen.getByText('Неучтённые количества воды: 1 запись')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '+250 мл' }));
    expect(await screen.findByText('Сегодня: 252 мл')).toBeInTheDocument();
    expect(addWater).toHaveBeenCalledOnce();
    expect(JSON.stringify(observations)).toBe(before);
  });
  it('does not claim zero millilitres when the only recorded water quantity is in another unit', async () => {
    vi.mocked(getWater).mockResolvedValue([{ id: 'synthetic-only-other', timestamp: Date.now(), amount: 3, unit: 'opaque' }]);
    renderProfile();
    expect(await screen.findByText('Сегодня: нет значения в мл')).toBeInTheDocument();
    expect(screen.getByText('Неучтённые количества воды: 1 запись')).toBeInTheDocument();
  });
  it('shows only counts of past weekly records, never comparing quantities in different units', async () => {
    const now = Date.now();
    const monday = new Date(now - 7 * 86400000);
    monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const w = monday.getTime();
    const base = { substanceId: 'custom', substanceName: 'SYNTHETIC', methodId: 'synthetic', methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1 };
    const rows = [
      { ...base, id: 'a', timestamp: w + 3600000, dose: 2, doseUnit: 'мг' },
      { ...base, id: 'b', timestamp: w + 7200000, dose: 3, doseUnit: 'мл' },
      { ...base, id: 'prior', timestamp: w - 7 * 86400000 + 3600000, dose: 1, doseUnit: 'г' },
      { ...base, id: 'older', timestamp: now - 31 * 86400000, dose: 4, doseUnit: 'opaque' },
      { ...base, id: 'future', timestamp: now + 60000, dose: 5, doseUnit: 'мг' },
      { ...base, id: 'cancelled', timestamp: w + 3600000, dose: 6, doseUnit: 'мг', reversedAt: now }
    ];
    const original = JSON.stringify(rows); vi.mocked(getEntries).mockResolvedValue(rows);
    renderProfile();
    const heading = await screen.findByRole('heading', { name: 'Записи по неделям · 30 дней' });
    const group = within(heading.closest('section')!);
    expect(await group.findByText('2 записи')).toBeInTheDocument();
    expect(group.getByText('1 запись')).toBeInTheDocument();
    expect(group.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('heading', { name: 'Толерантность' })).not.toBeInTheDocument();
    expect(JSON.stringify(rows)).toBe(original);
  });
  it('keeps damaged historical mood marks visible without inventing a rating or changing stored data', async () => {
    const marks = [
      { id: 'synthetic-intensity', timestamp: 1, mood: 'neutral' as const, intensity: 6 },
      { id: 'synthetic-label', timestamp: 2, mood: 'unknown' as unknown as 'neutral', intensity: 2 }
    ];
    const original = JSON.stringify(marks);
    vi.mocked(getMoods).mockResolvedValue(marks);
    renderProfile();
    expect(await screen.findByText('Сила состояния вне шкалы')).toBeInTheDocument();
    expect(screen.getByText('Неизвестная отметка')).toBeInTheDocument();
    expect(JSON.stringify(marks)).toBe(original);
    expect(addMood).not.toHaveBeenCalled();
  });
  it('keeps timer hour/minute controls and starts with defaults', async () => {
    renderProfile();
    expect(screen.getByText('Часы')).toBeInTheDocument();
    expect(screen.getByText('Минуты')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Запустить таймер' }));
    expect(store.current.addTimer).toHaveBeenCalledWith(expect.objectContaining({
      durationMinutes: 120,
      active: true,
      type: 'break'
    }));
    expect(screen.getByText('02:00:00')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Остановить' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Записать' })).toBeInTheDocument();
  });

  it('records mood intensity only after an explicit choice and does not reuse it for the next mark', async () => {
    renderProfile();
    const mood = await screen.findByRole('button', { name: 'Хорошо' });
    await userEvent.click(mood);
    expect(addMood).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Сила состояния 5 из 5' }));
    await userEvent.click(mood);
    expect(addMood).toHaveBeenCalledWith(expect.objectContaining({ mood: 'good', intensity: 5 }));
    await userEvent.click(mood);
    expect(addMood).toHaveBeenCalledTimes(1);
  });

  it('does not claim server sync for locked achievements', async () => {
    renderProfile();
    expect(await screen.findByText('Первая запись')).toBeInTheDocument();
    expect(screen.queryByText('Разблокировано')).not.toBeInTheDocument();
    expect(screen.queryByText(/синхронизировано/i)).not.toBeInTheDocument();
  });

  it('keeps account actions separate from the daily observations', async () => {
    renderProfile();
    const account = screen.getByText('Аккаунт и настройки').closest('details')!;
    expect(account.open).toBe(false);
    await userEvent.click(screen.getByText('Аккаунт и настройки'));
    expect(account.open).toBe(true);
    expect(within(account).getByRole('button', { name: 'Локальные копии' })).toBeVisible();
    expect(within(account).getByRole('button', { name: 'Настройки и синхронизация' })).toBeVisible();
    expect(within(account).queryByRole('button', { name: 'Я поел' })).toBeNull();
  });

  it('persists a clean-day mark to localStorage', async () => {
    renderProfile();
    const section = screen.getByText('Дни без записей').closest('section');
    expect(section).not.toBeNull();
    const days = within(section as HTMLElement).getAllByRole('button');
    expect(days).toHaveLength(7);
    expect(new Set(days.map(day => day.getAttribute('aria-label'))).size).toBe(7);
    expect(days[0]).toHaveAccessibleName(/[а-я]+,? \d+ [а-я]+/i);
    expect(days[0]).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(days[0]);
    expect(days[0]).toHaveAttribute('aria-pressed', 'true');
    const saved = JSON.parse(localStorage.getItem('usnee-clean-days') ?? '[]');
    expect(saved).toHaveLength(1);
  });
});
