import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Batch, ConsumptionEntry, TimerState } from '../types';
import { ToastProvider } from '../components/ui/Toast';
import { persistPreparedRecord } from '../services/recordPersistence';
import Home from './Home';

const homeState = vi.hoisted(() => ({
  profile: '',
  online: true,
  data: {} as any,
  transport: false,
  snapshot: { entryIds: [] as string[], records: [] as unknown[], operations: [] as unknown[] },
  store: { timers: [] as TimerState[], updateSettings: vi.fn(), refreshEntries: vi.fn(), setLastRecordContext: vi.fn(), settings: { syncConsent: false, syncReconciled: false } }
}));

vi.mock('../integrations/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../integrations/account')>();
  return { ...actual, accountKey: (key: string) => homeState.profile ? `tg:${homeState.profile}:${key}` : actual.accountKey(key) };
});
vi.mock('../hooks/useOnlineStatus', () => ({ useOnlineStatus: () => homeState.online }));
vi.mock('../hooks/useHomeData', () => ({ useHomeData: () => homeState.data }));
vi.mock('../stores/appStore', () => ({ useAppStore: (selector: (state: typeof homeState.store) => unknown) => selector(homeState.store) }));
vi.mock('../services/outboxSync', () => ({ getSyncTransportConfig: () => homeState.transport ? { apiBaseUrl: 'https://example.test', initData: 'fixture' } : null }));
vi.mock('../utils/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/db')>();
  return { ...actual, getDB: vi.fn(async () => ({ transaction: () => ({
    objectStore: (name: string) => ({
      getAllKeys: async () => homeState.snapshot.entryIds,
      getAll: async () => name === 'entrySync' ? homeState.snapshot.records : homeState.snapshot.operations
    }),
    done: Promise.resolve()
  }) })) };
});
vi.mock('../services/recordPersistence', () => ({
  prepareRecordCommand: vi.fn((draft: { substanceId: string; substanceName?: string; methodId: string; methodName?: string; amountInput: string; amountUnit: string; alone: boolean; batchId?: string }) => ({
    entry: {
      substanceId: draft.substanceId, substanceName: draft.substanceName, methodId: draft.methodId,
      methodName: draft.methodName, timestamp: Date.now(), dose: Number(draft.amountInput) || 0,
      doseUnit: draft.amountUnit, alone: draft.alone, injectionSite: undefined
    },
    operation: { operationId: 'op-1', entityId: 'entry-1' },
    sync: { entityId: 'entry-1', operationId: 'op-1', state: 'pending', revision: 0 },
    batchId: undefined, expectedBatchRemaining: undefined, nextBatchRemaining: undefined
  })),
  persistPreparedRecord: vi.fn().mockResolvedValue('created'),
  reversePreparedRecord: vi.fn()
}));

const entry: ConsumptionEntry = {
  id: 'e1', substanceId: 'meph', substanceName: 'Мефедрон', methodId: 'iv', methodName: 'В/в',
  timestamp: Date.now() - 60_000, dose: 20, doseUnit: 'мг', methodDetails: {}, alone: false,
  createdAt: Date.now() - 60_000, updatedAt: Date.now() - 60_000
};
const batch: Batch = {
  id: 'b1', substanceId: 'meph', name: '№014', totalWeight: 360, weightUnit: 'мг',
  solutionVolume: 18, volumeUnit: 'мл', concentration: 20, createdAt: 1, active: true, remaining: 260
};

function Location() { return <div data-testid="location">{useLocation().pathname}</div>; }
function renderHome() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="*" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  );
}

beforeEach(() => {
  homeState.profile = '';
  for (const prefix of ['', 'tg:111:', 'tg:222:']) localStorage.removeItem(prefix + 'usnee-home-week-summary-hidden-v1');
  localStorage.removeItem('usnee-last-backup-at');
  localStorage.removeItem('usnee-backup-banner-dismissed');
  homeState.online = true;
  homeState.transport = false;
  homeState.store.settings = { syncConsent: false, syncReconciled: false };
  homeState.snapshot = { entryIds: [], records: [], operations: [] };
  homeState.store.refreshEntries.mockClear();
  homeState.store.timers = [];
  homeState.data = {
    status: 'ready', entries: [entry], activeBatch: batch, activeSleep: null, activeCheckIn: null,
    errors: {}, reload: vi.fn(), hasLoadedOnce: true
  };
});

