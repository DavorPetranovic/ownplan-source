/**
 * Stage 17 (decision 8): GPU memory with several 3D tiles.
 *
 *   npx vite-node scripts/stress/tiles.ts -- --size large-x10 [--tiles 4] [--port 5184] [--headed] [--budgets 0,256] [--orbit] [--shadows] [--query lod=0]
 *
 * Starts the dev server (vite --mode stable) on --port, opens the app in playwright-core's Chromium
 * (lab/node_modules), loads stress/out/<size>.json into a single 3D tile, then splits that tile until
 * there are --tiles 3D tiles. After each step, once the views are quiet, it records the live WebGL
 * buffer bytes of every context (bufferData minus deleteBuffer, counted by an init script), the
 * number of 3D canvases and the shared residency's numbers (window.__caddResidency). One pass per
 * budget in --budgets (MB; 0 = the default budget), each in a fresh page with ?gpuBudget=<MB>.
 * --orbit also orbits the first 3D tile for a few seconds and records frame intervals, draw calls
 * and triangles per frame (counted on the WebGL context) and the imported-model LOD plan; --query
 * adds page switches (lod=0 draws every imported model at full detail). The plan view never mounts
 * (the layout is 3D from before the load), so a model whose plan projection is slow (one heavily
 * furnished from a large imported model library) can still be measured in 3D. Writes stress/results/tiles-<size>-<timestamp>.json and prints
 * a table. Progress per step.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = flag('size', 'large');
const PORT = Number(flag('port', '5184'));
const TILES = Math.max(1, Math.min(6, Number(flag('tiles', '4'))));
const HEADED = args.includes('--headed');
const BUDGETS = flag('budgets', '0').split(',').map(Number);
const ORBIT = args.includes('--orbit');
/** --shadows: the orbit runs with 3D shadows on and records the shadow budget (stage 17: does the meter switch them off?). */
const SHADOWS = args.includes('--shadows');
const QUERY = flag('query', '');
/**
 * --heap-sample: a sampling heap profile across the second tile's mount (start before the split,
 * stop after a GC once it is quiet), so what a 3D tile adds to the JS heap is listed by the
 * function that allocated it (live bytes per allocating function and per three-frame stack).
 */
const HEAP_SAMPLE = args.includes('--heap-sample');

