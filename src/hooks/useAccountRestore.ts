import { useEffect } from 'react';
import { accountTransport } from '../integrations/account';
import { restoreFromServer } from '../services/restoreSync';

export function useAccountRestore(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let running = false;
    const pull = async () => {
      const config = accountTransport();
      if (!config || !navigator.onLine || running || controller.signal.aborted) return;
      running = true;
      try {
        const result = await restoreFromServer({ config, signal: controller.signal });
        if (result.status === 'ok' && !controller.signal.aborted &&
            result.restored + result.restoredBatches + result.restoredMovements > 0) {
          window.dispatchEvent(new Event('usnee:restored'));
        }
      } catch {
        // Keep local data accessible if IndexedDB or the network is unavailable.
      } finally {
        running = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    const interval = window.setInterval(onVisible, 60_000);
    void pull();
    window.addEventListener('online', pull);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('online', pull);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);
}
