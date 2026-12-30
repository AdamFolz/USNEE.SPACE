import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getEntries, getEntrySyncRecords, getBatches, getInjectionSites, updateEntryDetailsTransaction } from '../utils/db';
import { reverseEntryById } from '../services/entryActions';
import { History } from './History';
import { MemoryRouter } from 'react-router-dom';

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
  it('filters the existing editable rows by local date and clears the filter', async () => {
    render(<History />);
    await screen.findAllByText('2 записи');
    fireEvent.change(screen.getByLabelText('Год'), { target: { value: '2026' } });
    fireEvent.change(screen.getByLabelText('Месяц'), { target: { value: '0' } });
    fireEvent.click(screen.getByLabelText('2 января 2026, есть записи'));
    expect(screen.getAllByLabelText('Изменить')).toHaveLength(1);
    expect(screen.getByText('2 января 2026')).toHaveFocus();
    fireEvent.click(screen.getByLabelText('3 января 2026, записей нет'));
    expect(screen.getByText('За этот день нет записей')).toBeVisible();
    fireEvent.click(screen.getByText('Все даты'));
    expect(screen.getAllByLabelText('Изменить')).toHaveLength(2);
  });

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

  it('rejects an empty date and preserves milliseconds on a note edit', async () => {
    const timestamp = new Date(2026, 0, 2, 12, 0, 22, 849).getTime();
    mockedEntries.mockResolvedValue([{ ...base, id: 'precise', timestamp }]);
    render(<History />);
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить' }));
    const field = screen.getByLabelText('Время');
    fireEvent.change(field, { target: { value: '' } });
    await userEvent.click(screen.getByText('Сохранить изменения'));
    expect(mockedUpdate).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: '2026-01-02T12:00' } });
    fireEvent.change(screen.getByLabelText('Заметка'), { target: { value: 'тест' } });
    await userEvent.click(screen.getByText('Сохранить изменения'));
    expect(mockedUpdate).toHaveBeenCalledWith('precise', timestamp, 'тест', expect.objectContaining({expectedUpdatedAt:1}));
  });

  it('edits time and note through atomic update', async () => {
    render(<History />);
    await screen.findAllByText('2 записи');
    await userEvent.click(screen.getAllByRole('button', { name: /Изменить/ })[0]);
    fireEvent.change(screen.getByLabelText('Время'), { target: { value: '2026-01-03T12:00' } });
    fireEvent.change(screen.getByLabelText('Заметка'), { target: { value: 'тест' } });
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }));
    await waitFor(() => expect(mockedUpdate).toHaveBeenCalledWith('new', expect.any(Number), 'тест', expect.objectContaining({expectedUpdatedAt:1})));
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

