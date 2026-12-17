import type { EntrySyncRecord } from '../contracts/persistence';
import type { OutboxOperation, SyncAcknowledgement } from '../contracts/sync';
import { accountTransport } from '../integrations/account';
import {
  acknowledgeOutboxOperation,
  claimOutboxOperation,
  failOutboxOperation,
  pauseOutboxOperation,
  resumeAuthBlockedOperations,
  getDueOutboxOperations
} from '../utils/db';

export interface SyncTransportConfig {
  apiBaseUrl: string;
  initData: string;
}

export type SyncRunResult =
  | { status: 'disabled'; processed: 0 }
  | { status: 'offline'; processed: 0 }
  | { status: 'complete'; processed: number }
  | { status: 'paused'; processed: number; errorCode: string };

/**
 * Отказы аутентификации. Общее у них только одно: повтор с той же сессией
 * бесполезен. Причины разные, поэтому код сохраняем как есть и разблокируем
 * только при более новом auth_date в initData.
 */
export const AUTH_ERROR_CODES = [
  'EXPIRED_INIT_DATA',
  'MISSING_INIT_DATA',
  'BAD_SIGNATURE',
  'NO_USER',
  'REPLAY_DETECTED'
] as const;

export function parseTelegramAuthDate(raw: string): number | null {
  try {
    const value = new URLSearchParams(raw).get('auth_date');
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  } catch {
    return null;
  }
}

export function getSyncTransportConfig(): SyncTransportConfig | null {
  return accountTransport();
}

function isAcknowledgement(value: unknown, operation: OutboxOperation): value is SyncAcknowledgement {
  if (!value || typeof value !== 'object') return false;
  const ack = value as Partial<SyncAcknowledgement>;
  return ack.operationId === operation.operationId
    && ack.entityId === operation.entityId
    && ['accepted', 'duplicate', 'rejected', 'conflict'].includes(ack.status ?? '')
    && typeof ack.serverTime === 'string';
}

async function sendOperation(operation: OutboxOperation, config: SyncTransportConfig, signal?: AbortSignal): Promise<SyncAcknowledgement> {
  const response = await fetch(`${config.apiBaseUrl}/api/sync/operations`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Init-Data': config.initData,
      'Idempotency-Key': operation.operationId
    },
    body: JSON.stringify(operation),
    signal
  });

  let body: unknown;
  try { body = await response.json(); }
  catch { throw new Error(response.ok ? 'INVALID_SERVER_RESPONSE' : `HTTP_${response.status}`); }
  if (!response.ok) {
    const errorCode = body && typeof body === 'object' && 'errorCode' in body
      && typeof body.errorCode === 'string'
      ? body.errorCode
      : `HTTP_${response.status}`;
    throw new Error(errorCode);
  }
  if (!isAcknowledgement(body, operation)) throw new Error('INVALID_SERVER_RESPONSE');
  return body;
}

function retryDelayMs(attempt: number): number {
  return Math.min(5 * 60_000, 2_000 * 2 ** Math.min(Math.max(attempt - 1, 0), 7));
}

export async function flushEntryOutbox(options: {
  config?: SyncTransportConfig | null;
  online?: boolean;
  limit?: number;
  signal?: AbortSignal;
} = {}): Promise<SyncRunResult> {
  const online = options.online ?? navigator.onLine;
  if (!online) return { status: 'offline', processed: 0 };
  const config = options.config === undefined ? getSyncTransportConfig() : options.config;
  if (!config) return { status: 'disabled', processed: 0 };

  // Само наличие конфига свежесть не доказывает: Telegram отдаёт одну строку
  // initData всю сессию. Снимаем auth-блокировку только при новом auth_date.
  const nowAuthDate = parseTelegramAuthDate(config.initData);
  if (nowAuthDate !== null) await resumeAuthBlockedOperations(AUTH_ERROR_CODES, nowAuthDate);

  const operations = (await getDueOutboxOperations(new Date().toISOString()))
    .filter((operation) => operation.entityType === 'entry')
    .slice(0, options.limit ?? 20);
  let processed = 0;

  for (const { operationId } of operations) {
    if (options.signal?.aborted) return { status: 'paused', processed, errorCode: 'SYNC_ABORTED' };
    const operation = await claimOutboxOperation(operationId);
    if (!operation) continue;
    if (options.signal?.aborted) return { status: 'paused', processed, errorCode: 'SYNC_ABORTED' };
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const acknowledgement = await sendOperation(operation, config, controller.signal);
      await acknowledgeOutboxOperation(acknowledgement);
      processed += 1;
      if (acknowledgement.status === 'rejected' || acknowledgement.status === 'conflict') {
        return { status: 'paused', processed, errorCode: acknowledgement.errorCode ?? acknowledgement.status.toUpperCase() };
      }
    } catch (error) {
      const reason = error instanceof DOMException
        ? error.name // DOMException: message неинформативен, имя — стабилизированный код
        : error instanceof Error && error.message ? error.message : 'NETWORK_ERROR';
      if ((AUTH_ERROR_CODES as readonly string[]).includes(reason)) {
        await pauseOutboxOperation(operation.operationId, reason, parseTelegramAuthDate(config.initData) ?? undefined);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('usnee:sync-auth-expired', { detail: { errorCode: reason } }));
        }
        return { status: 'paused', processed, errorCode: reason };
      }
      const errorCode = reason;
      const attempt = operation.attempts + 1;
      await failOutboxOperation(operation.operationId, errorCode, new Date(Date.now() + retryDelayMs(attempt)).toISOString());
      return { status: 'paused', processed, errorCode };
    } finally {
      options.signal?.removeEventListener('abort', onOuterAbort);
    }
  }
  return { status: 'complete', processed };
}

export function statusFromAcknowledgement(
  acknowledgement: SyncAcknowledgement,
  existing: EntrySyncRecord
): EntrySyncRecord {
  const state = acknowledgement.status === 'conflict'
    ? 'conflicted'
    : acknowledgement.status === 'rejected'
      ? 'failed'
      : 'synced';
  return {
    ...existing,
    state,
    revision: acknowledgement.revision ?? existing.revision,
    lastSyncedAt: acknowledgement.status === 'accepted' || acknowledgement.status === 'duplicate'
      ? acknowledgement.serverTime
      : existing.lastSyncedAt,
    errorCode: acknowledgement.errorCode
  };
}
