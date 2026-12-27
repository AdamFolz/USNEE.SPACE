import { describe, expect, it } from 'vitest';
import alias from '../../scripts/pages/landing-redirect.html?raw';

describe('public website entry points', () => {
  it('sends the existing overview URL to the root, not to the app', () => {
    expect(alias).toContain("location.replace('/' + location.search + location.hash)");
    expect(alias).toContain('href="https://usnee.space/"');
    expect(alias).not.toContain('telegram-web-app.js');
  });
});
