// vite-плагин «прод-обвязка» (дорожка L2, 03.12.2026).
// Делает три вещи на выходе сборки и ничего в dev:
//
// 1. CSP. В index.html живёт <meta http-equiv="Content-Security-Policy"> с токенами
//    '__SCRIPT_HASHES__' и '__API_ORIGINS__'. После финальной записи dist/index.html
//    (closeBundle) считаем sha256 каждого ИНЛАЙНОВОГО <script> и подставляем хеши —
//    meta-CSP не ломается при правке инлайновых скриптов. В serve-режиме содержимое
//    meta очищается: dev-инлайн (react-refresh preamble, нехэшируемые скрипты Vite)
//    под строгий script-src не помещается, а ломать локальную разработку CSP не должен.
//
// 2. modulepreload на чанк графиков. manualChunks(['recharts']) остаётся (кэш-гранула
//    полезная), но vite выдаёт <link rel="modulepreload" href="…/charts-*.js"> в первом
//    экране. Удаляем его из dist/index.html. ВАЖНО: пока App.tsx статически импортирует
//    страницу с recharts (сейчас это Profile.tsx), чанк всё равно доедет по графу
//    импортов — удаление preload снимает приоритет и конкуренцию за полосу, но полную
//    ленивость даёт только lazy-роутинг (сниппет в отчёте).
//
// 3. /proto. public/proto копируется в dist целиком; в проде он не нужен.
//    globIgnores в VitePWA убирает его из precache, здесь — из dist/.
//
// frame-ancestors в meta не работает (спецификация), поэтому её нет в CSP; см.
// комментарий в index.html — её надо отдавать заголовком с прокси.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SCRIPT_HASH_TOKEN = "'__SCRIPT_HASHES__'";
const API_ORIGIN_TOKEN = "'__API_ORIGINS__'";

function inlineScriptHashes(html) {
  const hashes = [];
  // Комментарии могут содержать слово <script> в тексте (шапка index.html) —
  // без вырезания регексп съедает комментарий и хэширует не тот текст.
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue; // внешние — не наши
    if (/type\s*=\s*["']?(application\/(json|ld\+json|text\+html)|importmap)/i.test(attrs)) continue; // данные, не код
    if (body.trim() === '') continue;
    hashes.push(`sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`);
  }
  return hashes;
}

export default function prodHardening(options = {}) {
  const { apiOrigins = [], isolatedP1 = false, chartsChunkHint = /\/charts-[A-Za-z0-9_-]{6,}\.js/ } = options;
  let resolved = null;

  const fillCsp = (html) => {
    const hashes = inlineScriptHashes(html);
    const metaRe = /<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i;
    const out = html.replace(metaRe, (tag) => {
      let next = tag.replace(SCRIPT_HASH_TOKEN, hashes.map((h) => `'${h}'`).join(' '));
      next = next.replace(API_ORIGIN_TOKEN, apiOrigins.filter(Boolean).join(' '));
      if (isolatedP1) {
        next = next.replace(/connect-src[^;]*;/, `connect-src 'self' ${apiOrigins.join(' ')};`);
        if (/https:\/\/eu\.i\.posthog\.com|https:\/\/\*\.supabase\.co/.test(next)) throw new Error('P1 CSP is not isolated');
      }
      // sanity: токены внутри meta обязаны быть израсходованы
      if (next.includes('__SCRIPT_HASHES__') || next.includes('__API_ORIGINS__')) {
        throw new Error('[prod-hardening] CSP-токены не найдены в meta dist/index.html — правка index.html vs плагин рассинхронизированы');
      }
      return next;
    });
    if (out === html && /http-equiv=["']Content-Security-Policy["']/i.test(html)) {
      throw new Error('[prod-hardening] meta CSP не найден в dist/index.html');
    }
    return out;
  };

  return {
    name: 'usnee-prod-hardening',
    enforce: 'post',

    configResolved(config) {
      resolved = config;
    },

    transformIndexHtml(html) {
      if (resolved && resolved.command === 'serve') {
        // Dev: CSP выключена (см. шапку файла), токены не светим в браузере.
        return html.replace(
          /(<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]+content=)["'][^"']*["']/i,
          '$1""'
        );
      }
      // Build: здесь ещё не видны inject-теги Vite (modulepreload/polyfill) —
      // окончательную обработку делаем в closeBundle по записанному файлу.
      return html;
    },

    closeBundle() {
      if (!resolved || resolved.command !== 'build') return;
      const outDir = path.resolve(resolved.root, resolved.build.outDir);
      const htmlPath = path.join(outDir, 'index.html');
      if (existsSync(htmlPath)) {
        let html = readFileSync(htmlPath, 'utf8');
        // 1) modulepreload чанка графиков — вон из первого экрана
        html = html.replace(/<link rel="modulepreload"[^>]*>/g, (tag) =>
          chartsChunkHint.test(tag) ? '' : tag
        );
        // 2) хеши инлайнов + API-origins в CSP
        html = fillCsp(html);
        if (isolatedP1) html = html.replace('<title>USNEE</title>', '<title>USNEE · P1 TEST</title>');
        writeFileSync(htmlPath, html, 'utf8');
      }
      // 3) proto из прода
      rmSync(path.join(outDir, 'proto'), { recursive: true, force: true });
    }
  };
}
