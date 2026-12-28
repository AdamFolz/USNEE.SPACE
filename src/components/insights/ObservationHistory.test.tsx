import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ConsumptionEntry } from '../../types';
import type { ObservationInput } from '../../domain/observationHistory';
import { ObservationHistory } from './ObservationHistory';

const date = (d: number) => new Date(2026, 11, d, 9).getTime();
const now = new Date(2026, 11, 28, 12).getTime();
function entry(id: string, timestamp: number, notes?: string): ConsumptionEntry {
  return { id, timestamp, notes, substanceId: 'custom', methodId: 'synthetic', dose: 0, doseUnit: '', methodDetails: {},
    alone: false, createdAt: timestamp, updatedAt: timestamp };
}
const input: ObservationInput = {
  entries: [entry('j1', date(22)), entry('j2', date(23), 'Заметка')], moods: [
    { id: 'm1', timestamp: date(23), mood: 'neutral', intensity: 1 }
  ], sleep: [450, 375, undefined, 480].map((minutes, i) => ({
    id: 's' + i, endTime: date([22, 23, 26, 28][i]), startTime: date([22, 23, 26, 28][i]) - 8 * 3_600_000,
    duration: minutes === undefined ? undefined : minutes * 60_000
  })), water: [
    { id: 'W1', timestamp: date(22), amount: 120, unit: 'мл' },
    { id: 'W2', timestamp: date(22), amount: 120, unit: 'мл' },
    { id: 'W3', timestamp: date(23), amount: 1, unit: 'cup' },
    { id: 'W4', timestamp: date(24), amount: 0, unit: 'мл' }
  ], food: [
    { id: 'F1', timestamp: date(22), ate: false },
    { id: 'F2', timestamp: date(23), ate: true, description: 'Тестовое описание' },
    { id: 'F3', timestamp: date(23), ate: false }
  ]
};
function days() { return screen.getByRole('group', { name: 'Дни выбранного периода' }); }
function layer(name: string) { return within(screen.getByRole('group', { name: 'Слой истории' })).getByRole('button', { name }); }

