import { RefreshCw, WifiOff } from 'lucide-react';
import type { SyncState } from '../../contracts';
import { StatusBadge } from '../ui';

export interface SyncStatusProps {
  online: boolean;
  state: SyncState;
  pendingCount?: number;
  lastConfirmedAt?: string;
  onRetry?: () => void;
}

const labels: Record<SyncState, string> = {
  'local-only': 'Сохранено на устройстве',
  pending: 'Ждёт отправки',
  syncing: 'Ждёт отправки',
  synced: 'Синхронизировано',
  failed: 'Не удалось синхронизировать',
  conflicted: 'Не удалось синхронизировать',
  blocked: 'Не удалось синхронизировать'
};

const tones = {
  'local-only': 'offline', pending: 'pending', syncing: 'pending', synced: 'synced', failed: 'failed', conflicted: 'warning', blocked: 'warning'
} as const;

export function SyncStatus({ online, state, pendingCount = 0, lastConfirmedAt, onRetry }: SyncStatusProps) {
  const effectiveState: SyncState = online ? state : 'local-only';
  const label = online ? labels[effectiveState === 'pending' && pendingCount === 0 ? 'local-only' : effectiveState] : 'Нет сети · данные доступны';
  return (
    <div role="status" aria-live="polite" className="flex flex-wrap items-center justify-end gap-2">
      <StatusBadge tone={online ? tones[effectiveState] : 'offline'}>
        {!online && <WifiOff className="h-3 w-3" aria-hidden="true" />}
        {label}{pendingCount > 0 ? ` · ${pendingCount}` : ''}
      </StatusBadge>
      {online && state === 'synced' && <span className="text-caption text-usnee-text3">Записи основного журнала</span>}
      {online && state === 'conflicted' && <span className="text-caption text-usnee-text3">Требуется проверить данные</span>}
      {online && state === 'blocked' && <span className="text-caption text-usnee-text3">Отправка остановлена — проверь настройки</span>}
      {lastConfirmedAt && Number.isFinite(Date.parse(lastConfirmedAt)) && (
        <span className="text-caption text-usnee-text3">Подтверждённое сервером изменение: <time dateTime={lastConfirmedAt}>{new Date(lastConfirmedAt).toLocaleString('ru-RU')}</time></span>
      )}
      {state === 'failed' && <span className="sr-only">Данные сохранены на устройстве.</span>}
      {state === 'failed' && onRetry && (
        <button type="button" onClick={onRetry} className="inline-flex min-h-12 items-center gap-1 rounded-md px-3 text-xs font-bold text-usnee-danger focus-visible:ring-2 focus-visible:ring-usnee-focus">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Повторить
        </button>
      )}
    </div>
  );
}
