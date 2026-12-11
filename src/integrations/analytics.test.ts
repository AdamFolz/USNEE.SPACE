import { beforeEach, describe, expect, it, vi } from 'vitest';

const { init } = vi.hoisted(() => ({ init: vi.fn() }));

vi.mock('posthog-js', () => ({ default: { init } }));
vi.mock('./analytics.public', () => ({
  POSTHOG_HOST: 'https://analytics.test',
  POSTHOG_PROJECT_KEY: 'test-key'
}));

describe('analytics consent', () => {
  beforeEach(() => {
    vi.resetModules();
    init.mockReset();
  });

  it('does not initialize or track before explicit consent', async () => {
    const analytics = await import('./analytics');

    analytics.initAnalytics();
    analytics.trackEvent('app_open', { source: 'pwa' });

    expect(init).not.toHaveBeenCalled();
  });

  it('opts in without emitting a consent event and stops tracking after revocation', async () => {
    const analytics = await import('./analytics');
    const client = {
      opt_in_capturing: vi.fn(),
      opt_out_capturing: vi.fn(),
      register: vi.fn(),
      capture: vi.fn()
    };

    analytics.setAnalyticsConsent(true);
    const options = init.mock.calls[0][1] as { loaded: (value: typeof client) => void };
    options.loaded(client);

    expect(client.opt_in_capturing).toHaveBeenCalledOnce();
    analytics.trackEvent('app_open', { source: 'pwa' });
    expect(client.capture).toHaveBeenCalledWith('app_open', { source: 'pwa' });

    analytics.setAnalyticsConsent(false);
    analytics.trackEvent('app_open', { source: 'pwa' });
    expect(client.opt_out_capturing).toHaveBeenCalledOnce();
    expect(client.capture).toHaveBeenCalledOnce();
  });

  it('opts out if consent is revoked before the SDK finishes loading', async () => {
    const analytics = await import('./analytics');
    const client = {
      opt_in_capturing: vi.fn(),
      opt_out_capturing: vi.fn(),
      register: vi.fn(),
      capture: vi.fn()
    };

    analytics.setAnalyticsConsent(true);
    const options = init.mock.calls[0][1] as { loaded: (value: typeof client) => void };
    analytics.setAnalyticsConsent(false);
    options.loaded(client);

    expect(client.opt_out_capturing).toHaveBeenCalledOnce();
    expect(client.capture).not.toHaveBeenCalled();
  });
});