describe('ObservationHistory', () => {
  it('switches four local layers with shared dates, including notes zero vs missing', async () => {
    const user = userEvent.setup();
    render(<ObservationHistory input={input} period="7d" now={now} />);
    expect(screen.getByText('22.12.2026 — 28.12.2026 · календарные дни')).toBeInTheDocument();
    expect(screen.getByText('2 из 7 дней с данными')).toBeInTheDocument();
    await user.click(layer('Самочувствие'));
    expect(layer('Самочувствие')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 из 7 дней с данными')).toBeInTheDocument();
    await user.click(layer('Заметки'));
    expect(within(days()).getByRole('button', { name: '22.12.2026: 0' })).toBeInTheDocument();
    expect(within(days()).getByRole('button', { name: '24.12.2026: Нет отметки' })).toBeInTheDocument();
    expect(screen.getByText('2 из 7 дней с данными')).toBeInTheDocument();
  });

  it('shows identical chart/list dates and values, with no bars on absent or unknown days', async () => {
    const user = userEvent.setup();
    render(<ObservationHistory input={input} period="7d" now={now} />);
    await user.click(layer('Сон'));
    expect(screen.getByText('7 ч 15 мин', { selector: 'strong' })).toBeInTheDocument();
    const labels = within(days()).getAllByRole('button').map(button => button.getAttribute('aria-label'));
    await user.click(screen.getByRole('button', { name: 'График' }));
    expect(within(days()).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(labels);
    expect(days().querySelectorAll('[data-chart-bar]')).toHaveLength(3);
    expect(within(days()).getByRole('button', { name: '26.12.2026: Не указано' }).querySelector('[data-chart-bar]')).toBeNull();
    expect(within(days()).getByRole('button', { name: '25.12.2026: Нет отметки' }).querySelector('[data-chart-bar]')).toBeNull();
  });

  it('opens baseline sources and permits a reversible trial without changing input; switching view preserves it', async () => {
    const user = userEvent.setup();
    const snapshot = JSON.stringify(input);
    render(<ObservationHistory input={input} period="7d" now={now} />);
    await user.click(layer('Сон'));
    const day = within(days()).getByRole('button', { name: '28.12.2026: 8 ч 00 мин' });
    await user.click(day);
    const panel = screen.getByRole('region', { name: 'Источники расчёта' });
    expect(within(panel).getByRole('heading', { name: 'Источники · 28.12.2026' })).toHaveFocus();
    await user.click(within(panel).getByRole('button', { name: /Исключить · 8 ч 00 мин/ }));
    expect(screen.getByText('6 ч 53 мин', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('2 из 7 дней с данными')).toBeInTheDocument();
    expect(screen.getByText(/Пробный расчёт · исключено 1/)).toHaveTextContent('Исходно: 7 ч 15 мин');
    await user.click(screen.getByRole('button', { name: 'График' }));
    expect(screen.getByText(/Пробный расчёт · исключено 1/)).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: /Вернуть · 8 ч 00 мин/ }));
    expect(screen.queryByText(/Пробный расчёт/)).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Закрыть' }));
    expect(day).toHaveFocus();
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('clears temporary choices when changing layer/period or remounting and keeps one shared period', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ObservationHistory key="first" input={input} period="7d" now={now} />);
    async function exclude() {
      await user.click(screen.getByRole('button', { name: 'Из чего сложилось' }));
      await user.click(within(screen.getByRole('region', { name: 'Источники расчёта' })).getAllByRole('button', { name: /^Исключить ·/ })[0]);
      expect(screen.getByText(/Пробный расчёт/)).toBeInTheDocument();
    }
    await exclude();
    await user.click(layer('Заметки'));
    expect(screen.queryByText(/Пробный расчёт/)).not.toBeInTheDocument();
    await exclude();
    rerender(<ObservationHistory key="first" input={input} period="30d" now={now} />);
    expect(layer('Заметки')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(/Пробный расчёт/)).not.toBeInTheDocument();
    expect(within(days()).getAllByRole('button')).toHaveLength(30);
    await exclude();
    rerender(<ObservationHistory key="read-version-2" input={input} period="30d" now={now} />);
    expect(screen.queryByText(/Пробный расчёт/)).not.toBeInTheDocument();
    expect(layer('Журнал')).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows local mood/sleep without journal, explicit all-time empty and oversized range, and pages long date ranges', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ObservationHistory input={{ ...input, entries: [] }} period="7d" now={now} />);
    await user.click(layer('Самочувствие'));
    expect(screen.getByText('1 из 7 дней с данными')).toBeInTheDocument();
    rerender(<ObservationHistory key="empty" input={{ entries: [], sleep: [], moods: [], water: [], food: [] }} period="all" now={now} />);
    expect(screen.getByText('Нет отметок за этот период.')).toBeInTheDocument();
    const older = { ...input, entries: [entry('older', date(1) - 60 * 86_400_000)] };
    rerender(<ObservationHistory key="older" input={older} period="all" now={now} />);
    expect(within(days()).getAllByRole('button')).toHaveLength(30);
    await user.click(screen.getByRole('button', { name: 'Раньше' }));
    expect(within(days()).queryByRole('button', { name: '28.12.2026: Нет отметки' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Позже' }));
    expect(within(days()).getByRole('button', { name: '28.12.2026: Нет отметки' })).toBeInTheDocument();
    rerender(<ObservationHistory key="huge" input={{ ...input, entries: [entry('old', new Date(1800, 0, 1).getTime())] }} period="all" now={now} />);
    expect(screen.getByRole('status')).toHaveTextContent('Диапазон слишком велик');
  });

  it('shows recorded zero and unknown water separately, with the same chart/list sources and reversible trial', async () => {
    const user = userEvent.setup();
    render(<ObservationHistory input={input} period="7d" now={now} />);
    await user.click(layer('Вода'));
    expect(screen.getAllByText('240 мл', { selector: 'strong' })).toHaveLength(2);
    expect(screen.getByText('2 из 7 дней со значением в мл')).toBeInTheDocument();
    expect(screen.getByText('Дней с любыми отметками: 3. Без значения в мл: 1.')).toBeInTheDocument();
    const day = within(days()).getByRole('button', { name: '22.12.2026: 240 мл' });
    expect(within(days()).getByRole('button', { name: '23.12.2026: Без значения в мл' })).toBeInTheDocument();
    expect(within(days()).getByRole('button', { name: '24.12.2026: 0 мл' })).toBeInTheDocument();
    expect(within(days()).getByRole('button', { name: '25.12.2026: Нет отметки' })).toBeInTheDocument();
    const labels = within(days()).getAllByRole('button').map(button => button.getAttribute('aria-label'));
    await user.click(screen.getByRole('button', { name: 'График' }));
    expect(within(days()).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(labels);
    expect(within(days()).getByRole('button', { name: '23.12.2026: Без значения в мл' }).querySelector('[data-chart-bar]')).toBeNull();
    expect(within(days()).getByRole('button', { name: '24.12.2026: 0 мл' }).querySelector('[data-chart-bar]')).not.toBeNull();
    await user.click(day);
    const panel = screen.getByRole('region', { name: 'Источники расчёта' });
    const two = within(panel).getAllByRole('button', { name: /^Исключить · 120 мл/ });
    expect(two).toHaveLength(2);
    await user.click(two[0]);
    expect(screen.getByText(/Пробный расчёт.*Исходно: 240 мл/)).toBeInTheDocument();
    expect(within(days()).getByRole('button', { name: '22.12.2026: 120 мл' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Вернуть все отметки' }));
    expect(within(days()).getByRole('button', { name: '22.12.2026: 240 мл' })).toBeInTheDocument();
  });

  it('renders actual food true/false counts and source descriptions without conflating absent days or notes', async () => {
    const user = userEvent.setup();
    render(<ObservationHistory input={input} period="7d" now={now} />);
    await user.click(layer('Еда'));
    expect(screen.getByText('Ел: 1 · Не ел: 2')).toBeInTheDocument();
    expect(within(days()).getByRole('button', { name: '22.12.2026: Ел: 0 · Не ел: 1' })).toBeInTheDocument();
    expect(within(days()).getByRole('button', { name: '24.12.2026: Нет отметки' })).toBeInTheDocument();
    const mixed = within(days()).getByRole('button', { name: '23.12.2026: Ел: 1 · Не ел: 1' });
    await user.click(screen.getByRole('button', { name: 'График' }));
    expect(mixed.querySelector('[data-chart-bar]')).not.toBeNull();
    await user.click(mixed);
    const panel = screen.getByRole('region', { name: 'Источники расчёта' });
    expect(within(panel).getByText('Отметка «Ел» · Тестовое описание')).toBeInTheDocument();
    expect(within(panel).getByText('Отметка «Не ел»')).toBeInTheDocument();
    await user.click(layer('Заметки'));
    expect(screen.queryByText(/Тестовое описание/)).not.toBeInTheDocument();
  });

  it('distinguishes an unread layer from an empty layer and leaves successful sources reachable', async () => {
    const user = userEvent.setup();
    render(<ObservationHistory input={{ ...input, water: [] }} period="all" now={now} unavailable={['water']} />);
    expect(screen.getByText('Не удалось прочитать: Вода.')).toBeInTheDocument();
    expect(screen.getByText(/только по доступным источникам/)).toBeInTheDocument();
    await user.click(layer('Вода'));
    expect(screen.getByText(/Источник «Вода» недоступен/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Дни выбранного периода' })).not.toBeInTheDocument();
    await user.click(layer('Еда'));
    expect(screen.getByText('Ел: 1 · Не ел: 2')).toBeInTheDocument();
  });
});
