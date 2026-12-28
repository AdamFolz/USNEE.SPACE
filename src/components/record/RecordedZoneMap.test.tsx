import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ConsumptionEntry } from '../../types';
import { RecordedZoneMap } from './RecordedZoneMap';

const demo = (id: string, extra: Partial<ConsumptionEntry> = {}): ConsumptionEntry => ({
  id, createdAt: 1, updatedAt: 1, timestamp: 1, substanceId: 'demo', substanceName: 'Пример', methodId: 'demo',
  methodName: 'Демо', methodDetails: {}, dose: 0, doseUnit: '—', alone: false, ...extra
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
    const right = region().getByRole('button', { name: 'Справа' });
    await user.click(right);
    expect(right).toHaveAttribute('aria-pressed', 'true');
    await user.click(region().getByRole('button', { name: 'Приблизить' }));
    expect(region().getByRole('button', { name: 'Обычный вид' })).toHaveAttribute('aria-pressed', 'true');
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(region().getByRole('button', { name: /Без определённой зоны 1 запись/ }));
    expect(onSelect).toHaveBeenCalledWith('unknown');
  });
});
