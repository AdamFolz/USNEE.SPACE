import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import prodHardening from './scripts/vite/prod-hardening.mjs'
import siteLayout from './scripts/vite/site-layout.mjs'

// Синк-эндпоинты нельзя отдавать runtime-кэшу: ответ из кэш-памяти выглядел бы как
// «Синхронизировано» (docs/ui-terms.md — статусов ровно четыре, все про реальный
// транспорт). Хост берём из VITE_API_BASE_URL (build-time env) + запас .supabase.co.
function collectApiOrigins(env) {
  const raw = (env.VITE_API_BASE_URL ?? process.env.VITE_API_BASE_URL ?? '').trim()
  if (!raw) return []
  try {
    const url = new URL(raw)
    if (url.protocol === 'http:' || url.protocol === 'https:') return [url.origin]
  } catch {
    /* относительный base ('') — same-origin, отдельного origin нет */
  }
  return []
}

// workbox сериализует urlPattern через toString() (замыкания до SW не доезжают),
// поэтому origin из env инлайнится в исходник функции на этапе сборки конфига.
function syncHostPattern(apiOriginLiteral) {
  return new Function(
    'opts',
    `const url = opts.url; return url.hostname.endsWith('.supabase.co') || url.origin === ${apiOriginLiteral};`
  )
}

// Дни, не минуты: пресеченная статика (шрифты, иконки, hashed-ассеты) не меняется
// внутри версии, а precached-копия переживает перезапуск WebView. 60 дней — потолок
// накопления: дольше лежать в кэше Telegram WebView бессмысленно (система вытеснит
// сама), а раз в релиз precache чистится cleanupOutdatedCaches независимо от этого.
const STATIC_MAX_AGE_SECONDS = 60 * 24 * 60 * 60
// 30 минут для сетевых ответов: документ/HTML старше 30 минут отдавать из кэша —
// значит показывать устаревшую оболочку под видом живой. networkTimeoutSeconds —
// чтобы «залёгший» хост (TLS-хайджек, captive portal) не вешал экран.
const NETWORK_MAX_AGE_SECONDS = 30 * 60
const NETWORK_TIMEOUT_SECONDS = 5

