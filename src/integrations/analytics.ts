// Optional privacy candidate: direct, one-shot public event ingestion.
// No SDK, persistent analytics identifier, retry queue, cookies, or automatic events.
// A request already delivered to the server cannot be recalled by AbortController.
import { accountKey } from './account';
import { createUuid } from '../utils/ids';
import { POSTHOG_HOST, POSTHOG_PROJECT_KEY } from './analytics.public';

let denyLocally = false;
const consentKey = () => accountKey('usnee-analytics-consent');
const CHANGED = 'usnee:analytics-consent';
let analyticsSessionId: string | null = null;
let sessionGrant: string | null = null;
const pending = new Map<AbortController, ReturnType<typeof setTimeout>>();
const MAX_PENDING = 8;
const REQUEST_TIMEOUT_MS = 10_000;

export interface AnalyticsProps {
  [k: string]: string | number | boolean | null;
}

function finish(controller: AbortController): void {
  const timeout = pending.get(controller);
  if (timeout !== undefined) clearTimeout(timeout);
  pending.delete(controller);
}

function stopAnalytics(): void {
  sessionGrant = null;
  analyticsSessionId = null;
  for (const controller of pending.keys()) {
    finish(controller);
    controller.abort();
  }
}

// A stale Zustand write must not carry a previous grant back into effect. Only the settings
// switch writes this account-scoped grant generation. It is local and is never sent.
function readGrant(): string | null {
  if (import.meta.env.MODE === 'p1' || denyLocally) return null;
  try {
    const value = localStorage.getItem(consentKey());
    return value && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value : null;
  } catch { return null; }
}

export const getAnalyticsConsent = (): boolean => readGrant() !== null;

export function subscribeAnalyticsConsent(onChange: () => void = () => {}): () => void {
  if (import.meta.env.MODE === 'p1') return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== consentKey()) return;
    if (sessionGrant !== readGrant()) stopAnalytics();
    onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGED, onChange);
  };
}

export function setAnalyticsConsent(consent: boolean): boolean {
  if (import.meta.env.MODE === 'p1') return false;
  if (!consent) stopAnalytics();
  let saved = false;
  try {
    const key = consentKey();
    if (consent) {
      if (typeof crypto?.getRandomValues !== 'function') throw new Error('random unavailable');
      const grant = createUuid();
      localStorage.setItem(key, grant);
      saved = localStorage.getItem(key) === grant;
    } else {
      localStorage.removeItem(key);
      saved = localStorage.getItem(key) === null;
    }
  } catch { /* No durable permission available. */ }
  denyLocally = !saved;
  if (!saved || sessionGrant !== readGrant()) stopAnalytics();
  window.dispatchEvent(new Event(CHANGED));
  return saved;
}

export function initAnalytics(): void {
  const grant = readGrant();
  if (sessionGrant !== grant) stopAnalytics();
  if (!grant || analyticsSessionId) return;
  try {
    if (typeof document === 'undefined' || typeof crypto === 'undefined' ||
        typeof crypto.getRandomValues !== 'function') return;
    analyticsSessionId = createUuid();
    sessionGrant = grant;
  } catch {
    // Drop analytics if a strong random identifier cannot be generated.
  }
}

const EVENT_ALLOWLIST: Record<string, readonly string[]> = {
  app_open: ['source'],
  screen_view: ['name'],
  record_created: [],
  record_repeated: [],
  record_undone: [],
  stats_viewed: [],
  safety_opened: [],
  app_error: ['class']
};

const SCREEN_NAMES = new Set([
  '/', '/add', '/add/bulk', '/history', '/stats', '/progress', '/learn', '/calendar',
  '/safety', '/settings', '/profile', '/partials', '/sites', '/accounts'
]);
const APP_SOURCES = new Set(['telegram', 'pwa']);
const ERROR_CLASSES = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'UnknownError']);

function sanitize(event: string, props?: AnalyticsProps): AnalyticsProps | undefined {
  if (!Object.prototype.hasOwnProperty.call(EVENT_ALLOWLIST, event)) return undefined;
  const allowed = EVENT_ALLOWLIST[event];
  if (!allowed.length) return {};
  if (!props) return undefined;
  if (event === 'screen_view' && (typeof props.name !== 'string' || !SCREEN_NAMES.has(props.name))) return undefined;
  if (event === 'app_open' && (typeof props.source !== 'string' || !APP_SOURCES.has(props.source))) return undefined;
  if (event === 'app_error' && (typeof props.class !== 'string' || !ERROR_CLASSES.has(props.class))) return undefined;
  const out: AnalyticsProps = {};
  for (const key of allowed) {
    if (key in props && props[key] !== undefined && props[key] !== null) out[key] = props[key];
  }
  return out;
}

export function trackEvent(event: string, props?: AnalyticsProps): void {
  if (import.meta.env.MODE === 'p1') return;
  // Read the authoritative choice even if a background tab has not yet handled its storage event.
  initAnalytics();
  if (!analyticsSessionId || pending.size >= MAX_PENDING) return;
  const clean = sanitize(event, props);
  if (!clean) return;
  let controller: AbortController | undefined;
  try {
    controller = new AbortController();
    const current = controller;
    const timeout = setTimeout(() => {
      finish(current);
      current.abort();
    }, REQUEST_TIMEOUT_MS);
    pending.set(current, timeout);
    // Documented legacy single-event endpoint: https://posthog.com/docs/api/capture
    // Do not change host or ingestion options without privacy review.
    void fetch(POSTHOG_HOST + '/i/v0/e/', {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      keepalive: false,
      signal: current.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_PROJECT_KEY,
        event,
        distinct_id: analyticsSessionId,
        uuid: createUuid(),
        timestamp: new Date().toISOString(),
        properties: {
          $process_person_profile: false,
          $geoip_disable: true,
          app: 'usnee',
          platform: 'web',
          ...clean
        }
      })
    }).catch(() => { /* one attempt: no log and no retry */ })
      .finally(() => finish(current));
  } catch {
    if (controller) {
      finish(controller);
      controller.abort();
    }
    // Analytics is best-effort and must not interrupt the UI.
  }
}
