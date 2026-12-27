import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('public website entry points', () => {
  it('keeps the existing overview URL while showing visitors the landing at root', () => {
    const overview = readFileSync('landing/index.html', 'utf8');
    const alias = readFileSync('scripts/pages/landing-redirect.html', 'utf8');
    expect(overview.includes('id="legacy-app-launch"')).toBe(true);
    expect(overview.includes('class="open-diary" href="/app/"')).toBe(true);
    expect(alias).toContain("location.replace('/' + location.search + location.hash)");
    expect(alias).not.toContain('telegram-web-app.js');
  });
});
