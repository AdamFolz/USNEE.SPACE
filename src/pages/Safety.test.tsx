import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addNors } from '../utils/db';
import {
  DEFAULT_EMERGENCY_NUMBER,
  EMERGENCY_NUMBER_REGION_NOTE_RU,
} from '../contracts/safety';
import { Safety } from './Safety';
import type { TimerState } from '../types';

const { storeSettings } = vi.hoisted(() => ({
  storeSettings: { current: {} as { emergencyContact?: string }, timers: [] as TimerState[] },
}));

vi.mock('../utils/db', () => ({ addNors: vi.fn(), getNorsSessions: vi.fn(async () => []) }));
vi.mock('../integrations/analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('../stores/appStore', () => ({
  useAppStore: () => ({ addTimer: (timer: TimerState) => { storeSettings.timers = [...storeSettings.timers.filter(t => t.id !== timer.id), timer]; }, removeTimer: (id: string) => { storeSettings.timers = storeSettings.timers.filter(t => t.id !== id); }, timers: storeSettings.timers, settings: storeSettings.current }),
}));

const mockedAddNors = vi.mocked(addNors);

beforeEach(() => {
  vi.clearAllMocks();
  storeSettings.current = {};
  storeSettings.timers = [];
  mockedAddNors.mockResolvedValue(undefined);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-02T18:00:00'));
});
afterEach(() => vi.useRealTimers());

async function startNors(interval?: string) {
  render(<Safety />);
  if (interval) {
    fireEvent.click(screen.getByRole('button', { name: interval }));
  }
  fireEvent.click(screen.getByRole('button', { name: /Запустить NORS-таймер/ }));
  await act(async () => {});
}