describe('P13 review: local retrospective text search', () => {
  const demo = { ...base, substanceId: 'demo', methodId: 'demo', methodName: 'Демо-запись', dose: 0, doseUnit: '—' };
  const labels = () => screen.queryAllByRole('button', { name: /Открыть запись/ }).map(b => b.getAttribute('aria-label'));
  beforeEach(() => {
    mockedSites.mockResolvedValue([
      { id: 'a', zoneId: 'upper-arms', label:'Демо A', createdAt: 1, updatedAt: 1 },
      { id: 'b', zoneId: 'forearms', label:'Демо B', createdAt: 1, updatedAt: 1 }
    ]);
    mockedEntries.mockResolvedValue([
      { ...demo, id:'a', siteId:'a', timestamp:new Date(2026,0,1).getTime(), substanceName:'Личная метка Север', notes:'Первая строка' },
      { ...demo, id:'b', siteId:'b', timestamp:new Date(2026,11,1).getTime(), substanceName:'Личная метка Севера', notes:'Вторая строка' },
      { ...demo, id:'c', siteId:'a', timestamp:new Date(2026,11,1).getTime(), substanceName:'Личная метка Вечер', notes:'Синтетическое слово Ландыш' },
    ]);
  });
  async function openSearch() {
    await userEvent.click(await screen.findByRole('button', {name:'Поиск по журналу'}));
    return screen.getByRole('textbox',{name:'Поиск по журналу'});
  }

  it('finds partial case-insensitive names across dates, opens stable record and keeps the query', async () => {
    render(<MemoryRouter><History /></MemoryRouter>);
    const input = await openSearch();
    fireEvent.change(input, {target:{value:'  СЕВЕР '}});
    expect(labels()).toEqual(['Открыть запись: Личная метка Севера','Открыть запись: Личная метка Север']);
    expect(screen.getByText('Найдено: 2 из 3')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button',{name:'Открыть запись: Личная метка Севера'}));
    expect(screen.getByRole('dialog',{name:'Запись'})).toHaveTextContent('Вторая строка');
    expect(screen.getByRole('dialog',{name:'Запись'})).not.toHaveTextContent('Первая строка');
    fireEvent.keyDown(document,{key:'Escape'});
    expect(input).toHaveValue('  СЕВЕР ');
    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(mockedReverse).not.toHaveBeenCalled();
  });

  it('does not search notes unless explicitly enabled, distinguishes no matches and reset', async () => {
    render(<MemoryRouter><History /></MemoryRouter>);
    const input = await openSearch();
    fireEvent.change(input,{target:{value:'ландыш'}});
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument();
    expect(screen.queryByText('Пока пусто')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox',{name:'Искать и в заметках'}));
    expect(labels()).toEqual(['Открыть запись: Личная метка Вечер']);
    await userEvent.click(screen.getByRole('checkbox',{name:'Искать и в заметках'}));
    expect(labels()).toEqual([]);
    await userEvent.click(screen.getByRole('button',{name:'Очистить запрос'}));
    expect(labels()).toHaveLength(3);
  });

  it('intersects the original map filter; clearing and closing search preserve the zone and erase query/opt-in', async () => {
    render(<MemoryRouter><History /></MemoryRouter>);
    const zone = await screen.findByRole('button',{name:/плечи 2 записи/});
    await userEvent.click(zone);
    let input = await openSearch();
    fireEvent.change(input,{target:{value:'север'}});
    expect(labels()).toEqual(['Открыть запись: Личная метка Север']);
    await userEvent.click(screen.getByRole('checkbox',{name:'Искать и в заметках'}));
    await userEvent.click(screen.getByRole('button',{name:'Закрыть поиск'}));
    expect(zone).toHaveAttribute('aria-pressed','true');
    expect(labels()).toHaveLength(2);
    input = await openSearch();
    expect(input).toHaveValue('');
    expect(screen.getByRole('checkbox',{name:'Искать и в заметках'})).not.toBeChecked();
  });

  it('clears private query and note permission on hidden and remount', async () => {
    const {unmount} = render(<MemoryRouter><History /></MemoryRouter>);
    let input = await openSearch();
    fireEvent.change(input,{target:{value:'ландыш'}});
    await userEvent.click(screen.getByRole('checkbox',{name:'Искать и в заметках'}));
    const hidden = vi.spyOn(document,'hidden','get').mockReturnValue(true);
    fireEvent(document,new Event('visibilitychange'));
    hidden.mockRestore();
    input = await openSearch();
    expect(input).toHaveValue('');
    expect(screen.getByRole('checkbox',{name:'Искать и в заметках'})).not.toBeChecked();
    fireEvent.change(input,{target:{value:'Север'}});
    unmount();
    render(<MemoryRouter><History /></MemoryRouter>);
    expect(await openSearch()).toHaveValue('');
  });

  it('keeps the existing empty journal, with no misleading search result', async () => {
    mockedEntries.mockResolvedValue([]);
    render(<MemoryRouter><History /></MemoryRouter>);
    expect(await screen.findByText('Пока пусто')).toBeInTheDocument();
    expect(screen.queryByText('Ничего не найдено')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Поиск по журналу'})).not.toBeInTheDocument();
  });
});

describe('History read failure and retry', () => {
  const demo = { ...base, id: 'demo', substanceId: 'demo', substanceName: 'Пример', timestamp: 100, dose: 0, doseUnit: '—', methodId: 'demo', methodName: 'Демо' };
  const errorText = 'Не удалось прочитать локальную историю';

  it('does not present a SecurityError as an empty journal, and retries safely', async () => {
    mockedEntries.mockResolvedValue([demo]);
    mockedEntries.mockRejectedValueOnce(new DOMException('synthetic', 'SecurityError'));
    mockedEntries.mockRejectedValueOnce(new DOMException('synthetic', 'SecurityError'));
    render(<MemoryRouter><History /></MemoryRouter>);
    expect(await screen.findByText(errorText)).toBeInTheDocument();
    expect(screen.getByText('Данные недоступны')).toBeInTheDocument();
    expect(screen.queryByText('0 записей')).not.toBeInTheDocument();
    expect(screen.queryByText('Пока пусто')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Сделать запись' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText(errorText)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByRole('button', { name: 'Открыть запись: Пример' })).toBeInTheDocument();
    expect(screen.queryByText(errorText)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить загрузку' })).not.toBeInTheDocument();
    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(mockedReverse).not.toHaveBeenCalled();
  });

  it('withholds stale counts on a failed refresh, then distinguishes confirmed empty history', async () => {
    mockedEntries.mockResolvedValue([demo]);
    render(<MemoryRouter><History /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: 'Открыть запись: Пример' })).toBeInTheDocument();
    mockedSites.mockRejectedValueOnce(new DOMException('synthetic', 'SecurityError'));
    fireEvent(window, new Event('usnee:sync-changed'));
    expect(await screen.findByText(errorText)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Открыть запись: Пример' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Карта мест' })).not.toBeInTheDocument();
    expect(screen.queryByText('Пока пусто')).not.toBeInTheDocument();
    mockedEntries.mockResolvedValue([]);
    await userEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText('Пока пусто')).toBeInTheDocument();
    expect(screen.queryByText(errorText)).not.toBeInTheDocument();
    expect(screen.queryByText('Данные недоступны')).not.toBeInTheDocument();
    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(mockedReverse).not.toHaveBeenCalled();
  });
});

