import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

// Static GitHub Pages fixture; no request/query logging, SPA fallback, app API, or external host.
export async function testSite(initialDir) {
  let dir = resolve(initialDir), offline = false;
  const server = createServer(async (req, res) => {
    if (offline) { req.socket.destroy(); return; }
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let file = resolve(dir, '.' + decodeURIComponent(url.pathname));
      if (file !== dir && !file.startsWith(dir + sep)) { res.writeHead(400).end(); return; }
      if ((await stat(file)).isDirectory()) {
        if (!url.pathname.endsWith('/')) { res.writeHead(301, { Location: url.pathname + '/' + url.search }).end(); return; }
        file = resolve(file, 'index.html');
      }
      const bytes = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-store' }).end(bytes);
    } catch { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end(await readFile(resolve(dir, '404.html'))); }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  return { origin: 'http://127.0.0.1:' + server.address().port, use: d => { dir = resolve(d); },
    offline: value => { offline = value; }, stop: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}
