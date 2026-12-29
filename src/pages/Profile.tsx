import './Profile.css';
import { accountId } from '../integrations/account';
import { accountKey } from '../integrations/account';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppStore } from '../stores/appStore';
import {
  getEntries, getMoods, getSleep, getFood, getWater, getBatches, listAccounts,
  addMood, addSleep, addFood, addWater
} from '../utils/db';
import { ACHIEVEMENTS, ACHIEVEMENT_CATEGORY_LABELS, type AchievementCategory } from '../constants/triggers';
import { evaluateUnlockedAchievements } from '../domain/achievements';
import { xpForAchievement, getAchievementTier } from '../domain/gamification';
import { generateId, startOfDay, startOfWeek } from '../utils/date';
import { completedSleepMs, durationLabel, periodStart, recordedJournal } from '../domain/reporting';
import { summarizeRecordedWater } from '../domain/waterHistory';
import { MoodEntry, ConsumptionEntry, SleepEntry, WaterEntry, FoodEntry } from '../types';
import {
  Moon, Sun, Star, Utensils, Droplets, Timer, Calendar, Award,
  TrendingUp, Check, X, Plus, Minus, Activity, ChevronDown, Settings, Zap
} from 'lucide-react';
import { formatCountRu, RECORD_FORMS, SLEEP_FORMS } from '../utils/pluralize';
import { countRankEligibleAchievements, RANKS, daysWithEntries, rankSnapshot, regularityScore } from '../domain/ranks';
import { RANK_ICONS, RANK_TONE } from '../constants/rankVisuals';
import { achievementIcon } from '../constants/achievementVisuals';

interface CleanDay {
  dayStart: number;
  weekday: string;
  date: number;
  label: string;
}

