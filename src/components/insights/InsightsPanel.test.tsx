import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ConsumptionEntry, MoodEntry } from '../../types';
import { InsightsPanel } from './InsightsPanel';

const DAY = 24 * 60 * 60 * 1000;

function entry(id: string, timestamp: number, extra: Partial<ConsumptionEntry> = {}): ConsumptionEntry {
  return {
    id, substanceId: 'meph', methodId: 'inject', timestamp,
    dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true,
    createdAt: timestamp, updatedAt: timestamp, ...extra
  };
}

function mood(id: string, timestamp: number, m: MoodEntry['mood']): MoodEntry {
  return { id, timestamp, mood: m, intensity: 3 };
}

describe('InsightsPanel', () => {
  it('renders honest fallback text instead of an empty block when data is poor', () => {
    render(<InsightsPanel entries={[]} moods={[]} sleep={[]} />);
    expect(screen.getByRole('region', { name: 'Инсайты' })).toBeInTheDocument();
    expect(screen.getByText(/Мало данных за 7 дней, чтобы что-то сказать/)).toBeInTheDocument();
  });

  it('shows ready correlations as a keyboard-reachable list', () => {
    const now = Date.now();
    const entries = [
      entry('e1', now - DAY, { triggerId: 'stress' }),
      entry('e2', now - 2 * DAY, { triggerId: 'stress' }),
      entry('e3', now - 3 * DAY, { triggerId: 'boredom' }),
      entry('e4', now - 4 * DAY)
    ];
    const moods = [
      mood('m1', now - DAY, 'depressed'),
      mood('m2', now - 2 * DAY, 'anxious'),
      mood('m3', now - 5 * DAY, 'good'),
      mood('m4', now - 6 * DAY, 'neutral')
    ];
    render(<InsightsPanel entries={entries} moods={moods} sleep={[]} />);
    expect(screen.getByText('В дни с записью самочувствие по отметкам ниже, чем в дни без.')).toBeInTheDocument();
    expect(screen.getByText(/чаще всего — «Стресс»/)).toBeInTheDocument();
    expect(screen.queryByText(/Мало данных/)).not.toBeInTheDocument();
  });

  it('switches the window between 7 and 30 days via the toggle', async () => {
    render(<InsightsPanel entries={[]} moods={[]} sleep={[]} />);
    const toggle30 = screen.getByRole('button', { name: '30 дней' });
    expect(toggle30).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle30);
    expect(toggle30).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Мало данных за 30 дней/)).toBeInTheDocument();
  });

  it('keeps window tap targets at least 44px', () => {
    render(<InsightsPanel entries={[]} moods={[]} sleep={[]} />);
    for (const label of ['7 дней', '30 дней']) {
      expect(screen.getByRole('button', { name: label }).className).toContain('min-h-11');
    }
  });

  it('states that links are correlations, not causes or grades', () => {
    render(<InsightsPanel entries={[]} moods={[]} sleep={[]} />);
    expect(screen.getByText(/Что совпало в твоих отметках/)).toBeInTheDocument();
  });
});
