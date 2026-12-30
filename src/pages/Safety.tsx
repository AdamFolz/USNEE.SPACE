import { registerTelegramBackHandler } from '../integrations/telegram';
import { useEffect, useRef, useState, useCallback } from 'react';
import { AlertTriangle, Phone, Heart, Wind, ChevronDown, ChevronUp, Play, Square, CheckCircle, Siren, Shield, UserPlus, Timer, Volume2 } from 'lucide-react';
import { NorsSession, TimerState, Substance } from '../types';
import { SUBSTANCES } from '../constants/substances';
import { OVERDOSE_SIGNS } from '../constants/knowledge';
import { addNors, getNorsSessions } from '../utils/db';
import { trackEvent } from '../integrations/analytics';
import { useAppStore } from '../stores/appStore';
import {
  DEFAULT_EMERGENCY_NUMBER,
  getTrustedContactNumber,
  EMERGENCY_NUMBER_REGION_NOTE_RU,
} from '../contracts/safety';
import { EmergencyCallAction, TrustedContactAction } from '../components/sos';

const NORS_INTERVALS = [5, 10, 15, 30];

const naloxoneSteps = (number: string) => [
  `Вызови ${number} при подозрении на передозировку.`,
  'Проверь сознание и дыхание. Если нормального дыхания нет — начни СЛР по указаниям диспетчера.',
  'Если человек без сознания, но дышит нормально, положи на бок и контролируй дыхание.',
  'При подозрении на опиоидную передозировку применяй налоксон по инструкции к препарату.',
  'Не оставляй человека одного даже после улучшения.',
];

const helpFriendSteps = (number: string) => [
  `Набери ${number}. Скажи: «Подозрение на передозировку, нужна скорая».`,
  ...naloxoneSteps(number).slice(1),
];

function formatTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function playBeep() {
  try {
    const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
    osc.start();
    osc.stop(ctx.currentTime + 0.5);
  } catch {
    // ignore
  }
}