it('keeps the complete edit after failed save and retries the same ID', async () => {
  mockedUpdate.mockRejectedValueOnce(new Error('quota'));
  render(<History />);
  await userEvent.click((await screen.findAllByLabelText('Изменить'))[0]);
  const change = (label:string,value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}});
  change('Вещество','custom');
  change('Название','Пример');
  change('Количество','2,5');
  change('Единица','г');
  change('Заметка','Новая');
  await userEvent.click(screen.getByText('Сохранить изменения'));
  expect(await screen.findByText(/остались в форме/)).toBeVisible();
  expect(screen.getByLabelText('Количество')).toHaveValue('2,5');
  expect(screen.getByLabelText('Название')).toHaveValue('Пример');
  await userEvent.click(screen.getByText('Сохранить изменения'));
  expect(mockedUpdate.mock.calls[0]).toEqual(mockedUpdate.mock.calls[1]);
  expect(mockedUpdate.mock.calls[1][0]).toBe('new');
});

it('keeps restored records with a missing link editable only for time and notes', async () => {
  mockedEntries.mockResolvedValue([{ ...base, id: 'lost', timestamp: new Date(2026, 0, 2).getTime() }]);
  mockedSync.mockResolvedValue([{ entityId: 'lost', operationId: 'old', createOperationId: 'old',
    state: 'synced', revision: 1, batchLostAt: '2026-01-03T00:00:00.000Z' }]);
  render(<History />);
  await userEvent.click(await screen.findByRole('button', {name: 'Изменить'}));
  expect(screen.getByText(/Исходная связь с партией недоступна/)).toBeVisible();
  expect(screen.queryByLabelText('Количество')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Вещество')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Заметка'), {target: {value: 'исправление'}});
  await userEvent.click(screen.getByRole('button', {name: 'Сохранить изменения'}));
  await waitFor(() => expect(mockedUpdate).toHaveBeenCalledWith('lost', expect.any(Number), 'исправление', expect.any(Object)));
});
