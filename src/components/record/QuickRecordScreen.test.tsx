import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsumptionEntry } from '../../types';
import type { QuickRecordDraft } from '../../domain/record';
import { prepareRecordCommand, persistPreparedRecord } from '../../services/recordPersistence';
import { QuickRecordScreen } from './QuickRecordScreen';

import { AppShell } from '../AppShell';
import { clearFormDraft } from '../../pwa/draftStore';
vi.mock('../PanicButton', () => ({ PanicButton: () => null }));
vi.mock('../SosButton', () => ({ SosButton: () => null }));

const baseDraft: QuickRecordDraft = {
  substanceId: 'meph',
  substanceName: 'Мефедрон',
  methodId: 'inject',
  methodName: 'Инъекция',
  amountInput: '',
  amountUnit: 'мл',
  occurredAt: Date.now(),
  alone: true
};

let entries: ConsumptionEntry[] = [];
let dbEntries: ConsumptionEntry[] = [];

const store = vi.hoisted(() => ({
  refreshEntries: vi.fn().mockResolvedValue(undefined),
  setLastRecordContext: vi.fn()
}));

vi.mock('../../hooks/useQuickRecordDefaults', () => ({
  useQuickRecordDefaults: () => ({ status: 'ready', entries, batch: null, draft: baseDraft })
}));