type HeapNode = { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children: HeapNode[] };
/** Live bytes per allocating function and per short stack, from a sampling heap profile. */
const summariseHeap = (head: HeapNode) => {
  const self = new Map<string, number>();
  const stacks = new Map<string, number>();
  const name = (n: HeapNode) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()?.split('?')[0] ?? ''}:${n.callFrame.lineNumber + 1}`;
  let total = 0;
  const walk = (n: HeapNode, path: string[]) => {
    const p = [...path, name(n)];
    if (n.selfSize) {
      total += n.selfSize;
      self.set(p[p.length - 1], (self.get(p[p.length - 1]) ?? 0) + n.selfSize);
      const k = p.slice(-3).join(' < ');
      stacks.set(k, (stacks.get(k) ?? 0) + n.selfSize);
    }
    for (const c of n.children) walk(c, p);
  };
  walk(head, []);
  const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => ({ fn: k, mb: Math.round(v / 104857.6) / 10 }));
  return { totalMB: Math.round(total / 104857.6) / 10, byFunction: top(self), byStack: top(stacks) };
};

const t0 = performance.now();
const STEPS = 2 + BUDGETS.length * (TILES + (args.includes("--orbit") ? 1 + (args.includes("--shadows") ? 1 : 0) : 0));
let step = 0;
const progress = (s: string) => {
  step++;
  process.stdout.write(`[stress:tiles] step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${((performance.now() - t0) / 1000).toFixed(1)}s ${s}\n`);
};

const accepts = (port: number, host: string): Promise<boolean> =>
  new Promise((resolve) => {
    const c = net.connect({ port, host });
    c.once('connect', () => (c.destroy(), resolve(true)));
    c.once('error', () => resolve(false));
  });

/** Live buffer bytes per WebGL context: bufferData sizes the bound buffer, deleteBuffer frees it. */
const INIT = String.raw`(() => {
  const ctxs = (window.__tilesGl = []);
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, opts) {
    const ctx = orig.call(this, type, opts);
    if (!ctx || !/webgl/.test(type) || ctx.__tiles) return ctx;
    const rec = { bytes: new Map(), bound: new Map(), canvas: this };
    ctx.__tiles = rec;
    ctxs.push(rec);
    const bb = ctx.bindBuffer, bd = ctx.bufferData, db = ctx.deleteBuffer;
    ctx.bindBuffer = function (t, b) { rec.bound.set(t, b); return bb.apply(this, arguments); };
    ctx.bufferData = function (t, d) { const b = rec.bound.get(t); if (b) rec.bytes.set(b, typeof d === 'number' ? d : (d && d.byteLength) || 0); return bd.apply(this, arguments); };
    ctx.deleteBuffer = function (b) { rec.bytes.delete(b); return db.apply(this, arguments); };
    // Draw calls and triangles (triangle mode only), for the orbit numbers.
    rec.draws = 0; rec.tris = 0;
    const tri = (mode, count, inst) => { rec.draws++; if (mode === 4) rec.tris += (count / 3) * (inst || 1); };
    for (const [fn, ci, ii] of [['drawElements', 1, -1], ['drawArrays', 2, -1], ['drawElementsInstanced', 1, 4], ['drawArraysInstanced', 2, 3]]) {
      const o = ctx[fn];
      if (!o) continue;
      ctx[fn] = function () { tri(arguments[0], arguments[ci], ii >= 0 ? arguments[ii] : 1); return o.apply(this, arguments); };
    }
    return ctx;
  };
  window.__tilesLive = () => ctxs.filter((r) => r.canvas.isConnected).map((r) => { let n = 0; for (const v of r.bytes.values()) n += v; return n; });
})()`;

const QUIET_JS = String.raw`(async () => {
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  let last = -1, same = 0;
  const until = performance.now() + 120000;
  while (performance.now() < until) {
    await raf(); await new Promise((r) => setTimeout(r, 100));
    const b = window.__caddBatcher;
    const live = window.__tilesLive().reduce((a, x) => a + x, 0);
    if ((!b || b.deferred === 0) && live === last) { if (++same >= 10) break; } else same = 0;
    last = live;
  }
  const per = window.__tilesLive();
  const st = window.__caddStore.getState();
  return {
    tiles3d: Object.values(st.tiles.tiles).filter((t) => t.item.kind === '3d').length,
    canvases: per.length,
    liveBytes: per.reduce((a, x) => a + x, 0),
    perContext: per,
    residency: window.__caddResidency ? window.__caddResidency.stats() : null,
    importedLod: window.__caddImportedLod ? { ...window.__caddImportedLod.plan, ...window.__caddImportedLod.store() } : null,
    heap: performance.memory ? performance.memory.usedJSHeapSize : null,
    sinceLoadMs: window.__tilesT0 ? performance.now() - window.__tilesT0 : null,
  };
})()`;

/** Intervals between frames the 3D canvas drew, and draws and triangles per drawn frame, while the driver orbits. */
const ORBIT_START_JS = String.raw`(() => {
  const live = () => window.__tilesGl.filter((r) => r.canvas.isConnected);
  const sum = (k) => live().reduce((a, r) => a + r[k], 0);
  const S = (window.__orbit = { frames: [], run: true, draws0: sum('draws'), tris0: sum('tris'), drawn: 0 });
  let last = performance.now();
  let prev = S.draws0;
  const tick = () => {
    if (!S.run) return;
    const d = sum('draws');
    if (d !== prev) { const t = performance.now(); S.frames.push(t - last); last = t; prev = d; S.drawn++; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;
const ORBIT_END_JS = String.raw`(() => {
  const S = window.__orbit; S.run = false;
  const live = window.__tilesGl.filter((r) => r.canvas.isConnected);
  const f = S.frames.slice(1).sort((a, b) => a - b);
  const n = Math.max(1, S.drawn);
  return {
    framesDrawn: S.drawn,
    medianMs: f.length ? f[Math.floor(f.length / 2)] : null,
    p95Ms: f.length ? f[Math.floor(f.length * 0.95)] : null,
    drawsPerFrame: (live.reduce((a, r) => a + r.draws, 0) - S.draws0) / n,
    trisPerFrame: (live.reduce((a, r) => a + r.tris, 0) - S.tris0) / n,
    importedLod: window.__caddImportedLod ? { ...window.__caddImportedLod.plan, ...window.__caddImportedLod.store() } : null,
  };
})()`;

const main = async () => {
  const save = fs.readFileSync(path.join(ROOT, 'stress', 'out', `${SIZE}.json`));
  if ((await accepts(PORT, '::1')) || (await accepts(PORT, '127.0.0.1'))) throw new Error(`port ${PORT} is in use`);
  // The save is served over HTTP: a Playwright route's body crosses the browser pipe as one message.
  const saveSrv = http.createServer((_q, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Content-Length': save.length });
    res.end(save);
  });
  await new Promise<void>((r) => saveSrv.listen(PORT + 1000, '127.0.0.1', () => r()));
  const log = fs.openSync(path.join(ROOT, 'stress', 'results', `.tiles-${PORT}.log`), 'w');
  const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--mode', 'stable', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: ['ignore', log, log], windowsHide: true });
  const kill = () => server.pid && spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  try {
    const origin = `http://localhost:${PORT}/`;
    for (let i = 0; i < 120 && !(await fetch(origin).then((r) => r.ok).catch(() => false)); i++) await new Promise((r) => setTimeout(r, 1000));
    progress(`dev server up on ${PORT}`);
    const { chromium } = createRequire(path.join(ROOT, 'lab', 'package.json'))('playwright-core') as typeof import('../../lab/node_modules/playwright-core');
    const browser = await chromium.launch({ headless: !HEADED, args: ['--enable-precise-memory-info'] });
    progress(`browser up (${HEADED ? 'headed' : 'headless'})`);
    const out: Record<string, unknown>[] = [];
    for (const budget of BUDGETS) {
      const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
      await ctx.addInitScript({ content: INIT + '\ntry { localStorage.setItem("cadd.whatsnew.lastSeen", "9999-12-31"); } catch (e) {}' });
      await ctx.route('**/api/load-latest*', (r) => r.fulfill({ status: 204, body: '' }));

      const page = await ctx.newPage();
      page.on('crash', () => progress('PAGE CRASHED'));
      page.on('pageerror', (e) => progress(`page error: ${String(e).slice(0, 300)}`));
      page.on('console', (m) => m.type() === 'error' && progress(`console error: ${m.text().slice(0, 300)}`));
      await page.goto(`${origin}?freezeModels=0${budget ? `&gpuBudget=${budget}` : ''}${QUERY ? `&${QUERY}` : ''}`, { waitUntil: 'load', timeout: 300_000 });
      await page.waitForFunction('!!window.__caddStore', null, { timeout: 300_000 });
      await page.waitForTimeout(1500);
      await page.keyboard.press('Escape');
      await page.evaluate(`(async () => {
        const st = window.__caddStore;
        st.getState().setViewportLayout('3d');
        const text = await (await fetch('http://127.0.0.1:${PORT + 1000}/save.json')).text();
        window.__tilesT0 = performance.now();
        st.getState().loadJson(text);
        st.getState().setViewportLayout('3d');
      })()`);
      const cdp = HEAP_SAMPLE ? await ctx.newCDPSession(page) : null;
      for (let n = 1; n <= TILES; n++) {
        const sampling = !!cdp && n === 2;
        if (sampling) {
          await cdp!.send('HeapProfiler.enable');
          await cdp!.send('HeapProfiler.collectGarbage');
          await cdp!.send('HeapProfiler.startSampling', { samplingInterval: 32768 });
        }
        if (n > 1)
          await page.evaluate(`(() => {
            const s = window.__caddStore.getState();
            const ids = Object.keys(s.tiles.tiles);
            s.splitTile(ids[ids.length - 1], ${n % 2 ? "'down'" : "'right'"});
          })()`);
        const r = (await page.evaluate(QUIET_JS)) as Record<string, unknown> & { liveBytes: number };
        const rec: Record<string, unknown> = { budgetMB: budget || 'default', step: n, ...r };
        if (sampling) {
          await cdp!.send('HeapProfiler.collectGarbage');
          const { profile } = (await cdp!.send('HeapProfiler.stopSampling')) as { profile: { head: HeapNode } };
          rec.heapSample = summariseHeap(profile.head);
          rec.heapAfterGc = await page.evaluate('performance.memory ? performance.memory.usedJSHeapSize : null');
          console.log(JSON.stringify(rec.heapSample, null, 1));
        }
        if (cdp && n === 1) {
          await cdp.send('HeapProfiler.enable');
          await cdp.send('HeapProfiler.collectGarbage');
          rec.heapAfterGc = await page.evaluate('performance.memory ? performance.memory.usedJSHeapSize : null');
        }
        if (ORBIT && n === 1) {
          const box = await page.locator('[data-tile] canvas').first().boundingBox();
          if (box) {
            if (SHADOWS)
              await page.evaluate(`(async () => {
                const m = await import('/src/state/displayPrefs.ts');
                m.useDisplayPrefs.getState().setShadows3d(true);
                for (let i = 0; i < 30; i++) await new Promise((r) => requestAnimationFrame(() => r()));
              })()`);
            await page.evaluate(ORBIT_START_JS);
            const cx = box.x + box.width / 2;
            const cy = box.y + box.height / 2;
            // Orbit as the stress driver does: Shift + middle drag round a circle.
            await page.mouse.move(cx + 200, cy);
            await page.keyboard.down('Shift');
            await page.mouse.down({ button: 'middle' });
            for (let i = 1; i <= 120; i++) {
              const a = (i / 120) * Math.PI * 2;
              await page.mouse.move(cx + Math.cos(a) * 200, cy + Math.sin(a) * 100);
              await page.waitForTimeout(4);
            }
            await page.mouse.up({ button: 'middle' });
            await page.keyboard.up('Shift');
            rec.orbit = await page.evaluate(ORBIT_END_JS);
            if (SHADOWS) {
              // Let the monitor judge a full window after the orbit, then read it.
              await page.waitForTimeout(3000);
              rec.shadowBudget = await page.evaluate(`(async () => {
                const m = await import('/src/state/displayPrefs.ts');
                const b = window.__caddShadowBudget;
                return { budget: b ? { suspended: b.suspended, last: b.last } : null, prefs: { shadows3d: m.useDisplayPrefs.getState().shadows3d, shadowsAutoOff: m.useDisplayPrefs.getState().shadowsAutoOff } };
              })()`);
              progress(`shadow budget ${JSON.stringify(rec.shadowBudget)}`);
            }
            progress(`orbit ${JSON.stringify(rec.orbit)}`);
          }
        }
        out.push(rec);
        progress(`budget ${budget || 'default'}: ${r.tiles3d} 3D tiles, ${r.canvases} contexts, live buffers ${(r.liveBytes / 1048576).toFixed(1)} MB, heap ${Math.round(Number(r.heap) / 1048576)} MB${rec.heapAfterGc ? ` (${Math.round(Number(rec.heapAfterGc) / 1048576)} MB after GC)` : ''}, residency ${JSON.stringify(r.residency)}`);
      }
      await ctx.close();
    }
    await browser.close();
    const file = path.join(ROOT, 'stress', 'results', `tiles-${SIZE}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify({ size: SIZE, tiles: TILES, headed: HEADED, query: QUERY, runs: out }, null, 2));
    console.log('budget  3D tiles  contexts  live buffers MB  residency used / wanted MB  evicted');
    for (const r of out as { budgetMB: unknown; tiles3d: number; canvases: number; liveBytes: number; residency: { used: number; wanted: number; evicted: number } | null }[])
      console.log(`${String(r.budgetMB).padEnd(8)}${String(r.tiles3d).padEnd(10)}${String(r.canvases).padEnd(10)}${(r.liveBytes / 1048576).toFixed(1).padEnd(17)}${r.residency ? `${(r.residency.used / 1048576).toFixed(1)} / ${(r.residency.wanted / 1048576).toFixed(1)}`.padEnd(28) + r.residency.evicted : '-'}`);
    console.log(`wrote ${path.relative(ROOT, file)}`);
  } finally {
    kill();
    saveSrv.close();
  }
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
