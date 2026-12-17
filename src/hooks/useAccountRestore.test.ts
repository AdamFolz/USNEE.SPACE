import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAccountRestore } from './useAccountRestore';
import { restoreFromServer } from '../services/restoreSync';

vi.mock('../services/restoreSync', () => ({ restoreFromServer: vi.fn(async () => ({ status: 'ok', restored: 0 })) }));
vi.mock('../integrations/account', () => ({ accountTransport: () => ({ initData: 'signed', apiBaseUrl: 'https://test.invalid' }) }));

it('pulls only when enabled and cancels on consent withdrawal', async () => {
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
