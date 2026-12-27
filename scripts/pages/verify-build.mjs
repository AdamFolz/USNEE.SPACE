import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const dist = resolve(process.argv[2] || 'dist');
const diaryFirst = process.env.USNEE_ROOT_VIEW === 'diary';
const read = p => readFileSync(join(dist, p), 'utf8');
for (const path of ['index.html', 'app/index.html', 'landing/index.html', 'privacy/index.html',
  'terms/index.html', '404.html', 'CNAME', 'sw.js', 'app/sw.js', 'app/telegram-web-app.js'])
  assert.ok(existsSync(join(dist, path)), 'missing ' + path);
for (const path of ['proto', 'app/proto', 'app/landing', 'app/terms', 'app/privacy', 'assets'])
  assert.ok(!existsSync(join(dist, path)), 'unexpected ' + path);
assert.equal(read('CNAME').trim(), 'usnee.space');
const landing = read(diaryFirst ? 'landing/index.html' : 'index.html');
assert.ok(landing.includes('id="legacy-app-launch"') && landing.includes('class="open-diary" href="/app/"'));
assert.ok(!landing.includes('id="boot-fallback"'));
if (diaryFirst) assert.ok(read('index.html').includes("location.replace('/app/' + location.search + location.hash)"));
else assert.ok(read('landing/index.html').includes("location.replace('/' + location.search + location.hash)"));
assert.match(read('404.html'), /href="\/app\/"/);
const app = read('app/index.html');
assert.match(app, /id="boot-fallback"/);
assert.match(app, /<script src="\/app\/telegram-web-app\.js" defer/);
assert.match(app, /href="\/app\/manifest\.webmanifest"/);
assert.doesNotMatch(app, /%BASE_URL%|content="[^"]*__(?:SCRIPT_HASHES|API_ORIGINS)__/);
const paths = [...app.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m => m[1]);
for (const path of paths) {
  assert.ok(path.startsWith('/app/'), 'out-of-scope asset: ' + path);
  assert.ok(existsSync(join(dist, path)), 'missing app asset: ' + path);
}
assert.ok(paths.some(p => /^\/app\/assets\/index-.*\.js$/.test(p)));
for (const file of readdirSync(join(dist, 'app/assets')).filter(p => p.endsWith('.css'))) {
  const css = read('app/assets/' + file);
  for (const [, url] of css.matchAll(/url\(["']?(\/[^)"']+)["']?\)/g)) {
    assert.ok(url.startsWith('/app/') && existsSync(join(dist, url)), 'bad CSS asset: ' + url);
  }
}
const manifest = JSON.parse(read('app/manifest.webmanifest'));
assert.deepEqual(JSON.parse(read('manifest.webmanifest')), manifest);
assert.equal(manifest.id, '/'); assert.equal(manifest.start_url, '/app/'); assert.equal(manifest.scope, '/app/');
for (const icon of manifest.icons) assert.ok(icon.src.startsWith('/app/') && existsSync(join(dist, icon.src)));
assert.notEqual(read('sw.js'), read('app/sw.js'));
assert.doesNotMatch(read('app/sw.js'), /url:\s*["'](?:landing\/|privacy\/|terms\/|404\.html)/);
console.log('Pages artifact OK (' + (diaryFirst ? 'app-first rollback' : 'landing-first') + '): routes, assets, manifest identity/scope, SW, legal and 404.');
