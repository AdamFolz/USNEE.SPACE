import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptData } from '../utils/crypto';
import { buildBackupExport, markBackupExportStarted } from '../utils/backup';
import Settings from './Settings';

const { getEntries, createObjectURL, persistNotice } = vi.hoisted(() => ({
  persistNotice: { denied: false, dismissed: false, update: vi.fn() },
  getEntries: vi.fn(),
  createObjectURL: vi.fn((..._args: unknown[]): string => 'blob:mock')
}));

vi.mock('../utils/db', () => ({
  getEntries: () => getEntries(),
  resetUserData: vi.fn(async () => undefined),
  importEntriesLocalOnly: vi.fn(),
  purgeWipeBackup: vi.fn(async () => undefined),
  getWipeBackupInfo: vi.fn(async () => null),
  restoreWipeBackup: vi.fn(async () => 0)
}));

vi.mock('../utils/backup', () => ({
  buildBackupExport: vi.fn(async () => ({
    format: 'usnee-export',
    v: 2,
    exportedAt: Date.now(),
    entries: [{ id: 'e1' }],
    entriesByStore: {},
    accounts: [],
    accountSnapshots: []
  })),
  markBackupExportStarted: vi.fn(),
  parseBackupImport: vi.fn((parsed: unknown) => parsed),
  runBackupImport: vi.fn(async () => ({ accepted: 1, applied: 1, skipped: 0, duplicates: 0, perStore: {}, problems: [] })),
  formatImportReport: vi.fn(() => 'Отчёт импорта')
}));

vi.mock('../utils/crypto', () => ({
  hashPin: vi.fn(),
  verifyPin: vi.fn(),
  encryptData: vi.fn(),
  decryptData: vi.fn()
}));

vi.mock('../stores/appStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      settings: { pinHash: undefined, dailyLimit: undefined, limitSubstance: undefined, onboardingCompleted: true,
        storagePersistDenied: persistNotice.denied, storagePersistNoticeDismissed: persistNotice.dismissed },
      updateSettings: persistNotice.update,
      refreshEntries: vi.fn(async () => undefined),
      todayCount: 0
    })
}));

describe('storage advice next to export', () => {
  afterEach(() => {
    persistNotice.denied = false; persistNotice.dismissed = false; persistNotice.update.mockClear();
  });
  it('shows a real refusal next to export; dismissal only hides the advisory', () => {
    persistNotice.denied = true;
    render(<MemoryRouter><Settings /></MemoryRouter>);
    const warning = screen.getByText('Браузер может освободить место за счёт дневника');
    expect(warning.closest('section')).toContainElement(screen.getByRole('button', { name: 'Экспорт данных' }));
    fireEvent.click(screen.getByRole('button', { name: 'Понятно, не показывать' }));
    expect(persistNotice.update).toHaveBeenCalledWith({ storagePersistNoticeDismissed: true });
  });
  it.each([[false, false], [true, true]])('no warning for denied=%s, dismissed=%s', (denied, dismissed) => {
    persistNotice.denied = denied; persistNotice.dismissed = dismissed;
    render(<MemoryRouter><Settings /></MemoryRouter>);
    expect(screen.queryByText('Браузер может освободить место за счёт дневника')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Экспорт данных' })).toBeEnabled();
  });
});

describe('Settings accessible labels and current controls', () => {
  afterEach(() => persistNotice.update.mockClear());

  it('associates the visible labels with the existing form controls', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Settings /></MemoryRouter>);
    const inputs = [
      ['ПАВ для лимита', screen.getByRole('combobox', { name: 'ПАВ для лимита' })],
      ['Лимит записей в день', screen.getByRole('spinbutton', { name: 'Лимит записей в день' })],
      ['Телефон для SOS', screen.getByRole('textbox', { name: 'Телефон для SOS' })]
    ] as const;
    for (const [name, control] of inputs) {
      expect(screen.getByLabelText(name)).toBe(control);
      await user.click(screen.getByText(name, { selector: 'label' }));
      expect(control).toHaveFocus();
    }
    expect(persistNotice.update).not.toHaveBeenCalled();
  });

  it('retains the SOS control and omits the removed exit shortcut instructions', () => {
    render(<MemoryRouter><Settings /></MemoryRouter>);
    expect(screen.getByLabelText('Телефон для SOS')).toBeInTheDocument();
    expect(screen.getByText(/Используется в SOS-кнопке/)).toBeInTheDocument();
    expect(screen.queryByText('Паник-кнопка')).not.toBeInTheDocument();
    expect(screen.queryByText(/Держи 2 секунды в правом верхнем углу/)).not.toBeInTheDocument();
  });

  it('keeps the existing switch keyboard behavior', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Settings /></MemoryRouter>);
    const toggle = screen.getByRole('checkbox', { name: 'Напоминать о перерыве' });
    toggle.focus();
    expect(toggle).not.toBeChecked();
    await user.keyboard(' ');
    expect(persistNotice.update).toHaveBeenCalledTimes(1);
    expect(persistNotice.update).toHaveBeenCalledWith({ reminderBreak: true });
  });
});


