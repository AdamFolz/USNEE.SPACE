// CHROME_BIN=<Chrome/Edge binary> [USNEE_OLD_DIST=<last release dist>] node scripts/pages/smoke-browser.mjs
// Puppeteer creates a new, temporary profile. Use loopback only; never use a personal browser or a real launch.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { testSite } from './test-site.mjs';

const dist = resolve('dist'), old = process.env.USNEE_OLD_DIST;
const site = await testSite(old || dist);
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN, headless: true, pipe: true,
  args: ['--disable-background-networking', '--disable-sync', '--no-first-run', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
const origin = site.origin;
const page = await browser.newPage();
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', e => errors.push(e.name));
const go = async route => page.goto(origin + route, { waitUntil: 'domcontentloaded' });
const appMounted = () => page.waitForFunction(() => !!document.querySelector('#root')?.childElementCount);
const active = suffix => page.waitForFunction(async suffix => !!(await navigator.serviceWorker.getRegistrations())
  .find(r => r.active?.state === 'activated' && new URL(r.scope).pathname === suffix), {}, suffix);
const controlled = scope => page.waitForFunction(scope => navigator.serviceWorker.controller?.scriptURL.endsWith(scope), {}, scope);
const report = message => console.log('PASS ' + message);

async function fixture(write = false) {
  return page.evaluate(async write => {
    const db = await new Promise((ok, fail) => { const r = indexedDB.open('usnee-db');
      r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
    try {
      return await new Promise((ok, fail) => {
        const tx = db.transaction('mood', write ? 'readwrite' : 'readonly'), store = tx.objectStore('mood');
        if (write) store.put({ id: 'routing-fixture', timestamp: 1000, mood: 'neutral', intensity: 1, notes: 'fixture' });
        const r = store.get('routing-fixture');
        tx.oncomplete = () => ok(r.result?.notes); tx.onerror = () => fail(tx.error);
      });
    } finally { db.close(); }
  }, write);
}

try {
  if (old) {
    await go('/'); await appMounted(); await active('/');
    await page.reload({ waitUntil: 'domcontentloaded' }); await appMounted(); await controlled('/sw.js');
    assert.equal(await fixture(true), 'fixture');
    await page.evaluate(async () => {
      sessionStorage.setItem('usnee-draft:route-probe', JSON.stringify({ts:Date.now(),data:{text:'draft'}}));
      localStorage.setItem('routing-fixture', 'kept');
      window.routeSentinel = 'same document';
      const other = await caches.open('unrelated-fixture'); await other.put('/qa-marker', new Response('unrelated'));
    });
    const swEvents = await page.createCDPSession(), versions = new Map();
    swEvents.on('ServiceWorker.workerVersionUpdated', ({ versions: updated }) => {
      for (const v of updated) if (v.scriptURL === origin + '/sw.js') versions.set(v.versionId, v.status);
    });
    await swEvents.send('ServiceWorker.enable');
    site.use(dist);
    await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg.update(); });
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()).waiting);
    assert.equal(await page.evaluate(() => window.routeSentinel), 'same document');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b=>b.textContent === 'Обновить'));
    await page.evaluate(() => [...document.querySelectorAll('button')].find(b=>b.textContent === 'Обновить').click());
    await page.waitForFunction(() => document.body.textContent.includes('незавершённая запись'));
    assert.equal(await page.evaluate(() => window.routeSentinel), 'same document');
    const peer = await browser.newPage();
    await peer.goto(origin + '/', {waitUntil:'domcontentloaded'});
    await peer.waitForFunction(() => [...document.querySelectorAll('button')].some(b=>b.textContent === 'Обновить'));
    await peer.evaluate(() => [...document.querySelectorAll('button')].find(b=>b.textContent === 'Обновить').click());
    // Give activation/controllerchange a chance to fire after the peer clicks.
    await peer.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg.waiting) throw new Error('peer took over another open diary');
      await new Promise(resolve => setTimeout(resolve, 750));
      if (!reg.waiting) throw new Error('migration did not wait for the other tab');
    });
    assert.equal(await page.evaluate(() => window.routeSentinel), 'same document');
    await peer.close();
    report('old worker waits: a live draft is not reloaded, even if a second tab requests update');
    // Simulate closing the old document, not deleting browser storage or force-activating a worker.
    const waitingId = [...versions].find(([, status]) => status === 'installed')?.[0];
    assert.ok(waitingId, 'native observer saw the installed migration worker');
    await page.goto('data:text/html,Outside%20diary%20scope');
    const deadline = Date.now() + 12000;
    while (versions.get(waitingId) !== 'activated' && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(versions.get(waitingId), 'activated', 'worker activates after all old documents leave');
    await swEvents.detach();
    await go('/landing/#intro');
    await page.waitForSelector('.open-diary');
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('usnee-draft:route-probe')).data.text), 'draft');
    // Offline before the new scope has ever installed must still open the old cached diary.
    site.offline(true); await go('/'); await appMounted(); assert.equal(await fixture(), 'fixture');
    site.offline(false); report('legacy offline launch keeps its cached app and real diary store');
  }
  for (const [path, status] of [['/',200],['/app/',200],['/landing/',200],['/privacy/',200],['/terms/',200],['/not-a-page',404]])
    assert.equal((await fetch(origin + path)).status, status, path);
  await page.setViewport({ width:390, height:844, deviceScaleFactor:1 });
  await go('/'); await page.waitForSelector('header .open-diary');
  const box = await page.$eval('.open-diary', a => { const r=a.getBoundingClientRect();
    return {visible: r.width>0 && r.height>=44 && r.x>=0 && r.right<=innerWidth, clickable: a.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}; });
  assert.ok(box.visible && box.clickable, 'first-screen diary CTA');
  await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.click('.open-diary')]);
  await appMounted(); assert.equal(new URL(page.url()).pathname, '/app/');
  await active('/app/'); await page.reload({waitUntil:'domcontentloaded'}); await appMounted(); await controlled('/app/sw.js');
  report('390×844: root landing → visible CTA → mounted app; six HTTP routes incl. 404');
  if (old) {
    assert.equal(await fixture(), 'fixture');
    assert.equal(await page.evaluate(() => localStorage.getItem('routing-fixture')), 'kept');
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('usnee-draft:route-probe')).data.text),'draft');
    assert.equal(await page.evaluate(async () => (await (await caches.open('unrelated-fixture')).match('/qa-marker')).text()), 'unrelated');
    report('same-origin diary row, settings marker, session draft and unrelated cache preserved');
  }
  await go('/#/history'); await appMounted(); assert.equal(new URL(page.url()).hash, '#/history');
  assert.equal(new URL(page.url()).pathname, '/app/');
  const raw = 'auth_date=0&test=literal+%&hash=synthetic';
  await go('/?source=fixture#tgWebAppVersion=7.1&tgWebAppData=' + encodeURIComponent(raw));
  await page.waitForFunction(() => !!window.Telegram?.WebApp?.initData);
  assert.equal(await page.evaluate(() => window.Telegram.WebApp.initData), raw);
  assert.equal(new URL(page.url()).pathname, '/app/'); assert.equal(new URL(page.url()).search, '?source=fixture');
  assert.equal(new URL(page.url()).hash.includes('tgWebAppData='), true);
  report('legacy browser hash and synthetic Telegram fragment reach actual vendored SDK byte-for-byte');
  site.offline(true);
  await go('/app/'); await appMounted(); await controlled('/app/sw.js');
  if (old) { await go('/'); await appMounted(); assert.equal(new URL(page.url()).pathname, '/app/'); }
  report('scoped worker serves installed diary offline, including upgraded root shortcut');
  if (process.env.USNEE_ROLLBACK_DIST) {
    site.offline(false); site.use(process.env.USNEE_ROLLBACK_DIST);
    await go('/?source=rollback#/history'); await appMounted();
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash,
      '/app/?source=rollback#/history');
    await go('/landing/#intro'); await page.waitForSelector('header .open-diary');
    assert.equal(new URL(page.url()).pathname, '/landing/');
    if (old) assert.equal(await fixture(), 'fixture');
    report('app-first rollback keeps /app/, saved row and old links; /landing/ serves overview');
  }
  assert.deepEqual(errors, [], 'no uncaught page JS errors');
} finally { await browser.close(); await site.stop(); }
