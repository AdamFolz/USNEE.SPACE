#!/usr/bin/env node
/**
 * tools/shoot-miniapp.mjs — съёмка реального Mini App в headless Chrome (дорожка L10).
 *
 * Как устроен харнесс:
 *  - временный профиль Chrome в %TEMP%\opencode (НЕ дефолтный, НЕ CDP 9333);
 *  - каждый сценарий — отдельный BrowserContext => чистые IndexedDB/localStorage;
 *  - /telegram-web-app.js подменяется стабом window.Telegram.WebApp: реальный
 *    вендоренный скрипт присваивает window.Telegram.WebApp безусловно (строка
 *    `window.Telegram.WebApp = WebApp`), поэтому evaluateOnNewDocument не
 *    переживает его загрузку — только перехват запроса;
 *  - тем же перехватом: POST /api/sync/operations -> ?force=conflict по флагу
 *    сценария и задержка первого flush (поймать pending-статус).
 *    server/mock-sync.mjs НЕ правится: он уже умеет ?force=conflict.
 *  - SPA: никакого networkidle — ожидания по конкретному тексту/селектору.
 *
 * Запуск (нужны серверы): npm run dev:api (8788) и npm run dev (5173),
 * .env.local: VITE_API_BASE_URL=http://127.0.0.1:8788, VITE_ALLOW_DEV_INITDATA=1
 *   node tools/shoot-miniapp.mjs            — все сценарии
 *   node tools/shoot-miniapp.mjs 03 05      — только указанные коды
 *
 * Артефакты: docs/handoff/shots/NN-имя.png + stdout-отчёт (JSON в конце).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const APP = process.env.USNEE_APP_URL ?? 'http://127.0.0.1:5173';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'docs', 'handoff', 'shots');
const VIEW = { width: 390, height: 844, deviceScaleFactor: Number(process.env.USNEE_SHOOT_DPR ?? 3) };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* Стаб Telegram WebApp — контракт из src/integrations/telegram.ts:
   initData (mock принимает любую с hash= и user=), themeParams,
   viewport-метрики, BackButton, HapticFeedback, onEvent/offEvent. */
const TG_STUB = `
(function () {
  var viewportHandlers = [];
  window.__tgCalls = [];
  var webApp = {
    initData: 'query_id=AADEF1234567890123&user=%7B%22id%22%3A777001%2C%22first_name%22%3A%22Test%22%2C%22language_code%22%3A%22ru%22%7D&auth_date=1733000000&hash=deadbeefdeadbeefdeadbeefdeadbeef',
    initDataUnsafe: { user: { id: 777001, first_name: 'Test', language_code: 'ru' } },
    version: '7.0', platform: 'ios', colorScheme: 'dark',
    themeParams: { bg_color: '#0f0d0b', secondary_bg_color: '#1b1714' },
    viewportHeight: window.innerHeight, viewportStableHeight: window.innerHeight,
    isExpanded: true,
    ready: function () { window.__tgCalls.push('ready'); },
    expand: function () { window.__tgCalls.push('expand'); },
    close: function () { window.__tgCalls.push('close'); },
    setHeaderColor: function (c) { window.__tgCalls.push('setHeaderColor:' + c); },
    setBackgroundColor: function (c) { window.__tgCalls.push('setBackgroundColor:' + c); },
    enableClosingConfirmation: function () { window.__tgCalls.push('enableClosingConfirmation'); },
    disableClosingConfirmation: function () { window.__tgCalls.push('disableClosingConfirmation'); },
    onEvent: function (e, h) { if (e === 'viewportChanged') viewportHandlers.push(h); },
    offEvent: function (e, h) { viewportHandlers = viewportHandlers.filter(function (x) { return x !== h; }); },
    BackButton: {
      show: function () { window.__tgCalls.push('BackButton.show'); },
      hide: function () { window.__tgCalls.push('BackButton.hide'); },
      onClick: function (h) { window.__tgBackClick = h; },
      offClick: function (h) { if (window.__tgBackClick === h) window.__tgBackClick = null; }
    },
    HapticFeedback: {
      impactOccurred: function (s) { window.__tgCalls.push('haptic:impact:' + s); },
      notificationOccurred: function (t) { window.__tgCalls.push('haptic:notify:' + t); },
      selectionChanged: function () { window.__tgCalls.push('haptic:selection'); }
    }
  };
  window.Telegram = window.Telegram || {};
  window.Telegram.WebApp = webApp;
})();
`;

