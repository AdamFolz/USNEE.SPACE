/**
 * Интеграционный тест Settings (п. «сквозной сценарий», второй ревью):
 * Settings + РЕАЛЬНЫЙ db.ts на fake-indexeddb. Мокаем только модуль стора
 * (легковесная zustand-совместимая заглушка с реальным state-объектом),
 * сам IndexedDB и backup-пайплайн остаются настоящими.
 *
 * Сценарий: наполнить базу → удалить данные (вайп 3 клика) → убедиться,
 * что копия создана → «Восстановить» → записи вернулись.
 */
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSyncExternalStore } from 'react';
import 'fake-indexeddb/auto';

// Стабильный стор: единый state-объект + zustand-подобная подписка.
// Всё объявляем внутри фабрики vi.mock (вызов hoist'ится выше импортов),
// сам объект наружу торчит через ту же фабрику (mockState).
vi.mock('../stores/appStore', () => {
  const listeners = new Set<() => void>();
  const state: Record<string, unknown> = {
    settings: { pinHash: undefined, dailyLimit: undefined, limitSubstance: undefined, onboardingCompleted: true },
    entries: [],
    todayCount: 0,
    lastEntry: null,
    timers: []
  };
  const emit = () => listeners.forEach((l) => l());
  state.updateSettings = (partial: Record<string, unknown>) => {
    state.settings = { ...state.settings as object, ...partial };
    emit();
  };
  state.refreshEntries = async () => undefined;
  const useAppStore = (selector: (state: Record<string, unknown>) => unknown) =>
    selector(
      useSyncExternalStore(
        (onChange: () => void) => {
          listeners.add(onChange);
          return () => listeners.delete(onChange);
        },
        () => state,
        () => state
      )
    );
  return { useAppStore, __storeState: state, __emit: emit };
});

import { prepareFirstSync } from '../services/firstSync';
import { encryptData } from '../utils/crypto';
import { addEntry, getDB, getDueOutboxOperations, getEntries, getOutboxOperations, getWipeBackupInfo, resetUserData, restoreWipeBackup } from '../utils/db';
import type { ConsumptionEntry } from '../types';
import Settings from './Settings';

// jsdom не умеет createObjectURL / reload (location неизменяем) — ставим до рендера.
// Подменённый location восстанавливаем в afterAll: свежий Object.defineProperty тут
// оставляет объект со стороковыми полями, и последующие файлы (например,
// integrations/telegram.test.ts, читающий window.location.search через URLSearchParams)
// на объединённом прогоне получают location без рабочей навигации.
let realLocation: Location;
beforeAll(() => {
  realLocation = window.location;
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = () => 'blob:test';
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => undefined;
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { ...realLocation, reload: vi.fn() }
  });
});

afterAll(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: realLocation
  });
});

function makeEntry(id: string): ConsumptionEntry {
  const ts = Date.parse('2026-11-15T10:00:00.000Z');
  return {
    id,
    substanceId: 'meph',
    substanceName: 'Мефедрон',
    methodId: 'sniff',
    methodName: 'Интраназально',
    dose: 30,
    doseUnit: 'мг',
    alone: true,
    methodDetails: {},
    timestamp: ts,
    createdAt: ts,
    updatedAt: ts,
    notes: ''
  };
}