export default function Profile() {
  const navigate = useNavigate();
  const timers = useAppStore((s) => s.timers);
  const addTimer = useAppStore((s) => s.addTimer);
  const removeTimer = useAppStore((s) => s.removeTimer);

  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [entries, setEntries] = useState<ConsumptionEntry[]>([]);
  const [moods, setMoods] = useState<MoodEntry[]>([]);
  const [sleepList, setSleepList] = useState<SleepEntry[]>([]);
  const [waterList, setWaterList] = useState<WaterEntry[]>([]);
  const [foodList, setFoodList] = useState<FoodEntry[]>([]);
  const [activeSleep, setActiveSleep] = useState<SleepEntry | null>(null);
  const [moodIntensity, setMoodIntensity] = useState<number | null>(null);
  const [foodText, setFoodText] = useState('');
  const [timerHours, setTimerHours] = useState(2);
  const [timerMinutes, setTimerMinutes] = useState(0);
  const [timerRemaining, setTimerRemaining] = useState(0);
  const [activeTimerId, setActiveTimerId] = useState<string | null>(null);
  const [cleanDays, setCleanDays] = useState<number[]>([]);
  const [unlockedAchievements, setUnlockedAchievements] = useState<Set<string>>(new Set());
  const [activeAccount, setActiveAccount] = useState<{ id: string; name: string } | null>(null);
  const activeAccountId = useAppStore((state) => state.settings.activeAccountId);
  const emergencyContact = useAppStore((state) => state.settings.emergencyContact);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Never interpret an unavailable journal as an empty one.
  useEffect(() => {
    let cancelled = false;
    setLoadStatus('loading');
    const load = async () => {
      try {
        const [e, m, s, f, w, b] = await Promise.all([
          getEntries(), getMoods(), getSleep(), getFood(), getWater(), getBatches()
        ]);
        if (cancelled) return;
        const achievements = evaluateUnlockedAchievements({
          entries: e,
          water: w,
          batches: b,
          hasEmergencyContact: Boolean(emergencyContact)
        });
        setEntries(e);
        setMoods(m);
        setSleepList(s);
        setFoodList(f);
        setWaterList(w);
        setActiveSleep(s.find((x) => !x.endTime) ?? null);
        setUnlockedAchievements(achievements);
        setLoadStatus('ready');
      } catch {
        if (!cancelled) setLoadStatus('error');
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [emergencyContact, activeAccountId, loadAttempt]);

  useEffect(() => {
    let cancelled = false;
    if (activeAccountId) {
      listAccounts()
        .then((rows) => { if (!cancelled) setActiveAccount(rows.find((row) => row.id === activeAccountId) ?? null); })
        .catch(() => { if (!cancelled) setActiveAccount(null); });
    } else {
      setActiveAccount(null);
    }
    return () => { cancelled = true; };
  }, [activeAccountId]);

  // Load clean days from localStorage
  useEffect(() => {
    const raw = localStorage.getItem(accountKey('usnee-clean-days'));
    if (raw) {
      try {
        setCleanDays(JSON.parse(raw));
      } catch {}
    }
  }, []);

  // Save clean days
  useEffect(() => {
    localStorage.setItem(accountKey('usnee-clean-days'), JSON.stringify(cleanDays));
  }, [cleanDays]);

  // Timer countdown
  useEffect(() => {
    const activeTimer = timers.find((t) => t.active && t.id === activeTimerId);
    if (!activeTimer) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
      return;
    }
    const tick = () => {
      const remaining = activeTimer.alarmAt - Date.now();
      setTimerRemaining(Math.max(0, remaining));
      if (remaining <= 0) {
        if (intervalRef.current) clearInterval(intervalRef.current);
      }
    };
    tick();
    intervalRef.current = setInterval(tick, 1000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [timers, activeTimerId]);

  const nowForSleep = Date.now();
  const completedSleep = sleepList.filter((s) => completedSleepMs(s, nowForSleep) !== null);
  const weekSleep = completedSleep.filter((s) => s.endTime! >= periodStart('7d', nowForSleep));
  const sleepStats = {
    count: weekSleep.length,
    avgMs: weekSleep.length ? weekSleep.reduce((sum, s) => sum + completedSleepMs(s, nowForSleep)!, 0) / weekSleep.length : null
  };

  const todayWater = useMemo(() => {
    const now = Date.now();
    return summarizeRecordedWater(waterList, startOfDay(now), now);
  }, [waterList]);

  const todayFood = useMemo(() => {
    const now = Date.now();
    const start = startOfDay(now);
    const marks = foodList.filter((f) => Number.isFinite(f.timestamp) && f.timestamp >= start && f.timestamp <= now);
    return { marks: marks.length, count: marks.filter((f) => f.ate === true).length };
  }, [foodList]);

  const weeklyHistory = useMemo(() => {
    const weekly = new Map<number, number>();
    const now = Date.now();
    const past = recordedJournal(entries, now).filter(entry => entry.timestamp >= periodStart('30d', now));
    for (const entry of past) {
      const weekStart = startOfWeek(entry.timestamp);
      weekly.set(weekStart, (weekly.get(weekStart) ?? 0) + 1);
    }
    return [...weekly.entries()].sort(([a], [b]) => a - b);
  }, [entries]);
  const next7Days: CleanDay[] = useMemo(() => {
    const days: CleanDay[] = [];
    const now = new Date();
    for (let i = 0; i < 7; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() + i);
      d.setHours(0, 0, 0, 0);
      days.push({
        dayStart: d.getTime(),
        weekday: d.toLocaleDateString('ru-RU', { weekday: 'short' }),
        date: d.getDate(),
        label: d.toLocaleDateString('ru-RU', { weekday: 'long', month: 'long', day: 'numeric' })
      });
    }
    return days;
  }, []);

  const toggleCleanDay = (dayStart: number) => {
    setCleanDays((prev) =>
      prev.includes(dayStart) ? prev.filter((d) => d !== dayStart) : [...prev, dayStart]
    );
  };

  const handleSleepStart = async () => {
    const entry: SleepEntry = {
      id: generateId(),
      startTime: Date.now()
    };
    await addSleep(entry);
    setActiveSleep(entry);
    setSleepList((prev) => [...prev, entry]);
  };

  const handleSleepEnd = async () => {
    if (!activeSleep) return;
    const end = Date.now();
    const duration = end - activeSleep.startTime;
    const updated = { ...activeSleep, endTime: end, duration };
    await addSleep(updated);
    setActiveSleep(null);
    setSleepList((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleMood = async (mood: MoodEntry['mood']) => {
    if (moodIntensity === null) return;
    const entry: MoodEntry = {
      id: generateId(),
      timestamp: Date.now(),
      mood,
      intensity: moodIntensity
    };
    await addMood(entry);
    setMoods((prev) => [...prev, entry]);
    setMoodIntensity(null);
  };

  const handleFood = async () => {
    const entry = {
      id: generateId(),
      timestamp: Date.now(),
      ate: true,
      description: foodText || undefined
    };
    await addFood(entry);
    setFoodList((prev) => [...prev, entry]);
    setFoodText('');
  };

  const handleWater = async () => {
    const entry = {
      id: generateId(),
      timestamp: Date.now(),
      amount: 250,
      unit: 'мл'
    };
    await addWater(entry);
    setWaterList((prev) => [...prev, entry]);
  };

  const startTimer = () => {
    const duration = timerHours * 60 + timerMinutes;
    if (duration <= 0) return;
    const id = generateId();
    const now = Date.now();
    const timer = {
      id,
      type: 'break' as const,
      startedAt: now,
      durationMinutes: duration,
      alarmAt: now + duration * 60 * 1000,
      active: true,
      label: 'До следующего'
    };
    addTimer(timer);
    setActiveTimerId(id);
    setTimerRemaining(duration * 60 * 1000);
  };

  const stopTimer = (relapsed: boolean) => {
    if (activeTimerId) {
      removeTimer(activeTimerId);
      setActiveTimerId(null);
      setTimerRemaining(0);
      if (relapsed) {
        navigate('/add');
      }
    }
  };

  const formatDuration = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const moodLabels: Record<string, string> = {
    euphoric: 'Эйфория',
    good: 'Хорошо',
    neutral: 'Нейтрально',
    irritable: 'Раздражение',
    depressed: 'Депрессия',
    anxious: 'Тревога'
  };

  const rankView = useMemo(
    () =>
      rankSnapshot({
        totalEntries: entries.filter((entry) => !entry.reversedAt).length,
        daysWithEntries: daysWithEntries(
          entries.filter((entry) => !entry.reversedAt).map((entry) => entry.timestamp),
          startOfDay
        ),
        achievementsCount: countRankEligibleAchievements(unlockedAchievements),
        regularity: regularityScore(
          entries.filter((entry) => !entry.reversedAt).map((entry) => entry.timestamp),
          startOfDay
        )
      }),
    [entries, unlockedAchievements]
  );

  const achievementGroups = useMemo(() => {
    const order: AchievementCategory[] = ['start', 'regularity', 'variety', 'safety', 'social', 'usage', 'rare'];
    return order
      .map((category) => {
        const items = ACHIEVEMENTS.filter((ach) => ach.category === category).sort(
          (a, b) => Number(unlockedAchievements.has(b.id)) - Number(unlockedAchievements.has(a.id))
        );
        return {
          id: category,
          label: ACHIEVEMENT_CATEGORY_LABELS[category],
          items,
          unlockedCount: items.filter((ach) => unlockedAchievements.has(ach.id)).length
        };
      })
      .filter((group) => group.items.length > 0);
  }, [unlockedAchievements]);

  return (
    <div className="profile-view space-y-4 pb-8">
      <header className="space-y-1">
        <p className="text-label uppercase text-usnee-text2">Профиль</p>
        <h1 className="display text-title-xl text-usnee-text">Самоконтроль</h1>
        <details className="profile-account">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm text-usnee-text2">
            Аккаунт и настройки <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className="space-y-1 border-t border-usnee-borderSubtle py-2">
            <p className="break-words text-body-sm text-usnee-text2">{accountId() ? `Telegram · ID ${accountId()}` : 'Локальный дневник'}</p>
            <button type="button" className="profile-link" onClick={() => navigate('/accounts')}>
              {activeAccount ? `Копии · ${activeAccount.name}` : 'Локальные копии'}
            </button>
            <button type="button" className="profile-link" onClick={() => navigate('/settings')}>
              <Settings size={16} aria-hidden="true" /> Настройки и синхронизация
            </button>
          </div>
        </details>
      </header>

      {loadStatus === 'loading' && (
        <p role="status" className="profile-panel text-sm text-usnee-text2">Загружаем записи…</p>
      )}
      {loadStatus === 'error' && (
        <div className="profile-panel space-y-3">
          <p role="alert" className="text-sm text-usnee-text">Не удалось прочитать записи. Попробуй загрузить их снова.</p>
          <button type="button" className="profile-action w-full" onClick={() => {
            setLoadStatus('loading');
            setLoadAttempt((attempt) => attempt + 1);
          }}>Повторить загрузку</button>
        </div>
      )}
      {loadStatus === 'ready' && <>
      {/* История: количество записей, без выводов о состоянии организма. */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Calendar className="h-4 w-4" aria-hidden="true" /> Записи по неделям · 30 дней
        </h2>
        <div className="rounded-lg bg-usnee-surface p-4">
          {weeklyHistory.length > 0 ? (
            <ul aria-label="Количество записей по неделям" className="space-y-2">
              {weeklyHistory.map(([weekStart, count]) => (
                <li key={weekStart} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-usnee-text2">С {new Date(weekStart).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</span>
                  <span className="font-semibold tabular-nums text-usnee-text">{formatCountRu(count, RECORD_FORMS)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-8 text-center text-sm text-usnee-text2">За последние 30 дней записей нет.</p>
          )}
        </div>
      </section>
      </>}

      <details className="profile-disclosure">
        <summary className="profile-disclosure-summary">
          <span>Дополнительные отметки{activeSleep ? ' · сон начат' : ''}</span><ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className="space-y-3 pb-3">
      {loadStatus === 'ready' && <>
      {/* Трекер сна */}
      <section className="profile-panel">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Moon className="h-4 w-4" /> Трекер сна
        </h2>
        <div className="rounded-lg bg-usnee-surface p-4">
          {activeSleep ? (
            <div className="space-y-3">
              <p className="text-sm text-usnee-text2">
                Ложился: {new Date(activeSleep.startTime).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
              </p>
              <p className="text-lg font-semibold text-usnee-text">
                Спит уже {formatDuration(Date.now() - activeSleep.startTime)}
                  </p>
              <button
                onClick={handleSleepEnd}
                className="profile-action w-full"
              >
                <Sun className="h-4 w-4" /> Я проснулся
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <button
                onClick={handleSleepStart}
                className="profile-action w-full"
              >
                <Moon className="h-4 w-4" /> Я ложусь спать
              </button>
              <div className="flex items-center justify-between text-xs text-usnee-text2">
                <span>За неделю: {formatCountRu(sleepStats.count, SLEEP_FORMS)}</span>
                <span>Среднее: {durationLabel(sleepStats.avgMs)}</span>
              </div>
              {completedSleep.length > 0 && (
                <div className="space-y-1">
                  {completedSleep
                    .sort((a, b) => b.startTime - a.startTime)
                    .slice(0, 3)
                    .map((s) => (
                      <div key={s.id} className="flex justify-between text-xs text-usnee-text2">
                        <span>{new Date(s.startTime).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}</span>
                        <span>{durationLabel(completedSleepMs(s, nowForSleep))}</span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Дневник настроения */}
      <section className="profile-panel">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Activity className="h-4 w-4" /> Дневник настроения
        </h2>
        <div className="rounded-lg bg-usnee-surface p-4 space-y-4">
          <p className="text-xs text-usnee-text2">Выбери силу состояния от 1 до 5, затем настроение. Можно ничего не отмечать.</p>
          <div role="group" aria-label="Сила состояния" className="profile-ratings">
            {[1, 2, 3, 4, 5].map((i) => (
              <button
                type="button"
                key={i}
                onClick={() => setMoodIntensity(i)}
                aria-label={`Сила состояния ${i} из 5`}
                aria-pressed={i === moodIntensity}
                className="profile-action profile-rating"
              >
                {i}
              </button>
            ))}
          </div>
          <div className="profile-moods">
            {Object.entries(moodLabels).map(([key, label]) => (
              <button
                key={key}
                onClick={() => handleMood(key as MoodEntry['mood'])}
                disabled={moodIntensity === null}
                className="profile-action"
              >
                {label}
              </button>
            ))}
          </div>
          {moods.length > 0 && (
            <div className="space-y-1 pt-2">
              {moods.slice(-3).reverse().map((m) => (
                <div key={m.id} className="flex items-center justify-between text-xs text-usnee-text2">
                  <span>{typeof moodLabels[m.mood] === 'string' ? moodLabels[m.mood] : 'Неизвестная отметка'}</span>
                  <div className="flex gap-0.5">
                    {Number.isInteger(m.intensity) && m.intensity >= 1 && m.intensity <= 5
                      ? Array.from({ length: m.intensity }).map((_, i) => (
                        <Star key={i} className="h-3 w-3 fill-usnee-warning text-usnee-warning" />
                      ))
                      : <span>Сила состояния вне шкалы</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Питание и вода */}
      <section className="profile-panel">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Utensils className="h-4 w-4" /> Питание и вода
        </h2>
        <div className="rounded-lg bg-usnee-surface p-4 space-y-4">
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={foodText}
                data-usnee-unsaved={foodText.length > 0}
                onChange={(e) => setFoodText(e.target.value)}
                aria-label="Что поел?"
                placeholder="Что поел?"
                className="min-h-11 w-0 min-w-0 flex-1 rounded-lg border border-usnee-border bg-usnee-surface2 px-3 text-base text-usnee-text placeholder:text-usnee-text2"
              />
              <button
                onClick={handleFood}
                className="profile-action shrink-0"
              >
                <Plus className="h-4 w-4" /> Я поел
              </button>
            </div>
            <p className="text-xs text-usnee-text2">Сегодня: {todayFood.marks ? formatCountRu(todayFood.count, ['приём', 'приёма', 'приёмов']) : 'нет отметок о питании'}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-usnee-borderSubtle pt-2">
            <div>
              <p className="text-sm font-medium text-usnee-text">Вода</p>
              <p className="text-xs text-usnee-text2">Сегодня: {todayWater.knownCount ? `${todayWater.totalMl} мл` : todayWater.unresolvedCount ? 'нет значения в мл' : 'нет отметок о воде'}</p>
              {todayWater.unresolvedCount > 0 && <p className="text-xs text-usnee-text2">Неучтённые количества воды: {formatCountRu(todayWater.unresolvedCount, RECORD_FORMS)}</p>}
            </div>
            <button
              onClick={handleWater}
              className="profile-action shrink-0"
            >
              <Droplets className="h-4 w-4" /> +250 мл
            </button>
          </div>
        </div>
      </section>

      </>}

      {/* Таймер до следующего */}
      <section className="profile-panel">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Timer className="h-4 w-4" /> Таймер до следующего
        </h2>
        <div className="rounded-lg bg-usnee-surface p-4 space-y-4">
          {activeTimerId && timerRemaining > 0 ? (
            <div className="space-y-3 text-center">
              <p className="text-3xl font-mono font-bold text-usnee-text">
                {formatDuration(timerRemaining)}
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => stopTimer(false)}
                  className="big-tap flex-1 rounded-lg bg-usnee-success py-3 text-sm font-semibold text-white transition-all active:scale-95"
                >
                  <Check className="mx-auto mb-1 h-4 w-4" /> Остановить
                </button>
                <button
                  onClick={() => stopTimer(true)}
                  className="big-tap flex-1 rounded-lg bg-usnee-brand py-3 text-sm font-semibold text-white transition-all active:scale-95"
                >
                  <X className="mx-auto mb-1 h-4 w-4" /> Записать
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="profile-steppers">
                <div className="flex-1">
                  <label className="text-xs text-usnee-text2">Часы</label>
                  <div className="flex items-center gap-2">
                    <button aria-label="Уменьшить часы" onClick={() => setTimerHours(Math.max(0, timerHours - 1))} className="profile-step profile-action"><Minus className="h-4 w-4" /></button>
                    <span className="w-8 text-center text-lg font-semibold text-usnee-text">{timerHours}</span>
                    <button aria-label="Увеличить часы" onClick={() => setTimerHours(timerHours + 1)} className="profile-step profile-action"><Plus className="h-4 w-4" /></button>
                  </div>
                </div>
                <div className="flex-1">
                  <label className="text-xs text-usnee-text2">Минуты</label>
                  <div className="flex items-center gap-2">
                    <button aria-label="Уменьшить минуты" onClick={() => setTimerMinutes(Math.max(0, timerMinutes - 15))} className="profile-step profile-action"><Minus className="h-4 w-4" /></button>
                    <span className="w-8 text-center text-lg font-semibold text-usnee-text">{timerMinutes}</span>
                    <button aria-label="Увеличить минуты" onClick={() => setTimerMinutes(Math.min(59, timerMinutes + 15))} className="profile-step profile-action"><Plus className="h-4 w-4" /></button>
                  </div>
                </div>
              </div>
              <button
                onClick={startTimer}
                className="big-tap w-full rounded-lg bg-usnee-surface2 py-3 text-sm font-semibold text-usnee-text transition-all active:scale-95"
              >
                Запустить таймер
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Планирование дней без */}
      <section className="profile-panel">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Calendar className="h-4 w-4" /> Дни без записей
        </h2>
        <div className="rounded-lg bg-usnee-surface p-4">
          <div className="profile-days">
            {next7Days.map((day) => {
              const isClean = cleanDays.includes(day.dayStart);
              return (
                <button
                  key={day.dayStart}
                  onClick={() => toggleCleanDay(day.dayStart)}
                  aria-label={day.label}
                  aria-pressed={isClean}
                  className="profile-day"
                >
                  <span className="text-xs">{day.weekday}</span>
                  <span className="font-semibold tabular-nums">{day.date}</span>
                  {isClean && <Check size={10} className="absolute right-1 top-1" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-usnee-text2">
            Нажми на день, чтобы отметить его без записей. Толерантность снижается постепенно: после перерыва прежняя доза может оказаться сильнее.
          </p>
        </div>
      </section>

        </div>
      </details>

      {loadStatus === 'ready' && <>
      <details className="profile-disclosure">
        <summary className="profile-disclosure-summary">
          <span>Достижения</span><ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className="space-y-3 pb-3">
      {/* Ранг */}
      <section className="space-y-3" aria-label="Ранг">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <TrendingUp className="h-4 w-4" /> Ранг
        </h2>
        <div className="rounded-lg border border-usnee-border bg-usnee-surface p-4">
          <div className="flex items-center gap-3">
            {(() => {
              const Icon = RANK_ICONS[rankView.rank.id];
              return (
                <span className={`flex h-10 w-10 items-center justify-center rounded-lg bg-usnee-surface2 ${RANK_TONE[rankView.rank.id]}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
              );
            })()}
            <div className="min-w-0 flex-1">
              <p className="text-title-md">{rankView.rank.name}</p>
              <p className="text-xs text-usnee-text2">
                {rankView.next ? `До «${rankView.next.name}»` : 'Дальше некуда — ты на вершине'}
              </p>
            </div>
            <span className="num text-sm text-usnee-text2">
              {Math.round(rankView.progress * 100)}%
            </span>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-sm bg-usnee-surface2">
            <div
              className="h-full rounded-sm bg-usnee-brand transition-[width] duration-500"
              style={{ width: `${Math.round(rankView.progress * 100)}%` }}
            />
          </div>
          {rankView.missing.length > 0 && (
            <p className="mt-2 text-xs text-usnee-text3">{rankView.missing.join(' · ')}</p>
          )}
          <ul className="mt-4 grid grid-cols-4 gap-2">
            {RANKS.map((rank) => {
              const Icon = RANK_ICONS[rank.id];
              const reached = rank.order <= rankView.rank.order;
              return (
                <li
                  key={rank.id}
                  aria-current={rank.id === rankView.rank.id ? 'true' : undefined}
                  className={`flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-center ${
                    reached
                      ? 'border-usnee-borderStrong bg-usnee-surface2'
                      : 'border-usnee-border bg-usnee-surface opacity-55'
                  }`}
                >
                  <Icon className={`h-4 w-4 ${reached ? RANK_TONE[rank.id] : 'text-usnee-text3'}`} aria-hidden="true" />
                  <span className="text-[10px] leading-tight text-usnee-text2">{rank.name}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs text-usnee-text3">
            Ранг растёт от регулярности: записи, дни с записью и ачивки. Доза не считается.
          </p>
        </div>
      </section>

      {/* Ачивки */}
      <section className="profile-achievements space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-usnee-text2">
          <Award className="h-4 w-4" /> Ачивки
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-usnee-surface px-4 py-3">
          <p className="text-xs text-usnee-text2">
            Открыто {unlockedAchievements.size} из {ACHIEVEMENTS.length}
          </p>
          <div className="h-1.5 w-24 max-w-full overflow-hidden rounded-sm bg-usnee-surface2" aria-hidden="true">
            <div
              className="h-full rounded-sm bg-usnee-brand transition-[width] duration-500"
              style={{ width: `${Math.round((unlockedAchievements.size / ACHIEVEMENTS.length) * 100)}%` }}
            />
          </div>
        </div>
        {achievementGroups.map((group) => (
          <div key={group.id} className="space-y-2">
            <h3 className="flex flex-wrap items-baseline justify-between gap-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-usnee-text3">
              <span>{group.label}</span>
              <span className="num text-usnee-text2">{group.unlockedCount}/{group.items.length}</span>
            </h3>
            <div className="profile-achievement-grid grid gap-3">
              {group.items.map((ach) => {
                const unlocked = unlockedAchievements.has(ach.id);
                const tier = getAchievementTier(ach.id);
                const AchIcon = achievementIcon(ach.id);
                const xp = xpForAchievement(ach.id);
                const tierColors: Record<string, string> = {
                  common: 'text-usnee-text2',
                  rare: 'text-usnee-info',
                  legendary: 'text-usnee-warning',
                };
                const tierLabels: Record<string, string> = {
                  common: '⚪',
                  rare: '🔵',
                  legendary: '🟡',
                };
                return (
                  <div
                    key={ach.id}
                    className={`min-w-0 rounded-lg p-3 transition-all ${
                      unlocked ? 'bg-usnee-surface2' : 'border border-usnee-borderSubtle bg-usnee-surface'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <AchIcon className={`mt-0.5 h-5 w-5 shrink-0 ${unlocked ? 'text-usnee-accent' : 'text-usnee-text2'}`} aria-hidden="true" />
                      <p className={`min-w-0 text-sm font-semibold leading-snug ${unlocked ? 'text-usnee-text' : 'text-usnee-text2'}`}>
                        {ach.name}
                      </p>
                    </div>
                    <p className="mt-1 text-xs text-usnee-text2">{ach.description}</p>
                    {unlocked ? (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
                        <p className="text-[10px] font-medium uppercase text-usnee-success">Разблокировано</p>
                        <div className={`flex items-center gap-1 text-xs ${tierColors[tier]}`}>
                          <Zap className="h-3 w-3" aria-hidden="true" />
                          <span>+{xp} XP</span>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-usnee-text3">
                        <span>{tierLabels[tier]}</span>
                        <span className="text-[10px]">{tier === 'legendary' ? 'Легендарная' : tier === 'rare' ? 'Редкая' : 'Обычная'}</span>
                        <span className="ml-auto flex shrink-0 items-center gap-0.5">
                          <Zap className="h-3 w-3" aria-hidden="true" />
                          <span>{xp}</span>
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </section>

        </div>
      </details>
      </>}
    </div>
  );
}
export { Profile };
