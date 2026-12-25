/**
 * Plan pixel parity (incremental scale stage 15: batched annotation text).
 *
 *   npx vite-node scripts/stress/planParity.ts -- capture --size medium --out <dir> [--port 5186] [--headed] [--query textBatch=0]
 *   npx vite-node scripts/stress/parity.ts -- compare --before <dir> --after <dir> --out <dir>
 *
 * capture: starts the dev server on the working tree's src, loads stress/out/<size>.json into a
 * plan-only layout and screenshots the plan tile in a few states: the fitted plan, a closer zoom
 * on the annotated part, an element tag selected, a dimension selected, and the plan cut on.
 * Run it once on the old src and once on the new one, then compare with parity.ts (same
 * threshold and contact sheets).
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LAB = path.join(ROOT, 'lab');
const args = process.argv.slice(2).filter((a) => a !== '--');
const flag = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = flag('size', 'medium');
const PORT = Number(flag('port', '5186'));
const OUT = path.resolve(flag('out', path.join(ROOT, 'stress', 'results', 'plan-parity')));
const HEADED = args.includes('--headed');

const t0 = performance.now();
const say = (s: string) => process.stdout.write(`[plan-parity] ${((performance.now() - t0) / 1000).toFixed(1)}s ${s}\n`);

const accepts = (port: number, host: string): Promise<boolean> =>
  new Promise((resolve) => {
    const c = net.connect({ port, host });
    c.once('connect', () => (c.destroy(), resolve(true)));
    c.once('error', () => resolve(false));
  });
const waitFor = async (url: string, ms: number): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

/** Page side: let the views draw, the text lay out and the batch repack. */
const SETTLE = String.raw`async () => {
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  for (let i = 0; i < 8; i++) await raf();
  await new Promise((r) => setTimeout(r, 1500));
  for (let i = 0; i < 8; i++) await raf();
  await new Promise((r) => setTimeout(r, 500));
  for (let i = 0; i < 4; i++) await raf();
}`;

interface Shot {
  name: string;
  setup: string;
  /** Wheel steps toward the tile centre before the shot (negative zooms in). */
  wheel?: number;
}

const SHOTS: Shot[] = [
  { name: 'fit', setup: '' },
  { name: 'zoom', setup: '', wheel: -6 },
  {
    name: 'tag-selected',
    setup: `const m = st.getState().model; const a = Object.values(m.annotations).find((x) => x.kind === 'elementTag' && (!x.levelId || x.levelId === 'level-0')); if (a) st.getState().selectAnnotation(a.id);`,
    wheel: -6,
  },
  {
    name: 'dim-selected',
    setup: `const m = st.getState().model; const a = Object.values(m.annotations).find((x) => x.kind === 'dimension' && !x.hostViewId); if (a) st.getState().selectAnnotation(a.id);`,
  },
  { name: 'plancut', setup: `prefs.useDisplayPrefs.getState().setPlanCut?.(true);` },
];

const RESET = `st.setState({ selectedAnnotationId: null, multiSelection: [] }); prefs.useDisplayPrefs.getState().setPlanCut?.(false);`;

const main = async (): Promise<number> => {
  if (args[0] !== 'capture') {
    say('usage: planParity.ts capture --size <s> --out <dir>; compare with parity.ts compare');
    return 2;
  }
  const savePath = path.join(ROOT, 'stress', 'out', `${SIZE}.json`);
  if ((await accepts(PORT, '::1')) || (await accepts(PORT, '127.0.0.1'))) throw new Error(`port ${PORT} is in use`);
  fs.mkdirSync(OUT, { recursive: true });
  const log = fs.openSync(path.join(OUT, `.server-${PORT}.log`), 'w');
  const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--mode', 'stable', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: ['ignore', log, log], windowsHide: true });
  const pw = createRequire(path.join(LAB, 'package.json'))('playwright-core') as typeof import('../../lab/node_modules/playwright-core');
  const browser = await pw.chromium.launch({ headless: !HEADED, args: ['--force-device-scale-factor=1'] });
  try {
    if (!(await waitFor(`http://localhost:${PORT}/`, 120_000))) throw new Error('dev server did not answer');
    say(`dev server up on ${PORT}`);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    await ctx.addInitScript({ content: `try { localStorage.setItem('cadd.whatsnew.lastSeen', '9999-12-31'); } catch (e) {}` });
    await ctx.route('**/api/load-latest*', (r) => r.fulfill({ status: 204, body: '' }));
    const body = fs.readFileSync(savePath);
    await ctx.route('**/__parity/save.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body }));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 300))));
    const extra = flag('query', '');
    await page.goto(`http://localhost:${PORT}/?freezeModels=0${extra ? '&' + extra : ''}`, { waitUntil: 'load', timeout: 300_000 });
    await page.waitForFunction('!!window.__caddStore && document.querySelectorAll("[data-tile] canvas").length > 0', null, { timeout: 300_000 });
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    const prep = `const st = window.__caddStore; const prefs = await import('/src/state/displayPrefs.ts');`;
    let done = 0;
    for (const shot of SHOTS) {
      // Each shot from a fresh load and a plan-only layout, so the camera starts at the same fit.
      await page.evaluate(`(async () => { ${prep} ${RESET}
        st.getState().setViewportLayout('2d');
        st.getState().loadJson(await (await fetch('/__parity/save.json')).text());
        st.getState().setViewportLayout('2d'); })()`);
      await page.evaluate(`(${SETTLE})()`);
      await page.evaluate(`(async () => { ${prep} ${shot.setup} })()`);
      const tile = page.locator('[data-tile] canvas').first();
      const box = await tile.boundingBox();
      if (box && shot.wheel) {
        await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
        for (let i = 0; i < Math.abs(shot.wheel); i++) {
          await page.mouse.wheel(0, Math.sign(shot.wheel) * 120);
          await page.waitForTimeout(80);
        }
      }
      await page.mouse.move(2, 2);
      await page.evaluate(`(${SETTLE})()`);
      await tile.screenshot({ path: path.join(OUT, `${SIZE}-plan-${shot.name}.png`) });
      done++;
      say(`${done}/${SHOTS.length} (${Math.floor((100 * done) / SHOTS.length)}%) ${SIZE} ${shot.name}`);
    }
    fs.writeFileSync(path.join(OUT, `${SIZE}-plan-errors.json`), JSON.stringify(errors, null, 2));
    if (errors.length) say(`${errors.length} console errors (see ${SIZE}-plan-errors.json)`);
    await ctx.close();
    return 0;
  } finally {
    await browser.close().catch(() => undefined);
    if (server.pid) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
};

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