/* ------------------------------------------------------------------ */
/* Примитивы ожидания (без networkidle)                               */

async function gotoUrl(page, hash) {
  await page.goto(`${APP}/#${hash}`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
}

async function hasText(page, text) {
  // innerText отражает CSS text-transform (например «С ЧЕГО НАЧАТЬ») — сравниваем без регистра
  return page.evaluate((t) => (document.body?.innerText ?? '').toLowerCase().includes(t.toLowerCase()), text);
}

async function waitForText(page, text, timeout = 15_000) {
  const started = Date.now();
  for (;;) {
    if (await hasText(page, text)) return;
    if (Date.now() - started > timeout) throw new Error(`timeout waiting text "${text}"`);
    await sleep(150);
  }
}

/* BottomSheet/слайды анимируются — клик в момент transform даёт "not clickable".
   Все клики идём через retry-обёртку. */
async function clickElement(el, what) {
  let lastErr;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try { await el.click(); return; }
    catch (err) { lastErr = err; await sleep(250); }
  }
  throw new Error(`click failed (${what}): ${lastErr?.message ?? lastErr}`);
}

async function clickText(page, text, { exact = false, timeout = 10_000 } = {}) {
  const started = Date.now();
  for (;;) {
    const handle = await page.evaluateHandle((t, e) => {
      const nodes = [...document.querySelectorAll('button, a, [role="button"], label')];
      return nodes.find((n) => (e ? n.textContent?.trim() === t : n.textContent?.includes(t))) ?? null;
    }, text, exact);
    const el = handle.asElement();
    if (el) { await clickElement(el, `text "${text}"`); await handle.dispose(); return; }
    await handle.dispose();
    if (Date.now() - started > timeout) throw new Error(`click timeout: text "${text}"`);
    await sleep(150);
  }
}

async function clickAria(page, label, { index = 0, timeout = 10_000 } = {}) {
  const started = Date.now();
  for (;;) {
    const handles = await page.$$(`[aria-label="${label}"]`);
    if (handles.length > index) { await clickElement(handles[index], `aria "${label}"`); return; }
    if (Date.now() - started > timeout) throw new Error(`click timeout: aria-label "${label}"`);
    await sleep(150);
  }
}

/** Все тексты StatusBadge в Журнале. */
async function badgeTexts(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('span')]
      .filter((n) => n.className?.toString?.().includes?.('min-h-6') && n.textContent?.trim())
      .map((n) => n.textContent.trim())
  );
}

async function waitBadge(page, text, timeout = 15_000) {
  const started = Date.now();
  for (;;) {
    if ((await badgeTexts(page)).some((b) => b.includes(text))) return;
    if (Date.now() - started > timeout) throw new Error(`badge timeout: "${text}" (seen: ${JSON.stringify(await badgeTexts(page))})`);
    await sleep(250);
  }
}

async function typeInto(page, selector, value) {
  await page.waitForSelector(selector, { timeout: 10_000 });
  const el = await page.$(selector);
  await clickElement(el, `type target ${selector}`);
  await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
  await page.type(selector, value, { delay: 15 });
}

/* ------------------------------------------------------------------ */
/* Состояние прогона                                                  */

let shotIndex = 0;
{
  // нумерация продолжается с максимума уже лежащих в shots/ файлов — прогоны не затирают друг друга
  try {
    const existing = fs.readdirSync(SHOTS).filter((f) => /^\d\d-/.test(f));
    shotIndex = existing.reduce((max, f) => Math.max(max, Number.parseInt(f.slice(0, 2), 10)), 0);
  } catch { /* каталог появится ниже */ }
}
const usedNames = new Set();
const report = { startedAt: new Date().toISOString(), alerts: [], pages: [] };
let currentPage = null; // для shot()-подписи

async function shot(page, name) {
  shotIndex += 1;
  let base = `${String(shotIndex).padStart(2, '0')}-${name}`;
  let n = 1;
  while (usedNames.has(base)) base = `${String(shotIndex).padStart(2, '0')}-${name}-${++n}`;
  usedNames.add(base);
  const file = path.join(SHOTS, `${base}.png`);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { await page.screenshot({ path: file }); break; }
    catch (err) {
      if (attempt === 2) throw err;
      await sleep(1500); // перезагрузка/навигация в момент съёмки — даём странице устояться
    }
  }
  const rel = path.relative(ROOT, SHOTS).replace(/\\/g, '/') + `/${base}.png`;
  currentPage?.shots.push(rel);
  console.log(`  shot: ${rel}`);
  return rel;
}

