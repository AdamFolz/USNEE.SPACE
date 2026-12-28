import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const landing = readFileSync('landing/index.html', 'utf8');
const go = (url, installed = false, ios = false) => {
  const script = landing.match(/<script id="legacy-app-launch">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'root must handle old diary launches before landing scripts');
  const current = new URL(url, 'https://test.invalid');
  let target = null;
  runInNewContext(script, {
    location: { pathname: current.pathname, search: current.search, hash: current.hash,
      replace(next) { target = next; } },
    navigator: { standalone: ios }, matchMedia: () => ({ matches: installed }),
  });
  return target;
};

test('a plain visit and landing anchors stay on the landing', () => {
  for (const url of ['/', '/#data', '/?utm_medium=test', '/?note=tgWebAppData=x', '/#faketgWebAppVersion=1'])
    assert.equal(go(url), null, url);
});
test('existing diary hash links and Telegram launch fields move without reserialization', () => {
  for (const tail of ['#/history', '?x=%2f#/', '?tgWebAppStartParam=history',
    '#tgWebAppData=a%2Bb%2526c&tgWebAppPlatform=tdesktop', '?foo=1&tgWebAppVersion=7.1#tgWebAppData=x%2523'])
    assert.equal(go('/' + tail), '/app/' + tail);
});
test('old installed home-screen shortcut opens the app; explicit landing anchors still work', () => {
  assert.equal(go('/', true), '/app/');
  assert.equal(go('/', false, true), '/app/');
  assert.equal(go('/#intro', true), null);
});
test('browser CTA opens the diary without leaving this origin', () => {
  assert.ok(landing.includes('class="secondary" href="/app/"'));
  assert.ok(landing.includes('class="open-diary" href="/app/"'));
});
