import { chooseModel, useMapModel } from '../components/record/mapPreference';
import { registerTelegramBackHandler } from '../integrations/telegram';
import { ThemeCatalog } from '../components/ThemeCatalog';
import { DiaryRoadmap } from '../components/DiaryRoadmap';
import { accountId, telegramLaunch } from '../integrations/account';
import { getAnalyticsConsent, setAnalyticsConsent, subscribeAnalyticsConsent } from '../integrations/analytics';
import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '../stores/appStore';
import { resetUserData, purgeWipeBackup, getWipeBackupInfo, restoreWipeBackup, getOutboxOperations, getEntryById, resumeBlockedOutboxOperation, discardBlockedOutboxOperations, getEntrySyncRecords } from '../utils/db';
import { formatCountRu } from '../utils/pluralize';
import { hashPin, verifyPin, encryptData } from '../utils/crypto';
import { buildBackupExport, markBackupExportStarted, readBackupImport, runBackupImport, formatImportReport } from '../utils/backup';
import { SUBSTANCES } from '../constants/substances';
import { AUTH_ERROR_CODES, getSyncTransportConfig } from '../services/outboxSync';
import {
  UserRound,
  CloudUpload,
  CloudOff,
  Shield,
  Trash2,
  Download,
  Bell,
  TrendingUp,
  Info,
  AlertTriangle,
  ChevronRight,
  Lock,
  Unlock,
  Phone
} from 'lucide-react';
import { BookOpen } from 'lucide-react';
import { Button, InlineNotice, Surface } from '../components/ui';
import { isLikelyIOS } from '../utils/storagePersist';
import { DEFAULT_EMERGENCY_NUMBER, EMERGENCY_NUMBER_REGION_NOTE_RU } from '../contracts/safety';

