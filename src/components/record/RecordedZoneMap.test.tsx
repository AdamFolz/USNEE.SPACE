import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import type { ConsumptionEntry } from '../../types';
import { RecordedZoneMap, type HistoryZone } from './RecordedZoneMap';

const demo = (id: string, extra: Partial<ConsumptionEntry> = {}): ConsumptionEntry => ({
  id, createdAt: 1, updatedAt: 1, timestamp: 1, substanceId: 'demo', substanceName: 'Пример', methodId: 'demo',
  methodName: 'Демо', methodDetails: {}, dose: 0, doseUnit: '—', alone: false, ...extra
});

describe('Press: preview of the recorded map', () => {
  let initial: string | undefined;
  beforeEach(() => {
    initial = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = 'press';
  });
  afterEach(() => {
    if (initial === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = initial;
  });
  it('counts records with known zones, preserves unknowns and returns keyboard focus to the same control', async () => {
    function JournalMap() {
      const [selected, select] = useState<HistoryZone | null>(null);
      return <RecordedZoneMap entries={[demo('1', {siteId:'a'}), demo('2', {siteId:'a'}), demo('3'), demo('4', {siteId:'a', reversedAt:2})]}
        siteZones={{a:'forearms'}} selected={selected} onSelect={select}/>;
    }
    const user = userEvent.setup();
    const { container } = render(<JournalMap/>);
    const toggle = region().getByRole('button', {name:/Открыть карту мест.*2 из 3/});
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(region().queryByRole('group')).not.toBeInTheDocument();
    expect(container.querySelector('.usnee-figure')).toBeNull();
    toggle.focus(); await user.keyboard('{Enter}');
    expect(toggle).toHaveAccessibleName('Вернуться в журнал');
    expect(toggle).toHaveFocus();
    expect(container.querySelector('[data-model="wave"] [data-hit="forearms"]')).not.toBeNull();
    const unknown = region().getByRole('button', {name:/Без определённой зоны 1 запись/});
    await user.click(unknown);
    expect(unknown).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard(' ');
    expect(region().getByRole('button', {name:/Все записи 3/})).toHaveAttribute('aria-pressed', 'true');
  });
  it('keeps the unknown-only state honest instead of opening an empty figure', () => {
    render(<RecordedZoneMap entries={[demo('orphan')]} siteZones={{}} selected={null} onSelect={vi.fn()}/>);
    expect(region().getByRole('status')).toHaveTextContent('Зона не определена ни в одной записи.');
    expect(region().queryByRole('button')).not.toBeInTheDocument();
  });
});
const region = () => within(screen.getByRole('region', { name: 'Карта мест' }));

describe('RecordedZoneMap: retrospective states', () => {
  it('distinguishes no live entries from an unknown zone, without decorative controls', () => {
    render(<RecordedZoneMap entries={[demo('hidden', { reversedAt: 2, siteId: 'a' })]} siteZones={{ a: 'forearms' }} selected={null} onSelect={vi.fn()} />);
    expect(region().getByRole('status')).toHaveTextContent('В журнале пока нет записей.');
    expect(region().getByText('0 записей')).toBeInTheDocument();
    expect(region().queryByRole('button')).not.toBeInTheDocument();
  });

  it('preserves unlinked and orphaned records as one compact historical summary', () => {
    render(<RecordedZoneMap entries={[demo('one'), demo('two', { siteId: 'missing' })]} siteZones={{ unused: 'forearms' }} selected={null} onSelect={vi.fn()} />);
    expect(region().getByText('2 записи')).toBeInTheDocument();
    expect(region().getByRole('status')).toHaveTextContent('Зона не определена ни в одной записи.');
    expect(region().queryByRole('button')).not.toBeInTheDocument();
  });

  it('allows clearing a persisted selection after all known entries disappear', async () => {
    const onSelect = vi.fn();
    render(<RecordedZoneMap entries={[demo('one')]} siteZones={{}} selected="unknown" onSelect={onSelect} />);
    await userEvent.click(region().getByRole('button', { name: 'Сбросить фильтр' }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it('keeps the original retrospective filter and schematic controls for mixed data', async () => {
    const onSelect = vi.fn();
    render(<RecordedZoneMap entries={[demo('one', { siteId: 'a' }), demo('two')]} siteZones={{ a: 'forearms' }} selected={null} onSelect={onSelect} />);
    const user = userEvent.setup();
    const toggle=region().getByRole('button',{name:'Скрыть схему'});
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded','false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded','true');
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(region().getByRole('button', { name: /Без определённой зоны 1 запись/ }));
    expect(onSelect).toHaveBeenCalledWith('unknown');
  });
});