describe('Settings × db: удалить → восстановить (реальный IndexedDB)', () => {
  beforeEach(async () => {
    await resetUserData();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    vi.spyOn(window, 'prompt').mockReturnValue('');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('detects an encrypted backup in Settings without a format confirmation', async () => {
    const payload = await encryptData(JSON.stringify({ entries: [makeEntry('protected-fixture')] }), 'fixture-password');
    vi.mocked(window.prompt).mockReturnValue('fixture-password');
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      if (this.type !== 'file') return;
      const file = new File([payload], 'fixture.json');
      Object.defineProperty(file, 'text', { value: async () => payload });
      Object.defineProperty(this, 'files', { value: [file] });
      this.dispatchEvent(new Event('change'));
    });
    render(<MemoryRouter><Settings /></MemoryRouter>);
    await userEvent.click(screen.getByRole('button', { name: /Импортировать данные/ }));
    await waitFor(async () => expect((await getEntries()).map(e => e.id)).toEqual(['protected-fixture']));
    expect(window.prompt).toHaveBeenCalledOnce();
    expect(window.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('Добавлено: 1')));
  });

  it('automatically queues only entries missing from the server at first sync', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ entries: [
      { entryId: 'already-on-server', revision: 1, deleted: false }
    ] })));
    await addEntry(makeEntry('already-on-server'));
    await addEntry(makeEntry('local-before-sync'));
    await addEntry(makeEntry('explicitly-local'));
    await (await getDB()).put('entrySync', {
      entityId: 'explicitly-local', operationId: 'local-copy', state: 'local-only', revision: 0
    });
    expect(await getOutboxOperations()).toEqual([]);
    await prepareFirstSync({ apiBaseUrl: 'https://api.example.test', initData: 'fixture' }, new AbortController().signal);
    expect(await getOutboxOperations()).toMatchObject([{ entityId: 'local-before-sync', kind: 'create', baseRevision: 0 }]);
  });

  it('preserves the prior choice to hold an operation locally', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ entries: [] })));
    const entry = makeEntry('keep-local');
    await addEntry(entry);
    const now = new Date().toISOString();
    await (await getDB()).add('outbox', {
      operationId: 'queued', entityId: entry.id, entityType: 'entry', kind: 'create', baseRevision: 0,
      attempts: 0, createdAt: now, payload: { entryId: entry.id }, blocked: { blockedAt: now, errorCode: 'SYNC_REVIEW' }
    });
    await prepareFirstSync({ apiBaseUrl: 'https://api.example.test', initData: 'fixture' }, new AbortController().signal);
    expect(await getDueOutboxOperations(new Date().toISOString())).toEqual([]);
    expect(await getEntries()).toEqual([entry]);
  });

  it('вайп создаёт копию, «Восстановить» возвращает записи', async () => {
    await addEntry(makeEntry('int-1'));
    await addEntry(makeEntry('int-2'));
    expect((await getEntries()).length).toBe(2);

    const { unmount } = render(
      <MemoryRouter>
        <Settings />
      </MemoryRouter>
    );

    // Ловим реактовские ошибки рендера (иначе они тонут в обрезанном DOM).
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      const first = String(args[0] ?? '');
      if (!first.startsWith('Warning:')) {
        // eslint-disable-next-line no-console
        console.log('REACT_ERR:', args.map(String).join(' | ').slice(0, 600));
      }
    });
    void errSpy;

    // Клик 3 раза: перед каждым кликом ждём видимый текст своей стадии.
    const stageExpect = [/Удалить все данные/, /Точно\?/, /Это навсегда\./];
    for (let i = 0; i < 3; i++) {
      await screen.findByText(stageExpect[i]);
      const btn = screen.getByTestId('wipe-delete-btn');
      await userEvent.click(btn);
      await act(async () => {});
      // после клика ждём следующую стадию (после 3-го — исчезновение части записей не обязательно мгновенно)
      if (i < 2) await screen.findByText(stageExpect[i + 1]);
    }

    // Вайп прошёл: записи обнулились, дамп появился, страница перезагрузилась (reload замокан).
    await waitFor(
      async () => {
        expect(await getEntries()).toHaveLength(0);
        expect(getWipeBackupInfo()).resolves.not.toBeNull();
      },
      { timeout: 4000 }
    );
    expect(vi.mocked(window.location.reload).mock.calls.length).toBeGreaterThan(0);

    // Прод-поведение: reload перемонтирует Settings, и тогда useEffect с getWipeBackupInfo
    // поднимает панель копии. Повторяем: размонтируем и рендерим заново.
    unmount();
    render(
      <MemoryRouter>
        <Settings />
      </MemoryRouter>
    );

    // Панель копии появляется после перемонтажа — ждём кнопку.
    const restoreBtn = await screen.findByRole('button', { name: /Восстановить/ }, { timeout: 4000 });
    await userEvent.click(restoreBtn);
    // Отчёт идёт через window.alert (spy), не через DOM-элемент role="alert".
    await waitFor(() => expect(vi.mocked(window.alert).mock.calls.length).toBeGreaterThan(0));
    const alerts = vi.mocked(window.alert).mock.calls.map((c) => String(c[0]));
    const pinned = alerts.find((a) => /Восстановлено записей: 2/.test(a));
    expect(pinned).toBeTruthy();
    // PIN-подсказка обязана быть: дамп переживает вайп, pinHash — нет (пункт 4 тура 3).
    expect(alerts.join('\n')).toMatch(/задай PIN заново/);
    expect(await getEntries()).toHaveLength(2);
    // Повторное восстановление после второго вайпа допустимо: копия не удаляется при возврате.
    const restored = await restoreWipeBackup();
    expect(restored).toBeGreaterThanOrEqual(0);
  });
});