export default defineConfig(({ mode, isPreview }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const apiOrigins = collectApiOrigins(env)
  const isolatedP1 = mode === 'p1'
  const appBase = isolatedP1 ? '/' : '/app/'
  if (isolatedP1) {
    const raw = (env.VITE_API_BASE_URL ?? process.env.VITE_API_BASE_URL ?? '').trim()
    let target
    try { target = new URL(raw) } catch { throw new Error('P1 requires an explicit HTTPS test backend') }
    const hostname = target.hostname.toLowerCase().replace(/\.+$/, '')
    if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash ||
      hostname === 'ckikdzchiwrafribkpia.supabase.co' || hostname === 'usnee.space' || hostname.endsWith('.usnee.space')) {
      throw new Error('P1 refuses production or invalid test backend')
    }
  }
  const apiOriginLiteral = apiOrigins.map((o) => JSON.stringify(o)).join(' || ') || 'null'

  return {
    base: isPreview ? '/' : appBase,
    appType: isPreview ? 'mpa' : 'spa',
    // Vite по умолчанию биндится на 'localhost', а на этой машине он разрешается
    // только в ::1 — тогда http://127.0.0.1:5173 не отвечает. Фиксируем IPv4.
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true
    },
    preview: {
      host: '127.0.0.1',
      port: 4173,
      strictPort: true
    },
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
      globals: true,
      css: true,
      // server/** — тесты на node:test (bot-commands): vitest подхватывает их
      // дефолтным glob '**/*.test.mjs', импорт node:test в воркере роняет весь
      // прогон без саммари. Слот — 'node --test server/tests' (свой раннер),
      // в jsdom-пуле им не место. Дефолтные исключения пересказаны вручную,
      // т.к. exclude полностью перезаписывает список.
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/cypress/**',
        '**/.{idea,git,cache,output,temp}/**',
        '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
        'server/**',
        'tools/**',
        'scripts/**',
        'supabase/**'
      ]
    },
    plugins: [
      react(),
      VitePWA({
        // prompt: новый SW НЕ подменяет страницу сам. Баннер «Доступна новая
        // версия» (src/pwa/UpdateBanner.tsx) решает, когда применить обновление,
        // и не трогает перезагрузку при живом черновике формы.
        registerType: 'prompt',
        scope: appBase,
        integration: { closeBundleOrder: 'post' },
        // Регистрация — из src/pwa/setupUpdates.tsx (virtual:pwa-register),
        // инлайновый <script> в html не нужен (меньше moving parts для CSP).
        injectRegister: false,
        manifest: {
          name: 'USNEE',
          short_name: 'USNEE',
          description: 'Без осуждения, только факты',
          lang: 'ru',
          theme_color: '#0f0d0b',
          background_color: '#0f0d0b',
          display: 'standalone',
          // The old default identity came from start_url '/'. Keep existing installs.
          id: '/',
          start_url: appBase,
          scope: appBase,
          icons: [
            { src: appBase + 'icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: appBase + 'icon-512.png', sizes: '512x512', type: 'image/png' }
          ]
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,webmanifest}', 'assets/{Wave,Civilian,Officer}-*.webp'],
          // /proto — песочница прототипов, в precache и в dist ей не место.
          globIgnores: ['proto/**', '**/proto/**', 'landing/**', ...(!isolatedP1 ? ['privacy/**', 'terms/**', '404.html'] : [])],
          // prompt-режим: waiting worker живёт до явного SKIP_WAITING из баннера.
          skipWaiting: false,
          clientsClaim: false,
          cleanupOutdatedCaches: true,
          navigateFallbackAllowlist: [isolatedP1 ? /^\/(?:index\.html)?(?:\?.*)?$/ : /^\/app\/(?:index\.html)?(?:\?.*)?$/],
          runtimeCaching: [
            {
              // Never cache API responses: sensitive data must not be served from SW cache.
              urlPattern: /\/api\//,
              handler: 'NetworkOnly'
            },
            {
              // Sync-транспорт (Supabase Edge / VITE_API_BASE_URL) — тоже NetworkOnly.
              // Кэш ответа синка имитировал бы статус «Синхронизировано»: restore
              // из устаревшего кэша молча показал бы «успех» без сервера.
              // Функция собрана через new Function: workbox сериализует urlPattern
              // через toString() (замыкания теряются), поэтому origin из env
              // инлайнится в исходник функции на этапе конфига.
              urlPattern: syncHostPattern(apiOriginLiteral),
              handler: 'NetworkOnly'
            },
            {
              // Пресеченная статика того же происхождения (шрифты/картинки/джс,
              // не попавшие в precache-glob): CacheFirst с потолком хранения.
              urlPattern: ({ url, sameOrigin }) =>
                sameOrigin && url.pathname.startsWith(new URL(self.registration.scope).pathname) &&
                /\.(?:png|jpe?g|webp|svg|woff2?|css|js)$/.test(url.pathname),
              handler: 'CacheFirst',
              options: {
                cacheName: 'usnee-app-static-60d',
                expiration: {
                  maxAgeSeconds: STATIC_MAX_AGE_SECONDS,
                  maxEntries: 200
                },
                cacheableResponse: { statuses: [0, 200] }
              }
            },
            {
              // Прочие same-origin GET (страницы политик и т.п.): NetworkFirst на
              // 30 минут с таймаутом сети. Cross-origin не кэшируем вообще —
              // прежний catch-all /^https:/ ловил любой хост в offline-стор.
              urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith(new URL(self.registration.scope).pathname),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'usnee-app-network-30m',
                networkTimeoutSeconds: NETWORK_TIMEOUT_SECONDS,
                expiration: {
                  maxAgeSeconds: NETWORK_MAX_AGE_SECONDS,
                  maxEntries: 60
                },
                cacheableResponse: { statuses: [200] }
              }
            }
          ]
        }
      }),
      prodHardening({ apiOrigins, isolatedP1 }),
      !isolatedP1 && siteLayout()
    ],

    build: {
      outDir: isolatedP1 ? 'build/p1' : 'dist',
      // hidden: карты генерируются (разбор прод-стаков возможен), но в бандле
      // не линкуются и в Pages-артефакт не едут (шаг cleanup в CI).
      sourcemap: 'hidden',
      rollupOptions: {
        output: {
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom'],
            charts: ['recharts']
          }
        }
      }
    }
  }
})
