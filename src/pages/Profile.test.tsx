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
  it('renders every section without data', async () => {
    renderProfile();
    expect(screen.getByRole('heading', { name: 'Самоконтроль' })).toBeInTheDocument();
    expect(screen.getByText('Трекер сна')).toBeInTheDocument();
    expect(screen.getByText('Дневник настроения')).toBeInTheDocument();
    expect(screen.getByText('Питание и вода')).toBeInTheDocument();
    expect(screen.getByText('Таймер до следующего')).toBeInTheDocument();
    expect(await screen.findByText(/За последние 30 дней записей нет/)).toBeInTheDocument();
  });

  it('shows self-care controls on empty lists', async () => {
    renderProfile();
    expect(await screen.findByRole('button', { name: 'Я ложусь спать' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Хорошо' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Тревога' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Я поел' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+250 мл' })).toBeInTheDocument();
    expect(screen.getByText('Сегодня: 0 мл')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Что поел?')).toBeInTheDocument();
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

  it('records a mood with the selected intensity', async () => {
    renderProfile();
    await userEvent.click(screen.getByRole('button', { name: 'Хорошо' }));
    expect(addMood).toHaveBeenCalledWith(expect.objectContaining({ mood: 'good', intensity: 3 }));
  });

  it('does not claim server sync for locked achievements', async () => {
    renderProfile();
    expect(await screen.findByText('Первая запись')).toBeInTheDocument();
    expect(screen.queryByText('Разблокировано')).not.toBeInTheDocument();
    expect(screen.queryByText(/синхронизировано/i)).not.toBeInTheDocument();
  });

  it('persists a clean-day mark to localStorage', async () => {
    renderProfile();
    const section = screen.getByText('Дни без записей').closest('section');
    expect(section).not.toBeNull();
    const days = within(section as HTMLElement).getAllByRole('button');
    expect(days).toHaveLength(7);
    await userEvent.click(days[0]);
    const saved = JSON.parse(localStorage.getItem('usnee-clean-days') ?? '[]');
    expect(saved).toHaveLength(1);
  });
});