function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsText(blob);
  });
}

const makeSpies = () => ({
  alert: vi.spyOn(window, 'alert').mockImplementation(() => undefined),
  prompt: vi.spyOn(window, 'prompt').mockImplementation(() => 'secret-pass')
});

describe('Settings export (SEC: never silently downgrade to plaintext)', () => {
  let spies: ReturnType<typeof makeSpies>;

  beforeEach(() => {
    getEntries.mockResolvedValue([{ id: 'e1' }]);
    vi.mocked(encryptData).mockReset();
    spies = makeSpies();
    createObjectURL.mockClear();
    vi.mocked(markBackupExportStarted).mockClear();
    // jsdom's URL has no createObjectURL — stub it for the download pipeline.
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURL;
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
    // keep jsdom from attempting a real navigation on <a download>
    vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(() => undefined);
    render(
      <MemoryRouter>
        <Settings />
      </MemoryRouter>
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  async function clickExport() {
    const button = await screen.findByRole('button', { name: /Экспорт данных/ });
    await userEvent.click(button);
  }

  it('aborts the export when encryption fails instead of writing plaintext', async () => {
    vi.mocked(encryptData).mockRejectedValueOnce(new Error('crypto.subtle unavailable'));

    await clickExport();
    await waitFor(() => expect(spies.alert).toHaveBeenCalled());

    const message = String(spies.alert.mock.calls[0][0]);
    expect(message).toMatch(/прерван/i);
    // nothing must have been handed to the download pipeline
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(markBackupExportStarted).not.toHaveBeenCalled();
  });

  it('reports a backup read failure without preparing any download', async () => {
    vi.mocked(buildBackupExport).mockRejectedValueOnce(new Error('fixture-read-failure'));
    await clickExport();
    await waitFor(() => expect(spies.alert).toHaveBeenCalledWith(expect.stringContaining('Не удалось завершить')));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(markBackupExportStarted).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Экспорт данных/ })).toBeEnabled();
  });

  it('downloads an encrypted envelope when encryption succeeds', async () => {
    vi.mocked(encryptData).mockResolvedValueOnce('{"format":"usnee-export-aes"}');

    await clickExport();
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));

    expect(spies.alert).not.toHaveBeenCalled();
    expect(markBackupExportStarted).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(await blobText(blob)).toBe('{"format":"usnee-export-aes"}');
  });

  it('cancels the export when the password prompt is dismissed', async () => {
    spies.prompt.mockReturnValue(null);

    await clickExport();
    await waitFor(() => expect(spies.prompt).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: /Экспорт данных/ })).toBeEnabled());
    expect(encryptData).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('does not silently export plaintext when a nonempty password consists of spaces', async () => {
    spies.prompt.mockReturnValue('   ');

    await clickExport();
    await waitFor(() => expect(spies.alert).toHaveBeenCalled());
    expect(encryptData).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('plaintext export only happens when the password field was left empty on purpose', async () => {
    spies.prompt.mockImplementation(() => '');

    await clickExport();
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));

    expect(encryptData).not.toHaveBeenCalled();
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(await blobText(blob)).toContain('"entries"');
  });
});

it('shows Telegram entry before themes and keeps local copies separate', () => {
  render(<MemoryRouter><Settings /></MemoryRouter>);
  expect(screen.getAllByRole('heading')[1]).toHaveTextContent('Синхронизация с Telegram');
  expect(screen.getByRole('link', { name: 'Открыть бота в Telegram' })).toHaveAttribute('href', 'https://t.me/usnee_bot');
  expect(screen.getByRole('button', { name: 'Открыть локальные копии' })).toBeVisible();
  expect(screen.queryByLabelText('Отправлять записи и получать недостающие')).toBeNull();
  expect(screen.getByText(/Серверные данные этой кнопкой не удаляются/)).toBeVisible();
  expect(screen.getByText(/прерывает незавершённые попытки на устройстве/)).toBeVisible();
});


it('keeps focus inside PIN setup and returns it after Escape', async () => {
  const user = userEvent.setup();
  render(<MemoryRouter><Settings /></MemoryRouter>);
  const toggle = screen.getByRole('checkbox', { name: 'PIN-код' });
  await user.click(toggle);
  const dialog = screen.getByRole('dialog', { name: 'Установить PIN' });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  for (let i = 0; i < 15; i++) {
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  }
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Установить PIN' })).not.toBeInTheDocument();
  expect(toggle).toHaveFocus();
});