vi.mock('../../hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));

vi.mock('../../stores/appStore', () => ({
  useAppStore: (selector: (state: typeof store) => unknown) => selector(store)
}));

vi.mock('../../utils/db', () => ({
  getEntries: () => Promise.resolve(dbEntries),
  // Карта мест: getSiteBoard читает справочник и записи; в этом тесте справочник пуст.
  getInjectionSites: () => Promise.resolve([])
}));

vi.mock('../../services/recordPersistence', () => ({
  prepareRecordCommand: vi.fn((draft: QuickRecordDraft) => ({
    entry: {
      substanceId: draft.substanceId,
      substanceName: draft.substanceName,
      methodId: draft.methodId,
      methodName: draft.methodName,
      timestamp: draft.occurredAt,
      dose: Number(draft.amountInput) || 0,
      doseUnit: draft.amountUnit,
      alone: draft.alone,
      injectionSite: undefined
    },
    operation: { operationId: `operation-${draft.amountInput}`, entityId: `entry-${draft.amountInput}` },
    sync: { entityId: `entry-${draft.amountInput}`, operationId: `operation-${draft.amountInput}`, state: 'pending', revision: 0 }
  })),
  persistPreparedRecord: vi.fn(),
  reversePreparedRecord: vi.fn()
}));

const mockedPrepare = vi.mocked(prepareRecordCommand);
const mockedPersist = vi.mocked(persistPreparedRecord);

async function enterAmount(value: string) {
  const amount = screen.getByLabelText('Количество');
  await userEvent.clear(amount);
  await userEvent.type(amount, value);
}

beforeEach(() => {
  entries = [];
  dbEntries = [];
  vi.clearAllMocks();
  mockedPersist.mockResolvedValue('created');
});

describe('QuickRecordScreen one-tap save', () => {
  it('allows returning from an untouched automatically populated form without an unsaved-work prompt', async () => {
    clearFormDraft('quick-record');
    const prior = baseDraft.amountInput;
    baseDraft.amountInput = '1'; // Fixture only; no user input or write.
    try {
      render(<MemoryRouter initialEntries={['/settings']}><AppShell><Routes>
        <Route path="/settings" element={<Link to="/add">Открыть форму</Link>} />
        <Route path="/add" element={<QuickRecordScreen />} />
      </Routes></AppShell></MemoryRouter>);
      fireEvent.click(screen.getByText('Открыть форму'));
      expect(await screen.findByLabelText('Количество')).toHaveValue('1');
      fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
      expect(await screen.findByText('Открыть форму')).toBeVisible();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(mockedPersist).not.toHaveBeenCalled();
    } finally { baseDraft.amountInput = prior; clearFormDraft('quick-record'); }
  });
  it('still protects an explicitly transferred neutral draft that has not been edited on this screen', async () => {
    clearFormDraft('quick-record');
    const prior = baseDraft.notes;
    baseDraft.notes = 'Переданная заметка';
    try {
      render(<MemoryRouter initialEntries={['/settings']}><AppShell><Routes>
        <Route path="/settings" element={<Link to="/add" state={{ notes: 'Переданная заметка' }}>Открыть форму</Link>} />
        <Route path="/add" element={<QuickRecordScreen />} />
      </Routes></AppShell></MemoryRouter>);
      fireEvent.click(screen.getByText('Открыть форму'));
      expect(await screen.findByLabelText('Заметка')).toHaveValue('Переданная заметка');
      fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
      expect(await screen.findByRole('dialog')).toBeVisible();
      expect(mockedPersist).not.toHaveBeenCalled();
    } finally { baseDraft.notes = prior; clearFormDraft('quick-record'); }
  });
  it('returns to the originating screen without posting a neutral draft, and restores it on re-entry', async () => {
    clearFormDraft('quick-record');
    try {
      render(<MemoryRouter initialEntries={['/settings']}><AppShell><Routes>
        <Route path="/settings" element={<Link to="/add">Открыть форму</Link>} />
        <Route path="/add" element={<QuickRecordScreen />} />
      </Routes></AppShell></MemoryRouter>);
      fireEvent.click(screen.getByText('Открыть форму'));
      fireEvent.change(await screen.findByLabelText('Заметка'), { target: { value: 'Нейтральный черновик' } });
      fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Остаться' }));
      expect(screen.getByLabelText('Заметка')).toHaveValue('Нейтральный черновик');
      fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
      fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
      fireEvent.click(await screen.findByText('Открыть форму'));
      expect(await screen.findByLabelText('Заметка')).toHaveValue('Нейтральный черновик');
      fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
      fireEvent.click(screen.getByRole('button', { name: 'Удалить черновик и выйти' }));
      fireEvent.click(await screen.findByText('Открыть форму'));
      expect(await screen.findByLabelText('Заметка')).toHaveValue('');
      expect(mockedPersist).not.toHaveBeenCalled();
    } finally { clearFormDraft('quick-record'); }
  });
  it('exposes bulk entry as a link and keeps manual amount in the selected unit without writing a record', async () => {
    clearFormDraft('quick-record');
    try {
      render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);
      expect(screen.getByRole('link', { name: 'Пачкой' })).toHaveAttribute('href', '/add/bulk');
      const field = screen.getByRole('textbox', { name: 'Количество' });
      expect(field).toHaveAttribute('inputmode', 'decimal');
      expect(screen.getByRole('group', { name: 'Единица' })).toContainElement(screen.getByRole('button', { name: 'мл' }));
      await userEvent.type(field, '1');
      expect(field).toHaveValue('1');
      await userEvent.click(screen.getByRole('button', { name: 'мг' }));
      expect(field).toHaveValue('');
      expect(field).toHaveAccessibleDescription('Единица: мг');
      expect(screen.getByRole('button', { name: 'мг' })).toHaveAttribute('aria-pressed', 'true');
      expect(mockedPersist).not.toHaveBeenCalled();
    } finally { clearFormDraft('quick-record'); }
  });

  it('switches the recording zones with the injection route', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);
    await userEvent.click(screen.getByRole('button', { name: 'Карта мест' }));
    await userEvent.click(screen.getByRole('button', { name: 'В/М' }));
    expect(await screen.findByRole('button', { name: 'Правая ягодица' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'кисти' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'В/В' }));
    expect(screen.getByRole('button', { name: 'Нога справа' })).toBeVisible();
    await userEvent.click(screen.getByText('Области и число записей'));
    expect(screen.getByRole('tab', { name: 'ноги' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'шея' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Правая ягодица' })).not.toBeInTheDocument();
  });

  it('persists immediately on Записать without a review step', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await enterAmount('1');
    await userEvent.click(screen.getByRole('button', { name: /Записать/ }));
    await screen.findByText('Сохранено на устройстве');

    expect(mockedPrepare).toHaveBeenCalledTimes(1);
    expect(mockedPrepare.mock.calls[0][0].amountInput).toBe('1');
    expect(mockedPersist).toHaveBeenCalledTimes(1);
  });

  it('keeps saving fresh data after a failed save and a draft change', async () => {
    mockedPersist.mockRejectedValueOnce(Object.assign(new Error('quota'), { name: 'QuotaExceededError' })).mockResolvedValueOnce('created');
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await enterAmount('1');
    await userEvent.click(screen.getByRole('button', { name: /Записать/ }));
    await screen.findByText(/Хранилище браузера переполнено/);

    await enterAmount('2');
    await userEvent.click(screen.getByRole('button', { name: /Записать/ }));
    await screen.findByText('Сохранено на устройстве');

    expect(mockedPrepare).toHaveBeenCalledTimes(2);
    expect(mockedPrepare.mock.calls[0][0].amountInput).toBe('1');
    expect(mockedPrepare.mock.calls[1][0].amountInput).toBe('2');
    expect(mockedPersist).toHaveBeenCalledTimes(2);
  });

  it('persists exactly once after explicit duplicate acknowledgement', async () => {
    entries = [{
      id: 'recent', substanceId: 'meph', methodId: 'inject', timestamp: baseDraft.occurredAt - 5 * 60_000,
      dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1
    }];
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await enterAmount('1');
    await userEvent.click(screen.getByRole('button', { name: /Записать/ }));
    await screen.findByRole('dialog', { name: 'Похоже на повторную запись' });
    expect(mockedPersist).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Всё равно сохранить' }));
    await screen.findByText('Сохранено на устройстве');
    await waitFor(() => expect(mockedPersist).toHaveBeenCalledTimes(1));
    expect(mockedPrepare).toHaveBeenCalledTimes(1);
  });

  it('rebuilds the last-record context from surviving entries after undo', async () => {
    const survivor: ConsumptionEntry = {
      id: 'older', substanceId: 'meph', substanceName: 'Мефедрон', methodId: 'sniff', methodName: 'Интраназально',
      timestamp: baseDraft.occurredAt - 24 * 60 * 60_000, dose: 100, doseUnit: 'мг',
      methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1
    };
    dbEntries = [survivor];
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await enterAmount('1');
    await userEvent.click(screen.getByRole('button', { name: /Записать/ }));
    await screen.findByText('Сохранено на устройстве');
    store.setLastRecordContext.mockClear();

    await userEvent.click(screen.getByRole('button', { name: /Отменить запись/ }));
    await waitFor(() => expect(store.setLastRecordContext).toHaveBeenCalled());
    expect(store.setLastRecordContext).toHaveBeenCalledWith({
      substanceId: 'meph',
      substanceName: 'Мефедрон',
      methodId: 'sniff',
      methodName: 'Интраназально',
      amountUnit: 'мг',
      injectionSite: undefined
    });
  });
});

