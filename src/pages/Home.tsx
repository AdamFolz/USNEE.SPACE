import { RabbitEye } from './RabbitEye';
import { accountKey } from '../integrations/account';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, BookOpen, ChevronRight } from 'lucide-react';
import {
  ActiveLocalStates,
  BatchHeroCard,
  HomeHeader,
  HomeSkeleton,
  LastEntryCard,
  QuickActionGrid,
  SyncStatus,
  WeeklySummaryCard
} from '../components/home';
import { Button, InlineNotice } from '../components/ui';
import { useToast } from '../components/ui/Toast';
import { computeRecordXpDelta } from '../services/xpService';
import { getLevelName } from '../domain/gamification';
import { SUBSTANCES } from '../constants/substances';
import { buildLastRecordContext, type QuickRecordDraft } from '../domain/record';
import { useHomeData } from '../hooks/useHomeData';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useHomeSyncStatus } from '../hooks/useHomeSyncStatus';
import { useAppStore } from '../stores/appStore';
import { prepareRecordCommand, persistPreparedRecord } from '../services/recordPersistence';
import { trackEvent } from '../integrations/analytics';
import { adaptLegacyBatch } from '../utils/batchPresentation';
import { ImportFromFile } from '../components/ImportFromFile';
import { daysSinceLastBackup } from '../utils/backup';

function getSubstanceName(id?: string): string {
  if (!id) return 'Неизвестное вещество';
  return SUBSTANCES.find((substance) => substance.id === id)?.name ?? 'Свой вариант';
}

const overviewKey = () => accountKey('usnee-home-week-summary-hidden-v1');

function readOverviewPreference() {
  try {
    return { hidden: localStorage.getItem(overviewKey()) === '1', saved: true };
  } catch {
    return { hidden: false, saved: false };
  }
}

/** Экспорт — единственный бэкап: напоминаем, когда копия старше двух недель. */
function BackupAgeNotice() {
  const navigate = useNavigate();
  const [days, setDays] = useState<number | undefined>(undefined);
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(accountKey('usnee-backup-banner-dismissed')) === '1'; }
    catch { return false; }
  });
  useEffect(() => { setDays(daysSinceLastBackup()); }, []);
  if (!dismissed && days !== undefined && days > 14) {
    return (
      <InlineNotice tone="pending" title={`Последняя отметка экспорта: ${days} дн. назад`}>
        <p>Проверь, что экспортированный файл действительно сохранён. Локальная отметка экспорта не подтверждает наличие резервной копии.</p>
        <div className="mt-2 flex gap-3">
          <button type="button" className="text-caption text-usnee-accent underline" onClick={() => navigate('/settings')}>
            Сделать экспорт
          </button>
          <button
            type="button"
            className="text-caption text-usnee-text3 underline"
            onClick={() => {
              try { localStorage.setItem(accountKey('usnee-backup-banner-dismissed'), '1'); } catch { /* only dismiss for this screen */ }
              setDismissed(true);
            }}
          >
            Позже
          </button>
        </div>
      </InlineNotice>
    );
  }
  return null;
}

