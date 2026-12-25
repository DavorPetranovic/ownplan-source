// Weekly check: gzip size of the index chunk against scripts/blocks/bundle-baseline.json.
// Exit 1 when it is more than MAX_OVER above the baseline. Change the baseline on purpose only,
// and say why in its _note.
// usage: npm run bundle:check [-- <dist folder>]       after npm run build
//        node scripts/health/bundle-check.mjs --url https://app.example.com
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const MAX_OVER = 0.05;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/blocks/bundle-baseline.json'), 'utf8')).index;
const gz = (buf) => gzipSync(buf, { level: 9 }).length;
const die = (msg) => {
  console.error(`bundle check: ${msg}`);
  process.exit(1);
};
const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) die(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};
/** The entry the page loads, so a stale chunk left in dist/assets is never the one measured. */
const entryOf = (html) => /\/assets\/index-[^"]+\.js/.exec(html)?.[0] ?? die('no /assets/index-*.js in the page');

const [a, host] = process.argv.slice(2);
let size;
if (a === '--url') {
  if (!host) die('--url needs a host');
  size = gz(await get(host + entryOf((await get(`${host}/?cb=${Date.now()}`)).toString('utf8'))));
} else {
  const dir = path.resolve(a ?? 'dist');
  const page = path.join(dir, 'index.html');
  if (!fs.existsSync(page)) die(`no ${page}: run npm run build first`);
  size = gz(fs.readFileSync(path.join(dir, entryOf(fs.readFileSync(page, 'utf8')))));
}
const over = size / base - 1;
console.log(`index chunk ${size} B gzip, baseline ${base} B (${over >= 0 ? '+' : ''}${(over * 100).toFixed(1)} %, limit +${MAX_OVER * 100} %)`);
if (over > MAX_OVER) die('over the limit');
