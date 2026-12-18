import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAccountRestore } from './useAccountRestore';
import { restoreFromServer } from '../services/restoreSync';

vi.mock('../services/restoreSync', () => ({ restoreFromServer: vi.fn(async () => ({ status: 'ok', restored: 0 })) }));
vi.mock('../integrations/account', () => ({ accountTransport: () => ({ initData: 'signed', apiBaseUrl: 'https://test.invalid' }) }));

it('pulls only when enabled and cancels on consent withdrawal', async () => {
  vi.mocked(restoreFromServer).mockClear();
  const { rerender, unmount } = renderHook((enabled) => useAccountRestore(enabled), { initialProps: false });
  expect(restoreFromServer).not.toHaveBeenCalled();
  rerender(true);
  await waitFor(() => expect(restoreFromServer).toHaveBeenCalledOnce());
  window.dispatchEvent(new Event('online'));
  expect(restoreFromServer).toHaveBeenCalledTimes(2);
  const signal = vi.mocked(restoreFromServer).mock.calls[1][0]?.signal;
  rerender(false);
  expect(signal?.aborted).toBe(true);
  window.dispatchEvent(new Event('online'));
  expect(restoreFromServer).toHaveBeenCalledTimes(2);
  unmount();
});

it('pulls periodically while visible and when returning to the Mini App', async () => {
  vi.mocked(restoreFromServer).mockClear();
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const { unmount } = renderHook(() => useAccountRestore(true));
  try {
    expect(restoreFromServer).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(restoreFromServer).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(restoreFromServer).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(restoreFromServer).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
    visibility.mockRestore();
    vi.useRealTimers();
  }
});
