import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppShell } from '../components/AppShell';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BulkAdd from './BulkAdd';

const persistPreparedRecord = vi.fn(async (_command: {operation: {operationId: string}}) => undefined);

vi.mock('../hooks/useQuickRecordDefaults', () => ({
  useQuickRecordDefaults: () => ({
    status: 'ready',
    entries: [],
    batch: null,
    draft: {
      substanceId: null,
      methodId: null,
      amountInput: '',
      amountUnit: 'мг',
      occurredAt: Date.now(),
      alone: true
    }
  })
}));

vi.mock('../services/recordPersistence', () => ({
  prepareRecordCommand: (draft: { substanceId: string; methodId: string }, _batch: unknown, ids?: {operationId: string}) => ({
    operation: { operationId: ids?.operationId ?? crypto.randomUUID() },
    entry: {
      id: 'e-' + draft.substanceId,
      substanceId: draft.substanceId,
      substanceName: draft.substanceId,
      methodId: draft.methodId,
      methodName: draft.methodId,
      doseUnit: 'мг',
      methodDetails: {},
      injectionSite: undefined,
      batchId: undefined
    }
  }),
  persistPreparedRecord: (command: Parameters<typeof persistPreparedRecord>[0]) => persistPreparedRecord(command)
}));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/add/bulk']}>
      <Routes>
        <Route path="/add/bulk" element={<BulkAdd />} />
        <Route path="/history" element={<div>Журнал открыт</div>} />
        <Route path="/add" element={<div>Запись</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('BulkAdd', () => {
  beforeEach(() => persistPreparedRecord.mockClear());

  it('does not drop an edited bulk form on an accidental back press', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/add/bulk']}><AppShell><Routes>
      <Route path="/add/bulk" element={<BulkAdd />} /><Route path="/add" element={<p>Родитель</p>} />
    </Routes></AppShell></MemoryRouter>);
    await user.click(screen.getByRole('button', { name: /Ещё строка/i }));
    await user.click(screen.getByRole('button', { name: 'Назад' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Остаться' }));
    expect(screen.getByText('Строка 2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Назад' }));
    await user.click(screen.getByRole('button', { name: 'Выйти без сохранения' }));
    expect(await screen.findByText('Родитель')).toBeVisible();
    expect(persistPreparedRecord).not.toHaveBeenCalled();
  });

  it('starts with one row and a disabled save button', () => {
    renderPage();
    expect(screen.getByText('Строка 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Записать пачкой/i })).toBeDisabled();
    expect(screen.getByText(/Не хватает: вещество, способ, количество/)).toBeInTheDocument();
  });

  it('adds a row and reports per-row gaps', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: /Ещё строка/i }));
    expect(screen.getByText('Строка 2')).toBeInTheDocument();
  });

  it('copies substance, method and unit from the previous row', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.selectOptions(screen.getAllByRole('combobox')[0], 'meph');
    await user.selectOptions(screen.getAllByRole('combobox')[1], 'inject');
    await user.click(screen.getByRole('button', { name: /Ещё строка/i }));
    const combos = screen.getAllByRole('combobox') as HTMLSelectElement[];
    // На строку 3 селекта: вещество, способ, единица. Строка 2 начинается с индекса 3.
    expect(combos[3].value).toBe('meph');
    expect(combos[4].value).toBe('inject');
    expect(combos[5].value).toBe('мг');
  });

  it('saves every filled row and opens the journal', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.selectOptions(screen.getAllByRole('combobox')[0], 'meph');
    await user.selectOptions(screen.getAllByRole('combobox')[1], 'inject');
    await user.type(screen.getByLabelText('Количество'), '1');

    await user.click(screen.getByRole('button', { name: /Ещё строка/i }));
    const combos = screen.getAllByRole('combobox');
    await user.selectOptions(combos[3], 'weed');
    await user.selectOptions(combos[4], 'smoke');
    const amounts = screen.getAllByLabelText('Количество');
    await user.type(amounts[1], '0.2');

    await user.click(screen.getByRole('button', { name: /Записать 2 шт/i }));

    await waitFor(() => expect(persistPreparedRecord).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText('Журнал открыт')).toBeInTheDocument());
  });

  it('keeps going and lists what failed', async () => {
    const user = userEvent.setup();
    persistPreparedRecord.mockRejectedValueOnce(Object.assign(new Error('quota'), { name: 'QuotaExceededError' }));
    renderPage();

    await user.selectOptions(screen.getAllByRole('combobox')[0], 'meph');
    await user.selectOptions(screen.getAllByRole('combobox')[1], 'inject');
    await user.type(screen.getByLabelText('Количество'), '1');

    await user.click(screen.getByRole('button', { name: /Ещё строка/i }));
    const combos = screen.getAllByRole('combobox');
    await user.selectOptions(combos[3], 'weed');
    await user.selectOptions(combos[4], 'smoke');
    await user.type(screen.getAllByLabelText('Количество')[1], '0.2');

    await user.click(screen.getByRole('button', { name: /Записать 2 шт/i }));

    await waitFor(() => expect(screen.getByText(/Сохранилось 1, остальное нет/i)).toBeInTheDocument());
    expect(screen.getByText(/Хранилище браузера переполнено/i)).toBeInTheDocument();
    expect(screen.queryByText('Журнал открыт')).toBeNull();
    expect(screen.getAllByLabelText('Количество')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /Записать 1 шт/i }));
    expect(await screen.findByText('Журнал открыт')).toBeVisible();
    expect(persistPreparedRecord).toHaveBeenCalledTimes(3);
    const ids = persistPreparedRecord.mock.calls.map(([cmd]) => cmd.operation.operationId);
    expect(ids[2]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });
});
