export interface Substance {
  id: string;
  name: string;
  category: SubstanceCategory;
  aliases?: string[];
  durationHours?: number;
  peakHours?: number;
  halfLifeHours?: number;
  color: string;
}

export type SubstanceCategory =
  | 'euphorics'
  | 'stimulants'
  | 'cannabinoids'
  | 'dissociatives'
  | 'benzodiazepines'
  | 'psychedelics'
  | 'pharmacy'
  | 'opioids'
  | 'alcohol'
  | 'custom';

export interface ConsumptionMethod {
  id: string;
  name: string;
  icon: string;
  fields: MethodField[];
  abbreviations: string[];
}

export interface MethodField {
  key: string;
  label: string;
  type: 'number' | 'select' | 'text' | 'boolean';
  options?: string[];
  placeholder?: string;
  unit?: string;
  optional?: boolean;
  /**
   * When set, `options` are resolved from `map` based on the current value
   * of the referenced field. Used for context-dependent option lists, e.g.
   * injection sites that depend on the chosen route (в/в / в/м / п/к).
   */
  dependsOn?: {
    key: string;
    map: Record<string, string[]>;
    /** Optional fallback options when the referenced field is empty. */
    fallback?: string[];
  };
}

export interface Trigger {
  id: string;
  name: string;
  icon: string;
}

/**
 * Зоны тела для карты мест. Список и подписи — в `domain/injectionSites.ts`.
 * Зона — mechanical grouping for the picker tabs, не медицинская классификация.
 */
export type SiteZoneId =
  | 'forearms'
  | 'elbows'
  | 'hands'
  | 'upper-arms'
  | 'thighs'
  | 'glutes'
  | 'legs'
  | 'neck'
  | 'groin'
  | 'feet'
  | 'other';

export type InjectionRoute = 'iv' | 'im';

/**
 * Точка инъекции в справочнике. Только факты: привязка к зоне, имя, время создания.
 * Никаких состояний/оценок внутри записи: `siteState` выводится из записей употребления.
 */
export interface InjectionSite {
  id: string;
  zoneId: SiteZoneId;
  route?: InjectionRoute;
  /** Пользовательская подпись точки («левое предплечье»). Пусто — подпись зоны. */
  label?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ConsumptionEntry {
  id: string;
  substanceId: string;
  substanceName?: string;
  methodId: string;
  methodName?: string;
  timestamp: number;
  dose: number;
  doseUnit: string;
  methodDetails: Record<string, unknown>;
  /**
   * Ссылка на точку из `injectionSites` (справочник). Необязательна:
   * записи v1–v4 её не имеют, висячая ссылка (точка удалена) допустима и не ломает чтение.
   * Старое свободное поле `injectionSite` остаётся как есть.
   */
  siteId?: string;
  triggerId?: string;
  triggerName?: string;
  customTrigger?: string;
  notes?: string;
  qualityNote?: string;
  pulse?: number;
  missedShot?: boolean;
  fentanylTestResult?: 'positive' | 'negative' | 'inconclusive' | null;
  batchId?: string;
  injectionSite?: string;
  location?: string;
  alone: boolean;
  latitude?: number;
  longitude?: number;
  createdAt: number;
  updatedAt: number;
  reversedAt?: number;
}

export interface LastRecordContext {
  substanceId: string;
  substanceName?: string;
  methodId: string;
  methodName?: string;
  injectionSite?: string;
  siteId?: string;
  batchId?: string;
  amountUnit: string;
}

export interface Batch {
  id: string;
  substanceId: string;
  name: string;
  totalWeight: number;
  weightUnit: string;
  solutionVolume: number;
  volumeUnit: string;
  concentration: number;
  createdAt: number;
  active: boolean;
  remaining: number;
}

export interface SleepEntry {
  id: string;
  startTime: number;
  endTime?: number;
  duration?: number;
  quality?: 1 | 2 | 3 | 4 | 5;
  notes?: string;
}

export interface MoodEntry {
  id: string;
  timestamp: number;
  mood: 'euphoric' | 'good' | 'neutral' | 'irritable' | 'depressed' | 'anxious';
  intensity: number;
  notes?: string;
}

export interface FoodEntry {
  id: string;
  timestamp: number;
  ate: boolean;
  description?: string;
}

export interface WaterEntry {
  id: string;
  timestamp: number;
  amount: number;
  unit: string;
}

export interface Achievement {
  id: string;
  name: string;
  description: string;
  unlockedAt?: number;
  condition: string;
}

export type AppScreen =
  | 'home'
  | 'add'
  | 'history'
  | 'stats'
  | 'calendar'
  | 'safety'
  | 'settings'
  | 'profile';

export interface UserSettings {
  pinHash?: string; // PBKDF2 verifier, never the raw PIN
  useBiometrics?: boolean;
  darkTheme: boolean;
  dailyLimit?: number;
  limitSubstance?: string;
  notifications: boolean;
  reminderEat: boolean;
  reminderWater: boolean;
  reminderBreak: boolean;
  emergencyContact?: string;
  language: 'ru' | 'en';
  dataExportPassword?: string;
  onboardingCompleted: boolean;
  activeAccountId?: string;
  /** navigator.storage.persist() отклонён браузером → предлагаем экспорт важных данных. */
  storagePersistDenied?: boolean;
  /** Баннер про экспорт закрыл осознанно. */
  storagePersistNoticeDismissed?: boolean;
  /** Осознанное согласие на обезличенную аналитику; отдельно от onboardingCompleted (миграция в Блоке E). */
  analyticsConsent?: boolean;
  /** Явное согласие на синхронизацию записей на сервер (GDPR Art. 9(2)(a)); отзыв останавливает отправку. */
  syncConsent?: boolean;
  syncReconciled?: boolean;
}

export interface TimerState {
  id: string;
  type: 'usage' | 'break' | 'nors' | 'effect';
  substanceId?: string;
  startedAt: number;
  durationMinutes: number;
  alarmAt: number;
  active: boolean;
  label: string;
}

export interface NorsSession {
  id: string;
  startedAt: number;
  substanceId?: string;
  methodId?: string;
  checkInInterval: number;
  lastCheckIn: number;
  status: 'active' | 'checked' | 'overdue' | 'ended';
  emergencyContact?: string;
  notes?: string;
}

export interface LocalAccount {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface AccountSnapshotCounts {
  entries: number;
  batches: number;
  sleep: number;
  mood: number;
  food: number;
  water: number;
}

export interface AccountSnapshot {
  id: string;
  accountId: string;
  label: string;
  createdAt: number;
  counts: AccountSnapshotCounts;
  payload: {
    entries: ConsumptionEntry[];
    batches: Batch[];
    sleep: SleepEntry[];
    mood: MoodEntry[];
    food: FoodEntry[];
    water: WaterEntry[];
  };
}