async function makePage(browser, flags = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const log = {
    scenario: flags.scenario ?? 'unknown',
    shots: [],
    consoleErrors: [],
    pageErrors: [],
    requestsFailed: [],
    extra: {},
    page,
    close: () => { report.pages.push({ ...log, page: undefined }); currentPage = null; context.close().catch(() => {}); }
  };
  currentPage = log;
  await page.setViewport({ ...VIEW, isMobile: true, hasTouch: true });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const t = msg.text().slice(0, 300);
      log.consoleErrors.push(t);
      console.log(`  console.error: ${t}`);
    }
  });
  page.on('pageerror', (err) => {
    const t = String(err?.message ?? err).slice(0, 300);
    log.pageErrors.push(t);
    console.log(`  pageerror: ${t}`);
  });
  page.on('requestfailed', (req) => {
    const t = `${req.method()} ${req.url().slice(0, 160)} ${req.failure()?.errorText ?? ''}`;
    log.requestsFailed.push(t);
  });
  page.on('dialog', async (dlg) => {
    report.alerts.push(`[${log.scenario}] ${dlg.type()}: ${dlg.message().slice(0, 200)}`);
    console.log(`  dialog: ${dlg.type()}: ${dlg.message().slice(0, 120)}`);
    try { await dlg.accept(dlg.type() === 'prompt' ? '' : undefined); } catch { /* закрыт сценарием */ }
  });

  await page.setRequestInterception(true);
  let opsDelayLeft = flags.slowSyncMs ?? 0;
  page.on('request', async (request) => {
    try {
      const url = request.url();
      if (/\/telegram-web-app\.js(\?|$)/.test(url)) {
        await request.respond({ status: 200, contentType: 'application/javascript', body: TG_STUB });
        return;
      }
      if (url.includes('/api/sync/operations') && flags.forceConflict) {
        const sep = url.includes('?') ? '&' : '?';
        await request.continue({ url: `${url}${sep}force=conflict` });
        return;
      }
      if (url.includes('/api/sync/operations') && request.method() === 'POST' && opsDelayLeft > 0) {
        const ms = opsDelayLeft;
        opsDelayLeft = 0;
        await sleep(ms);
      }
      await request.continue();
    } catch { /* гонка с закрытием страницы/перехватом */ }
  });
  return { page, context, log };
}

/* Общие завязки сценариев */

const STEP = process.env.USNEE_SHOOT_STEPS === '1';
let stepNo = 0;
const step = (name) => { stepNo += 1; if (STEP) console.log(`    step ${stepNo}: ${name}`); };

async function enterApp(page) {
  step('enterApp:goto');
  await gotoUrl(page, '/');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      // сигнал именно онбординга: текст «с чего начать» встречается и в карточке Настроек
      await page.waitForSelector('[aria-label="Пропустить знакомство"]', { timeout: 8_000 });
      step(`enterApp:click-skip#${attempt + 1}`);
      await clickAria(page, 'Пропустить знакомство');
    } catch { /* онбординга нет — уже пройден */ }
    try {
      await page.waitForSelector('[aria-label="Основная навигация"]', { timeout: 6_000 });
      step('enterApp:nav-ok');
      return;
    } catch { /* StrictMode-второй initDB-колбэк мог вернуть онбординг — повторить */ }
    await sleep(1500); // пауза: дать обоим mount-эффектам доработать
  }
  await page.waitForSelector('[aria-label="Основная навигация"]', { timeout: 15_000 });
}

async function giveSyncConsent(page) {
  step('consent:goto');
  await gotoUrl(page, '/settings');
  step('consent:wait');
  await waitForText(page, 'Синхронизация');
  step('consent:evaluate');
  const ok = await page.evaluate(() => {
    const label = [...document.querySelectorAll('label')]
      .find((l) => l.textContent?.includes('Отправлять записи на сервер'));
    const input = label?.querySelector('input[type="checkbox"]');
    if (!input) return 'no-checkbox';
    if (!input.checked) input.click();
    return input.checked ? 'checked' : 'unchecked-after-click';
  });
  if (ok === 'no-checkbox') throw new Error('чекбокс согласия не найден: syncConfig null (нет VITE_* в .env.local?)');
  if (ok !== 'checked') throw new Error(`согласие не выставилось: ${ok}`);
  await sleep(300);
}

