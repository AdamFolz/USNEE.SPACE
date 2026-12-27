import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./analytics.public', () => ({
  POSTHOG_HOST: 'https://analytics.test',
  POSTHOG_PROJECT_KEY: 'test-key'
}));

const fetchMock = vi.fn<typeof fetch>();
const readBody = (call: number) => JSON.parse(String(fetchMock.mock.calls[call][1]?.body));

describe('direct analytics transport (optional candidate)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('does not send anything before explicit consent, on consent alone, or after revocation', async () => {
    const analytics = await import('./analytics');
    analytics.initAnalytics();
    analytics.trackEvent('app_open', { source: 'pwa' });
    expect(fetchMock).not.toHaveBeenCalled();
    analytics.setAnalyticsConsent(true);
    expect(fetchMock).not.toHaveBeenCalled();
    analytics.setAnalyticsConsent(false);
    analytics.trackEvent('app_open', { source: 'pwa' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks a stale tab immediately after another tab removes this account’s explicit grant', async () => {
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    analytics.trackEvent('stats_viewed');
    expect(fetchMock).toHaveBeenCalledOnce();
    // Same-origin localStorage has changed, but the other tab's storage event has not run yet.
    localStorage.removeItem('usnee-analytics-consent');
    localStorage.setItem('usnee-app-store', JSON.stringify({ state: { settings: { analyticsConsent: true } } }));
    analytics.trackEvent('stats_viewed');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not send when consent storage is unreadable, even with a grant in memory', async () => {
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    const unavailable = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('unavailable'); });
    try {
      analytics.trackEvent('stats_viewed');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { unavailable.mockRestore(); }
  });

  it('rotates identity and cancels an old grant after revoke/regrant before either storage event', async () => {
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {})); // in flight in A
    const a = await import('./analytics');
    a.setAnalyticsConsent(true);
    a.trackEvent('stats_viewed');
    const prior = readBody(0).distinct_id;
    const oldSignal = fetchMock.mock.calls[0][1]?.signal;
    vi.resetModules(); // B has a separate session, but shares the same account preference.
    const b = await import('./analytics');
    b.setAnalyticsConsent(false);
    b.setAnalyticsConsent(true);
    const permission = localStorage.getItem('usnee-analytics-consent');
    a.trackEvent('stats_viewed'); // A has not run any storage events yet.
    expect(readBody(1).distinct_id).not.toBe(prior);
    expect(oldSignal?.aborted).toBe(true);
    expect(permission).toBeTruthy();
    expect(JSON.stringify(readBody(1))).not.toContain(permission!);
  });

  it('does not send anything in the isolated P1 build', async () => {
    vi.stubEnv('MODE', 'p1');
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    analytics.initAnalytics();
    analytics.trackEvent('app_open', { source: 'pwa' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the documented single-event envelope only and explicit request privacy flags', async () => {
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    analytics.trackEvent('screen_view', { name: '/profile', extra: 'private-fixture' });
    analytics.trackEvent('app_open', { source: 'telegram', token: 'private-fixture' });
    analytics.trackEvent('record_created', { notes: 'private-fixture' });
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const first = fetchMock.mock.calls[0];
    expect(first[0]).toBe('https://analytics.test/i/v0/e/');
    expect(first[1]).toMatchObject({
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', keepalive: false, mode: 'cors',
      headers: { 'Content-Type': 'application/json' }, signal: expect.any(AbortSignal)
    });
    const body = readBody(0);
    expect(body).toEqual({ api_key: 'test-key', event: 'screen_view', distinct_id: expect.any(String), uuid: expect.any(String), timestamp: expect.any(String),
      properties: { $process_person_profile: false, $geoip_disable: true, app: 'usnee', platform: 'web', name: '/profile' } });
    expect(readBody(1).distinct_id).toBe(body.distinct_id);
    expect(readBody(1).uuid).not.toBe(body.uuid);
    expect(readBody(2).properties).toEqual({ $process_person_profile: false, $geoip_disable: true, app: 'usnee', platform: 'web' });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('private-fixture');
  });

  it('rejects unknown route, source, error class, and event names', async () => {
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    analytics.trackEvent('screen_view', { name: '/private-fixture' });
    analytics.trackEvent('app_open', { source: 'private-fixture' });
    analytics.trackEvent('app_error', { class: 'private-fixture' });
    analytics.trackEvent('unknown_event', { anything: 'private-fixture' });
    analytics.trackEvent('toString');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts in-flight requests on revocation, drops future events, and uses a new ID after reconsent', async () => {
    fetchMock.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    analytics.trackEvent('stats_viewed');
    const before = readBody(0).distinct_id;
    const signal = fetchMock.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    analytics.setAnalyticsConsent(false);
    expect(signal?.aborted).toBe(true);
    analytics.trackEvent('stats_viewed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    analytics.setAnalyticsConsent(true);
    analytics.trackEvent('stats_viewed');
    expect(readBody(1).distinct_id).not.toBe(before);
    analytics.setAnalyticsConsent(false);
    await Promise.resolve();
  });

  it('does not retry HTTP 503 or rejected fetch, even without revocation', async () => {
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetchMock.mockRejectedValueOnce(new TypeError('network'));
    analytics.trackEvent('stats_viewed');
    analytics.trackEvent('safety_opened');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bounds pending sends, aborts timed out ones, permits later legitimate events', async () => {
    fetchMock.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const analytics = await import('./analytics');
    analytics.setAnalyticsConsent(true);
    for (let i = 0; i < 10; i += 1) analytics.trackEvent('stats_viewed');
    expect(fetchMock).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(fetchMock.mock.calls.every(([, options]) => options?.signal?.aborted)).toBe(true);
    analytics.trackEvent('stats_viewed');
    expect(fetchMock).toHaveBeenCalledTimes(9);
    analytics.setAnalyticsConsent(false);
    await Promise.resolve();
  });
});