describe('record screen layout', () => {
  it('dose is a single editable input without on-screen keypad', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    const dose = screen.getByLabelText('Количество');
    expect(dose.tagName).toBe('INPUT');
    await userEvent.clear(dose);
    await userEvent.type(dose, '2.5');
    expect(dose).toHaveValue('2.5');

    expect(screen.queryByLabelText('Цифровая клавиатура')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '−' })).not.toBeInTheDocument();
  });

  it('guidance stays collapsed under summary until the user expands it', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    const details = screen.getByTestId('method-guidance').querySelector('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByText('Справка по способу')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Справка по способу'));
    expect(details).toHaveAttribute('open');
    expect(screen.getByText(/Используй только свой инструмент/)).toBeInTheDocument();
    expect(screen.getByText('Снижение вреда')).toBeInTheDocument();
  });

  it('save button sits before below-the-fold extras and date field exists', () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    const save = screen.getByRole('button', { name: /Записать/ });
    const time = screen.getByLabelText('Время');
    expect(time).toHaveAttribute('type', 'datetime-local');
    expect(save.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const details = screen.getByTestId('method-guidance').querySelector('details');
    expect(details!.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('unit switch ml/mg resets the amount input', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await userEvent.type(screen.getByLabelText('Количество'), '5');
    await userEvent.click(screen.getByRole('button', { name: 'мг' }));
    expect(screen.getByLabelText('Количество')).toHaveValue('');

    await userEvent.type(screen.getByLabelText('Количество'), '5');
    await userEvent.click(screen.getByRole('button', { name: 'мл' }));
    expect(screen.getByLabelText('Количество')).toHaveValue('');
  });
});

describe('record screen pickers', () => {
  it('method tiles are inline, not hidden in a second sheet', () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    expect(screen.getByRole('group', { name: 'Способ употребления' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Инъекция' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /Способ/ })).not.toBeInTheDocument();
  });

  it('switching method resets the amount and flips the default unit', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await userEvent.type(screen.getByLabelText('Количество'), '5');
    await userEvent.click(screen.getByRole('button', { name: 'Курение' }));
    expect(screen.getByRole('button', { name: 'Курение' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Инъекция' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Количество')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'мг' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('substance sheet opens the searchable list and selects by tap', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await userEvent.click(screen.getByRole('button', { name: /Вещество/ }));
    expect(screen.getByLabelText('Поиск вещества')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Мефедрон/ })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Поиск вещества'), { target: { value: 'меф' } });
    expect(screen.queryByRole('option', { name: /MDMA/ })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Поиск вещества'), { target: { value: '' } });
    await userEvent.click(screen.getByRole('option', { name: /MDMA/ }));
    expect(screen.queryByRole('dialog', { name: 'Выбери вещество' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Вещество/ })).toHaveTextContent('MDMA');
  });

  it('custom substance row keeps the sheet open for the name input', async () => {
    render(<MemoryRouter><QuickRecordScreen /></MemoryRouter>);

    await userEvent.click(screen.getByRole('button', { name: /Вещество/ }));
    await userEvent.click(screen.getByRole('option', { name: 'Свой вариант' }));
    expect(screen.getByLabelText('Название')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Название'), 'жвачка');
    expect(screen.getByRole('option', { name: 'Свой вариант' })).toHaveAttribute('aria-selected', 'true');
  });
});