describe('Home', () => {
  it('only shows a saved NORS deadline, not a stale database check-in as active monitoring', () => {
    homeState.data.activeCheckIn = { checkInInterval: 5, status: 'active' };
    const { unmount } = renderHome();
    expect(screen.queryByText(/Локальный таймер проверки/)).not.toBeInTheDocument();
    unmount();
    homeState.store.timers = [{ id: 'nors-test', type: 'nors', startedAt: Date.now() - 600_000, durationMinutes: 5, alarmAt: Date.now() - 300_000, active: true, label: 'NORS' }];
    renderHome();
    expect(screen.getByText('НОРС · только на экране безопасности')).toBeVisible();
    expect(screen.getByText('Срок проверки прошёл')).toBeVisible();
  });

  it('does not overlay the diary with a storage persistence advisory', () => {
    Object.assign(homeState.store.settings, { storagePersistDenied: true, storagePersistNoticeDismissed: false });
    renderHome();
    expect(screen.queryByText(/может освободить место за счёт дневника|может выгрузить данные дневника/i)).not.toBeInTheDocument();
  });

  it('shows server-confirmed entry status only after reading an actual acknowledgement', async () => {
    homeState.transport = true;
    homeState.store.settings = { syncConsent: true, syncReconciled: true };
    homeState.snapshot = { entryIds: ['e1'], records: [{ entityId: 'e1', operationId: 'fixture', state: 'synced', revision: 1, lastSyncedAt: '2026-12-01T10:00:00Z' }], operations: [] };
    renderHome();
    expect(await screen.findByText('Синхронизировано')).toBeInTheDocument();
    expect(screen.getByText('Записи основного журнала')).toBeInTheDocument();
  });

  it('shows pending, blocked and offline correctly without presenting an old acknowledgement as current', async () => {
    homeState.transport = true;
    homeState.store.settings = { syncConsent: true, syncReconciled: true };
    const confirmedAt = '2026-12-01T10:00:00Z';
    const metadata = { entityId: 'e1', operationId: 'fixture', state: 'pending', revision: 1, lastSyncedAt: confirmedAt };
    const operation = { entityId: 'e1', operationId: 'fixture', entityType: 'entry' };
    homeState.snapshot = { entryIds: ['e1'], records: [metadata], operations: [operation] };
    renderHome();
    expect(await screen.findByText(/Ждёт отправки/)).toBeInTheDocument();
    expect(screen.queryByText('Синхронизировано')).not.toBeInTheDocument();
    homeState.snapshot = { entryIds: ['e1'], records: [{ ...metadata, state: 'failed' }], operations: [{ ...operation, blocked: { errorCode: 'EXPIRED_INIT_DATA' } }] };
    fireEvent(window, new Event('usnee:sync-changed'));
    expect(await screen.findByText(/Отправка остановлена/)).toBeInTheDocument();
    expect(screen.queryByText('Синхронизировано')).not.toBeInTheDocument();
    expect(screen.getByText(/Подтверждённое сервером изменение/).querySelector('time')).toHaveAttribute('datetime', confirmedAt);
  });

  it('does not imply server confirmation for a local or partly synced diary', async () => {
    homeState.transport = true;
    homeState.store.settings = { syncConsent: true, syncReconciled: true };
    homeState.snapshot = { entryIds: ['e1', 'e2'], records: [{ entityId: 'e1', operationId: 'fixture', state: 'synced', revision: 1, lastSyncedAt: '2026-12-01T10:00:00Z' }], operations: [] };
    renderHome();
    expect(await screen.findByText(/Подтверждённое сервером изменение/)).toBeInTheDocument();
    expect(screen.getByText('Сохранено на устройстве')).toBeInTheDocument();
    expect(screen.queryByText('Синхронизировано')).not.toBeInTheDocument();
  });

  it('renders loading without false empty states', () => {
    homeState.data = { ...homeState.data, status: 'loading', hasLoadedOnce: false, entries: [], activeBatch: null };
    renderHome();
    expect(screen.getByRole('status', { name: 'Загрузка главного экрана' })).toBeInTheDocument();
    expect(screen.queryByText('Активной партии нет')).not.toBeInTheDocument();
    expect(screen.queryByText('Пока пусто')).not.toBeInTheDocument();
  });

  it('renders existing entries even while the first load flag is still false', () => {
    homeState.data = { ...homeState.data, status: 'loading', hasLoadedOnce: false };
    renderHome();
    expect(screen.queryByRole('status', { name: 'Загрузка главного экрана' })).not.toBeInTheDocument();
    expect(screen.getByText('Мефедрон')).toBeInTheDocument();
    expect(screen.getByText('Сводка')).toBeInTheDocument();
    expect(screen.queryByText('Пока пусто')).not.toBeInTheDocument();
  });

  it('keeps the previous home frame while a later reload is in flight', () => {
    homeState.data = { ...homeState.data, status: 'loading', hasLoadedOnce: true };
    renderHome();
    expect(screen.queryByRole('status', { name: 'Загрузка главного экрана' })).not.toBeInTheDocument();
    expect(screen.getByText('Мефедрон')).toBeInTheDocument();
  });

  it('renders real solution balance in ml and mg with the last entry', () => {
    renderHome();
    expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent?.trim() === '13 мл')).toBeInTheDocument();
    expect(screen.getByText(/≈ 260 мг/)).toBeInTheDocument();
    expect(screen.getByText('Мефедрон')).toBeInTheDocument();
  });

  it('renders a clean first-record empty state', () => {
    homeState.data = { ...homeState.data, entries: [], activeBatch: null };
    renderHome();
    expect(screen.getByText('Пока пусто')).toBeInTheDocument();
    expect(screen.getByText(/сделать первую запись/)).toBeInTheDocument();
    expect(screen.queryByText('Партии пока нет')).not.toBeInTheDocument();
    expect(screen.queryByText('Записей пока нет')).not.toBeInTheDocument();
    expect(screen.queryByText('Сводка')).not.toBeInTheDocument();
  });

  it('keeps an active batch visible on the first-record empty state', () => {
    homeState.data = { ...homeState.data, entries: [] };
    renderHome();
    expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent?.trim() === '13 мл')).toBeInTheDocument();
    expect(screen.getByText(/сделать первую запись/)).toBeInTheDocument();
  });

  it('renders offline and low-batch states', () => {
    homeState.online = false;
    homeState.data = { ...homeState.data, activeBatch: { ...batch, remaining: 72 } };
    renderHome();
    expect(screen.getByText(/Нет сети · данные доступны/)).toBeInTheDocument();
    expect(screen.getByText('Заканчивается')).toBeInTheDocument();
    expect(screen.getByText('Работа без сети')).toBeInTheDocument();
  });

  it('leaves record creation to the central navigation action', () => {
    renderHome();
    expect(screen.queryByRole('button', { name: 'Записать' })).toBeNull();
  });

  it('repeats the last entry in one tap', async () => {
    renderHome();
    await userEvent.click(screen.getByRole('button', { name: /Повторить/ }));
    await waitFor(() => expect(vi.mocked(persistPreparedRecord)).toHaveBeenCalledTimes(1));
    expect(homeState.store.setLastRecordContext).toHaveBeenCalled();
    expect(screen.getByText('Записано')).toBeInTheDocument();
  });

  it('shows a partial local-data error without hiding available content', () => {
    homeState.data = { ...homeState.data, status: 'partial-error', errors: { sleep: 'unavailable' } };
    renderHome();
    expect(screen.getByText('Часть локальных данных недоступна')).toBeInTheDocument();
    expect(screen.getByText(/≈ 260 мг/)).toBeInTheDocument();
  });

  it('shows a full load error with retry and keeps the home frame', async () => {
    const reload = vi.fn();
    homeState.data = {
      ...homeState.data,
      status: 'error',
      entries: [],
      activeBatch: null,
      errors: { entries: 'fail', batch: 'fail', sleep: 'fail', checkIn: 'fail' },
      reload
    };
    renderHome();
    expect(screen.getByText('Что-то пошло не так')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Попробовать ещё раз' }));
    expect(reload).toHaveBeenCalled();
    expect(screen.getByText('USNEE')).toBeInTheDocument();
  });

  it('keeps the last entry visible when a later entries read fails', () => {
    homeState.data = { ...homeState.data, status: 'partial-error', errors: { entries: 'unavailable' } };
    renderHome();
    expect(screen.getByText('Мефедрон')).toBeInTheDocument();
    expect(screen.queryByText('Журнал не читается')).not.toBeInTheDocument();
  });
});

