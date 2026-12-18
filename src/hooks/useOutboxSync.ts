import { useEffect } from 'react';
import { flushEntryOutbox } from '../services/outboxSync';

export function useOutboxSync(enabled: boolean, prepare?: (signal: AbortSignal) => Promise<boolean>): void {
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let running = false;

    const flush = async () => {
      if (controller.signal.aborted || running || !navigator.onLine) return;
      running = true;
      try {
        if (prepare && !(await prepare(controller.signal))) return;
        if (!controller.signal.aborted) await flushEntryOutbox({ signal: controller.signal });
      } catch {
        // The next scheduled flush retries local or network failures.
      } finally {
        running = false;
      }
    };
    const onOnline = () => { void flush(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') void flush(); };
    const onOutboxChanged = () => { void flush(); };
    const interval = window.setInterval(() => { void flush(); }, 30_000);

    void flush();
    window.addEventListener('online', onOnline);
    window.addEventListener('usnee:outbox-changed', onOutboxChanged);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('usnee:outbox-changed', onOutboxChanged);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, prepare]);
}
