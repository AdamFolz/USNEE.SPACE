import { copyFileSync, mkdirSync, readdirSync, renameSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const landing = 'landing/index.html';
const redirect = 'scripts/pages/landing-redirect.html';
const legal = ['privacy', 'terms'];
const rootFiles = new Set([...legal, '404.html']);

export default function siteLayout() {
  const rootView = process.env.USNEE_ROOT_VIEW || 'landing';
  if (!['landing', 'diary'].includes(rootView)) throw Error('Unknown USNEE_ROOT_VIEW');
  // Routing-only rollback: /app/ and the worker/storage identity never move again.
  const homePage = rootView === 'diary' ? 'scripts/pages/app-first.html' : landing;
  const oldLandingPage = rootView === 'diary' ? landing : redirect;
  let config;
  return {
    name: 'usnee-site-layout',
    enforce: 'post',
    configResolved(value) { config = value; },
    configureServer(server) {
      // Mirror Pages entry points in dev rather than redirecting '/' to Vite's base.
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const path = (req.url || '/').split('?')[0];
        const src = path === '/' || path === '/index.html' ? homePage :
          /^\/landing(?:\/|\/index\.html)?$/.test(path) ? oldLandingPage :
          /^\/(privacy|terms)(?:\/|\/index\.html)?$/.test(path) ? 'public/' + path.split('/')[1] + '/index.html' : null;
        if (!src) return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(req.method === 'HEAD' ? undefined : readFileSync(join(config.root, src)));
      });
    },
    closeBundle: {
      order: 'post', sequential: true,
      handler(error) {
        if (error || config.command !== 'build') return;
        // Run AFTER hardening and Workbox. Its shell/chunks now live together at
        // their final base; the large landing must never be in the app precache.
        const out = resolve(config.root, config.build.outDir);
        const files = readdirSync(out);
        if (!['index.html', 'sw.js', 'manifest.webmanifest', ...rootFiles].every(f => files.includes(f)) ||
            files.includes('app') || files.includes('proto')) throw Error('Unexpected Vite output before Pages packaging');
        const app = join(out, 'app');
        mkdirSync(app);
        for (const f of files) if (!rootFiles.has(f)) renameSync(join(out, f), join(app, f));
        // Older installed app metadata still requests its original manifest/icon URLs.
        for (const f of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'usnee-splash-icon.svg'])
          copyFileSync(join(app, f), join(out, f));
        copyFileSync(join(config.root, homePage), join(out, 'index.html'));
        copyFileSync(join(config.root, 'scripts/pages/legacy-sw.js'), join(out, 'sw.js'));
        mkdirSync(join(out, 'landing'));
        copyFileSync(join(config.root, oldLandingPage), join(out, 'landing/index.html'));
        writeFileSync(join(out, 'CNAME'), 'usnee.space\n');
      },
    },
  };
}