describe('Safety', () => {
  it('shows NORS intervals and local-only disclosure', () => {
    render(<Safety />);
    ['5 мин', '10 мин', '15 мин', '30 мин'].forEach((m) =>
      expect(screen.getByRole('button', { name: m })).toBeInTheDocument()
    );
    expect(screen.getByText(/работает локально на устройстве/)).toBeInTheDocument();
  });

  it('call link uses 112 by default as a plain tel: link, never an auto-call promise', () => {
    render(<Safety />);
    expect(DEFAULT_EMERGENCY_NUMBER).toBe('112');
    const calls = screen.getAllByRole('link', { name: /Позвонить 112/ });
    expect(calls.length).toBeGreaterThan(0);
    calls.forEach((c) => expect(c).toHaveAttribute('href', 'tel:112'));
    expect(screen.queryByRole('link', { name: /103/ })).not.toBeInTheDocument();
    expect(
      screen.queryByText(/мы сами позвоним|отправим SMS|автоматически вызов(ем|ет)/i)
    ).not.toBeInTheDocument();
  });

  it('shows the region note while the default number is used', () => {
    render(<Safety />);
    expect(screen.getByText(EMERGENCY_NUMBER_REGION_NOTE_RU)).toBeInTheDocument();
    expect(EMERGENCY_NUMBER_REGION_NOTE_RU).toContain('112');
  });

  it.each([undefined, '   ', ' 112 ', ' +79990001122 '])('keeps 112 first and distinct from contact (%s) at 0, 1, 3 signs', (contact) => {
    storeSettings.current = { emergencyContact: contact };
    render(<Safety />);
    const emergency = screen.getByRole('link', { name: /Позвонить в экстренную службу/ });
    const timer = screen.getByRole('button', { name: /Запустить NORS-таймер/ });
    const signs = screen.getAllByRole('checkbox');
    for (const control of [timer, signs[0]]) {
      expect(emergency.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    const trusted = screen.queryByRole('link', { name: /Позвонить доверенному контакту/ });
    if (contact?.includes('+')) expect(trusted).toHaveAttribute('href', 'tel:+79990001122');
    else expect(trusted).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Как помочь другу/ }));
    expect(screen.getByText(/^Набери 112/)).toBeInTheDocument();
    expect(screen.getByText(/^Вызови 112/)).toBeInTheDocument();
    let selected = 0;
    for (const count of [0, 1, 3]) {
      while (selected < count) fireEvent.click(signs[selected++]);
      expect(emergency).toBeVisible();
      expect(emergency).toHaveAttribute('href', 'tel:112');
      expect(screen.getByRole('link', { name: 'Позвонить 112' })).toHaveAttribute('href', 'tel:112');
      expect(screen.queryAllByRole('link').filter(a => a.getAttribute('href') !== 'tel:112')).toEqual(trusted ? [trusted] : []);
      expect(screen.getByText(EMERGENCY_NUMBER_REGION_NOTE_RU)).toBeVisible();
    }
    expect(screen.getByText(/^Набирай 112/)).toBeInTheDocument();
    expect(mockedAddNors).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2, 6, 7, 8])('warns without diagnosis on a single emergency sign (%s)', (index) => {
    render(<Safety />);
    expect(screen.getByText(/Отсутствие отметок не исключает/)).toBeVisible();
    fireEvent.click(screen.getAllByRole('checkbox')[index]);
    expect(screen.getByText('Возможна передозировка или другое опасное состояние.')).toBeVisible();
    expect(screen.queryByText('Это передозировка.')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Позвонить 112' })).toHaveAttribute('href', 'tel:112');
  });

  it('does not present anxiety or a substance timer as proof of safety', () => {
    render(<Safety />);
    expect(screen.getByText(/Дыхательное упражнение не заменяет медицинскую помощь/)).toBeVisible();
    expect(screen.getByText(/Таймер не определяет безопасность/)).toBeVisible();
    expect(screen.queryByText(/Это пройдёт/)).not.toBeInTheDocument();
  });

  it('start NORS writes session with chosen interval and shows countdown', async () => {
    await startNors('15 мин');
    expect(mockedAddNors).toHaveBeenCalledWith(
      expect.objectContaining({ checkInInterval: 15, status: 'active' })
    );
    expect(screen.getByText('15:00')).toBeInTheDocument();
    expect(screen.getByText('Интервал: 15 мин')).toBeInTheDocument();
  });

  it('NORS prompt discloses "works only while open, no auto-call" and check-in resets', async () => {
    storeSettings.current = { emergencyContact: '+79990001122' };
    await startNors();
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    const checkIn = screen.getByText('Ты в порядке?');
    expect(checkIn).toBeInTheDocument();
    expect(within(checkIn.parentElement!).getByRole('link', { name: /Позвонить в экстренную службу/ })).toHaveAttribute('href', 'tel:112');
    expect(screen.getByText(/только пока приложение открыто/)).toBeInTheDocument();
    expect(screen.getByText(/не вызывает помощь автоматически/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Да, я ОК/ }));
    await act(async () => {});
    expect(mockedAddNors).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'checked' })
    );
    expect(screen.queryByText('Ты в порядке?')).not.toBeInTheDocument();
  });

  it('emergency modal: instructions and tel:112 link only, even with trusted contact; false alarm closes session', async () => {
    storeSettings.current = { emergencyContact: '+79990001122' };
    await startNors();
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    act(() => {
      vi.advanceTimersByTime(121 * 1000);
    });
    const emergencyHeading = screen.getByText('Проверка пропущена');
    expect(emergencyHeading).toBeInTheDocument();
    expect(within(emergencyHeading.parentElement!).getByRole('link', { name: /Позвонить 112/ })).toHaveAttribute('href', 'tel:112');
    expect(screen.getByText(/не ответил на NORS-проверку/)).toBeInTheDocument();
    expect(screen.getByText(/если нет реакции — вызови 112/i)).toBeInTheDocument();
    screen.getAllByRole('link', { name: /Позвонить 112/ }).forEach((c) =>
      expect(c).toHaveAttribute('href', 'tel:112')
    );
    fireEvent.click(screen.getByRole('button', { name: /ложная тревога/ }));
    await act(async () => {});
    expect(screen.getByRole('button', { name: /Запустить NORS-таймер/ })).toBeInTheDocument();
  });

  it('restores the original deadline after leaving Safety', async () => {
    await startNors('5 мин');
    const before = storeSettings.timers[0].alarmAt;
    act(() => vi.advanceTimersByTime(60_000));
    // Unmount via cleanup and remount using the persisted store timer.
    cleanup();
    render(<Safety />);
    expect(screen.getByText('04:00')).toBeVisible();
    expect(storeSettings.timers[0].alarmAt).toBe(before);
  });

  it('updates the prompt countdown and preserves the new deadline after check-in', async () => {
    await startNors('5 мин');
    act(() => vi.advanceTimersByTime(5 * 60_000));
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.getByText('Осталось: 01:45')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Да, я ОК/ }));
    await act(async () => {});
    expect(storeSettings.timers).toHaveLength(1);
    expect(storeSettings.timers[0].alarmAt).toBe(Date.now() + 5 * 60_000);
    cleanup();
    render(<Safety />);
    expect(screen.getByText('05:00')).toBeVisible();
  });

  it('reports an elapsed deadline after remount without diagnosing or marking symptoms', async () => {
    await startNors('5 мин');
    cleanup();
    act(() => vi.advanceTimersByTime(8 * 60_000));
    render(<Safety />);
    expect(screen.getByText('Проверка пропущена')).toBeVisible();
    expect(screen.getByText(/Состояние человека неизвестно/)).toBeVisible();
    expect(screen.getAllByRole('checkbox').every(cb => !(cb as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /ложная тревога/ }));
    await act(async () => {});
    expect(storeSettings.timers).toHaveLength(0);
    expect(mockedAddNors).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ended' }));
    cleanup();
    render(<Safety />);
    expect(screen.getByRole('button', { name: /Запустить NORS-таймер/ })).toBeVisible();
  });

  it('tapping the call link asks for explicit confirmation with the same number', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<Safety />);
    fireEvent.click(screen.getByRole('link', { name: /Позвонить 112/ }));
    expect(confirmSpy).toHaveBeenCalledWith('Позвонить 112?');
    confirmSpy.mockRestore();
  });
});
