import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getEntries, getEntrySyncRecords, getBatches, getInjectionSites, updateEntryDetailsTransaction } from '../utils/db';
import { reverseEntryById } from '../services/entryActions';
import { History } from './History';

vi.mock('../utils/db', () => ({ getEntries: vi.fn(), getEntrySyncRecords: vi.fn(), getBatches: vi.fn(), getInjectionSites: vi.fn(), updateEntryDetailsTransaction: vi.fn() }));
vi.mock('../services/entryActions', () => ({ reverseEntryById: vi.fn() }));
const mockedEntries = vi.mocked(getEntries);
const mockedSync = vi.mocked(getEntrySyncRecords);
const mockedBatches = vi.mocked(getBatches);
const mockedSites = vi.mocked(getInjectionSites);
const mockedUpdate = vi.mocked(updateEntryDetailsTransaction);
const mockedReverse = vi.mocked(reverseEntryById);
const base = { substanceId: 'meph', substanceName: 'Мефедрон', methodId: 'inject', methodName: 'Инъекция', dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  mockedEntries.mockResolvedValue([
    { ...base, id: 'old', timestamp: new Date(2026, 0, 1, 12).getTime() },
    { ...base, id: 'new', siteId: 's1', timestamp: new Date(2026, 0, 2, 12).getTime() }
  ]);
  mockedSync.mockResolvedValue([{ entityId: 'new', operationId: 'op', createOperationId: 'op', state: 'pending', revision: 0 }]);
    mockedBatches.mockResolvedValue([]);
    mockedSites.mockResolvedValue([{ id: 's1', zoneId: 'upper-arms', label: 'левое плечо', createdAt: 1, updatedAt: 1 }]);
    mockedUpdate.mockResolvedValue({ ...base, id: 'new', timestamp: 20 });
  mockedReverse.mockResolvedValue('reversed');
});

describe('History', () => {
  it('sorts newest first and shows honest statuses', async () => {
    render(<History />);
    await screen.findAllByText('2 записи');
    const buttons = screen.getAllByRole('button', { name: /Мефедрон/ });
    expect(buttons[0]).toHaveTextContent('02 янв.');
    expect(buttons[1]).toHaveTextContent('01 янв.');
    expect(screen.getByText('На устройстве')).toBeInTheDocument();
    expect(screen.getByText('Только на устройстве')).toBeInTheDocument();
  });

  it('opens entry details', async () => {
    render(<History />);
    await screen.findAllByText('2 записи');
    // Строка списка показывает место инъекции рядом со способом.
    expect(await screen.findByText(/1 мл · Инъекция · левое плечо/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: /Открыть/ })[0]);
    expect(screen.getByRole('dialog', { name: 'Запись' })).toBeInTheDocument();
    // Место инъекции видно и в карточке записи (в строке списка оно уже есть).
    expect(screen.getAllByText(/левое плечо/).length).toBeGreaterThanOrEqual(2);
  });

  it('edits time and note through atomic update', async () => {
    render(<History />);
    await screen.findAllByText('2 записи');
    await userEvent.click(screen.getAllByRole('button', { name: /Изменить/ })[0]);
    fireEvent.change(screen.getByLabelText('Время'), { target: { value: '2026-01-03T12:00' } });
    fireEvent.change(screen.getByLabelText('Заметка'), { target: { value: 'тест' } });
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }));
    await waitFor(() => expect(mockedUpdate).toHaveBeenCalledWith('new', expect.any(Number), 'тест'));
  });

  it('disables destructive action for legacy entries and reverses new entries', async () => {
    render(<History />);
    await screen.findAllByText('2 записи');
    const removes = screen.getAllByRole('button', { name: /Удалить/ });
    expect(removes[1]).toBeDisabled();
    await userEvent.click(removes[0]);
    const dialog = screen.getByRole('dialog', { name: 'Удалить запись?' });
    await userEvent.click(dialog.querySelector('button.bg-usnee-danger') as HTMLButtonElement);
    await waitFor(() => expect(mockedReverse).toHaveBeenCalledWith('new'));
  });

  it('filters only recorded zones, preserves unknown records and clears the filter', async () => {
    mockedSites.mockResolvedValue([
      { id: 'a', zoneId: 'upper-arms', createdAt: 1, updatedAt: 1 },
      { id: 'b', zoneId: 'forearms', createdAt: 1, updatedAt: 1 },
      { id: 'unused', zoneId: 'hands', createdAt: 1, updatedAt: 1 }
    ]);
    mockedEntries.mockResolvedValue([
      { ...base, id: 'a1', siteId: 'a', substanceName: 'Запись A1', timestamp: 100 },
      { ...base, id: 'a2', siteId: 'a', substanceName: 'Запись A2', timestamp: 200 },
      { ...base, id: 'b1', siteId: 'b', substanceName: 'Запись B1', timestamp: 300 },
      { ...base, id: 'lost', siteId: 'deleted', injectionSite: 'SYNTH-LABEL', substanceName: 'Без зоны', timestamp: 400 },
      { ...base, id: 'removed', siteId: 'a', substanceName: 'Отменённая', timestamp: 500, reversedAt: 501 }
    ]);
    render(<History />);
    const user = userEvent.setup();
    const arms = await screen.findByRole('button', { name: /плечи 2 записи/ });
    expect(screen.queryByRole('button', { name: /кисти|Отменённая/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Открыть запись/ })).toHaveLength(4);
    expect(screen.getByRole('button', { name: /Все записи 4/ })).toHaveAttribute('aria-pressed', 'true');
    arms.focus(); await user.keyboard('{Enter}');
    expect(arms).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('button', { name: /Открыть запись/ }).map(b => b.getAttribute('aria-label'))).toEqual(['Открыть запись: Запись A2', 'Открыть запись: Запись A1']);
    const unknown = screen.getByRole('button', { name: /Без определённой зоны 1 запись/ });
    unknown.focus(); await user.keyboard(' ');
    expect(screen.getAllByRole('button', { name: /Открыть запись/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Открыть запись: Без зоны' })).toHaveTextContent('SYNTH-LABEL');
    await user.click(screen.getByRole('button', { name: /Все записи 4/ }));
    expect(screen.getAllByRole('button', { name: /Открыть запись/ })).toHaveLength(4);
    expect(mockedUpdate).not.toHaveBeenCalled();
  });
});