/** /add: вещество -> способ -> количество -> «Записать» -> экран сохранения. */
async function createRecord(page, { substance = 'Алкоголь', method = 'Перорально', amount = '20' } = {}) {
  step('record:goto');
  await gotoUrl(page, '/add');
  await waitForText(page, 'Новая запись');
  step('record:substance-open');
  await clickText(page, 'Выбери вещество');
  await page.waitForSelector('[role="listbox"]', { timeout: 10_000 });
  const option = await page.evaluateHandle((name) => {
    const opts = [...document.querySelectorAll('[role="option"]')];
    return opts.find((o) => o.textContent?.includes(name)) ?? opts[0] ?? null;
  }, substance);
  const el = option.asElement();
  if (!el) { await option.dispose(); throw new Error('вещество не найдено в пикере'); }
  step('record:substance-pick');
  await clickElement(el, 'substance option');
  await option.dispose();
  await sleep(350);
  step('record:method');
  await clickText(page, method, { timeout: 8_000 });
  step('record:amount');
  await typeInto(page, '#record-amount', amount);
  await sleep(250);
  step('record:save');
  // клик мог попасть в ре-рендер — ждём с повторными кликами
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await clickText(page, 'Записать', { timeout: 8_000 });
    try { await waitForText(page, 'Сохранено на устройстве', 6_000); break; }
    catch (err) {
      if (attempt === 3) throw err;
      console.log(`    save click lost, retry ${attempt + 1}`);
      await sleep(300);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Сценарии                                                           */

const scenarios = [];
const scenario = (code, name, fn) => scenarios.push({ code, name, fn });

scenario('01', 'onboarding', async (browser) => {
  const { page, log } = await makePage(browser, { scenario: '01-onboarding' });
  await gotoUrl(page, '/');
  await waitForText(page, 'USNEE. Без морали.');
  log.extra.tgCallsOnLoad = await page.evaluate(() => window.__tgCalls?.slice(0, 12) ?? []);
  await shot(page, 'onboarding-slide1');
  for (let i = 0; i < 3; i += 1) { await clickText(page, 'Далее'); await sleep(500); }
  await waitForText(page, '18+');
  await shot(page, 'onboarding-final');
  await clickText(page, 'Начать');
  await page.waitForSelector('[aria-label="Основная навигация"]', { timeout: 15_000 });
  await sleep(600);
  await shot(page, 'home-after-onboarding');
  log.extra.viewportCssVar = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tg-viewport-stable-height') || null);
  log.close();
});

scenario('02', 'record empty->filled->saved', async (browser) => {
  const { page, log } = await makePage(browser, { scenario: '02-record' });
  await enterApp(page);
  await gotoUrl(page, '/add');
  await waitForText(page, 'Новая запись');
  log.extra.saveDisabledWhileEmpty = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Записать'));
    return btn ? { disabled: btn.disabled, label: btn.textContent.trim() } : null;
  });
  await shot(page, 'record-empty');
  await clickText(page, 'Выбери вещество');
  await page.waitForSelector('[role="listbox"]', { timeout: 10_000 });
  await shot(page, 'record-substance-picker');
  await typeInto(page, '#substance-search', 'алк');
  await sleep(300);
  const opt = await page.evaluateHandle(() => document.querySelector('[role="option"]'));
  await clickElement(opt.asElement(), 'first option');
  await opt.dispose();
  await sleep(350);
  await clickText(page, 'Перорально', { timeout: 8_000 });
  await typeInto(page, '#record-amount', '20');
  await sleep(250);
  await shot(page, 'record-filled');
  await clickText(page, 'Записать', { timeout: 8_000 });
  await waitForText(page, 'Сохранено на устройстве');
  await shot(page, 'record-saved');
  log.extra.savedScreenNoTransportClaim = await hasText(page, 'Синхронизация появится, когда будет подключён серверный транспорт');
  log.close();
});

scenario('03', 'sync statuses', async (browser) => {
  const { page, log } = await makePage(browser, { scenario: '03-sync', slowSyncMs: 2500 });
  await enterApp(page);
  await giveSyncConsent(page);
  await createRecord(page);
  await gotoUrl(page, '/history');
  await waitForText(page, 'Журнал');
  const seen = new Set();
  let capturedPending = false;
  for (let i = 0; i < 60; i += 1) {
    for (const b of await badgeTexts(page)) {
      if (!seen.has(b)) console.log(`  badge seen: ${b}`);
      seen.add(b);
      if (/Отправляется|На устройстве|Ждёт/.test(b) && !capturedPending) {
        capturedPending = true;
        await shot(page, 'sync-pending');
      }
    }
    if (seen.has('Синхронизировано') && capturedPending) break;
    await sleep(200);
  }
  await waitBadge(page, 'Синхронизировано', 25_000);
  await sleep(400);
  await shot(page, 'sync-synced');
  log.extra.badgesSeen = [...seen];
  log.extra.pendingCaptured = capturedPending;
  log.extra.uiUsesZhdetOtpravki = [...seen].some((b) => b.includes('Ждёт отправки'));
  log.close();
});