export default function Settings() {
  const navigate = useNavigate();
  const analyticsAllowed = useSyncExternalStore(subscribeAnalyticsConsent, getAnalyticsConsent);
  const [consentSaveFailed, setConsentSaveFailed] = useState(false);
  const model = useMapModel();
  const [modelError,setModelError]=useState(false);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const refreshEntries = useAppStore((s) => s.refreshEntries);
  const todayCount = useAppStore((s) => s.todayCount);

  const [pinModal, setPinModal] = useState(false);
  useEffect(() => pinModal ? registerTelegramBackHandler(() => setPinModal(false)) : undefined, [pinModal]);
  const pinDialogRef = useRef<HTMLDivElement>(null);
  const [pinStep, setPinStep] = useState<'new' | 'confirm' | 'verify'>('new');
  const [pinNew, setPinNew] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinError, setPinError] = useState('');

  useEffect(() => {
    const modal = pinDialogRef.current;
    if (!pinModal || !modal) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const buttons = () => Array.from(modal.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    (buttons()[0] ?? modal).focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPinModal(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = buttons();
      const first = items[0] ?? modal;
      const last = items[items.length - 1] ?? modal;
      const active = document.activeElement;
      if (!modal.contains(active) || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [pinModal]);
  const [deleteError, setDeleteError] = useState('');
  const [wipeBackupAt, setWipeBackupAt] = useState<number | null>(null);

  // Коды, при которых повтор той же операции гарантированно даёт тот же ответ сервера.
  const TERMINAL_BLOCKED_CODES = [...AUTH_ERROR_CODES, 'STALE_REVISION', 'REVISION_MISMATCH', 'OWNERSHIP', 'MALFORMED_OPERATION', 'ALREADY_EXISTS', 'DELETED', 'NOT_FOUND'];
  const DIVERGED_COUNT_FORMS: [string, string, string] = ['запись', 'записи', 'записей'];

  const [deleteStage, setDeleteStage] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [wipeBackupRefreshKey, setWipeBackupRefreshKey] = useState(0);
  const [blockedOps, setBlockedOps] = useState<{ operation: import('../contracts/sync').OutboxOperation; entryName: string }[]>([]);
  const [divergedCount, setDivergedCount] = useState(0);
  const [syncAuthErrorCode, setSyncAuthErrorCode] = useState<string | null>(null);

  useEffect(() => {
    const onExpired = (event: Event) => {
      const detail = (event as CustomEvent<{ errorCode?: string }>).detail;
      setSyncAuthErrorCode(detail?.errorCode ?? null);
    };
    window.addEventListener('usnee:sync-auth-expired', onExpired);
    return () => window.removeEventListener('usnee:sync-auth-expired', onExpired);
  }, []);

  useEffect(() => {
    refreshEntries();
  }, [refreshEntries]);

  useEffect(() => {
    getWipeBackupInfo().then((info) => setWipeBackupAt(info?.wipedAt ?? null)).catch(() => {});
  }, [wipeBackupRefreshKey]);

  useEffect(() => {
    if (settings.syncConsent !== true) { setBlockedOps([]); setDivergedCount(0); return; }
    let cancelled = false;
    const refresh = async () => {
      try {
        const ops = (await getOutboxOperations()).filter((op) => op.blocked && op.entityType === 'entry');
        const decorated = await Promise.all(ops.map(async (op) => {
          const entry = await getEntryById(op.entityId);
          return { operation: op, entryName: entry?.substanceName || entry?.methodId || op.entityId.slice(0, 8) };
        }));
        const records = await getEntrySyncRecords();
        const diverged = records.filter((r) => r.divergedAt).length;
        if (!cancelled) { setBlockedOps(decorated); setDivergedCount(diverged); }
      } catch { if (!cancelled) { setBlockedOps([]); setDivergedCount(0); } }
    };
    void refresh();
    window.addEventListener('usnee:sync-changed', refresh);
    window.addEventListener('usnee:outbox-changed', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('usnee:sync-changed', refresh);
      window.removeEventListener('usnee:outbox-changed', refresh);
    };
  }, [settings.syncConsent]);

  const handleResumeBlocked = async (operationId: string) => {
    await resumeBlockedOutboxOperation(operationId);
  };

  const handleDiscardBlocked = async (operation: import('../contracts/sync').OutboxOperation) => {
    await discardBlockedOutboxOperations(operation.entityType, operation.entityId);
  };

  const handlePinDigit = async (d: string, isConfirm: boolean) => {
    if (pinStep === 'verify') {
      const next = pinNew + d;
      setPinNew(next);
      if (next.length === 4) {
        const ok = await verifyPin(next, settings.pinHash ?? '');
        if (ok) {
          updateSettings({ pinHash: undefined });
          setPinModal(false);
          setPinNew('');
          setPinStep('new');
          setPinError('');
        } else {
          setPinError('Неверный PIN');
          setTimeout(() => {
            setPinNew('');
            setPinError('');
          }, 800);
        }
      }
      return;
    }
    const target = isConfirm ? pinConfirm : pinNew;
    if (target.length >= 4) return;
    const next = target + d;
    if (isConfirm) {
      setPinConfirm(next);
      if (next.length === 4) {
        if (next === pinNew) {
          updateSettings({ pinHash: await hashPin(next) });
          setPinModal(false);
          setPinNew('');
          setPinConfirm('');
          setPinStep('new');
          setPinError('');
        } else {
          setPinError('PIN не совпадает. Попробуй ещё раз.');
          setTimeout(() => {
            setPinConfirm('');
            setPinError('');
          }, 800);
        }
      }
    } else {
      setPinNew(next);
      if (next.length === 4) {
        setPinStep('confirm');
      }
    }
  };

  const handlePinBack = (isConfirm: boolean) => {
    if (isConfirm) {
      setPinConfirm(pinConfirm.slice(0, -1));
    } else {
      setPinNew(pinNew.slice(0, -1));
    }
    setPinError('');
  };

  const openPinModal = () => {
    setPinNew('');
    setPinConfirm('');
    setPinStep('new');
    setPinError('');
    setPinModal(true);
  };

  const togglePin = () => {
    if (settings.pinHash) {
      // BUG-002: отключение PIN требует подтверждения текущим PIN
      setPinNew('');
      setPinConfirm('');
      setPinStep('verify');
      setPinError('');
      setPinModal(true);
    } else {
      openPinModal();
    }
  };

  const handleDeleteData = async () => {
    if (deleteStage < 2) {
      setDeleteStage(deleteStage + 1);
      return;
    }
    setDeleteError('');
    try {
      await resetUserData();
      window.location.reload();
    } catch (err) {
      setDeleteStage(0);
      const msg = (err as Error)?.message ?? '';
      if (msg.startsWith('WIPE_BACKUP_WRITE_FAILED')) {
        // Шаг 2: копию сохранить не удалось. Прямой выход из тупика квоты — стереть без копии.
        if (window.confirm('Копию сохранить не удалось (хранилище переполнено?). Стереть данные без копии?\n\nВнимание: откат после удаления будет НЕдоступен. Перед продолжением лучше сначала сделать экспорт в файл.')) {
          try {
            await resetUserData({ forceWithoutBackup: true });
            window.location.reload();
          } catch {
            setDeleteError('Не удалось завершить очистку. Проверь данные и настройки после перезапуска.');
          }
        }
        // Отказ от второго диалога — данные не тронуты, состояние кнопки сброшено выше.
        return;
      }
      setDeleteError(
        'Не удалось завершить очистку. Проверь данные и настройки после перезапуска.'
      );
    }
  };

  const handleRestoreWipeBackup = async () => {
    try {
      const restored = await restoreWipeBackup();
      setWipeBackupAt(null);
      setWipeBackupRefreshKey((k) => k + 1);
      window.alert(restored > 0 ? `Восстановлено записей: ${restored}` : 'Нет новых данных для восстановления.');
      if (restored > 0 && !settings.pinHash) {
        // PIN-хэш не входит в дамп (это не утечка через экспорт/копию) — после вайпа блокировки нет.
        window.alert('Блокировка PIN снята (хэш PIN не переносится копией) — задай PIN заново в Настройках, если нужна защита.');
      }
      window.location.reload();
    } catch {
      window.alert('Не удалось восстановить данные. Проверь свободное место и версию приложения.');
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const password = window.prompt('Введи пароль для шифрования. Пустое поле + OK скачает открытый JSON без защиты. Отмена ничего не скачивает.');
      if (password === null) return;
      if (password !== '' && !password.trim()) {
        window.alert('Пароль состоит только из пробелов. Экспорт прерван.');
        return;
      }
      const file = await buildBackupExport({
        ...settings,
        pinHash: undefined,
        dataExportPassword: undefined
      });
      let content = JSON.stringify(file, null, 2);
      if (password && password.trim()) {
        try {
          content = await encryptData(content, password);
        } catch {
          // SEC: never downgrade a requested encrypted export to plaintext without explicit consent.
          window.alert(
            'Не удалось зашифровать экспорт (WebCrypto недоступен). Экспорт прерван — данные НЕ сохранены в открытом виде. Открой приложение по HTTPS и повтори.'
          );
          return;
        }
      }
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `usnee-export-${new Date().toISOString().slice(0, 10)}.json`;
      try {
        document.body.appendChild(a);   // Safari/ iOS: элемент обязан быть в DOM на момент клика
        a.click();
        markBackupExportStarted(file);
      } finally {
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000); // отзыв после запуска скачивания
      }
    } catch {
      window.alert('Не удалось завершить подготовку или запуск экспорта. Проверь папку загрузок и повтори при необходимости.');
    } finally {
      setExporting(false);
    }
  };

  const syncConfig = getSyncTransportConfig();
  const digits = ['1','2','3','4','5','6','7','8','9','0'];

  const deleteLabels = ['Удалить все данные', 'Точно?', 'Это навсегда.'];
  const deleteColors = [
    'bg-usnee-surface text-usnee-danger',
    'bg-usnee-warning text-usnee-bg',
    'bg-usnee-danger text-white'
  ];

  return (
    <div className="space-y-6 pb-8">
      <h1 className="text-2xl font-bold text-usnee-text">Настройки</h1>
      <Surface className="p-4">
        <label className="block font-bold">Модель карты мест
          <select className="mt-2 min-h-12 w-full rounded-lg bg-usnee-bg px-3 text-base" value={model ?? ''}
            onChange={e=>setModelError(!chooseModel(e.target.value==='solid'?'solid':e.target.value==='outline'?'outline':null))}>
            <option value="">По умолчанию</option><option value="solid">Силуэт</option><option value="outline">Контур</option>
          </select>
        </label>
        <p className="mt-2 text-sm text-usnee-text2">Для журнала и формы записи на этом устройстве.</p>
        {modelError && <p role="alert">Не удалось сохранить выбор.</p>}
      </Surface>
      <Surface className="p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-usnee-surface2 text-usnee-text2">
            {syncConfig ? <CloudUpload className="h-5 w-5" /> : <CloudOff className="h-5 w-5" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-title-md">Синхронизация с Telegram</h2>
            <p className="mt-1 text-body-sm text-usnee-text2">
              {!syncConfig
                ? accountId()
                  ? 'Сеанс Telegram недоступен. Закрой приложение и войди заново через Telegram.'
                  : telegramLaunch()
                    ? 'Открыт локальный дневник. Закрой приложение, открой его заново и выбери «Войти через Telegram».'
                    : 'Открыт локальный дневник. В меню бота нажми «Открыть», затем выбери «Войти через Telegram».'
                : settings.syncConsent === true
                  ? syncAuthErrorCode ? 'Приостановлена. Войди заново через Telegram.' : 'Включена для текущего аккаунта Telegram.'
                  : 'Выключена. Чтобы включить, разреши обмен записями ниже.'}
            </p>
          </div>
        </div>
        {!accountId() && (
          <>
            <p className="mt-3 text-body-sm text-usnee-text2">
              При первом входе синхронизация аккаунта включится автоматически. Локальные записи останутся на устройстве. Для переноса экспортируй их здесь и импортируй после входа.
            </p>
            {!telegramLaunch() && import.meta.env.MODE !== 'p1' && (
              <a className="mt-3 flex min-h-11 items-center justify-center rounded-lg bg-usnee-surface2 font-semibold text-usnee-text"
                href="https://t.me/usnee_bot" target="_blank" rel="noopener noreferrer">Открыть бота в Telegram</a>
            )}
          </>
        )}
        {syncConfig && (
          <label className="mt-3 flex items-center justify-between gap-3 border-t border-usnee-surface2 pt-3">
            <span className="text-body-sm text-usnee-text">Отправлять записи и получать недостающие</span>
            <input
              type="checkbox"
              className="h-5 w-5 accent-[var(--usnee-brand,#6C7CFF)]"
              checked={settings.syncConsent === true}
              onChange={(event) => updateSettings({ syncConsent: event.target.checked })}
            />
          </label>
        )}
        {syncConfig && settings.syncConsent === true && (
          <p className="mt-2 text-caption text-usnee-text3">
            Записи отправляются автоматически. Недостающие записи загружаются при открытии приложения, возвращении сети и пока приложение открыто. Правки на другом устройстве не заменяют местные записи.
          </p>
        )}
        {syncConfig && settings.syncConsent === true && (
          <p className="mt-2 text-caption text-usnee-text2">
            На сервер в EU отправляются записи дневника, связанные с Telegram-аккаунтом. Отзыв согласия останавливает новые отправки, уже переданные записи остаются на сервере. Партии и другие данные пока не синхронизируются. PIN на сервер не передаётся.
          </p>
        )}
        {syncConfig && settings.syncConsent === true && divergedCount > 0 && (
          <p className="mt-2 text-caption text-usnee-text3">
            Записей, расходящихся с сервером (изменения оставлены на устройстве): {formatCountRu(divergedCount, DIVERGED_COUNT_FORMS)}. Список — в Журнале, метка «Расходится с сервером»; чтобы отправить заново, измени запись.
          </p>
        )}
        {syncAuthErrorCode !== null && settings.syncConsent === true && (
          <div role="status" aria-live="polite" className="mt-3 rounded-lg border border-usnee-warning/40 bg-usnee-surface2 p-3 text-body-sm text-usnee-text">
            Синхронизация приостановлена ({syncAuthErrorCode}): открой приложение заново, чтобы получить свежий вход. Записи остаются на устройстве.
            {syncAuthErrorCode === 'BAD_SIGNATURE' && ' Если ошибка повторится, проверь токен бота на сервере.'}
          </div>
        )}
        {syncConfig && settings.syncConsent === true && blockedOps.length > 0 && (
          <div className="mt-3 space-y-2 border-t border-usnee-surface2 pt-3">
            {blockedOps.map(({ operation, entryName }) => (
              <div key={operation.operationId} className="rounded-lg bg-usnee-surface2 p-3">
                <p className="text-body-sm font-bold text-usnee-text">Запись «{entryName}» не отправляется</p>
                <p className="mt-0.5 text-caption text-usnee-text2">
                  {operation.blocked?.errorCode === 'IMPORT_REVIEW'
                    ? 'Операция из копии. Проверь аккаунт Telegram и источник файла перед отправкой.'
                    : operation.blocked?.errorCode === 'SYNC_REVIEW'
                      ? 'Изменение осталось на устройстве после сверки.'
                      : `Сервер отклонил изменение (${operation.blocked?.errorCode ?? 'ОШИБКА'}). Данные целы на устройстве.`}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {/* В blocked попадают только терминальные ack'и сервера (rejected/conflict):
                      сетевые сбои не блокируют, а уходят в авторетрай. Повтор этих кодов даёт тот же ответ.
                      Если когда-нибудь сюда попадёт транспортный код — убрать его из списка. */}
                  {!TERMINAL_BLOCKED_CODES.includes(operation.blocked?.errorCode ?? '') && (
                    <button
                      type="button"
                      onClick={() => void handleResumeBlocked(operation.operationId)}
                      className="min-h-11 rounded-lg border border-usnee-border bg-usnee-surface px-4 text-body-sm font-bold text-usnee-text transition-colors hover:border-usnee-borderStrong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
                    >
                      {['IMPORT_REVIEW', 'SYNC_REVIEW'].includes(operation.blocked?.errorCode ?? '') ? 'Отправить в текущий аккаунт' : 'Повторить'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDiscardBlocked(operation)}
                    className="min-h-11 rounded-lg px-4 text-body-sm font-bold text-usnee-text2 transition-colors hover:text-usnee-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus"
                  >
                    Оставить локально
                  </button>
                </div>
                <p className="mt-2 text-caption text-usnee-text3">
                  «Оставить локально» — не отправлять это изменение на сервер. Уже отправленное на сервере останется без этого изменения.
                </p>
              </div>
            ))}
          </div>
        )}
      </Surface>

      <ThemeCatalog />

      <Surface variant="glass" className="flex items-center gap-3 p-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-usnee-brand/15 text-usnee-brand"><BookOpen className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1"><p className="text-title-md">Не знаешь, с чего начать?</p><p className="mt-1 text-body-sm text-usnee-text2">Пройди короткое обучение по приложению.</p></div>
        <Button variant="ghost" iconOnly aria-label="Открыть обучение" onClick={() => navigate('/learn')}><ChevronRight className="h-5 w-5" /></Button>
      </Surface>

      <Surface className="flex items-center gap-3 p-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-usnee-surface2 text-usnee-text2"><UserRound className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-title-md">{accountId() ? 'Аккаунт Telegram' : 'Локальный дневник'}</p>
          <p className="mt-1 text-body-sm text-usnee-text2">{accountId() ? `ID ${accountId()} · Локальные копии` : 'Локальные копии на этом устройстве.'}</p>
        </div>
        <Button variant="ghost" iconOnly aria-label="Открыть локальные копии" onClick={() => navigate('/accounts')}><ChevronRight className="h-5 w-5" /></Button>
      </Surface>

      {/* Безопасность */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Shield className="h-4 w-4" /> Безопасность
        </h2>
        <div className="space-y-3 rounded-lg bg-usnee-surface p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              {settings.pinHash ? <Lock className="h-5 w-5 text-usnee-accent" /> : <Unlock className="h-5 w-5 text-usnee-text2" />}
              <div>
                <p className="text-sm font-medium text-usnee-text">PIN-код</p>
                <p className="text-xs text-usnee-text2">{settings.pinHash ? 'Установлен' : 'Не установлен'}</p>
                <p className="text-xs text-usnee-text2">PIN блокирует интерфейс, но не шифрует хранилище.</p>
              </div>
            </div>
            <label className="relative inline-flex min-h-11 shrink-0 cursor-pointer items-center">
              <input
                type="checkbox"
                checked={!!settings.pinHash}
                onChange={togglePin}
                aria-label="PIN-код"
                className="peer sr-only"
              />
              <div className="h-6 w-12 rounded-full bg-usnee-border transition-colors peer-checked:bg-usnee-brand peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-border-focus)]" />
              <div className="absolute left-1 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full bg-usnee-text transition-transform peer-checked:translate-x-6" />
            </label>
          </div>

          {settings.pinHash && (
            <button
              onClick={openPinModal}
              className="big-tap flex w-full items-center justify-between rounded-lg bg-usnee-surface2 px-4 py-3 text-sm font-medium text-usnee-text transition-all active:scale-95"
            >
              Сменить PIN
              <ChevronRight className="h-4 w-4 text-usnee-text2" />
            </button>
          )}

          {/* SOS emergency contact */}
          <div className="rounded-lg border-2 border-usnee-border bg-usnee-surface p-3">
            <label htmlFor="settings-emergency-contact" className="mb-2 flex items-center gap-2 text-sm font-medium text-usnee-text">
              <Phone className="h-4 w-4 text-usnee-danger" aria-hidden="true" />
              Телефон для SOS
            </label>
            <input
              id="settings-emergency-contact"
              type="tel"
              value={settings.emergencyContact || ''}
              onChange={(e) => updateSettings({ emergencyContact: e.target.value || undefined })}
              placeholder="Номер доверенного человека"
              className="w-full rounded-lg bg-usnee-bg py-3 px-3 text-sm text-usnee-text outline-none"
            />
            <p className="mt-1 text-xs text-usnee-text2">
              Используется в SOS-кнопке как доверенный контакт, отдельно от экстренной службы {DEFAULT_EMERGENCY_NUMBER}. {EMERGENCY_NUMBER_REGION_NOTE_RU}
            </p>
          </div>

          <button
            type="button"
            onClick={() => navigate('/sites')}
            className="flex w-full items-center justify-between gap-3 rounded-lg bg-usnee-surface2 p-3 text-left transition-colors hover:bg-usnee-surface"
          >
            <span>
              <span className="block text-sm font-medium text-usnee-text">Карта мест инъекций</span>
              <span className="mt-1 block text-xs text-usnee-text2">Точки по зонам: когда использовались и сколько раз.</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-usnee-text3" aria-hidden="true" />
          </button>

          {/* Импорт данных */}
          <div className="space-y-2 border-t border-usnee-surface2 pt-3">
            <p className="text-caption uppercase text-usnee-text3">Данные</p>
            <button
            onClick={async () => {
              const fileInput = document.createElement('input');
              fileInput.type = 'file';
              fileInput.accept = '.json,application/json';
              fileInput.onchange = async () => {
                const file = fileInput.files?.[0];
                if (!file) return;
                try {
                  const parsedFile = await readBackupImport(await file.text());
                  if (!parsedFile) return;
                  const report = await runBackupImport(parsedFile);
                  await refreshEntries();
                  if (report.accepted === 0) {
                    throw new Error('В файле нет корректных записей');
                  }
                  window.alert(formatImportReport(report));
                } catch (err) {
                  window.alert('Ошибка импорта: ' + (err as Error).message);
                }
              };
              fileInput.click();
            }}
            disabled={exporting}
            className="big-tap flex w-full items-center justify-center gap-2 rounded-lg border border-usnee-border bg-usnee-surface2 py-3 text-sm font-semibold text-usnee-text hover:border-usnee-borderStrong transition-all active:scale-95 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            Импортировать данные
          </button>
          </div>
        </div>
      </section>

      {/* Приватность */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Lock className="h-4 w-4" /> Приватность
        </h2>
        <div className="space-y-3 rounded-lg bg-usnee-surface p-4">
          {import.meta.env.MODE === 'p1' ? <p className="text-xs text-usnee-text2">P1 TEST: аналитика отключена для этой сборки. Только тестовые записи.</p> : (
          <div className="border-b border-usnee-surface2 pb-3">
            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
              <span className="text-body-sm font-medium text-usnee-text">Разрешить обезличенную аналитику</span>
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0 accent-usnee-brand"
                checked={analyticsAllowed}
                onChange={(event) => setConsentSaveFailed(!setAnalyticsConsent(event.target.checked))}
              />
            </label>
            {consentSaveFailed && <p role="alert" className="mt-2 text-caption">Не удалось сохранить выбор. В этой вкладке аналитика выключена. Проверь доступ к хранилищу браузера.</p>}
            <p className="mt-2 text-caption text-usnee-text2">
              Только события использования без текста записей, вещества, дозы и Telegram-идентификатора. Отзыв останавливает новые отправки и прерывает незавершённые попытки на устройстве. Приложение не повторяет отправки, но браузер или сеть могут повторить исходный запрос. Уже принятые сервером события не удаляются автоматически.
            </p>
          </div>
          )}
          <p className="text-xs text-usnee-text2">Очистка касается данных на этом устройстве. По умолчанию сохраняется локальная копия для отката; её можно стереть отдельно. Серверные данные этой кнопкой не удаляются.</p>
          <button
            data-testid="wipe-delete-btn"
            onClick={handleDeleteData}
            className={`big-tap flex w-full items-center justify-center gap-2 rounded-lg py-3 text-sm font-semibold transition-all active:scale-95 ${deleteColors[deleteStage]}`}
          >
            <Trash2 className="h-4 w-4" />
            {deleteLabels[deleteStage]}
            {deleteStage > 0 && <span className="text-xs opacity-70">({deleteStage}/3)</span>}
          </button>
          {deleteStage > 0 && (
            <button
              onClick={() => setDeleteStage(0)}
              className="w-full text-center text-xs text-usnee-text2 underline"
            >
              Отменить
            </button>
          )}
          {deleteError && (
            <p role="alert" className="text-xs text-usnee-danger">
              {deleteError}
            </p>
          )}

          {wipeBackupAt && (
            <div className="space-y-2 rounded-lg bg-usnee-surface2 p-3">
              <p className="text-xs text-usnee-text2">
                Копия от {new Date(wipeBackupAt).toLocaleString('ru-RU')} сохранена в приложении. Восстановление добавит только недостающие данные. Копия видна
                только на этом устройстве.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={handleRestoreWipeBackup}
                  className="flex-1 rounded-lg border border-usnee-border py-2 text-xs font-semibold text-usnee-text active:scale-95"
                >
                  Восстановить
                </button>
                <button
                  onClick={async () => {
                    await purgeWipeBackup();
                    setWipeBackupAt(null);
                  }}
                  className="flex-1 rounded-lg border border-usnee-border py-2 text-xs font-semibold text-usnee-danger active:scale-95"
                >
                  Стереть копию тоже
                </button>
              </div>
            </div>
          )}

          {settings.storagePersistDenied && !settings.storagePersistNoticeDismissed && (
            <InlineNotice tone="pending" title={isLikelyIOS() ? 'iPhone может выгрузить данные дневника' : 'Браузер может освободить место за счёт дневника'}>
              <p>Постоянное хранение не гарантировано. Сохрани отдельную копию кнопкой «Экспорт данных» ниже.</p>
              <button
                type="button"
                className="mt-2 text-caption text-usnee-text3 underline"
                onClick={() => updateSettings({ storagePersistNoticeDismissed: true })}
              >
                Понятно, не показывать
              </button>
            </InlineNotice>
          )}
          <button
            onClick={handleExport}
            disabled={exporting}
            className="big-tap flex w-full items-center justify-center gap-2 rounded-lg border border-usnee-border bg-usnee-surface2 py-3 text-sm font-semibold text-usnee-text hover:border-usnee-borderStrong transition-all active:scale-95 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {exporting ? 'Экспорт...' : 'Экспорт данных'}
          </button>
          <p className="text-xs text-usnee-text2">
            Файл содержит записи текущего хранилища и сохранённые в нём локальные копии (папки). Пароль защищает файл; открытый JSON сможет прочитать любой, кто получит его.
          </p>
        </div>
      </section>

      {/* Уведомления */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Bell className="h-4 w-4" /> Уведомления
        </h2>
        <div className="space-y-3 rounded-lg bg-usnee-surface p-4">
          {[
            { key: 'reminderEat' as const, label: 'Напоминать поесть', sub: 'Стимуляторы снижают аппетит' },
            { key: 'reminderWater' as const, label: 'Напоминать пить воду', sub: 'Обезвоживание влияет на самочувствие' },
            { key: 'reminderBreak' as const, label: 'Напоминать о перерыве', sub: 'Пауза снижает нагрузку на сердце' }
          ].map((item) => (
            <div key={item.key} className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-usnee-text">{item.label}</p>
                <p className="text-xs text-usnee-text2">{item.sub}</p>
              </div>
              <label className="relative inline-flex min-h-11 shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  checked={!!settings[item.key]}
                  onChange={() => updateSettings({ [item.key]: !settings[item.key] })}
                  aria-label={item.label}
                  className="peer sr-only"
                />
                <div className="h-6 w-12 rounded-full bg-usnee-border transition-colors peer-checked:bg-usnee-brand peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-border-focus)]" />
                <div className="absolute left-1 top-1/2 h-4 w-4 -translate-y-1/2 rounded-full bg-usnee-text transition-transform peer-checked:translate-x-6" />
              </label>
            </div>
          ))}
        </div>
      </section>

      {/* Дневной лимит */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <TrendingUp className="h-4 w-4" /> Дневной лимит
        </h2>
        <div className="space-y-3 rounded-lg bg-usnee-surface p-4">
          <div>
            <label htmlFor="settings-limit-substance" className="mb-2 block text-sm font-medium text-usnee-text">ПАВ для лимита</label>
            <select
              id="settings-limit-substance"
              value={settings.limitSubstance || ''}
              onChange={(e) => updateSettings({ limitSubstance: e.target.value || undefined })}
              className="big-tap w-full rounded-lg bg-usnee-surface2 px-3 py-3 text-sm text-usnee-text outline-none"
            >
              <option value="">Любое / не задано</option>
              {SUBSTANCES.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="settings-daily-limit" className="mb-2 block text-sm font-medium text-usnee-text">Лимит записей в день</label>
            <input
              id="settings-daily-limit"
              type="number"
              min={1}
              max={50}
              value={settings.dailyLimit || ''}
              onChange={(e) => updateSettings({ dailyLimit: e.target.value ? Number(e.target.value) : undefined })}
              placeholder="3"
              className="big-tap w-full rounded-lg bg-usnee-surface2 px-3 py-3 text-sm text-usnee-text outline-none"
            />
          </div>
          {settings.dailyLimit && (
            <div className="rounded-lg bg-usnee-surface2 p-3">
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-usnee-text2">Сегодня</span>
                <span className={todayCount >= settings.dailyLimit ? 'text-usnee-danger font-semibold' : 'text-usnee-text'}>
                  {todayCount} из {settings.dailyLimit}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-usnee-border">
                <div
                  className={`h-full rounded-full transition-all ${
                    todayCount >= settings.dailyLimit ? 'bg-usnee-danger' : todayCount >= settings.dailyLimit * 0.7 ? 'bg-usnee-warning' : 'bg-usnee-success'
                  }`}
                  style={{ width: `${Math.min(100, (todayCount / settings.dailyLimit) * 100)}%` }}
                />
              </div>
              {todayCount >= settings.dailyLimit && (
                <p className="mt-2 text-xs text-usnee-danger">Лимит на сегодня исчерпан.</p>
              )}
            </div>
          )}
        </div>
      </section>

      {/* О приложении */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Info className="h-4 w-4" /> О приложении
        </h2>
        <div className="space-y-3 rounded-lg bg-usnee-surface p-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-usnee-text">Версия</span>
            <span className="text-sm text-usnee-text2">1.0.0</span>
          </div>
          <DiaryRoadmap />
          <a
            href="/landing/#intro"
            target="_blank"
            rel="noopener noreferrer"
            className="big-tap flex w-full items-center justify-between rounded-lg bg-usnee-surface2 px-3 py-2 text-sm text-usnee-text transition-all active:scale-95"
          >
            Обзор возможностей USNEE
            <ChevronRight className="h-4 w-4 text-usnee-text2" />
          </a>
          <div className="space-y-2">
            <p className="text-sm font-medium text-usnee-text">Полезные ресурсы</p>
            <button
              onClick={() => window.open('https://harmreduction.org', '_blank')}
              className="big-tap flex w-full items-center justify-between rounded-lg bg-usnee-surface2 px-3 py-2 text-sm text-usnee-text transition-all active:scale-95"
            >
              Harm Reduction Coalition
              <ChevronRight className="h-4 w-4 text-usnee-text2" />
            </button>
            <button
              onClick={() => window.open('https://psychonautwiki.org', '_blank')}
              className="big-tap flex w-full items-center justify-between rounded-lg bg-usnee-surface2 px-3 py-2 text-sm text-usnee-text transition-all active:scale-95"
            >
              PsychonautWiki
              <ChevronRight className="h-4 w-4 text-usnee-text2" />
            </button>
          </div>
          <div className="flex gap-2 rounded-lg bg-usnee-surface2 p-3">
            <AlertTriangle className="h-4 w-4 shrink-0 text-usnee-warning" />
            <p className="text-xs leading-relaxed text-usnee-text2">
              USNEE не заменяет медицинскую помощь и не даёт рекомендаций по употреблению. 
              Если что-то пошло не так — звони в скорую. Не гугли симптомы, не спрашивай у приложения.
            </p>
          </div>
        </div>
      </section>

      {/* PIN Modal */}
      {pinModal && (
        <div ref={pinDialogRef} role="dialog" aria-modal="true" aria-labelledby="pin-setup-title" aria-describedby="pin-setup-description" tabIndex={-1} className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-usnee-bg px-8">
          <button
            onClick={() => setPinModal(false)}
            className="absolute right-4 top-4 text-sm text-usnee-text2"
          >
            Отмена
          </button>
          <h2 id="pin-setup-title" className="mb-2 text-xl font-bold text-usnee-text">
            {pinStep === 'new' ? (settings.pinHash ? 'Новый PIN' : 'Установить PIN') : pinStep === 'confirm' ? 'Повтори PIN' : 'Выключить PIN'}
          </h2>
          <p id="pin-setup-description" className="mb-6 text-sm text-usnee-text2">
            {pinStep === 'new' ? 'Введи 4 цифры' : pinStep === 'confirm' ? 'Ещё раз для проверки' : 'Введи текущий PIN'}
          </p>
          <div className="mb-8 flex gap-3">
            {[0,1,2,3].map(i => {
              const currentVal = pinStep === 'confirm' ? pinConfirm : pinNew;
              return (
                <div
                  key={i}
                  className={`h-3 w-3 rounded-full transition-all ${
                    i < currentVal.length ? 'bg-usnee-accent' : 'bg-usnee-border'
                  }`}
                />
              );
            })}
          </div>
          {pinError && <p className="mb-4 text-sm text-usnee-danger">{pinError}</p>}
          <div className="grid grid-cols-3 gap-4">
            {digits.slice(0,9).map(d => (
              <button
                key={d}
                onClick={() => handlePinDigit(d, pinStep === 'confirm')}
                className="big-tap flex h-14 w-14 items-center justify-center rounded-lg bg-usnee-surface text-lg font-semibold text-usnee-text active:bg-usnee-surface2"
              >
                {d}
              </button>
            ))}
            <button
              onClick={() => handlePinBack(pinStep === 'confirm')}
              className="big-tap flex h-14 w-14 items-center justify-center rounded-lg bg-usnee-surface text-sm text-usnee-text2 active:bg-usnee-surface2"
            >
              ←
            </button>
            <button
              onClick={() => handlePinDigit('0', pinStep === 'confirm')}
              className="big-tap flex h-14 w-14 items-center justify-center rounded-lg bg-usnee-surface text-lg font-semibold text-usnee-text active:bg-usnee-surface2"
            >
              0
            </button>
            <button
              onClick={() => {
                if (pinStep === 'confirm') {
                  setPinStep('new');
                  setPinConfirm('');
                } else {
                  setPinNew('');
                }
              }}
              className="big-tap flex h-14 w-14 items-center justify-center rounded-lg bg-usnee-surface text-sm text-usnee-text2 active:bg-usnee-surface2"
            >
              C
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
export { Settings };