function vibrateDevice(pattern: number | number[] = [300, 200, 300]) {
  try {
    if ((navigator as any).vibrate) {
      (navigator as any).vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

export default function Safety() {
  trackEvent('safety_opened');
  const { addTimer, removeTimer, settings, timers } = useAppStore();
  // A personal contact must never replace access to emergency services.
  const emergencyNumber = DEFAULT_EMERGENCY_NUMBER;
  const trustedContact = getTrustedContactNumber(settings?.emergencyContact);

  // --- NORS state ---
  const [norsInterval, setNorsInterval] = useState<number>(10);
  const [norsSession, setNorsSession] = useState<NorsSession | null>(() => {
    const timer = (timers ?? []).filter(t => t.type === 'nors' && t.active).sort((a, b) => b.startedAt - a.startedAt)[0];
    return timer ? { id: timer.id, startedAt: timer.startedAt, checkInInterval: timer.durationMinutes,
      lastCheckIn: timer.alarmAt - timer.durationMinutes * 60_000, status: 'active' } : null;
  });
  const [norsCountdown, setNorsCountdown] = useState(() => norsSession ? norsSession.lastCheckIn + norsSession.checkInInterval * 60_000 - Date.now() : 0);
  const norsPromptOpen = !!norsSession && norsCountdown <= 0 && norsCountdown > -120_000;
  const norsEmergencyOpen = !!norsSession && norsCountdown <= -120_000;
  const norsStageRef = useRef('idle');
  const [norsError, setNorsError] = useState(false);
  const startingRef = useRef(false);

  // --- Overdose checklist ---
  // Back must never acknowledge a check-in or dismiss an emergency by leaving the route.
  useEffect(() => norsPromptOpen || norsEmergencyOpen
    ? registerTelegramBackHandler(() => { /* explicit action on the safety screen only */ })
    : undefined, [norsPromptOpen, norsEmergencyOpen]);
  const [checkedSigns, setCheckedSigns] = useState<Record<number, boolean>>({});
  const checkedCount = Object.values(checkedSigns).filter(Boolean).length;
  const showOverdoseBanner = checkedCount > 0;

  // --- Substance timer ---
  const [selectedSubstance, setSelectedSubstance] = useState<Substance | null>(null);
  const [subTimerActive, setSubTimerActive] = useState(false);
  const [subElapsed, setSubElapsed] = useState(0);
  const subTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // --- Breathing ---
  const [breathingActive, setBreathingActive] = useState(false);
  const [breathPhase, setBreathPhase] = useState<'inhale' | 'hold1' | 'exhale' | 'hold2'>('inhale');
  const breathTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const breathPhaseRef = useRef<'inhale' | 'hold1' | 'exhale' | 'hold2'>('inhale');

  // --- Collapsible sections ---
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    samaritan: false,
    helpFriend: false,
  });

  const toggleSection = (key: string) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // --- NORS logic ---
  const startNors = useCallback(async () => {
    if (startingRef.current || norsSession) return;
    startingRef.current = true;
    setNorsError(false);
    const now = Date.now();
    const id = `nors-${now}`;
    const session: NorsSession = {
      id,
      startedAt: now,
      checkInInterval: norsInterval,
      lastCheckIn: now,
      status: 'active',
    };
    try { await addNors(session); } catch { setNorsError(true); return; } finally { startingRef.current = false; }
    setNorsSession(session);
    setNorsCountdown(norsInterval * 60 * 1000);

    const timer: TimerState = {
      id,
      type: 'nors',
      startedAt: now,
      durationMinutes: norsInterval,
      alarmAt: now + norsInterval * 60 * 1000,
      active: true,
      label: 'NORS',
    };
    addTimer(timer);
  }, [norsInterval, addTimer, norsSession]);

  const stopNors = useCallback(() => {
    if (norsSession) {
      removeTimer(norsSession.id);
      void getNorsSessions().then(rows => addNors({ ...(rows.find(row => row.id === norsSession.id) ?? norsSession), status: 'ended' })).catch(() => setNorsError(true));
    }
    setNorsSession(null);
    setNorsCountdown(0);
    norsStageRef.current = 'idle';
  }, [norsSession, removeTimer]);

  const checkInNors = useCallback(() => {
    if (!norsSession) return;
    const now = Date.now();
    const updated: NorsSession = { ...norsSession, lastCheckIn: now, status: 'checked' };
    addTimer({ id: updated.id, type: 'nors', startedAt: updated.startedAt,
      durationMinutes: updated.checkInInterval, alarmAt: now + updated.checkInInterval * 60_000,
      active: true, label: 'NORS' });
    setNorsSession(updated);
    void getNorsSessions().then(rows => addNors({ ...rows.find(row => row.id === updated.id), ...updated })).catch(() => setNorsError(true));
    setNorsCountdown(updated.checkInInterval * 60_000);
    norsStageRef.current = 'idle';
  }, [norsSession, addTimer]);

  // One absolute deadline; no guarantee of executing while the screen is closed.
  useEffect(() => {
    if (!norsSession) return;
    const tick = () => {
      const remaining = norsSession.lastCheckIn + norsSession.checkInInterval * 60_000 - Date.now();
      setNorsCountdown(remaining);
      const stage = remaining <= -120_000 ? 'overdue' : remaining <= 0 ? 'prompt' : 'idle';
      if (stage !== norsStageRef.current && stage !== 'idle') {
        playBeep();
        vibrateDevice(stage === 'overdue' ? [1000, 500, 1000] : [500, 300, 500]);
      }
      norsStageRef.current = stage;
    };
    tick();
    const interval = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick); };
  }, [norsSession]);

  useEffect(() => () => {
    if (subTimerRef.current) clearInterval(subTimerRef.current);
    if (breathTimerRef.current) clearInterval(breathTimerRef.current);
  }, []);

  // --- Substance timer ---
  const startSubTimer = useCallback(() => {
    if (!selectedSubstance) return;
    const now = Date.now();
    setSubTimerActive(true);
    setSubElapsed(0);

    const id = `sub-${now}`;
    const timer: TimerState = {
      id,
      type: 'effect',
      substanceId: selectedSubstance.id,
      startedAt: now,
      durationMinutes: Math.round((selectedSubstance.durationHours || 1) * 60),
      alarmAt: now + Math.round((selectedSubstance.durationHours || 1) * 60) * 60 * 1000,
      active: true,
      label: selectedSubstance.name,
    };
    addTimer(timer);

    if (subTimerRef.current) clearInterval(subTimerRef.current);
    subTimerRef.current = setInterval(() => {
      setSubElapsed(Date.now() - now);
    }, 1000);
  }, [selectedSubstance, addTimer]);

  const stopSubTimer = useCallback(() => {
    if (subTimerRef.current) clearInterval(subTimerRef.current);
    setSubTimerActive(false);
    setSubElapsed(0);
  }, []);

  // --- Breathing ---
  const startBreathing = useCallback(() => {
    setBreathingActive(true);
    setBreathPhase('inhale');
    breathPhaseRef.current = 'inhale';

    const phases: Array<'inhale' | 'hold1' | 'exhale' | 'hold2'> = ['inhale', 'hold1', 'exhale', 'hold2'];
    let idx = 0;

    if (breathTimerRef.current) clearInterval(breathTimerRef.current);
    breathTimerRef.current = setInterval(() => {
      idx = (idx + 1) % 4;
      const next = phases[idx];
      breathPhaseRef.current = next;
      setBreathPhase(next);
    }, 4000);
  }, []);

  const stopBreathing = useCallback(() => {
    if (breathTimerRef.current) clearInterval(breathTimerRef.current);
    setBreathingActive(false);
    setBreathPhase('inhale');
  }, []);

  const breathScale =
    breathPhase === 'inhale'
      ? 1.15
      : breathPhase === 'hold1'
      ? 1.15
      : breathPhase === 'exhale'
      ? 0.85
      : 0.85;

  const breathText =
    breathPhase === 'inhale'
      ? 'Вдох...'
      : breathPhase === 'hold1'
      ? 'Задержка...'
      : breathPhase === 'exhale'
      ? 'Выдох...'
      : 'Задержка...';

  // Substance timer progress
  const subProgress = selectedSubstance && selectedSubstance.durationHours
    ? Math.min(100, (subElapsed / (selectedSubstance.durationHours * 60 * 60 * 1000)) * 100)
    : 0;
  const subPeakMs = selectedSubstance && selectedSubstance.peakHours
    ? selectedSubstance.peakHours * 60 * 60 * 1000
    : 0;

  return (
    <div className="min-h-screen bg-usnee-bg text-usnee-text pb-24">
      {/* Header */}
      <div className="p-4 pt-6">
        <h1 className="text-2xl font-bold mb-1 flex items-center gap-2">
          <Shield className="w-6 h-6 text-usnee-accent" />
          Безопасность
        </h1>
        <p className="text-usnee-text-secondary text-sm">Инструкции для опасных ситуаций и быстрый доступ к экстренным вызовам. Здесь только то, что работает локально на устройстве.</p>
      </div>

      <div className="px-4 space-y-4">
        <section aria-label="Экстренные вызовы" className="space-y-3">
          <EmergencyCallAction />
          <TrustedContactAction contact={trustedContact} />
        </section>

        {/* 1. NORS */}
        <div className="bg-usnee-danger/10 border border-usnee-danger/35 rounded-lg p-4">
          <div className="flex items-start gap-3 mb-3">
            <Siren className="w-6 h-6 text-usnee-danger shrink-0 mt-0.5" />
            <div>
              <h2 className="font-bold text-lg text-usnee-text">NORS / Never Use Alone</h2>
              <p className="text-usnee-text2 text-sm mt-1">
                Если человек один, помощь может прийти слишком поздно. Таймер не заменяет наблюдение другим человеком или экстренную службу.
              </p>
            </div>
          </div>

          <p className="text-sm text-usnee-text-secondary mb-3">Сигнал работает только на открытом экране безопасности; в фоне не гарантирован. Помощь автоматически не вызывается.</p>
          {norsError && <p role="alert" className="text-sm text-usnee-danger mb-3">Не удалось сохранить состояние проверки. Не полагайся на таймер как на наблюдение.</p>}
          {!norsSession ? (
            <>
              <div className="flex gap-2 mb-3 flex-wrap">
                {NORS_INTERVALS.map((m) => (
                  <button
                    key={m}
                    onClick={() => setNorsInterval(m)}
                    className={`px-3 py-2 rounded-lg text-sm font-medium min-h-[48px] transition-all active:scale-95 ${
                      norsInterval === m
                        ? 'bg-usnee-danger text-white'
                        : 'bg-usnee-surface text-usnee-text border border-usnee-border'
                    }`}
                  >
                    {m} мин
                  </button>
                ))}
              </div>
              <button
                onClick={startNors}
                className="w-full bg-usnee-danger hover:bg-usnee-accent text-white font-bold py-3 rounded-lg min-h-[56px] flex items-center justify-center gap-2 transition-all active:scale-95"
              >
                <Play className="w-5 h-5" />
                Запустить NORS-таймер
              </button>
            </>
          ) : (
            <div className="space-y-3">
              <div className="bg-usnee-surface/60 rounded-lg p-4 text-center">
                <div className="text-xs text-usnee-text-secondary uppercase tracking-wider mb-1">
                  До следующей проверки
                </div>
                <div className="text-4xl font-mono font-bold text-usnee-danger">
                  {formatTime(norsCountdown)}
                </div>
                <div className="text-xs text-usnee-text3 mt-1">
                  Интервал: {norsSession.checkInInterval} мин
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  onClick={checkInNors}
                  className="flex-1 bg-usnee-success hover:bg-usnee-success/85 text-white font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center gap-2 transition-all active:scale-95"
                >
                  <CheckCircle className="w-5 h-5" />
                  Я в порядке
                </button>
                <button
                  onClick={stopNors}
                  className="px-4 bg-usnee-surface text-usnee-text border border-usnee-border font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center transition-all active:scale-95"
                >
                  <Square className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 2. Overdose signs */}
        <div className="bg-usnee-surface border border-usnee-border rounded-lg p-4">
          <h2 className="font-bold text-lg mb-3 flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-usnee-danger" />
            Признаки передозировки
          </h2>

          <p className="text-sm mb-3">Отсутствие отметок не исключает передозировку. При подозрении на опасное состояние не жди нескольких признаков.</p>
          <div className="space-y-2 mb-3">
            {OVERDOSE_SIGNS.map((sign, i) => (
              <label
                key={i}
                className="flex items-center gap-3 p-2 rounded-lg bg-usnee-bg/50 cursor-pointer hover:bg-usnee-bg transition-colors"
              >
                <input
                  type="checkbox"
                  checked={!!checkedSigns[i]}
                  onChange={(e) => {
                    setCheckedSigns((prev) => ({ ...prev, [i]: e.target.checked }));
                  }}
                  className="w-5 h-5 accent-usnee-danger shrink-0"
                />
                <span className="text-sm">{sign}</span>
              </label>
            ))}
          </div>

          {showOverdoseBanner && (
            <div className="bg-usnee-danger text-white rounded-lg p-4 mb-3 animate-pulse">
              <div className="font-bold text-lg mb-2">Возможна передозировка или другое опасное состояние.</div>
              <div className="text-sm mb-3">
                Набирай {emergencyNumber}. Проверь дыхание и следуй указаниям диспетчера. Если без сознания, но дышит нормально, положи на бок. Не оставляй одного.
              </div>
              <a
                href={`tel:${emergencyNumber}`}
                onClick={(e) => {
                  if (!confirm(`Позвонить ${emergencyNumber}?`)) {
                    e.preventDefault();
                  }
                }}
                className="block w-full bg-usnee-text text-usnee-danger font-bold py-3 rounded-lg min-h-[56px] flex items-center justify-center gap-2 transition-all active:scale-95 text-center"
              >
                <Phone className="w-5 h-5" />
                Позвонить {emergencyNumber}
              </a>
            </div>
          )}

          {!showOverdoseBanner && (
            <a
              href={`tel:${emergencyNumber}`}
              onClick={(e) => {
                if (!confirm(`Позвонить ${emergencyNumber}?`)) {
                  e.preventDefault();
                }
              }}
              className="block w-full bg-usnee-danger/15 text-usnee-danger border border-usnee-danger/35 font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center gap-2 transition-all active:scale-95 text-center"
            >
              <Phone className="w-5 h-5" />
              Позвонить {emergencyNumber}
            </a>
          )}

        </div>

        {/* 3. Naloxone */}
        <div className="bg-usnee-surface border border-usnee-border rounded-lg p-4">
          <h2 className="font-bold text-lg mb-2 flex items-center gap-2">
            <Heart className="w-5 h-5 text-usnee-accent" />
            Naloxone (Налоксон)
          </h2>
          <p className="text-sm text-usnee-text-secondary mb-3">
            Налоксон может временно восстановить дыхание при опиоидной передозировке. Он не устраняет действие других веществ и не заменяет экстренную помощь. Доступность зависит от региона.
          </p>

          <div className="space-y-2 mb-3">
            {naloxoneSteps(emergencyNumber).map((step, i) => (
              <div key={i} className="flex gap-2 text-sm">
                <span className="font-bold text-usnee-accent shrink-0">{i + 1}.</span>
                <span className="text-usnee-text-secondary">{step}</span>
              </div>
            ))}
          </div>

          <button
            onClick={() => alert('Поиск по геолокации в разработке')}
            className="w-full bg-usnee-surface border border-usnee-border text-usnee-text font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center gap-2 transition-all active:scale-95"
          >
            Найти пункты выдачи налоксон
          </button>
        </div>

        {/* 4. Substance timer */}
        <div className="bg-usnee-surface border border-usnee-border rounded-lg p-4">
          <h2 className="font-bold text-lg mb-3 flex items-center gap-2">
            <Timer className="w-5 h-5 text-usnee-accent" />
            Таймер действия вещества
          </h2>

          <p className="text-sm text-usnee-text-secondary mb-3">Таймер не определяет безопасность, концентрацию вещества или момент окончания его действия.</p>
          <div className="mb-3">
            <select
              value={selectedSubstance?.id || ''}
              onChange={(e) => {
                const sub = SUBSTANCES.find((s) => s.id === e.target.value) || null;
                setSelectedSubstance(sub);
                stopSubTimer();
              }}
              className="w-full bg-usnee-bg border border-usnee-border rounded-lg p-3 text-usnee-text min-h-[48px]"
            >
              <option value="">Выбери ПАВ</option>
              {SUBSTANCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          {selectedSubstance && (
            <div className="bg-usnee-bg/50 rounded-lg p-3 mb-3 text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-usnee-text-secondary">Пик:</span>
                <span>{selectedSubstance.peakHours || '?'} ч</span>
              </div>
              <div className="flex justify-between">
                <span className="text-usnee-text-secondary">Общая длительность:</span>
                <span>{selectedSubstance.durationHours || '?'} ч</span>
              </div>

            </div>
          )}

          {subTimerActive && selectedSubstance && (
            <div className="mb-3">
              <div className="text-xs text-usnee-text-secondary uppercase tracking-wider mb-1">
                Прошло с употребления
              </div>
              <div className="text-2xl font-mono font-bold mb-2">{formatTime(subElapsed)}</div>
              <div className="w-full h-3 bg-usnee-bg rounded-full overflow-hidden">
                <div
                  className="h-full transition-all duration-1000"
                  style={{
                    width: `${subProgress}%`,
                    backgroundColor: selectedSubstance.color || '#666',
                  }}
                />
              </div>
              <div className="flex justify-between text-xs mt-1">
                <span className="text-usnee-text-secondary">Старт</span>
                <span className="text-usnee-text-secondary">{selectedSubstance.durationHours || 1} ч</span>
              </div>
              {subElapsed < subPeakMs && (
                <div className="mt-1 text-xs text-usnee-accent">→ Пиковый эффект</div>
              )}
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={startSubTimer}
              disabled={!selectedSubstance || subTimerActive}
              className="flex-1 bg-usnee-accent text-usnee-bg font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-40 disabled:active:scale-100"
            >
              <Play className="w-5 h-5" />
              Старт
            </button>
            <button
              onClick={stopSubTimer}
              disabled={!subTimerActive}
              className="flex-1 bg-usnee-surface border border-usnee-border text-usnee-text font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-40 disabled:active:scale-100"
            >
              <Square className="w-5 h-5" />
              Стоп
            </button>
          </div>

          {selectedSubstance?.category === 'opioids' && (
            <div className="mt-3 p-2 bg-usnee-warning/10 border border-usnee-warning/30 rounded-lg text-xs text-usnee-warning">
              После перерыва толерантность может снизиться, а риск передозировки опиоидов — вырасти. Безопасную дозу таймер не определяет.
            </div>
          )}
        </div>

        {/* 5. Breathing */}
        <div className="bg-usnee-surface border border-usnee-border rounded-lg p-4">
          <h2 className="font-bold text-lg mb-2 flex items-center gap-2">
            <Wind className="w-5 h-5 text-usnee-accent" />
            Дыхательное упражнение
          </h2>
          <p className="text-sm text-usnee-text-secondary mb-4">
            Дыхательное упражнение не заменяет медицинскую помощь. При боли в груди, судорогах, перегреве, нарушении дыхания или выраженной спутанности звони в экстренную службу.
          </p>

          <div className="flex flex-col items-center mb-4">
            <div
              className="w-32 h-32 rounded-full border-2 border-usnee-accent flex items-center justify-center transition-transform"
              style={{
                transform: `scale(${breathScale})`,
                transitionDuration: breathingActive ? '4000ms' : '600ms',
                transitionTimingFunction: 'ease-in-out',
                boxShadow: breathingActive
                  ? '0 0 20px rgba(100, 200, 200, 0.3)'
                  : 'none',
              }}
            >
              <span className="text-sm font-medium text-usnee-accent">
                {breathingActive ? breathText : 'Готов?'}
              </span>
            </div>
          </div>

          <button
            onClick={breathingActive ? stopBreathing : startBreathing}
            className={`w-full font-bold py-3 rounded-lg min-h-[48px] flex items-center justify-center gap-2 transition-all active:scale-95 ${
              breathingActive
                ? 'bg-usnee-surface border border-usnee-border text-usnee-text'
                : 'bg-usnee-accent text-usnee-bg'
            }`}
          >
            {breathingActive ? (
              <>
                <Square className="w-5 h-5" />
                Стоп
              </>
            ) : (
              <>
                <Play className="w-5 h-5" />
                Начать
              </>
            )}
          </button>
        </div>

        {/* 6. Good Samaritan Laws */}
        <div className="bg-usnee-surface border border-usnee-border rounded-lg p-4">
          <button
            onClick={() => toggleSection('samaritan')}
            className="w-full flex items-center justify-between text-left"
          >
            <h2 className="font-bold text-lg flex items-center gap-2">
              <Shield className="w-5 h-5 text-usnee-accent" />
              Good Samaritan Laws
            </h2>
            {openSections.samaritan ? (
              <ChevronUp className="w-5 h-5 text-usnee-text-secondary" />
            ) : (
              <ChevronDown className="w-5 h-5 text-usnee-text-secondary" />
            )}
          </button>
          {openSections.samaritan && (
            <p className="text-sm text-usnee-text-secondary mt-3">
              В ряде стран есть нормы, защищающие людей, которые вызывают скорую при передозировке. Уточните правила в своём регионе. Если кто-то в опасности — вызывайте экстренную службу. Жизнь важнее.
            </p>
          )}
        </div>

        {/* 7. How to help a friend */}
        <div className="bg-usnee-surface border border-usnee-border rounded-lg p-4">
          <button
            onClick={() => toggleSection('helpFriend')}
            className="w-full flex items-center justify-between text-left"
          >
            <h2 className="font-bold text-lg flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-usnee-accent" />
              Как помочь другу
            </h2>
            {openSections.helpFriend ? (
              <ChevronUp className="w-5 h-5 text-usnee-text-secondary" />
            ) : (
              <ChevronDown className="w-5 h-5 text-usnee-text-secondary" />
            )}
          </button>
          {openSections.helpFriend && (
            <div className="mt-3 space-y-2">
              {helpFriendSteps(emergencyNumber).map((step, i) => (
                <div key={i} className="flex gap-2 text-sm">
                  <span className="font-bold text-usnee-accent shrink-0">{i + 1}.</span>
                  <span className="text-usnee-text-secondary">{step}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* NORS Prompt Modal */}
      {norsPromptOpen && (
        <div className="fixed inset-0 z-50 bg-usnee-void/85 flex items-center justify-center p-4">
          <div className="bg-usnee-surface border border-usnee-border rounded-lg p-6 max-w-sm w-full text-center">
            <Volume2 className="w-10 h-10 text-usnee-accent mx-auto mb-3" />
            <h3 className="text-xl font-bold mb-2">Ты в порядке?</h3>
            <p className="text-sm text-usnee-text-secondary mb-4">
              NORS-таймер работает только пока приложение открыто на экране безопасности. Он не вызывает помощь автоматически.
            </p>
            <button
              onClick={checkInNors}
              className="w-full bg-usnee-success hover:bg-usnee-success/85 text-white font-bold py-3 rounded-lg min-h-[56px] flex items-center justify-center gap-2 transition-all active:scale-95 mb-2"
            >
              <CheckCircle className="w-5 h-5" />
              Да, я ОК
            </button>
            <div className="mt-3">
              <EmergencyCallAction />
            </div>
            <p className="text-xs text-usnee-text-secondary mt-2">
              Осталось: {formatTime(120_000 + norsCountdown)}
            </p>
          </div>
        </div>
      )}

      {/* NORS Emergency Modal */}
      {norsEmergencyOpen && (
        <div className="fixed inset-0 z-50 bg-usnee-void/95 flex items-center justify-center p-4">
          <div className="bg-usnee-surface border border-usnee-danger/50 rounded-lg p-6 max-w-sm w-full text-center">
            <Siren className="w-12 h-12 text-usnee-danger mx-auto mb-4 animate-pulse" />
            <h3 className="text-2xl font-bold text-usnee-text mb-2">Проверка пропущена</h3>
            <p className="text-usnee-text2 mb-4">
              Пользователь не ответил на NORS-проверку. Состояние человека неизвестно; таймер не измеряет симптомы и не вызывает помощь.
            </p>

            <div className="bg-usnee-danger/10 rounded-lg p-3 mb-4 text-sm text-left">
              <div className="text-usnee-text2 font-bold mb-1">Что делать:</div>
              <div className="text-usnee-text2">1. Немедленно проверь состояние человека.</div>
              <div className="text-usnee-text2">2. Если нет реакции — вызови {emergencyNumber}.</div>
              <div className="text-usnee-text2">3. Проверь дыхание. Если оно ненормальное — СЛР по указаниям диспетчера; если нормальное, но человек без сознания — на бок. Не оставляй одного.</div>
              <div className="text-usnee-text2">4. При подозрении на опиоидную передозировку используй налоксон по инструкции.</div>
            </div>

            <a
              href={`tel:${emergencyNumber}`}
              className="block w-full bg-usnee-text text-usnee-void font-bold py-4 rounded-lg min-h-[56px] flex items-center justify-center gap-2 transition-all active:scale-95 mb-3"
            >
              <Phone className="w-5 h-5" />
              Позвонить {emergencyNumber}
            </a>
            <p className="text-xs text-usnee-text3 mb-3">{EMERGENCY_NUMBER_REGION_NOTE_RU}</p>
            <button
              onClick={stopNors}
              className="w-full bg-usnee-danger/10 text-usnee-text2 font-bold py-3 rounded-lg min-h-[48px] transition-all active:scale-95"
            >
              Это ложная тревога — закрыть
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export { Safety };