scenario('04', 'delete with confirm', async (browser) => {
  const { page, log } = await makePage(browser, { scenario: '04-delete' });
  await enterApp(page);
  await giveSyncConsent(page);
  await createRecord(page);
  await gotoUrl(page, '/history');
  await waitBadge(page, 'Синхронизировано', 25_000);
  await clickAria(page, 'Удалить');
  await waitForText(page, 'Удалить запись?');
  await shot(page, 'delete-confirm-dialog');
  await clickText(page, 'Удалить', { exact: true, timeout: 8_000 });
  await waitForText(page, 'Пока пусто', 15_000);
  await shot(page, 'delete-after-empty');
  log.extra.deleteConfirmSteps = 1; // один диалог в коде History.tsx — фиксируем как факт
  log.close();
});

scenario('05', 'conflict -> keep local -> diverged', async (browser) => {
  const flags = { scenario: '05-conflict' };
  const { page, log } = await makePage(browser, flags);
  await enterApp(page);
  await giveSyncConsent(page);
  await createRecord(page);
  await gotoUrl(page, '/history');
  await waitBadge(page, 'Синхронизировано', 25_000);

  flags.forceConflict = true; // все ops теперь получают conflict (REVISION_MISMATCH)
  await clickAria(page, 'Изменить');
  await waitForText(page, 'Изменить запись');
  await typeInto(page, '#history-note', 'проверка конфликта');
  await clickText(page, 'Сохранить изменения');
  await waitBadge(page, 'Конфликт', 25_000);
  await shot(page, 'conflict-badge');

  await gotoUrl(page, '/settings');
  await waitForText(page, 'не отправляется', 20_000);
  log.extra.retryButtonHiddenForTerminalCode = !(await hasText(page, 'Повторить'));
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find((b) => b.textContent?.includes('Оставить локально'))?.scrollIntoView({ block: 'center' }));
  await shot(page, 'conflict-settings-card');
  await clickText(page, 'Оставить локально');
  await sleep(600);

  await gotoUrl(page, '/history');
  await waitBadge(page, 'Расходится с сервером', 15_000);
  await shot(page, 'diverged-badge');
  log.extra.divergedHintShown = await hasText(page, 'Измени запись, чтобы отправить заново');
  log.close();
});

scenario('06', 'wipe double-confirm + restore to empty db', async (browser) => {
  const { page, log } = await makePage(browser, { scenario: '06-restore' });
  await enterApp(page);
  await giveSyncConsent(page);
  await createRecord(page);
  await gotoUrl(page, '/history');
  await waitBadge(page, 'Синхронизировано', 25_000);

  await gotoUrl(page, '/settings');
  await waitForText(page, 'Удалить все данные');
  await page.evaluate(() => document.querySelector('[data-testid="wipe-delete-btn"]')?.scrollIntoView({ block: 'center' }));
  await sleep(200);
  await shot(page, 'wipe-stage1');
  await clickText(page, 'Удалить все данные');
  await waitForText(page, 'Точно?');
  await shot(page, 'wipe-stage2-confirm');
  await clickText(page, 'Точно?');
  await waitForText(page, 'Это навсегда.');
  await clickText(page, 'Это навсегда.');
  // resetUserData -> window.location.reload(); настройки сброшены -> снова онбординг
  // ждём именно онбординг-сигнал (переживает reload; текст «с чего начать» бывает и в Настройках)
  await page.waitForSelector('[aria-label="Пропустить знакомство"]', { timeout: 30_000 });
  await shot(page, 'wipe-back-to-onboarding');
  const probe = async () => page.evaluate(() => ({
    showOnboarding: JSON.parse(localStorage.getItem('usnee-app-store') || '{}')?.state?.showOnboarding,
    nav: !!document.querySelector('[aria-label="Основная навигация"]'),
    skip: !!document.querySelector('[aria-label="Пропустить знакомство"]')
  }));
  console.log('    after reload:', JSON.stringify(await probe()));
  await enterApp(page); // skip с ретраями: клик сразу после reload теряется
  console.log('    after enterApp:', JSON.stringify(await probe()));
  await gotoUrl(page, '/history');
  await waitForText(page, 'Пока пусто');
  await shot(page, 'wipe-history-empty');

  await giveSyncConsent(page);
  await waitForText(page, 'Восстановить с сервера');
  await clickText(page, 'Восстановить с сервера');
  const alertsBefore = report.alerts.length;
  const gotAlert = await (async () => {
    for (let i = 0; i < 40; i += 1) {
      if (report.alerts.length > alertsBefore && /Восстановлено|Новых записей/.test(report.alerts.at(-1))) return report.alerts.at(-1);
      await sleep(250);
    }
    return null;
  })();
  log.extra.restoreAlert = gotAlert;
  await gotoUrl(page, '/history');
  await waitBadge(page, 'Синхронизировано', 20_000);
  await shot(page, 'restored-history');
  log.extra.historyStillEmpty = await hasText(page, 'Пока пусто');
  log.close();
});

