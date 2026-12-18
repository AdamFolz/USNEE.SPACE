import { renderHook, act } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const flushEntryOutboxMock = vi.fn();
const listeners: Record<string, () => void> = {};

vi.mock('../services/outboxSync', () => ({
  flushEntryOutbox: (...args: unknown[]) => flushEntryOutboxMock(...args)
}));

describe('useOutboxSync', () => {
  beforeEach(() => {
    flushEntryOutboxMock.mockReset();
    flushEntryOutboxMock.mockResolvedValue({ status: 'complete', processed: 0 });
    vi.useFakeTimers();
    // Соседние файлы стабят navigator без снятия (общий воркер): фиксируем onLine сами.
    vi.stubGlobal('navigator', { ...globalThis.navigator, onLine: true });
    Object.keys(listeners).forEach((key) => delete listeners[key]);
  });

  // Файловый уровень: фейковые таймеры и стаб navigator не должны переживать
  // этот файл — воркер общий, соседи (userEvent) виснут на замороженных таймерах.
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does not flush when disabled (no consent)', async () => {
    const { useOutboxSync } = await import('./useOutboxSync');
    renderHook(() => useOutboxSync(false));
    expect(flushEntryOutboxMock).not.toHaveBeenCalled();
  });

  it('flushes once immediately, then on the 30 s tick with an abort signal wired', async () => {
    const { useOutboxSync } = await import('./useOutboxSync');
    renderHook(() => useOutboxSync(true));
    expect(flushEntryOutboxMock).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(flushEntryOutboxMock).toHaveBeenCalledTimes(2);
    const options = flushEntryOutboxMock.mock.calls[0][0] as { signal?: AbortSignal };
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.signal?.aborted).toBe(false);
  });

  it('retries automatic preparation before sending any queued entries', async () => {
    const { useOutboxSync } = await import('./useOutboxSync');
    const prepare = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true);
    renderHook(() => useOutboxSync(true, prepare));
    await act(async () => {});
    expect(prepare).toHaveBeenCalledOnce();
    expect(flushEntryOutboxMock).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(flushEntryOutboxMock).toHaveBeenCalledOnce();
  });

  it('aborts the transport on unmount so the in-flight fetch dies with the component', async () => {
    const { useOutboxSync } = await import('./useOutboxSync');
    const { unmount } = renderHook(() => useOutboxSync(true));
    const captured = flushEntryOutboxMock.mock.calls[0][0] as { signal?: AbortSignal };
    const signal = captured.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(flushEntryOutboxMock).toHaveBeenCalledTimes(1); // cleanup снял интервал
  });
});