describe('P14: local home overview preference', () => {
  const preference = 'usnee-home-week-summary-hidden-v1';

  async function openOverview() {
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Настроить состав обзора' });
    button.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const checkbox = screen.getByRole('checkbox', { name: 'Показывать сводку' });
    return { user, checkbox };
  }

  it('hides and restores only the summary by keyboard, retains records and saves after remount', async () => {
    const { unmount } = renderHome();
    const { user, checkbox } = await openOverview();
    expect(checkbox).toBeChecked();
    checkbox.focus();
    await user.keyboard(' ');
    expect(screen.queryByRole('heading', { name: 'Сводка' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Экстренно' })).toBeVisible();
    expect(screen.getByRole('button', { name: /Последняя запись:.*Открыть журнал/ })).toBeVisible();
    expect(homeState.data.entries).toEqual([entry]);
    expect(localStorage.getItem(preference)).toBe('1');
    unmount();

    const reopened = renderHome();
    expect(screen.queryByRole('heading', { name: 'Сводка' })).not.toBeInTheDocument();
    const reset = (await openOverview()).user;
    expect(screen.getByRole('checkbox', { name: 'Показывать сводку' })).not.toBeChecked();
    const resetButton = screen.getByRole('button', { name: 'Сбросить состав обзора' });
    resetButton.focus();
    await reset.keyboard('{Enter}');
    expect(screen.getByRole('heading', { name: 'Сводка' })).toBeVisible();
    expect(localStorage.getItem(preference)).toBeNull();
    reopened.unmount();
    renderHome();
    expect(screen.getByRole('heading', { name: 'Сводка' })).toBeVisible();
  });

  it('reads and writes the preference only in the selected profile namespace', async () => {
    homeState.profile = '111';
    const a = renderHome();
    const { user, checkbox } = await openOverview();
    await user.click(checkbox);
    expect(localStorage.getItem('tg:111:' + preference)).toBe('1');
    expect(localStorage.getItem('tg:222:' + preference)).toBeNull();
    expect(localStorage.getItem(preference)).toBeNull();
    a.unmount();

    homeState.profile = '222';
    const b = renderHome();
    expect(screen.getByRole('heading', { name: 'Сводка' })).toBeVisible();
    b.unmount();
    homeState.profile = '';
    const local = renderHome();
    expect(screen.getByRole('heading', { name: 'Сводка' })).toBeVisible();
    local.unmount();
    homeState.profile = '111';
    renderHome();
    expect(screen.queryByRole('heading', { name: 'Сводка' })).not.toBeInTheDocument();
  });

  it('defaults to visible and preserves core functions when the storage is unavailable', async () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('unavailable'); });
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    try {
      renderHome();
      expect(screen.getByRole('heading', { name: 'Сводка' })).toBeVisible();
      const { user, checkbox } = await openOverview();
      await user.click(checkbox);
      expect(screen.queryByRole('heading', { name: 'Сводка' })).not.toBeInTheDocument();
      expect(screen.getByText(/Сохранять настройку не удалось/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Повторить' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Экстренно' })).toBeVisible();
    } finally { read.mockRestore(); write.mockRestore(); }
  });

  it('keeps the previous saved preference if reset cannot be persisted and reports the failure', async () => {
    localStorage.setItem(preference, '1');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('unavailable'); });
    try {
      const current = renderHome();
      const { user } = await openOverview();
      await user.click(screen.getByRole('button', { name: 'Сбросить состав обзора' }));
      expect(screen.getByRole('heading', { name: 'Сводка' })).toBeVisible();
      expect(screen.getByText(/Сохранять настройку не удалось/)).toBeVisible();
      current.unmount();
      renderHome();
      expect(screen.queryByRole('heading', { name: 'Сводка' })).not.toBeInTheDocument();
      expect(localStorage.getItem(preference)).toBe('1');
    } finally { remove.mockRestore(); }
  });

  it('can dismiss the existing backup advisory for this screen if localStorage write fails', async () => {
    localStorage.setItem('usnee-last-backup-at', String(Date.now() - 15 * 86_400_000));
    renderHome();
    const user = userEvent.setup();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable'); });
    try {
      await user.click(screen.getByRole('button', { name: 'Позже' }));
      expect(screen.queryByText(/Последняя отметка экспорта/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Экстренно' })).toBeVisible();
    } finally { write.mockRestore(); }
  });
});