export default function Home() {
  const navigate = useNavigate();
  const online = useOnlineStatus();
  const syncConsent = useAppStore((state) => state.settings?.syncConsent === true);
  const syncReconciled = useAppStore((state) => state.settings?.syncReconciled === true);
  const syncStatus = useHomeSyncStatus(syncConsent, syncReconciled);
  const data = useHomeData();
  const timers = useAppStore((state) => state.timers);
  const refreshEntries = useAppStore((state) => state.refreshEntries);
  const setLastRecordContext = useAppStore((state) => state.setLastRecordContext);
  const showToast = useToast().showToast;
  const [now, setNow] = useState(Date.now());
  const [repeating, setRepeating] = useState(false);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [overview, setOverview] = useState(readOverviewPreference);

  function setSummaryHidden(hidden: boolean) {
    let saved = false;
    try {
      const key = overviewKey();
      if (hidden) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
      saved = localStorage.getItem(key) === (hidden ? '1' : null);
    } catch { /* the choice still works for the open page */ }
    setOverview({ hidden, saved });
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (data.status !== 'loading' && !data.errors.entries) void refreshEntries();
  }, [data.status, data.errors.entries, refreshEntries]);

  const entries = Array.isArray(data.entries) ? data.entries : [];
  const lastEntry = entries[0] ?? null;
  const todayCount = useMemo(() => {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return entries.filter((entry) => entry.timestamp >= start.getTime() && entry.timestamp <= now).length;
  }, [entries, now]);
  const batchPresentation = useMemo(
    () => data.activeBatch ? adaptLegacyBatch(data.activeBatch) : null,
    [data.activeBatch]
  );

  const hasEntries = entries.length > 0;
    // Cold skeleton only when there is nothing to show yet. Existing records must stay visible.
    const showColdSkeleton = data.status === 'loading' && !data.hasLoadedOnce && !hasEntries;
    const showFirstRecordEmpty = data.hasLoadedOnce && !data.errors.entries && !hasEntries;
    const goRecord = () => navigate('/add');

    const repeatLast = async () => {
      if (!lastEntry || repeating) return;
      setRepeating(true);
      try {
        const batch = data.activeBatch && data.activeBatch.substanceId === lastEntry.substanceId ? data.activeBatch : null;
        const draft: QuickRecordDraft = {
          substanceId: lastEntry.substanceId,
          substanceName: lastEntry.substanceName,
          methodId: lastEntry.methodId,
          methodName: lastEntry.methodName,
          amountInput: String(lastEntry.dose),
          amountUnit: lastEntry.doseUnit,
          occurredAt: Date.now(),
          alone: Boolean(lastEntry.alone),
          batchId: batch?.id,
          methodDetails: lastEntry.methodDetails ?? {}
        };
        const prepared = prepareRecordCommand(draft, batch);
        const { feedback } = await computeRecordXpDelta(() => persistPreparedRecord(prepared));
        trackEvent('record_repeated');
        if (feedback?.leveledUp) {
          showToast({
            tone: 'success',
            title: `Уровень ${feedback.newLevel} — ${getLevelName(feedback.newLevel)}`,
            detail: `+${feedback.xpDelta} XP. Так держать.`
          });
        }
        await refreshEntries();
        setLastRecordContext(
          buildLastRecordContext({
            substanceId: prepared.entry.substanceId,
            substanceName: prepared.entry.substanceName,
            methodId: prepared.entry.methodId,
            methodName: prepared.entry.methodName,
            amountUnit: prepared.entry.doseUnit,
            batchId: prepared.batchId,
            methodDetails: prepared.entry.methodDetails,
            injectionSite: prepared.entry.injectionSite
          })
        );
        showToast({
          tone: 'success',
          title: 'Записано',
          detail: `${prepared.entry.substanceName} · ${prepared.entry.dose} ${prepared.entry.doseUnit}`
        });
      } catch (error) {
        showToast({
          tone: 'danger',
          title: 'Не сохранилось',
          detail: error instanceof Error ? error.message : 'Что-то пошло не так'
        });
      } finally {
        setRepeating(false);
      }
    };

  if (showColdSkeleton) {
    return (
      <div className="flex flex-col gap-5 pb-24">
        <div className="rabbit-header">
          <HomeHeader
            now={now}
            status={<SyncStatus online={online} {...syncStatus} />}
          />
          <RabbitEye />
        </div>
        <HomeSkeleton />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 pb-24">
      <div className="rabbit-header">
        <HomeHeader
          now={now}
          status={<SyncStatus online={online} {...syncStatus} />}
        />
        <RabbitEye />
      </div>

      {data.status === 'error' && (
        <InlineNotice tone="danger" title="Что-то пошло не так">
          <p>Записи не пропали — они на устройстве. Прочитать не вышло.</p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={data.reload}>Попробовать ещё раз</Button>
        </InlineNotice>
      )}
      {data.status === 'partial-error' && (
        <InlineNotice tone="pending" title="Часть локальных данных недоступна">
          Доступные сведения продолжают отображаться. Можно повторить загрузку.
        </InlineNotice>
      )}
      <BackupAgeNotice />

      {(data.activeBatch || data.errors.batch || batchPresentation?.ok === false) && (
        <BatchHeroCard
          batch={batchPresentation?.ok ? batchPresentation.value : null}
          malformed={Boolean(data.errors.batch) || batchPresentation?.ok === false}
          onOpenBatch={() => navigate('/partials')}
          onRecordWithoutBatch={goRecord}
        />
      )}

      {showFirstRecordEmpty ? (
        <>
          <LastEntryCard
            entry={null}
            substanceName=""
            now={now}
            onOpenHistory={() => navigate('/history')}
            onCreate={goRecord}
          />
          <div className="mt-3">
            <ImportFromFile
              label="У меня есть файл — восстановить данные"
              onDone={(summary) => {
                window.alert(summary);
                window.location.reload();
              }}
            />
          </div>
        </>
      ) : (
        lastEntry && (
          <LastEntryCard
            entry={lastEntry}
            substanceName={getSubstanceName(lastEntry.substanceId)}
            now={now}
            onOpenHistory={() => navigate('/history')}
            onCreate={goRecord}
            onRepeat={() => void repeatLast()}
            repeating={repeating}
          />
        )
      )}

      {!lastEntry && data.errors.entries && !showFirstRecordEmpty && (
        <InlineNotice tone="danger" title="Журнал не читается">
          Последняя запись не отображается, чтобы не показывать устаревшее.
          {data.status !== 'error' && (
            <Button variant="secondary" size="sm" className="mt-3" onClick={data.reload}>Попробовать ещё раз</Button>
          )}
        </InlineNotice>
      )}

      <QuickActionGrid
        onBatch={() => navigate('/partials')}
        onAnalytics={() => navigate('/progress')}
        onSafety={() => navigate('/safety')}
        onBulk={() => navigate('/add/bulk')}
      />

      <Button
        variant="secondary"
        className="w-full"
        onClick={() => navigate('/learn')}
      >
        <BookOpen className="h-4 w-4" aria-hidden="true" />
        База знаний: тайминги, смеси, первая помощь
        <ChevronRight className="ml-auto h-4 w-4" aria-hidden="true" />
      </Button>

      {!showFirstRecordEmpty && !overview.hidden && (
        <section aria-labelledby="home-summary" className="space-y-3">
          <h2 id="home-summary" className="text-title-md">Сводка</h2>
          <WeeklySummaryCard entries={entries} todayCount={todayCount} now={now} />
        </section>
      )}

      {showFirstRecordEmpty && !data.activeBatch && (
        <Button variant="ghost" className="w-full" onClick={() => navigate('/partials')}>
          Создать партию
        </Button>
      )}

      <ActiveLocalStates
        timers={timers}
        activeSleep={data.activeSleep}
        activeCheckIn={data.activeCheckIn}
        now={now}
      />

      <div className="space-y-2">
        <Button variant="ghost" size="sm" onClick={() => setOverviewOpen(open => !open)}
          aria-expanded={overviewOpen} aria-controls="home-overview-settings">
          Настроить состав обзора
        </Button>
        <div id="home-overview-settings" hidden={!overviewOpen}>
          <label className="flex min-h-11 items-center gap-2 text-body-sm">
            <input type="checkbox" className="h-4 w-4 accent-usnee-accent" checked={!overview.hidden}
              onChange={event => setSummaryHidden(!event.target.checked)} />
            Показывать сводку
          </label>
          <p className="text-caption text-usnee-text3">Скрытие не удаляет записи. Настройка только на этом устройстве.</p>
          <Button variant="ghost" size="sm" onClick={() => setSummaryHidden(false)}>Сбросить состав обзора</Button>
          {!overview.saved && <p role="status" className="text-caption text-usnee-text2">Сохранять настройку не удалось. Изменение действует до ухода с этой страницы.</p>}
        </div>
      </div>

      {!online && (
        <InlineNotice tone="info" title="Работа без сети">
          Записи и навигация доступны. Отправка на сервер пока не выполняется.
        </InlineNotice>
      )}

      {data.activeBatch && batchPresentation?.ok === false && (
        <p className="flex items-center gap-2 text-caption text-usnee-warning">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" /> Баланс партии не был угадан или исправлен автоматически.
        </p>
      )}
    </div>
  );
}