scenario('07', 'narrow widths 320/360', async (browser) => {
  for (const width of [320, 360]) {
    const { page, log } = await makePage(browser, { scenario: `07-w${width}` });
    await page.setViewport({ width, height: 740, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    await enterApp(page);
    await createRecord(page);
    await gotoUrl(page, '/');
    await page.waitForSelector('[aria-label="Основная навигация"]', { timeout: 15_000 });
    await sleep(600);
    await shot(page, `home-${width}`);
    await gotoUrl(page, '/add');
    await waitForText(page, 'Новая запись');
    await sleep(300);
    await shot(page, `record-${width}`);
    await gotoUrl(page, '/history');
    await waitForText(page, 'Журнал');
    await sleep(400);
    await shot(page, `history-${width}`);
    log.extra.overflowX = await page.evaluate(() =>
      document.documentElement.scrollWidth > window.innerWidth
        ? { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth } : null);
    log.close();
  }
});

/* ------------------------------------------------------------------ */

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const only = process.argv.slice(2).filter((a) => /^\d+$/.test(a));
  const run = scenarios.filter((s) => only.length === 0 || only.includes(s.code));

  const profile = fs.mkdtempSync(path.join('C:\\Users\\Jonson\\AppData\\Local\\Temp\\opencode', 'usnee-shoot-'));
  console.log(`profile: ${profile}`);
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 180_000,
    args: [
      `--user-data-dir=${profile}`,
      '--no-first-run', '--no-default-browser-check',
      '--disable-features=Translate', '--disable-background-timer-throttling',
      '--disable-popup-blocking', '--hide-scrollbars'
    ]
  });

  for (const [name, url] of [['vite', `${APP}/`], ['mock-api', 'http://127.0.0.1:8788/api/health']]) {
    try {
      const r = await fetch(url);
      console.log(`${name}: HTTP ${r.status}`);
    } catch (err) {
      console.error(`${name}: НЕ ОТВЕЧАЕТ (${err.message}) — нужны npm run dev и npm run dev:api`);
      await browser.close();
      fs.rmSync(profile, { recursive: true, force: true });
      process.exit(2);
    }
  }

  const results = [];
  for (const s of run) {
    console.log(`\n=== ${s.code} ${s.name} ===`);
    const t0 = Date.now();
    try {
      await s.fn(browser);
      results.push({ code: s.code, name: s.name, status: 'PASS', ms: Date.now() - t0 });
    } catch (err) {
      const log = currentPage;
      if (log?.page) { try { await shot(log.page, `${s.code}-FAILED`); } catch { /* страница мертва */ } }
      results.push({ code: s.code, name: s.name, status: 'FAIL', error: String(err?.message ?? err).slice(0, 300), ms: Date.now() - t0 });
      console.log(`  FAIL: ${err?.message ?? err}`);
    }
    currentPage?.close?.();
    await sleep(400); // outbox-интервалы/таймеры между контекстами
  }

  await browser.close();
  fs.rmSync(profile, { recursive: true, force: true });

  const summary = { results, alerts: report.alerts, pages: report.pages };
  console.log('\n==== ИТОГ ====');
  console.log(JSON.stringify(summary, null, 2));
  if (results.some((r) => r.status === 'FAIL')) process.exitCode = 1;
}

main().catch((err) => { console.error('FATAL', err); process.exit(1); });
