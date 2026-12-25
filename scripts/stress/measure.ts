/**
 * Stress test measuring driver.
 *
 *   npx vite-node scripts/stress/measure.ts -- --size medium [--headed] [--port 5195] [--runs 3] [--step-timeout 600] [--retention 70]
 *
 * 1. Starts the dev server (vite --mode stable, HMR off) on --port and waits until it answers.
 *    A server a killed earlier run left on that port (named in its pid file) is stopped first.
 * 2. Opens the app in playwright-core's Chromium (lab/node_modules, `npm run lab:install`), once to
 *    warm Vite's module transforms, then once per run from a fresh browser context.
 * 3. Per run: loads stress/out/<size>.json through the store into a split plan + 3D layout and
 *    times the load and the first drawn frame of each view; frame times while orbiting the 3D
 *    view (split layout) and while panning and zooming the plan (plan-only layout), each over at
 *    least MIN_FRAMES frames in which that view drew; edit latency (move a wall, change a
 *    parameter, undo), each from the store call until every visible view has redrawn and gone
 *    idle; save (exportJson time and bytes); one sheet to PDF; the JS heap after load and orbit.
 * 4. Writes stress/results/<size>-<timestamp>.json with the medians, min and max of every number
 *    and the raw runs, prints a compact table, stops the server tree and checks the port is free.
 *
 * Headless Chromium draws with SwiftShader (no GPU): its frame numbers are labelled "software GL".
 * The page-side code is plain JS in strings, so nothing esbuild adds to compiled functions
 * (helpers such as __name) can leak into page.evaluate.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { overOnlineLimit } from './saveLimit';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LAB = path.join(ROOT, 'lab');

const args = process.argv.slice(2);
const flag = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = flag('size', 'medium');
const PORT = Number(flag('port', '5195'));
const RUNS = Math.max(1, Number(flag('runs', '3')));
const HEADED = args.includes('--headed');
/** --freeze: keep the dev build's model freezing on (stage 4); off by default, as in production. */
const FREEZE = args.includes('--freeze');
/** --retention N: after the runs, one extra session that makes N wall moves and samples the live WebGL buffers (0 = off). */
const RETENTION = Math.max(0, Number(flag('retention', '0')));
/** --profile-edits: a CDP CPU profile of each run's split-layout edits, saved to stress/results (stage 15). */
const PROFILE_EDITS = args.includes('--profile-edits');
/** --profile-edits3d: a CDP CPU profile of each run's 3D-only edits (stage 17: where the run-to-run spread goes). */
const PROFILE_EDITS3D = args.includes('--profile-edits3d');
/** --trace-edits: a Chrome trace of each run's split-layout edits, saved to stress/results (stage 15). */
const TRACE_EDITS = args.includes('--trace-edits');

interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
  samples: number[];
  timeDeltas: number[];
}
/** The `n` functions with the most self time in a CPU profile, as "name file:line ms". */
const topSelf = (p: CpuProfile, n: number): string => {
  const byId = new Map(p.nodes.map((x) => [x.id, x]));
  const self = new Map<string, number>();
  p.samples.forEach((id, i) => {
    const cf = byId.get(id)?.callFrame;
    const key = cf ? `${cf.functionName || '(anon)'} ${cf.url.split('/').pop() ?? ''}:${cf.lineNumber + 1}` : '?';
    self.set(key, (self.get(key) ?? 0) + (p.timeDeltas[i] ?? 0) / 1000);
  });
  return [...self].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, ms]) => `${k} ${ms.toFixed(0)}`).join('; ');
};

/** Longest one page step (load, edits, save, print) may take before the run is abandoned. */
const STEP_TIMEOUT_MS = Math.max(10, Number(flag('step-timeout', '600'))) * 1000;
/** Each frame-time phase lasts at least MIN_MS and until its view drew MIN_FRAMES frames (at most MAX_MS). */
const MIN_MS = 3000;
const MIN_FRAMES = 30;
const MAX_MS = 30_000;

const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const say = (s: string) => process.stdout.write(`[stress:measure] ${s}\n`);
let step = 0;
const STEPS = 2 + RUNS * 16 + 1;
const progress = (item: string) => {
  step++;
  say(`step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${secs()} ${item}`);
};

// ---------------------------------------------------------------- server

const accepts = (port: number, host: string): Promise<boolean> =>
  new Promise((resolve) => {
    const c = net.connect({ port, host });
    c.once('connect', () => (c.destroy(), resolve(true)));
    c.once('error', () => resolve(false));
  });
const portFree = async (port: number): Promise<boolean> => {
  if ((await accepts(port, '::1')) || (await accepts(port, '127.0.0.1'))) return false;
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
};
const waitFor = async (url: string, ms: number): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};
const killPidTree = (pid: number) => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
};
const killTree = (child: ChildProcess) => {
  if (child.pid) killPidTree(child.pid);
};

/** The pid listening on `port` (Windows netstat; elsewhere null, so nothing is stopped). */
const listenerPid = (port: number): number | null => {
  if (process.platform !== 'win32') return null;
  // All protocols: Vite listens on [::1], which `-p TCP` (IPv4 only) leaves out.
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true });
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 5 && cols[0] === 'TCP' && cols[3] === 'LISTENING' && cols[1].endsWith(`:${port}`)) return Number(cols[4]);
  }
  return null;
};

/**
 * A run killed from outside (a stopped background task, a timeout) skips its `finally`, so its
 * dev server keeps the port. Its pid file names it: when that pid is what listens on the port,
 * stop its tree. Anything else on the port is left alone.
 */
const PID_FILE = path.join(ROOT, 'stress', 'results', `.server-${PORT}.pid`);
const freeStalePort = async (): Promise<boolean> => {
  if (await portFree(PORT)) return true;
  if (!fs.existsSync(PID_FILE)) return false;
  const stale = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  const owner = listenerPid(PORT);
  if (!stale || owner !== stale) return false;
  say(`stopping the dev server a killed run left on ${PORT} (pid ${stale}, from ${path.relative(ROOT, PID_FILE)})`);
  killPidTree(stale);
  for (let i = 0; i < 20 && !(await portFree(PORT)); i++) await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(PID_FILE, { force: true });
  return portFree(PORT);
};

/** Rejects when `p` takes longer than `ms` (a hung page step must not block the run forever). */
const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: no answer after ${Math.round(ms / 1000)} s`)), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });

// ---------------------------------------------------------------- page-side helpers (plain JS)

/**
 * Installed before the app's scripts. Wraps getContext so every WebGL context counts its draw calls
 * and remembers the first draw after `arm()`; that gives "first drawn frame" per canvas (plan, 3D)
 * without reaching into r3f. `window.__stress` also holds the frame sampler and the timed steps.
 */
const INIT_SCRIPT = String.raw`(() => {
  const S = (window.__stress = { recs: [], armed: false });
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, opts) {
    const ctx = orig.call(this, type, opts);
    if (ctx && (type === 'webgl2' || type === 'webgl') && !ctx.__stressRec) {
      const rec = { canvas: this, draws: 0, firstDrawAfter: null, buf: { create: 0, del: 0, data: 0, dataBytes: 0 } };
      ctx.__stressRec = rec;
      S.recs.push(rec);
      // WebGL buffer churn (incremental scale baseline): buffers created and deleted, and bytes uploaded.
      const cb = ctx.createBuffer, db = ctx.deleteBuffer, bd = ctx.bufferData, bs = ctx.bufferSubData;
      ctx.createBuffer = function () { rec.buf.create++; return cb.apply(this, arguments); };
      ctx.deleteBuffer = function () { rec.buf.del++; return db.apply(this, arguments); };
      ctx.bufferData = function (t, d) { rec.buf.data++; rec.buf.dataBytes += typeof d === 'number' ? d : (d && d.byteLength) || 0; return bd.apply(this, arguments); };
      // WebGL2's bufferSubData(target, offset, src, srcOffset, length) uploads length elements of
      // src from srcOffset (three's update ranges use it), not the whole array (stage 9 fix).
      ctx.bufferSubData = function (t, o, d, so, len) {
        rec.buf.data++;
        const bpe = (d && d.BYTES_PER_ELEMENT) || 1;
        const n = arguments.length >= 4 && d && d.length !== undefined ? (len ? len : d.length - (so || 0)) * bpe : (d && d.byteLength) || 0;
        rec.buf.dataBytes += n;
        return bs.apply(this, arguments);
      };
      for (const fn of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced', 'drawRangeElements']) {
        const f = ctx[fn];
        if (typeof f !== 'function') continue;
        ctx[fn] = function () {
          rec.draws++;
          if (S.armed && rec.firstDrawAfter === null) rec.firstDrawAfter = performance.now();
          return f.apply(this, arguments);
        };
      }
    }
    return ctx;
  };
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  S.raf2 = async () => { await raf(); await raf(); return performance.now(); };
  S.arm = () => { for (const r of S.recs) r.firstDrawAfter = null; S.armed = true; };
  const kindOf = (rec) => {
    const tile = rec.canvas.isConnected ? rec.canvas.closest('[data-tile]') : null;
    if (!tile) return null;
    return tile.getAttribute('data-kind') === '3d' ? '3d' : 'plan';
  };
  /** Draw calls per kind ('plan', '3d') since the counts in base (indexed like S.recs). */
  const drawsSince = (base) => {
    const out = {};
    S.recs.forEach((r, i) => { const k = kindOf(r); const d = r.draws - (base[i] || 0); if (k && d > 0) out[k] = (out[k] || 0) + d; });
    return out;
  };
  const counts = () => S.recs.map((r) => r.draws);
  const visibleKinds = () => [...new Set(S.recs.map(kindOf).filter(Boolean))];
  /** Buffer counters summed per kind ('plan', '3d'); detached canvases count under 'gone'. */
  S.bufCounts = () => {
    const out = {};
    for (const r of S.recs) {
      const k = kindOf(r) || 'gone';
      const o = (out[k] = out[k] || { create: 0, del: 0, data: 0, dataBytes: 0 });
      for (const f of Object.keys(o)) o[f] += r.buf[f];
    }
    return out;
  };
  S.bufSince = (a) => {
    const b = S.bufCounts();
    const out = {};
    for (const k of Object.keys(b)) {
      const x = a[k] || { create: 0, del: 0, data: 0, dataBytes: 0 };
      // live = created minus deleted: buffers the interval left alive on the GPU.
      out[k] = { create: b[k].create - x.create, del: b[k].del - x.del, live: b[k].create - x.create - (b[k].del - x.del), data: b[k].data - x.data, dataBytes: b[k].dataBytes - x.dataBytes };
    }
    return out;
  };
  // three.js announces every WebGLRenderer and Scene to a devtools hook; keep the renderers and
  // remember what each one drew last, so the pick probe can cast rays into the 3D scene.
  S.renderers = [];
  const dev = new EventTarget();
  dev.addEventListener('observe', (e) => {
    const r = e.detail;
    if (!r || !r.isWebGLRenderer) return;
    S.renderers.push(r);
    const orig = r.render;
    r.__stressScenes = new Map();
    r.__stressRenderMs = 0;
    // Stage 9: draw calls split into the shadow pass and the rest (three's info counts both).
    r.__stressCalls = 0;
    r.__stressShadowCalls = 0;
    const sm = r.shadowMap;
    if (sm && typeof sm.render === 'function') {
      const smOrig = sm.render;
      sm.render = function () { const c0 = r.info.render.calls; try { return smOrig.apply(this, arguments); } finally { r.__stressShadowCalls += r.info.render.calls - c0; } };
    }
    r.render = function (scene, camera) { r.__stressScenes.set(scene, camera); const t = performance.now(); try { return orig.apply(this, arguments); } finally { r.__stressRenderMs += performance.now() - t; r.__stressCalls += r.info.render.calls; } };
  });
  window.__THREE_DEVTOOLS__ = dev;
  S.renderer3d = () => S.renderers.find((r) => r.domElement && r.domElement.isConnected && r.domElement.closest('[data-tile][data-kind="3d"]')) || null;
  /** CPU time spent in the 3D renderer's render() calls so far (submission only; the GPU runs async). */
  S.render3dMs = () => { const r = S.renderer3d(); return r ? r.__stressRenderMs : null; };
  /** Draw calls the 3D renderer issued so far: all, and the shadow pass's share. */
  S.render3dCalls = () => { const r = S.renderer3d(); return r ? { all: r.__stressCalls, shadow: r.__stressShadowCalls } : null; };
  S.tiles = () => {
    const out = [];
    for (const t of document.querySelectorAll('[data-tile]')) {
      const c = t.querySelector('canvas');
      const r = (c || t).getBoundingClientRect();
      out.push({ id: t.getAttribute('data-tile'), kind: t.getAttribute('data-kind'), canvas: !!c, x: r.x, y: r.y, w: r.width, h: r.height });
    }
    return out;
  };
  /** Waits (rAF by rAF) until the plan and the 3D canvas each drew after arm(); times are from t0. */
  S.waitDraws = async (t0, timeoutMs) => {
    const out = { plan: null, '3d': null, planPainted: null, '3dPainted': null };
    const until = performance.now() + timeoutMs;
    while (performance.now() < until) {
      await raf();
      const now = performance.now(); // not the rAF timestamp: that is the frame start, before this frame drew
      for (const rec of S.recs) {
        const k = kindOf(rec);
        if (!k || rec.firstDrawAfter === null || out[k] !== null) continue;
        out[k] = rec.firstDrawAfter - t0;
        out[k + 'Painted'] = now - t0;
      }
      if (out.plan !== null && out['3d'] !== null) break;
    }
    S.armed = false;
    return out;
  };
  /** Snapshot the draw counts an edit is measured from (call just before the store call). */
  S.markDraws = () => { S.base = counts(); };
  /**
   * After an edit: rAF by rAF until every visible canvas drew since markDraws() and then two
   * frames passed with no draw on any canvas. A store change can draw a frame that still shows
   * the old scene, then another once React has committed (InvalidateOnStore), so the edit is
   * only "painted" when the views have gone idle again. settledMs is the time (from t0) of the
   * first rAF tick (performance.now, not the frame-start timestamp) that saw the last draw.
   */
  S.waitSettled = async (t0, timeoutMs, requireAll = true) => {
    const until = performance.now() + timeoutMs;
    const seen = new Set();
    let prev = S.base || counts();
    let last = null;
    let quiet = 0;
    let drawFrames = 0;
    // Longest gap between two rAF ticks while settling (the first gap runs from t0): a stalled
    // main thread or GPU process shows here even when the paint time is spread over many frames.
    let tick = t0;
    let longestMs = 0;
    // Stage 15: every tick while settling (gap and which views drew), so a long frame can be placed.
    const ticks = [];
    while (performance.now() < until) {
      await raf();
      const now = performance.now();
      longestMs = Math.max(longestMs, now - tick);
      const d = drawsSince(prev);
      if (ticks.length < 60) ticks.push({ at: Math.round(tick - t0), dt: Math.round(now - tick), draws: d });
      tick = now;
      prev = counts();
      if (Object.keys(d).length) { for (const k of Object.keys(d)) seen.add(k); last = now; quiet = 0; drawFrames++; }
      else quiet++;
      if (quiet >= 2 && (!requireAll || visibleKinds().every((k) => seen.has(k)))) return { settledMs: last === null ? null : last - t0, longestMs, drawFrames, timedOut: false, kinds: [...seen], ticks };
    }
    return { settledMs: last === null ? null : last - t0, longestMs, drawFrames, timedOut: true, kinds: [...seen], ticks };
  };
  /** Waits until two frames pass with no draw anywhere (the views are idle). */
  S.waitQuiet = async (timeoutMs) => {
    const until = performance.now() + timeoutMs;
    let prev = counts();
    let quiet = 0;
    while (performance.now() < until && quiet < 2) {
      await raf();
      const d = drawsSince(prev);
      prev = counts();
      quiet = Object.keys(d).length ? 0 : quiet + 1;
    }
    return quiet >= 2;
  };
  /**
   * Stage 15: waits until the main thread has no queued work (two idle callbacks in a row with
   * time to spare), then until the views are quiet again. A view that mounts in a concurrent
   * React render (the 3D tile after a layout switch) draws nothing until it commits, so
   * waitQuiet alone can return while that render is still running; the next timed step then
   * paid for it (a 700-800 ms frame in the wall move).
   */
  S.waitIdle = async (timeoutMs) => {
    const until = performance.now() + timeoutMs;
    let calm = 0;
    while (performance.now() < until && calm < 2) {
      const d = await new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 1000 }) : setTimeout(() => r(null), 50)));
      calm = d && !d.didTimeout && d.timeRemaining() > 20 ? calm + 1 : 0;
    }
    return S.waitQuiet(Math.max(0, until - performance.now()));
  };
  /**
   * Stage 17: waits until the 3D view has finished filling: the batcher holds entries, has no
   * bucket left to merge, and neither its entry count nor the SolidMesh render count changed for
   * stableMs. At 10x the views go quiet between fill slices (a frame with no draw while React
   * mounts the next layers), so waitQuiet can return seconds before the fill is done; a timed
   * edit after it would pay for the rest of the fill. Returns the time from t0 of the last change
   * (null when there is no 3D view) and whether it timed out.
   */
  S.waitFill = async (t0, timeoutMs, stableMs = 1500) => {
    const until = performance.now() + timeoutMs;
    const sm = () => (window.__caddSolidMesh ? window.__caddSolidMesh.n : 0);
    const has3d = () => visibleKinds().includes('3d');
    if (!has3d()) return { fillMs: null, timedOut: false };
    const start = performance.now();
    let last = start;
    let prevN = -1;
    let prevSm = -1;
    while (performance.now() < until) {
      await raf();
      const b = window.__caddBatcher;
      const n = b ? b.stats().entries : 0;
      const d = b ? b.deferred : 0;
      const s = sm();
      const now = performance.now();
      // An empty batcher in the first 10 s: the fill has not started yet.
      const pending = d > 0 || (n === 0 && now - start < 10000);
      if (n !== prevN || s !== prevSm || pending) {
        last = now;
        prevN = n;
        prevSm = s;
        continue;
      }
      if (now - last >= stableMs) {
        await S.waitQuiet(Math.max(0, until - performance.now()));
        return { fillMs: last - t0, timedOut: false };
      }
    }
    return { fillMs: last - t0, timedOut: true };
  };
  S.heap = () => (performance.memory ? performance.memory.usedJSHeapSize : null);
  S.planCalls = () => { const d = window.__caddPerfDebug; return d && d.gl ? d.gl.info.render.calls : null; };
  /** Per rAF tick until stopFrames(): the frame delta and the draw calls per kind since the last tick. */
  S.startFrames = () => {
    const f = (S.frames = { ticks: [], last: null, on: true, prev: counts(), draws0: counts(), paused: false, skipOne: false });
    const tick = (t) => {
      if (!f.on) return;
      const d = drawsSince(f.prev);
      f.prev = counts();
      // Ticks while the driver paused sampling (a proof screenshot), and the one after, are marked.
      const skipped = f.paused || f.skipOne;
      if (!f.paused) f.skipOne = false;
      if (f.last !== null) f.ticks.push({ dt: t - f.last, draws: d, skipped });
      f.last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  S.pauseFrames = () => { if (S.frames) S.frames.paused = true; };
  S.resumeFrames = () => { if (S.frames) { S.frames.paused = false; S.frames.skipOne = true; } };
  /** Ticks so far in which canvas kind k drew. */
  S.drawnFrames = (k) => (S.frames ? S.frames.ticks.filter((x) => x.draws[k] && !x.skipped).length : 0);
  S.stopFrames = () => {
    const f = S.frames;
    f.on = false;
    return { ticks: f.ticks, draws: drawsSince(f.draws0) };
  };
  S.gpu = () => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { vendor: null, renderer: null };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const r = {
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    S.recs = S.recs.filter((x) => x.canvas !== c);
    return r;
  };
})();`;

/**
 * Load the save through the store and time it to the first drawn frame of each view. A bare model
 * save carries no window layout, so loadJson falls back to a single plan tile: the split is put
 * back in the same task, before any frame, so both views mount together and count from t0.
 */
const loadJs = (cold: boolean) => String.raw`(async () => {
  const S = window.__stress;
  const st = window.__caddStore;
  // Stage 16, cold: close the 3D view first (its last body lease closes, so the body store and the
  // element meshes are emptied), then load into a 3D view that has no body: every wall, slab and
  // opening part is creased again, in the workers when the gate holds the view.
  if (${cold}) {
    st.getState().setViewportLayout('plan');
    await S.raf2();
    await new Promise((r) => setTimeout(r, 50));
    await S.raf2();
  }
  st.getState().setViewportLayout('split-h');
  await S.raf2();
  const tf = performance.now();
  const text = await (await fetch(window.__stressSaveUrl || '/__stress/save.json')).text();
  const fetchMs = performance.now() - tf;
  const tilesBefore = S.tiles().map((t) => t.kind);
  S.arm();
  // Stage 16: main-thread long tasks during the load, the first frame that shows batched solids,
  // and the cold-load creasing the workers did (BodyWarmup, crease.ts).
  const longTasks = [];
  let po = null;
  try { po = new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration }); }); po.observe({ entryTypes: ['longtask'] }); } catch (e) { po = null; }
  const w0 = window.__caddWarmup ? { ...window.__caddWarmup } : null;
  const c0 = window.__caddCrease ? { ...window.__caddCrease } : null;
  // The batcher's entry count per frame: solids are drawn when it first reaches its final count.
  const timeline = [];
  let watching = true;
  const t0 = performance.now();
  const solidsWatch = (async () => {
    while (watching) {
      await new Promise((r) => requestAnimationFrame(() => r()));
      const b = window.__caddBatcher;
      timeline.push({ t: performance.now() - t0, n: b ? b.stats().entries : 0, deferred: b ? b.deferred : 0 });
    }
  })();
  st.getState().loadJson(text);
  const loadJsonMs = performance.now() - t0;
  st.getState().setViewportLayout('split-h');
  const twoRafMs = (await S.raf2()) - t0;
  const draws = await S.waitDraws(t0, 60000);
  await S.waitQuiet(60000);
  // Stage 9: the 3D view merges new buckets in 8 ms slices, a frame each; idle is when every slice has drawn.
  const idleMs = performance.now() - t0;
  // Stage 17: then until the 3D view has filled (at 10x the views go quiet between fill slices).
  const fill = await S.waitFill(t0, 240000);
  watching = false;
  await solidsWatch;
  const finalN = timeline.length ? timeline[timeline.length - 1].n : 0;
  const hit = timeline.find((x) => x.n >= finalN && x.n > 0 && x.deferred === 0);
  // Drawn: the entries are all registered and merged, and the 3D canvas has drawn since the load.
  const solidsMs = hit ? Math.max(hit.t, draws['3d'] ?? 0) : null;
  if (po) po.disconnect();
  const lt = longTasks.filter((x) => x.start >= t0);
  const longTaskMs = lt.reduce((a, x) => a + x.ms, 0);
  const longestTaskMs = lt.reduce((a, x) => Math.max(a, x.ms), 0);
  const w1 = window.__caddWarmup || null;
  const c1 = window.__caddCrease || null;
  const warmup = w0 && w1 ? { held: w1.held - w0.held, ms: w1.ms - w0.ms, meshes: w1.meshes - w0.meshes, primed: w1.primed - w0.primed } : null;
  const crease = c0 && c1 ? { primedUsed: c1.primedUsed - c0.primedUsed, mainCreases: c1.mainCreases - c0.mainCreases } : null;
  const m = st.getState().model;
  const count = (o) => (o ? Object.keys(o).length : 0);
  return {
    fetchMs, loadJsonMs, twoRafMs, tilesBefore,
    planFirstDrawMs: draws.plan, planPaintedMs: draws.planPainted,
    view3dFirstDrawMs: draws['3d'], view3dPaintedMs: draws['3dPainted'],
    idleMs, fillMs: fill.fillMs, fillTimedOut: fill.timedOut, solidsMs, longTaskMs, longestTaskMs, longTasks: lt.length, warmup, crease,
    planRenderCalls: S.planCalls(),
    saveChars: text.length,
    counts: { walls: count(m.walls), extrusions: count(m.extrusions), openings: count(m.openings), roofs: count(m.roofs), stairs: count(m.stairs), sheets: count(m.sheets), parameters: count(m.parameters) },
    tiles: S.tiles(),
  };
})()`;
const LOAD_JS = loadJs(false);

/** Switch the window layout and wait until the views are idle again. */
const layoutJs = (layout: string) => String.raw`(async () => {
  const S = window.__stress;
  window.__caddStore.getState().setViewportLayout('${layout}');
  await S.raf2();
  // Stage 15: idle, not just quiet: a tile that mounts in a concurrent render draws only when it commits.
  await S.waitIdle(60000);
  // Stage 17: a layout that mounts a 3D tile fills it before the next timed step.
  await S.waitFill(performance.now(), 240000);
  return S.tiles();
})()`;

/**
 * Edit latency: each step timed from the store call until every visible view has redrawn and
 * gone idle (S.waitSettled), starting from idle views. "undo" undoes the parameter change.
 */
const EDIT_JS = String.raw`(async () => {
  const S = window.__stress;
  const st = window.__caddStore;
  const out = {};
  const prof = window.__caddCommitProfile;
  const timed = async (name, fn, requireAll = true) => {
    await S.waitQuiet(60000);
    S.markDraws();
    const buf0 = S.bufCounts();
    const sm = window.__caddSolidMesh;
    const sm0 = sm ? sm.n : null;
    // Stage 15: plan annotation view renders during the edit (dimension, text and kit views).
    const av = window.__caddAnnoViews;
    const av0 = av ? av.n : null;
    const bs = window.__caddBatchSync;
    if (bs) bs.clear();
    if (prof) prof.start();
    const t0 = performance.now();
    const ok = fn();
    const callMs = performance.now() - t0;
    const recs = prof ? prof.stop() : [];
    if (ok === false) { out[name] = { skipped: true }; return; }
    const r = await S.waitSettled(t0, 120000, requireAll);
    // The commit's own phases (commitProfile.ts); an undo runs no commit.
    const commit = recs.length ? { count: recs.length, totalMs: recs.reduce((a, x) => a + x.totalMs, 0), phases: recs[recs.length - 1].phases } : null;
    // Stage 7: SolidMesh renders during the edit, and the last batch sync of each 3D layer (summed over tiles is not needed: one 3D tile).
    const solidMeshRenders = sm0 === null ? null : sm.n - sm0;
    const batchSync = bs ? Object.fromEntries([...bs].map(([k, v]) => [k, v])) : null;
    const batchSyncMs = bs ? [...bs.values()].reduce((a, v) => a + v.ms, 0) : null;
    const annoViewRenders = av0 === null ? null : av.n - av0;
    out[name] = { callMs, paintedMs: r.settledMs, longestFrameMs: r.longestMs, drawFrames: r.drawFrames, timedOut: r.timedOut, views: r.kinds, buffers: S.bufSince(buf0), commit, solidMeshRenders, batchSync, batchSyncMs, annoViewRenders, ticks: r.ticks };
  };
  const s0 = st.getState();
  const wallId = Object.keys(s0.model.walls || {})[0];
  if (!wallId) out.moveWall = { skipped: true, reason: 'the model has no wall' };
  else await timed('moveWall', () => {
    const s = st.getState();
    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] };
    const before = JSON.stringify(s.model.walls[wallId]);
    s.startSelectionMove(refs);
    st.getState().setMoveBase([0, 0]);
    st.getState().setMoveDelta('x', 500);
    st.getState().commitMove();
    if (JSON.stringify(st.getState().model.walls[wallId]) === before) throw new Error('moveWall: the wall did not move');
  });
  const pid = Object.keys(st.getState().model.parameters || {}).find((id) => !st.getState().model.parameters[id].expr);
  if (!pid) out.changeParameter = { skipped: true, reason: 'the model has no plain parameter' };
  else await timed('changeParameter', () => {
    const p = st.getState().model.parameters[pid];
    st.getState().setParameterValue(pid, p.value + 10);
    if (st.getState().model.parameters[pid].value !== p.value + 10) throw new Error('changeParameter: value did not change');
  });
  await timed('undo', () => { st.getState().undo(); });
  // Added for the incremental scale baseline (stage 0): a no-op commit (a parameter set to its own
  // value runs the whole pipeline and changes nothing) and an object width edit (a group variable).
  if (pid) await timed('noop', () => { st.getState().setParameterValue(pid, st.getState().model.parameters[pid].value); }, false);
  const groups = st.getState().model.groups || {};
  const gid = Object.keys(groups).find((id) => Object.values(groups[id].variables || {}).some((v) => v.name === 'Width' && !v.expr));
  if (!gid) out.objectWidth = { skipped: true, reason: 'the model has no group with a Width variable' };
  else await timed('objectWidth', () => {
    const g = st.getState().model.groups[gid];
    const v = Object.values(g.variables).find((x) => x.name === 'Width');
    st.getState().setVariableValue({ kind: 'group', id: gid }, v.id, v.value + 20);
    if (st.getState().model.groups[gid].variables[v.id].value !== v.value + 20) throw new Error('objectWidth: value did not change');
  });
  return out;
})()`;

/**
 * Stage 9: view-state edits the palette buckets take as texel writes (run with the 3D view alone).
 * Each is timed from the store call until the 3D view has redrawn and gone idle, with the batcher's
 * merges, in-place writes and palette writes over the step: select a solid and clear the selection,
 * hide the layer holding the most walls and extrusions and show it again (skipped when the model
 * has no layers), hide a wall in the Navigator and show it.
 */
const PAINT_JS = String.raw`(async () => {
  const S = window.__stress;
  const st = window.__caddStore;
  const b = window.__caddBatcher;
  if (!b) return { skipped: true, reason: 'no batcher dev hook' };
  const out = {};
  const timed = async (name, fn) => {
    await S.waitQuiet(60000);
    S.markDraws();
    const s0 = b.stats();
    const t0 = performance.now();
    fn();
    const r = await S.waitSettled(t0, 60000, false);
    const s1 = b.stats();
    out[name] = { paintedMs: r.settledMs, timedOut: r.timedOut, merges: s1.merges - s0.merges, inPlace: s1.inPlace - s0.inPlace, paints: s1.paints - s0.paints, flushMs: s1.lastFlushMs };
  };
  const m = st.getState().model;
  const exId = Object.keys(m.extrusions || {})[0];
  if (exId) {
    await timed('selectSolid', () => st.setState({ selectedExtrusionId: exId }));
    await timed('clearSelection', () => st.setState({ selectedExtrusionId: null }));
  }
  const byLayer = {};
  for (const w of [...Object.values(m.walls || {}), ...Object.values(m.extrusions || {})]) if (w.layerId) byLayer[w.layerId] = (byLayer[w.layerId] || 0) + 1;
  const layerId = Object.keys(byLayer).sort((a, c) => byLayer[c] - byLayer[a])[0];
  if (layerId) {
    await timed('hideLayer', () => st.setState({ hiddenLayerIds: { ...st.getState().hiddenLayerIds, [layerId]: true } }));
    await timed('showLayer', () => st.setState({ hiddenLayerIds: { ...st.getState().hiddenLayerIds, [layerId]: false } }));
  }
  if (exId) {
    // Member focus ghosts every other extrusion: palette flags plus one ghost pass per bucket holding ghosts.
    await timed('memberFocus', () => st.setState({ objectMemberFocus: { memberId: exId, kind: 'extrusion' } }));
    out.memberFocus.ghostPasses = b.stats().ghostPasses;
    // What React mounted (review fix): ghost-pass meshes in the largest 3D scene.
    const r3 = S.renderer3d();
    let ghostMeshes = null;
    if (r3 && r3.__stressScenes && r3.__stressScenes.size) {
      let scene = null, best = -1;
      for (const [sc] of r3.__stressScenes) { let n = 0; sc.traverse(() => { n++; }); if (n > best) { best = n; scene = sc; } }
      ghostMeshes = 0;
      scene.traverse((o) => { if (o.userData && o.userData.batch === 'ghost') ghostMeshes++; });
    }
    out.memberFocus.ghostMeshes = ghostMeshes;
    await timed('leaveFocus', () => st.setState({ objectMemberFocus: null }));
  }
  const wallId = Object.keys(m.walls || {})[0];
  if (wallId) {
    await timed('hideElement', () => st.setState({ hiddenElementIds: { ...st.getState().hiddenElementIds, [wallId]: true } }));
    await timed('showElement', () => { const h = { ...st.getState().hiddenElementIds }; delete h[wallId]; st.setState({ hiddenElementIds: h }); });
  }
  return out;
})()`;

/** Stage 9: switches the 3D shadows display pref (the app's own setter). */
const shadowsJs = (on: boolean) => String.raw`(async () => {
  const m = await import('/src/state/displayPrefs.ts');
  m.useDisplayPrefs.getState().setShadows3d(${on ? 'true' : 'false'});
  await window.__stress.waitQuiet(60000);
  return true;
})()`;

/**
 * Stage 9: what the 3D scene holds, by kind, so the draw count can be read. Counts visible
 * renderables in the model scene (the largest scene the 3D renderer drew): batched buckets by their
 * `userData.batch` tag (face, edge, ghost, glass), the rest by type (opaque mesh, transparent mesh,
 * fat line, other), plus shadow casters. Also the batcher's own counts when the dev hook exists.
 */
const CENSUS_JS = String.raw`(() => {
  const S = window.__stress;
  const r = S.renderer3d();
  if (!r || !r.__stressScenes || !r.__stressScenes.size) return { skipped: true };
  const size = (o) => { let n = 0; o.traverse(() => { n++; }); return n; };
  let scene = null, best = -1;
  for (const [sc] of r.__stressScenes) { const n = size(sc); if (n > best) { best = n; scene = sc; } }
  const out = { bucketFace: 0, bucketEdge: 0, bucketGhost: 0, bucketGlass: 0, bucketInst: 0, meshOpaque: 0, meshTransparent: 0, fatLine: 0, other: 0, castShadow: 0 };
  scene.traverse((o) => {
    if (!o.isMesh && !o.isLine && !o.isPoints && !o.isSprite) return;
    for (let p = o; p; p = p.parent) if (!p.visible) return;
    const tag = o.userData && o.userData.batch;
    if (o.castShadow) out.castShadow++;
    if (tag === 'face') out.bucketFace++;
    else if (tag === 'edge') out.bucketEdge++;
    else if (tag === 'ghost') out.bucketGhost++;
    else if (tag === 'glass') out.bucketGlass++;
    // Stage 16: an instanced class (one InstancedMesh, many solids).
    else if (tag === 'inst') out.bucketInst++;
    else if (o.isLineSegments2 || o.isLine2) out.fatLine++;
    else if (o.isMesh) { if (o.material && o.material.transparent) out.meshTransparent++; else out.meshOpaque++; }
    else out.other++;
  });
  const b = window.__caddBatcher;
  if (b && typeof b.stats === 'function') out.batcher = b.stats();
  // Stage 17: the shared GPU residency, the imported-model LOD plan and the shadow budget.
  if (window.__caddResidency) out.residency = window.__caddResidency.stats();
  if (window.__caddImportedLod) out.importedLod = { ...window.__caddImportedLod.plan, ...window.__caddImportedLod.store() };
  if (window.__caddShadowBudget) out.shadowBudget = { suspended: window.__caddShadowBudget.suspended, last: window.__caddShadowBudget.last };
  return out;
})()`;

/**
 * 3D pick latency (incremental scale baseline). Two numbers per point of a 5 x 3 grid over the 3D
 * tile:
 * - frontHitMs: isFrontHit (frontFace.ts), the occlusion test every pickable 3D click runs, cast
 *   into the scene the 3D renderer drew last; it collects every visible face mesh and raycasts them.
 * - eventMs: a synthetic pointermove, pointerdown, pointerup and click dispatched on the canvas, the
 *   whole r3f event path (only solids with a pick handler take part in its raycast).
 * Also reports how many face meshes and triangles the occlusion test walks.
 */
const PICK_JS = String.raw`(async () => {
  const S = window.__stress;
  const r = S.renderer3d();
  if (!r || !r.__stressScenes || !r.__stressScenes.size) return { skipped: true, reason: 'no 3D renderer has drawn' };
  const { isFrontHit, isSolidFace } = await import('/src/render/scene3d/frontFace.ts');
  // The renderer also draws helper scenes (the view gizmo); the model scene is the largest one.
  const size = (o) => { let n = 0; o.traverse(() => { n++; }); return n; };
  let scene = null, camera = null, best = -1;
  for (const [sc, cam] of r.__stressScenes) { const n = size(sc); if (n > best) { best = n; scene = sc; camera = cam; } }
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  const V3 = camera.position.constructor;
  let faces = 0, triangles = 0;
  scene.traverse((o) => {
    if (!isSolidFace(o)) return;
    for (let p = o; p; p = p.parent) if (!p.visible) return;
    faces++;
    const g = o.geometry;
    if (g) triangles += (g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0)) / 3;
  });
  const canvas = r.domElement;
  const rect = canvas.getBoundingClientRect();
  const frontHitMs = [], eventMs = [];
  for (let iy = 1; iy <= 3; iy++) for (let ix = 1; ix <= 5; ix++) {
    const fx = ix / 6, fy = iy / 4;
    const nx = fx * 2 - 1, ny = -(fy * 2 - 1);
    let origin, direction;
    if (camera.isOrthographicCamera) {
      origin = new V3(nx, ny, (camera.near + camera.far) / (camera.near - camera.far)).unproject(camera);
      direction = new V3(0, 0, -1).transformDirection(camera.matrixWorld);
    } else {
      origin = new V3().setFromMatrixPosition(camera.matrixWorld);
      direction = new V3(nx, ny, 0.5).unproject(camera).sub(origin).normalize();
    }
    const t0 = performance.now();
    isFrontHit(scene, { origin, direction }, scene, Infinity);
    frontHitMs.push(performance.now() - t0);
    const clientX = rect.left + fx * rect.width, clientY = rect.top + fy * rect.height;
    const init = { bubbles: true, cancelable: true, composed: true, clientX, clientY, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    const t1 = performance.now();
    canvas.dispatchEvent(new PointerEvent('pointermove', init));
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }));
    canvas.dispatchEvent(new PointerEvent('pointerup', init));
    canvas.dispatchEvent(new MouseEvent('click', init));
    eventMs.push(performance.now() - t1);
    await S.raf2();
  }
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  await S.waitQuiet(60000);
  return { points: frontHitMs.length, faceMeshes: faces, triangles, frontHitMs: med(frontHitMs), frontHitMaxMs: Math.max(...frontHitMs), eventMs: med(eventMs), eventMaxMs: Math.max(...eventMs) };
})()`;

/**
 * History memory in the app: the JS heap after a forced GC, before and after 10 wall moves (each
 * waited until the views are idle), per undo step. Renderer caches the steps keep alive count too.
 * The same interval counts WebGL buffers per view; `buffers.<view>.live` (created minus deleted,
 * after a further 5 s so late disposal lands) is what the 10 edits left alive on the GPU.
 */
const HISTORY_JS = String.raw`(async () => {
  const S = window.__stress;
  const st = window.__caddStore;
  if (typeof window.gc !== 'function') return { skipped: true, reason: 'no window.gc (launch with --js-flags=--expose-gc)' };
  const wallId = Object.keys(st.getState().model.walls || {})[0];
  if (!wallId) return { skipped: true, reason: 'the model has no wall' };
  const settle = async () => { await S.waitQuiet(60000); window.gc(); await S.raf2(); window.gc(); };
  await settle();
  const b0 = S.bufCounts();
  const h0 = S.heap();
  const past0 = st.getState().history.past.length;
  const N = 10;
  for (let i = 0; i < N; i++) {
    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] };
    st.getState().startSelectionMove(refs);
    st.getState().setMoveBase([0, 0]);
    st.getState().setMoveDelta('x', i % 2 ? -500 : 500);
    st.getState().commitMove();
    await S.waitQuiet(60000);
  }
  await settle();
  const h1 = S.heap();
  await new Promise((r) => setTimeout(r, 5000));
  await S.raf2();
  const buffers = S.bufSince(b0);
  const steps = st.getState().history.past.length - past0;
  const livePerStep = {};
  for (const k of Object.keys(buffers)) livePerStep[k] = N ? buffers[k].live / N : null;
  return { steps, heapDeltaBytes: h1 - h0, bytesPerStep: steps ? (h1 - h0) / steps : null, buffers, livePerStep };
})()`;

/**
 * Buffer retention (opt-in, --retention N): N alternating +-500 wall moves on a fresh load, the live
 * WebGL buffers per view (created minus deleted since the start) sampled every 10 moves, then again
 * after the history is emptied, so a count that history bounds can be told from one that only grows.
 */
const retentionJs = (n: number) => String.raw`(async () => {
  const S = window.__stress;
  const st = window.__caddStore;
  const wallId = Object.keys(st.getState().model.walls || {})[0];
  if (!wallId) return { skipped: true, reason: 'the model has no wall' };
  const gc = () => { if (typeof window.gc === 'function') window.gc(); };
  const settle = async () => { await S.waitQuiet(60000); gc(); await S.raf2(); gc(); await new Promise((r) => setTimeout(r, 5000)); await S.raf2(); };
  await settle();
  const b0 = S.bufCounts();
  const live = () => { const d = S.bufSince(b0); const o = {}; for (const k of Object.keys(d)) o[k] = d[k].live; return o; };
  // three's own count of geometries each view's renderer holds on the GPU (renderer.info.memory).
  const kindOfR = (r) => { const t = r.domElement && r.domElement.isConnected ? r.domElement.closest('[data-tile]') : null; return t ? (t.getAttribute('data-kind') === '3d' ? '3d' : 'plan') : 'gone'; };
  const geoms = () => { const o = {}; for (const r of S.renderers) { const k = kindOfR(r); o[k] = (o[k] || 0) + r.info.memory.geometries; } return o; };
  const g0 = geoms();
  const geomsSince = () => { const g = geoms(); const o = {}; for (const k of Object.keys(g)) o[k] = g[k] - (g0[k] || 0); return o; };
  const samples = [];
  const t0 = performance.now();
  for (let i = 0; i < ${n}; i++) {
    const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] };
    st.getState().startSelectionMove(refs);
    st.getState().setMoveBase([0, 0]);
    st.getState().setMoveDelta('x', i % 2 ? -500 : 500);
    st.getState().commitMove();
    await S.waitQuiet(60000);
    if ((i + 1) % 10 === 0 || i + 1 === ${n}) {
      samples.push({ edits: i + 1, past: st.getState().history.past.length, live: live(), geometries: geomsSince() });
      console.log('[retention] ' + (i + 1) + '/' + ${n} + ' (' + Math.floor((100 * (i + 1)) / ${n}) + '%) ' + ((performance.now() - t0) / 1000).toFixed(0) + 's live ' + JSON.stringify(live()) + ' geometries ' + JSON.stringify(geomsSince()));
    }
  }
  await settle();
  const afterEdits = { past: st.getState().history.past.length, live: live(), geometries: geomsSince() };
  st.setState({ history: { ...st.getState().history, past: [], future: [] } });
  await S.raf2();
  await settle();
  const afterClear = { past: st.getState().history.past.length, live: live(), geometries: geomsSince() };
  return { edits: ${n}, samples, afterEdits, afterClear };
})()`;

/**
 * Stage 11: a 60-tick slider drag with a tick due every 8 ms (faster than frames). The driver
 * yields through a MessageChannel and then fires every tick that has fallen due in one task, the
 * way input that queued behind a long frame or commit arrives; twice per target: "perTick" commits every tick as the sliders did before stage 11,
 * "gesture" runs every tick inside a gesture (live preview) and ends it after the last tick.
 * Targets: a plain parameter (setParameterValue, the heavy case) and a fill's blend percent
 * (updateFill, what the Fills window slider calls). Per drag: undo steps added, pipelines run,
 * animation frames during the drag, the most pipelines run between two frames, the longest
 * frame, the drag's wall time and the time from the gesture's end until the views are idle.
 * Pipelines per frame: gesture previews are counted per rAF frame (each marks its frame's
 * timestamp) and the end commit's pipeline, when it runs one, separately; per-tick commits are
 * counted between two frame callbacks.
 * Undo steps are capped by MAX_HISTORY (50), so a per-tick drag shows at most 50. After each drag
 * the store's model and history are put back as they were before it.
 */
const SCRUB_JS = String.raw`(async () => {
  const S = window.__stress;
  const st = window.__caddStore;
  const G = window.__caddGesture;
  if (!G) return { skipped: true, reason: 'no window.__caddGesture (built before stage 11)' };
  const out = {};
  const TICKS = 60;
  const drag = async (name, mode, apply) => {
    await S.waitQuiet(60000);
    G.recordTimes(true);
    G.resetStats();
    const m0 = st.getState().model;
    const h0 = st.getState().history;
    const past0 = h0.past.length;
    // Gesture mode: a preview pipeline runs inside a rAF callback and is marked with that frame's
    // timestamp, so preview pipelines per frame are counted exactly; an end commit that runs a
    // pipeline is marked without a frame (it runs in the input task between two frames).
    // Per-tick mode: every commit runs in an input task; it is counted in the interval between
    // the performance.now() of two consecutive frame callbacks of this loop.
    const frameAt = [];
    const tickTimes = [];
    let running = true;
    const loop = () => {
      if (!running) return;
      frameAt.push(performance.now());
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    const mc = new MessageChannel();
    const yieldTask = () => new Promise((r) => { mc.port1.onmessage = () => r(); mc.port2.postMessage(0); });
    const t0 = performance.now();
    let callMs = 0;
    // Tick i falls due at t0 + 8i ms; every tick that is due when the main thread gets to it
    // fires in the same task (a backlog of input, as when a frame or a commit took longer).
    let i = 1;
    while (i <= TICKS) {
      await yieldTask();
      while (i <= TICKS && performance.now() >= t0 + 8 * i) {
        const c0 = performance.now();
        const k = i;
        if (mode === 'gesture') G.inGesture(name, () => apply(k));
        else { tickTimes.push(c0); apply(k); }
        callMs += performance.now() - c0;
        i++;
      }
    }
    const e0 = performance.now();
    if (mode === 'gesture') G.endGesture(name, { close: true });
    const endMs = performance.now() - e0;
    const tEnd = performance.now();
    const dragMs = tEnd - t0;
    mc.port1.close();
    S.markDraws();
    const r = await S.waitSettled(tEnd, 120000, false);
    running = false;
    const marks = mode === 'gesture' ? [...G.times()] : tickTimes.map((at) => ({ at, frame: null }));
    const perFrame = new Map();
    const perInterval = new Map();
    let endPipelines = 0;
    for (const m of marks) {
      if (m.frame !== null) perFrame.set(m.frame, (perFrame.get(m.frame) || 0) + 1);
      else if (mode === 'gesture') endPipelines++;
      else {
        let k = 0;
        while (k < frameAt.length && frameAt[k] <= m.at) k++;
        perInterval.set(k, (perInterval.get(k) || 0) + 1);
      }
    }
    const counts = [...(mode === 'gesture' ? perFrame : perInterval).values()];
    let longest = 0;
    let framesInDrag = 0;
    for (let k = 1; k < frameAt.length; k++) if (frameAt[k] <= tEnd) { framesInDrag++; longest = Math.max(longest, frameAt[k] - frameAt[k - 1]); }
    const steps = st.getState().history.past.length - past0;
    const res = {
      steps,
      pipelines: marks.length,
      frames: framesInDrag,
      maxPipelinesPerFrame: Math.max(0, ...counts),
      intervalsWithTwoOrMore: counts.filter((n) => n >= 2).length,
      endPipelines: mode === 'gesture' ? endPipelines : null,
      longestFrameMs: longest,
      dragMs,
      tickCallMs: callMs / TICKS,
      endCallMs: endMs,
      idleAfterMs: r.settledMs,
      timedOut: r.timedOut,
      endReused: mode === 'gesture' ? G.stats.endReused : null,
    };
    G.recordTimes(false);
    // Back to the model before the drag (per-tick undo steps beyond MAX_HISTORY cannot all be undone).
    st.setState({ model: m0, history: h0 });
    await S.waitQuiet(60000);
    return res;
  };
  const pid = Object.keys(st.getState().model.parameters || {}).find((id) => !st.getState().model.parameters[id].expr);
  if (pid) {
    const v0 = st.getState().model.parameters[pid].value;
    const apply = (i) => st.getState().setParameterValue(pid, v0 + i * 5);
    out.parameterPerTick = await drag('scrub-parameter', 'perTick', apply);
    out.parameterGesture = await drag('scrub-parameter', 'gesture', apply);
  } else out.parameterGesture = { skipped: true, reason: 'the model has no plain parameter' };
  const fillId = Object.keys(st.getState().model.fills || {})[0];
  if (fillId) {
    const apply = (i) => st.getState().updateFill(fillId, { blendPercent: (i * 5) % 101 });
    out.fillPerTick = await drag('scrub-fill', 'perTick', apply);
    out.fillGesture = await drag('scrub-fill', 'gesture', apply);
  } else out.fillGesture = { skipped: true, reason: 'the model has no fill' };
  return out;
})()`;

/**
 * Stage 11: a real mouse drag on the Fills window's blend slider (Playwright mouse: down, 60
 * moves across the slider, up; Chrome delivers them through its input pipeline), once with
 * gestures off (every input event commits, as before stage 11) and once with them on. The slider
 * steps by 5 over 0-100, so the 60 moves fire about 20 input events; `inputs` counts them. Per
 * drag: undo steps, pipelines, the most pipelines in one frame (per-tick commits counted between
 * two frame callbacks by the time their model landed; previews by their frame's timestamp, the
 * end commit's pipeline separately), the drag's wall time, and the time from the release until the
 * views are idle. The store's model and history are put back after each drag.
 */
const UI_SCRUB_PREP_JS = String.raw`(async () => {
  const st = window.__caddStore;
  const S = window.__stress;
  if (!window.__caddGesture) return { skipped: true, reason: 'no window.__caddGesture (built before stage 11)' };
  const fillId = Object.keys(st.getState().model.fills || {})[0];
  if (!fillId) return { skipped: true, reason: 'the model has no fill' };
  window.__scrubUiPrep = { model: st.getState().model, history: st.getState().history };
  st.getState().updateFill(fillId, { pattern: 'percentBlend', blendPercent: 0 });
  if (!st.getState().resourceWindows.fills) st.getState().toggleResourceWindow('fills');
  await S.waitQuiet(60000);
  return { fillId };
})()`;

const uiScrubStartJs = (gestures: boolean) => String.raw`(() => {
  const st = window.__caddStore;
  const G = window.__caddGesture;
  G.setEnabled(${gestures});
  G.recordTimes(true);
  G.resetStats();
  const sc = { m0: st.getState().model, h0: st.getState().history, frameAt: [], commitAt: [], inputs: 0, running: true };
  window.__scrubUi = sc;
  sc.unsub = st.subscribe((s, p) => { if (s.history !== p.history) sc.commitAt.push(performance.now()); });
  sc.onInput = () => { sc.inputs++; };
  document.addEventListener('input', sc.onInput, true);
  const loop = () => { if (!sc.running) return; sc.frameAt.push(performance.now()); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  return true;
})()`;

const UI_SCRUB_STOP_JS = String.raw`(async () => {
  const st = window.__caddStore;
  const G = window.__caddGesture;
  const S = window.__stress;
  const sc = window.__scrubUi;
  const tEnd = performance.now();
  S.markDraws();
  const r = await S.waitSettled(tEnd, 120000, false);
  sc.running = false;
  sc.unsub();
  document.removeEventListener('input', sc.onInput, true);
  const gesture = G.stats.ticks > 0;
  const marks = gesture ? [...G.times()] : sc.commitAt.map((at) => ({ at, frame: null }));
  const perFrame = new Map();
  const perInterval = new Map();
  let endPipelines = 0;
  for (const m of marks) {
    if (m.frame !== null) perFrame.set(m.frame, (perFrame.get(m.frame) || 0) + 1);
    else if (gesture) endPipelines++;
    else {
      let k = 0;
      while (k < sc.frameAt.length && sc.frameAt[k] <= m.at) k++;
      perInterval.set(k, (perInterval.get(k) || 0) + 1);
    }
  }
  const counts = [...(gesture ? perFrame : perInterval).values()];
  const fillId = Object.keys(st.getState().model.fills)[0];
  const res = {
    inputs: sc.inputs,
    steps: st.getState().history.past.length - sc.h0.past.length,
    pipelines: marks.length,
    maxPipelinesPerFrame: Math.max(0, ...counts),
    endPipelines: gesture ? endPipelines : null,
    endReused: gesture ? G.stats.endReused : null,
    valueAfter: st.getState().model.fills[fillId].blendPercent,
    idleAfterReleaseMs: r.settledMs,
    timedOut: r.timedOut,
  };
  G.recordTimes(false);
  G.setEnabled(true);
  st.setState({ model: sc.m0, history: sc.h0 });
  await S.waitQuiet(60000);
  return res;
})()`;

const uiScrub = async (page: Page): Promise<Record<string, unknown>> => {
  const prep = (await page.evaluate(UI_SCRUB_PREP_JS)) as { skipped?: boolean; reason?: string };
  if (prep.skipped) return { skipped: true, reason: prep.reason };
  const slider = page.locator('.fill-blend input[type="range"]').first();
  const box = await slider.boundingBox();
  if (!box) return { skipped: true, reason: 'the Fills window blend slider is not on screen' };
  const out: Record<string, unknown> = {};
  const y = box.y + box.height / 2;
  const x0 = box.x + 1;
  const x1 = box.x + box.width - 1;
  for (const [name, on] of [['perTick', false], ['gesture', true]] as const) {
    await page.evaluate(uiScrubStartJs(on));
    const t0 = performance.now();
    await page.mouse.move(x0, y);
    await page.mouse.down();
    for (let i = 1; i <= 60; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 60, y);
    await page.mouse.up();
    const wallMs = performance.now() - t0;
    out[name] = { ...((await page.evaluate(UI_SCRUB_STOP_JS)) as Record<string, unknown>), wallMs };
  }
  await page.evaluate(`(async () => { const st = window.__caddStore; if (st.getState().resourceWindows.fills) st.getState().toggleResourceWindow('fills'); st.setState({ model: window.__scrubUiPrep.model, history: window.__scrubUiPrep.history }); await window.__stress.waitQuiet(60000); })()`);
  return out;
};

/**
 * 3D click pick (stage 1 of the incremental-scale design), part 1, in the page: the front-face
 * ray every 3D click runs (frontFace.ts isFrontHit: gather the visible face meshes, raycast them
 * all), cast through a grid of points over the 3D tile, timed twice in the same session: with the
 * bucket meshes' trees, then with three's linear Mesh.raycast put back on them (the path #105
 * left). Needs the dev-only window.__cadd3dDebug hook (Debug3D.tsx). Returns the grid as client
 * coordinates for part 2, and installs the listeners part 2 reads.
 */
const pickRaysJs = (box: Box) => String.raw`(async () => {
  const D = window.__cadd3dDebug;
  if (!D) return { skipped: true, reason: 'no window.__cadd3dDebug (dev build only)' };
  const { scene, camera, THREE } = D;
  const box = ${JSON.stringify(box)};
  const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
  const front = (ndc) => {
    const faces = [];
    scene.traverse((o) => { if (o.isMesh && !o.isLineSegments2 && !o.isLine2 && o.visible && shown(o)) faces.push(o); });
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, camera);
    return rc.intersectObjects(faces, false)[0] || null;
  };
  // A mesh drawn outside the buckets: one with an R3F click handler selects from its own mesh
  // (a selected, see-through or textured solid, e.g. a window's glass pane, which carries its
  // opening's pick); one without (roofs, stairs, terrain, ghosts) does not select in 3D.
  const ownKind = (o) => {
    const clickable = !!(o.__r3f && o.__r3f.handlers && o.__r3f.handlers.onClick);
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const transparent = mats.some((m) => m && m.transparent);
    return (clickable ? 'clickable' : 'no click') + (transparent ? ', transparent' : '');
  };
  const ndcOf = (p) => new THREE.Vector2(((p.x - box.x) / box.w) * 2 - 1, -((p.y - box.y) / box.h) * 2 + 1);
  const buckets = [];
  scene.traverse((o) => { if (o.isMesh && o.userData && o.userData.faceBucket) buckets.push(o); });
  // Points on the model: centroids of seeded random bucket triangles that project inside the tile
  // (each ray hits a solid, maybe one in front of the sampled triangle).
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const points = [];
  const v = new THREE.Vector3();
  for (let tries = 0; points.length < 60 && tries < 5000 && buckets.length; tries++) {
    const pos = buckets[Math.floor(rnd() * buckets.length)].geometry.getAttribute('position');
    const tris = Math.floor(pos.count / 3);
    if (!tris) continue;
    const t = Math.floor(rnd() * tris) * 3;
    v.set(0, 0, 0);
    for (let k = 0; k < 3; k++) v.add(new THREE.Vector3(pos.getX(t + k), pos.getY(t + k), pos.getZ(t + k)));
    v.multiplyScalar(1 / 3).project(camera);
    if (Math.abs(v.x) > 0.95 || Math.abs(v.y) > 0.95 || v.z > 1) continue;
    points.push({ x: box.x + ((v.x + 1) / 2) * box.w, y: box.y + ((1 - v.y) / 2) * box.h });
  }
  const timeAll = () => points.map((p) => { const t = performance.now(); const h = front(ndcOf(p)); return { ms: performance.now() - t, hit: !!h, d: h ? h.distance : null, obj: h ? h.object.uuid : null, bucket: !!(h && h.object.userData && h.object.userData.faceBucket), own: h ? ownKind(h.object) : null, entry: (() => { const p = h && h.batchEntry && h.batchEntry.spec.pick; const c = p ? (p.resolve ? p.resolve() : p.candidate) : null; return c ? c.kind : null; })() }; });
  const bvhBefore = { built: D.bvhStats.built, buildMs: D.bvhStats.buildMs };
  const tree = timeAll();
  const bvhAfter = { built: D.bvhStats.built, buildMs: D.bvhStats.buildMs };
  const saved = buckets.map((m) => m.raycast);
  for (const m of buckets) m.raycast = THREE.Mesh.prototype.raycast;
  let linear;
  try { linear = timeAll(); } finally { buckets.forEach((m, i) => { m.raycast = saved[i]; }); }
  // Same front object and distance on both paths (float32 merged positions either way).
  let same = 0, differ = 0;
  tree.forEach((a, i) => { const b = linear[i]; if (a.hit === b.hit && (!a.hit || (a.obj === b.obj && Math.abs(a.d - b.d) < 0.05))) same++; else differ++; });
  // Listeners for part 2: each event's handling time, window capture to window bubble.
  const S = window.__stress;
  S.pick = { down: [], up: [], click: [] };
  const on = (type, key) => {
    let t0 = 0;
    window.addEventListener(type, () => { t0 = performance.now(); }, true);
    window.addEventListener(type, () => { S.pick[key].push(performance.now() - t0); }, false);
  };
  on('pointerdown', 'down'); on('pointerup', 'up'); on('click', 'click');
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
  const max = (xs) => (xs.length ? Math.max(...xs) : null);
  const hits = tree.filter((x) => x.hit).length;
  // What the front ray met: a bucket solid and its candidate kind, or a mesh drawn outside the
  // buckets, split by whether it has a click handler (it selects from its own mesh) and is transparent.
  const frontKinds = {};
  for (const x of tree) { const k = !x.hit ? "miss" : x.bucket ? "bucket:" + (x.entry || "unselectable") : "own mesh: " + x.own; frontKinds[k] = (frontKinds[k] || 0) + 1; }
  return {
    points, buckets: buckets.length, rays: points.length, hits,
    treeMedianMs: med(tree.map((x) => x.ms)), treeMaxMs: max(tree.map((x) => x.ms)),
    linearMedianMs: med(linear.map((x) => x.ms)), linearMaxMs: max(linear.map((x) => x.ms)),
    sameFront: same, differentFront: differ, frontHit: frontKinds,
    treesBuiltBeforeRays: bvhBefore.built, treesBuiltByRays: bvhAfter.built - bvhBefore.built, treeBuildMsTotal: bvhAfter.buildMs,
  };
})()`;

/** 3D click pick, part 3: the handling time of the real clicks part 2 made, and what they selected. */
const PICK_CLICKS_JS = String.raw`(() => {
  const S = window.__stress;
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
  const max = (xs) => (xs.length ? Math.max(...xs) : null);
  const p = S.pick;
  const by = S.pickMs || { selected: [], nothing: [] };
  return {
    clicks: p.click.length, clickMedianMs: med(p.click), clickMaxMs: max(p.click), downMedianMs: med(p.down), upMedianMs: med(p.up),
    // A click that selects runs the selection commit and the re-render it triggers; one that hits
    // nothing selectable is the pick alone (R3F's raycast of every handler mesh plus the front check).
    clickSelectedMedianMs: med(by.selected), clickNothingMedianMs: med(by.nothing),
    picked: S.picked || {},
  };
})()`;

/** Save: the store's exportJson, timed, and its size in bytes. */
const SAVE_JS = String.raw`(async () => {
  const st = window.__caddStore;
  const t0 = performance.now();
  const text = st.getState().exportJson();
  const exportMs = performance.now() - t0;
  const bytes = new Blob([text]).size;
  // Parts save (stage 14): the app's own split and frame, timed without the network.
  const P = await import('/src/core/persistence/saveParts.ts');
  const cache = P.emptySplitCache();
  let t = performance.now();
  const root = st.getState().exportSaveObject();
  const split = await P.splitSave(root, cache);
  const partsSplitMs = performance.now() - t;
  t = performance.now();
  const frame = await P.encodeSaveFrame(split);
  const partsFrameMs = performance.now() - t;
  // The longest string the parts path built (a chunk or the head), against the whole save's length.
  let partsMaxChars = split.headRaw.length;
  for (const p of split.parts) if (p.kind === 'json' && p.raw.length > partsMaxChars) partsMaxChars = p.raw.length;
  // A delta: one wall record changed (an object copy, not a commit), split again with the warm cache.
  const sid = root.activeSpaceId;
  const m = root.models[sid];
  const wid = Object.keys(m.walls ?? {})[0];
  let partsDeltaMs = null, partsDeltaBytes = null, partsDeltaParts = null;
  if (wid) {
    const root2 = { ...root, models: { ...root.models, [sid]: { ...m, walls: { ...m.walls, [wid]: { ...m.walls[wid], name: 'stage 14 delta' } } } } };
    const had = new Set(split.parts.map((x) => x.hash));
    t = performance.now();
    const split2 = await P.splitSave(root2, cache);
    const delta = await P.encodeSaveFrame(split2, (h) => !had.has(h));
    partsDeltaMs = performance.now() - t;
    partsDeltaBytes = delta.length;
    partsDeltaParts = split2.parts.filter((x) => !had.has(x.hash)).length;
  }
  // Reading a save: JSON.parse of the whole text against decode + assemble of the frame.
  t = performance.now();
  JSON.parse(text);
  const jsonParseMs = performance.now() - t;
  t = performance.now();
  const back = P.assembleFrame(await P.decodeEntries(P.readFrame(frame)));
  const partsAssembleMs = performance.now() - t;
  const same = JSON.stringify(back) === JSON.stringify(root);
  return { exportMs, bytes, chars: text.length, partsSplitMs, partsFrameMs, partsBytes: frame.length, partsCount: split.parts.length, partsMaxChars, partsDeltaMs, partsDeltaBytes, partsDeltaParts, jsonParseMs, partsAssembleMs, partsSame: same };
})()`;

/** Print: the first sheet in book order to PDF, the way file.exportPdf builds it (without the download). */
const PRINT_JS = String.raw`(async () => {
  const core = await import('/src/core/index.ts');
  const { precomputeSectionBeyond } = await import('/src/render/projection/sectionExport.ts');
  const { planPrintOptionsFor, warmPlanProjections } = await import('/src/render/projection/planExport.ts');
  const { itemsForRenderReady } = await import('/src/state/itemDrawings.ts');
  const { hostModel, useStore } = await import('/src/state/store.ts');
  if (useStore !== window.__caddStore) return { skipped: true, reason: 'the dynamic import gave a second store instance' };
  const s = useStore.getState();
  const m = hostModel(s);
  const sheets = core.sheetsInBookOrder(m);
  if (!sheets.length) return { skipped: true, reason: 'the model has no sheet' };
  const ids = [sheets[0].id];
  const t0 = performance.now();
  const items = await itemsForRenderReady(useStore.getState, m, ids);
  if (!items) return { skipped: true, reason: 'underlays still loading' };
  // Stage 17: as file.exportPdf, heavy plan projections run in the HLR workers first.
  const tw = performance.now();
  const warmed = await warmPlanProjections(m, ids);
  const warmMs = performance.now() - tw;
  const t1 = performance.now();
  const bytes = core.sheetsToPdf(m, ids, s.mastersForRender(), precomputeSectionBeyond(m, ids), { items, issueBySheet: core.draftIssueContexts(useStore.getState().issues), ...planPrintOptionsFor(m, ids) });
  const t2 = performance.now();
  return { sheetId: ids[0], sheetCount: sheets.length, prepareMs: t1 - t0, warmMs, warmed, pdfMs: t2 - t1, totalMs: t2 - t0, bytes: bytes.byteLength ?? bytes.length };
})()`;

// ---------------------------------------------------------------- stats

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = sorted(xs);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = sorted(xs);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
type Tick = { dt: number; draws: Record<string, number>; skipped?: boolean };
/** Frame stats over the ticks in which canvas kind `k` drew (idle rAF ticks and the proof screenshot's ticks are left out). */
const frameStats = (ticks: Tick[], k: string) => {
  const live = ticks.filter((t) => !t.skipped);
  const drawn = live.filter((t) => t.draws[k]);
  const deltas = drawn.map((t) => t.dt);
  return {
    frames: deltas.length,
    idleTicks: live.length - deltas.length,
    medianMs: median(deltas),
    p95Ms: quantile(deltas, 0.95),
    maxMs: deltas.length ? Math.max(...deltas) : null,
    // WebGL draw calls per frame this view drew (all passes: colour, shadow map, overlays).
    drawsPerFrame: median(drawn.map((t) => t.draws[k])),
  };
};

/** Flattens a run into metric -> number so the runs can be summarised field by field. */
const flatten = (o: unknown, prefix = '', out: Record<string, number> = {}) => {
  if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof o === 'number' && Number.isFinite(o)) out[prefix] = o;
  else if (typeof o === 'boolean') out[prefix] = o ? 1 : 0;
  return out;
};

// ---------------------------------------------------------------- main

type Page = import('../../lab/node_modules/playwright-core').Page;
type Browser = import('../../lab/node_modules/playwright-core').Browser;
type Box = { x: number; y: number; w: number; h: number };

/**
 * One closed circle of middle-button drag (60 steps), Shift held for an orbit. A closed path
 * leaves the view where it began, so every round and every size does the same work; `mid` runs
 * halfway round with the button still down (the proof screenshot).
 */
const dragCircle = async (page: Page, box: Box, shift: boolean, mid?: () => Promise<void>) => {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const r = Math.min(box.w, box.h) * 0.3;
  await page.mouse.move(cx + r, cy);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down({ button: 'middle' });
  for (let i = 1; i <= 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    await page.mouse.move(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.5, { steps: 1 });
    await page.waitForTimeout(16);
    if (i === 30 && mid) await mid();
  }
  await page.mouse.up({ button: 'middle' });
  if (shift) await page.keyboard.up('Shift');
};

/** One zoom round: 15 wheel strokes in, then 15 out, so each round ends at the zoom it began with. */
const wheelRound = async (page: Page, box: Box) => {
  await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
  for (const dy of [-120, 120]) {
    for (let i = 0; i < 15; i++) {
      await page.mouse.wheel(0, dy);
      await page.waitForTimeout(40);
    }
  }
};

/** Repeats `round` until MIN_MS passed and kind `k` drew MIN_FRAMES frames, or MAX_MS passed. */
const untilEnough = async (page: Page, k: string, round: () => Promise<void>) => {
  const start = Date.now();
  for (;;) {
    await round();
    const elapsed = Date.now() - start;
    if (elapsed >= MAX_MS) return;
    if (elapsed >= MIN_MS && ((await page.evaluate(`window.__stress.drawnFrames('${k}')`)) as number) >= MIN_FRAMES) return;
  }
};

/** A PNG of a tile's canvas, to prove an input moved the view (before and after differ). */
const shot = (page: Page, b: Box) => page.screenshot({ clip: { x: b.x, y: b.y, width: b.w, height: b.h } });

/**
 * Runs one frame-time phase on tile `box` for canvas kind `k`: samples frames while `round`
 * repeats (see untilEnough), and proves the input moved the view by comparing a screenshot taken
 * before with one taken halfway through the first drag (sampling paused around it).
 */
const framePhase = async (page: Page, k: string, box: Box, round: (mid?: () => Promise<void>) => Promise<void>, after?: () => Promise<void>) => {
  const before = await shot(page, box);
  let moved: boolean | undefined;
  await page.evaluate('window.__stress.startFrames()');
  let first = true;
  await untilEnough(page, k, () => {
    const mid = first
      ? async () => {
          await page.evaluate('window.__stress.pauseFrames()');
          moved = !before.equals(await shot(page, box));
          await page.evaluate('window.__stress.resumeFrames()');
        }
      : undefined;
    first = false;
    return round(mid);
  });
  if (after) await after();
  const f = (await page.evaluate('window.__stress.stopFrames()')) as { ticks: Tick[]; draws: Record<string, number> };
  await page.evaluate('window.__stress.waitQuiet(60000)');
  return { ...frameStats(f.ticks, k), draws: f.draws, moved };
};

/**
 * Stage 17: a save past this size is served by a small local HTTP server instead of a Playwright
 * route (a route's body crosses the browser pipe as one message, and a 10x save closed the page).
 */
const ROUTE_LIMIT = 64 * 1024 * 1024;
let saveServer: string | null = null;
const serveSave = (body: Buffer, port: number): Promise<http.Server> =>
  new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Content-Length': body.length });
      res.end(body);
    });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });

const measureRun = async (browser: Browser, url: string, saveBody: Buffer, run: number) => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const errors: string[] = [];
  try {
    await ctx.addInitScript({
      content:
        INIT_SCRIPT +
        '\ntry { localStorage.setItem("cadd.whatsnew.lastSeen", "9999-12-31"); } catch (e) {}' +
        (saveServer ? `\nwindow.__stressSaveUrl = ${JSON.stringify(saveServer)};` : ''),
    });
    // No saved project and no demo: the app starts empty, then the stress save comes in through the store.
    await ctx.route('**/api/load-latest*', (r) => r.fulfill({ status: 204, body: '' }));
    // Served from memory (read once): fetchMs is the driver's route, not app time, and is left out of the table.
    await ctx.route('**/__stress/save.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: saveBody }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 300));
      else if (m.text().startsWith('[retention]')) say(m.text());
    });
    const pageStep = <T,>(js: string, label: string) => withTimeout(page.evaluate(js) as Promise<T>, STEP_TIMEOUT_MS, `run ${run} ${label}`);
    await page.goto(url, { waitUntil: 'load', timeout: 180_000 });
    await page.waitForFunction('!!window.__caddStore && !!window.__stress && document.querySelectorAll("[data-tile] canvas").length > 0', null, { timeout: 120_000 });
    await page.waitForTimeout(1500); // let the startup effects (auth probe, empty start) finish
    await page.keyboard.press('Escape'); // closes the welcome popup if it opened anyway
    const heapStart = (await page.evaluate('window.__stress.heap()')) as number | null;

    const load = await pageStep<Record<string, unknown> & { tiles: (Box & { kind: string; canvas: boolean })[] }>(LOAD_JS, 'load');
    const heapAfterLoad = (await page.evaluate('window.__stress.heap()')) as number | null;
    // Stage 16: the same save loaded into a cold 3D view (no bodies, no element meshes).
    const coldLoad = await pageStep<Record<string, unknown>>(loadJs(true), 'cold load');
    progress(`run ${run}: cold load, 3D solids drawn ${fmt(coldLoad.solidsMs as number)} ms, long tasks ${fmt(coldLoad.longTaskMs as number)} ms`);
    progress(`run ${run}: load ${(load.loadJsonMs as number).toFixed(0)} ms, plan drawn ${fmt(load.planFirstDrawMs as number)} ms, 3D drawn ${fmt(load.view3dFirstDrawMs as number)} ms`);

    // Orbit in the split layout: 3D frame stats over the frames the 3D view drew; the plan's draws are reported beside them.
    type Phase = ReturnType<typeof frameStats> & { draws?: Record<string, number>; moved?: boolean; skipped?: string; renderCpuMsPerFrame?: number | null; shadowDrawsPerFrame?: number; colourDrawsPerFrame?: number };
    let census: Record<string, unknown> | null = null;
    let orbitShadows: Phase = { ...frameStats([], '3d'), skipped: 'no 3D canvas in the layout' };
    const t3d = load.tiles.find((t) => t.kind === '3d' && t.canvas);
    let orbit: Phase = { ...frameStats([], '3d'), skipped: 'no 3D canvas in the layout' };
    if (t3d) {
      const r0 = (await page.evaluate('window.__stress.render3dMs()')) as number | null;
      const c0 = (await page.evaluate('window.__stress.render3dCalls()')) as { all: number; shadow: number } | null;
      orbit = await framePhase(page, '3d', t3d, (mid) => dragCircle(page, t3d, true, mid));
      const r1 = (await page.evaluate('window.__stress.render3dMs()')) as number | null;
      const c1 = (await page.evaluate('window.__stress.render3dCalls()')) as { all: number; shadow: number } | null;
      // CPU time in the 3D renderer's render() per frame it drew (draw submission incl. the shadow pass).
      orbit.renderCpuMsPerFrame = r0 !== null && r1 !== null && orbit.frames ? (r1 - r0) / orbit.frames : null;
      // Stage 9: three's draw calls per frame, split into the shadow pass and the rest (colour, gizmo).
      if (c0 && c1 && orbit.frames) {
        orbit.shadowDrawsPerFrame = (c1.shadow - c0.shadow) / orbit.frames;
        orbit.colourDrawsPerFrame = (c1.all - c0.all - (c1.shadow - c0.shadow)) / orbit.frames;
      }
      census = await pageStep<Record<string, unknown>>(CENSUS_JS, 'census');
      progress(`run ${run}: census ${JSON.stringify(census)}`);
      // Stage 9: the same orbit with shadows on, so the shadow pass's draws count.
      await pageStep(shadowsJs(true), 'shadows on');
      const sr0 = (await page.evaluate('window.__stress.render3dMs()')) as number | null;
      const sc0 = (await page.evaluate('window.__stress.render3dCalls()')) as { all: number; shadow: number } | null;
      orbitShadows = await framePhase(page, '3d', t3d, (mid) => dragCircle(page, t3d, true, mid));
      const sr1 = (await page.evaluate('window.__stress.render3dMs()')) as number | null;
      const sc1 = (await page.evaluate('window.__stress.render3dCalls()')) as { all: number; shadow: number } | null;
      orbitShadows.renderCpuMsPerFrame = sr0 !== null && sr1 !== null && orbitShadows.frames ? (sr1 - sr0) / orbitShadows.frames : null;
      if (sc0 && sc1 && orbitShadows.frames) {
        orbitShadows.shadowDrawsPerFrame = (sc1.shadow - sc0.shadow) / orbitShadows.frames;
        orbitShadows.colourDrawsPerFrame = (sc1.all - sc0.all - (sc1.shadow - sc0.shadow)) / orbitShadows.frames;
      }
      // Stage 17: whether the shadow budget switched shadows off during that orbit, and what it measured.
      (orbitShadows as Phase & { shadowBudget?: unknown }).shadowBudget = await page.evaluate('window.__caddShadowBudget ? { suspended: window.__caddShadowBudget.suspended, last: window.__caddShadowBudget.last } : null');
      await pageStep(shadowsJs(false), 'shadows off');
      progress(`run ${run}: orbit with shadows ${fmt(orbitShadows.drawsPerFrame)} draws per frame (${fmt(orbitShadows.shadowDrawsPerFrame)} shadow), render CPU ${fmt(orbitShadows.renderCpuMsPerFrame ?? null, 1)} ms`);
    }
    const heapAfterOrbit = (await page.evaluate('window.__stress.heap()')) as number | null;
    progress(`run ${run}: orbit ${orbit.frames} frames, median ${fmt(orbit.medianMs)} ms, ${fmt(orbit.drawsPerFrame)} draws per frame, view moved ${orbit.moved ?? '-'}`);

    const pick = await pageStep<Record<string, unknown>>(PICK_JS, 'pick');
    progress(`run ${run}: pick ${pick.skipped ? `skipped (${pick.reason})` : `occlusion test ${fmt(pick.frontHitMs as number, 1)} ms over ${pick.faceMeshes} meshes, event path ${fmt(pick.eventMs as number, 1)} ms`}`);

    // 3D click pick (stage 1): front-face rays through the bucket trees and linearly, then real clicks.
    type PickOut = Record<string, unknown> & { points?: { x: number; y: number }[]; skipped?: boolean; reason?: string };
    let click3d: PickOut = { skipped: true, reason: 'no 3D canvas in the layout' };
    if (t3d) {
      await page.evaluate('window.__stress.waitQuiet(60000)');
      click3d = await pageStep<PickOut>(pickRaysJs(t3d), 'pick rays');
      if (!click3d.skipped && click3d.points) {
        for (const p of click3d.points) {
          await page.mouse.click(p.x, p.y);
          await page.evaluate(`(async () => {
            const S = window.__stress; const st = window.__caddStore.getState();
            const t = st.palette && st.palette.target;
            const k = t ? t.kind : 'none';
            S.picked = S.picked || {}; S.picked[k] = (S.picked[k] || 0) + 1;
            // This click's handling time, split by whether it selected something.
            const last = S.pick.click[S.pick.click.length - 1];
            S.pickMs = S.pickMs || { selected: [], nothing: [] };
            if (last !== undefined) S.pickMs[k === 'none' ? 'nothing' : 'selected'].push(last);
            st.closePalette(); st.clearSelection();
            await S.raf2();
          })()`);
        }
        const clicks = await pageStep<Record<string, unknown>>(PICK_CLICKS_JS, 'pick clicks');
        delete click3d.points;
        click3d = { ...click3d, ...clicks };
      }
    }
    progress(`run ${run}: pick rays ${click3d.skipped ? `skipped (${click3d.reason})` : `tree ${fmt(click3d.treeMedianMs as number, 2)} ms vs linear ${fmt(click3d.linearMedianMs as number, 2)} ms, click ${fmt(click3d.clickMedianMs as number, 1)} ms, picked ${JSON.stringify(click3d.picked)}`}`);

    // Pan, then zoom, in a plan-only layout, so the frames are the plan's own (in the split, every
    // plan hover is a store change that redraws the 3D view too).
    const planTiles = (await pageStep<(Box & { kind: string; canvas: boolean })[]>(layoutJs('2d'), 'plan-only layout')).filter((t) => t.kind !== '3d' && t.canvas);
    const tPlan = planTiles[0];
    let plan: Phase = { ...frameStats([], 'plan'), skipped: 'no plan canvas in the layout' };
    if (tPlan)
      plan = await framePhase(
        page,
        'plan',
        tPlan,
        (mid) => dragCircle(page, tPlan, false, mid),
        () => untilEnough(page, 'plan', () => wheelRound(page, tPlan)),
      );
    await pageStep(layoutJs('split-h'), 'split layout');
    progress(`run ${run}: plan pan+zoom ${plan.frames} frames, median ${fmt(plan.medianMs)} ms, view moved ${plan.moved ?? '-'}`);

    // Stage 15 (--profile-edits): a CPU profile of the split-layout edits, to place a long frame.
    const cdp = PROFILE_EDITS ? await page.context().newCDPSession(page) : null;
    if (cdp) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
    }
    // Stage 15 (--trace-edits): a Chrome trace of the split-layout edits (main thread, GPU, V8, layout).
    const traceFile = TRACE_EDITS ? path.join(ROOT, 'stress', 'results', `${SIZE}-edits-run${run}-${new Date().toISOString().replace(/[:.]/g, '-')}.trace.json`) : null;
    if (traceFile) await browser.startTracing(page, { path: traceFile, categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'gpu', 'blink', 'cc', 'toplevel', 'disabled-by-default-v8.gc', 'disabled-by-default-v8.cpu_profiler'] });
    const edit = await pageStep<Record<string, { callMs?: number; paintedMs?: number; timedOut?: boolean; skipped?: boolean; reason?: string; longestFrameMs?: number; ticks?: unknown[] }>>(EDIT_JS, 'edits');
    if (traceFile) {
      await browser.stopTracing();
      say(`run ${run}: edits trace ${path.relative(ROOT, traceFile)}`);
    }
    if (cdp) {
      const { profile } = (await cdp.send('Profiler.stop')) as { profile: CpuProfile };
      const file = path.join(ROOT, 'stress', 'results', `${SIZE}-edits-run${run}-${new Date().toISOString().replace(/[:.]/g, '-')}.cpuprofile`);
      fs.writeFileSync(file, JSON.stringify(profile));
      say(`run ${run}: edits CPU profile ${path.relative(ROOT, file)}; top self time ${topSelf(profile, 12)}`);
      await cdp.detach();
    }
    progress(`run ${run}: edits ${Object.entries(edit).map(([k, v]) => `${k} ${v.skipped ? 'skipped' : fmt(v.paintedMs) + ' ms' + (v.timedOut ? ' (timed out)' : '')}`).join(', ')}`);
    // A long frame in an edit: where it fell (tick start from the store call, gap, views that drew).
    for (const [k, v] of Object.entries(edit))
      if ((v.longestFrameMs ?? 0) > 400 && v.ticks) say(`run ${run}: ${k} longest frame ${fmt(v.longestFrameMs ?? null)} ms; ticks ${JSON.stringify(v.ticks)}`);

    // Stage 7: the same edits with the 3D view alone (no plan redraw), so the 3D path's own latency shows.
    await pageStep(layoutJs('3d'), '3D-only layout');
    // Stage 17 (--profile-edits3d): a CPU profile of the 3D-only edits, with the garbage collector's share.
    const cdp3 = PROFILE_EDITS3D ? await page.context().newCDPSession(page) : null;
    if (cdp3) {
      await cdp3.send('Profiler.enable');
      await cdp3.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp3.send('Profiler.start');
    }
    const edit3d = await pageStep<Record<string, { callMs?: number; paintedMs?: number; timedOut?: boolean; skipped?: boolean; reason?: string }>>(EDIT_JS, 'edits, 3D only');
    if (cdp3) {
      const { profile } = (await cdp3.send('Profiler.stop')) as { profile: CpuProfile };
      const file = path.join(ROOT, 'stress', 'results', `${SIZE}-edits3d-run${run}-${new Date().toISOString().replace(/[:.]/g, '-')}.cpuprofile`);
      fs.writeFileSync(file, JSON.stringify(profile));
      say(`run ${run}: 3D-only edits CPU profile ${path.relative(ROOT, file)}; top self time ${topSelf(profile, 8)}`);
      await cdp3.detach();
    }
    progress(`run ${run}: 3D-only edits ${Object.entries(edit3d).map(([k, v]) => `${k} ${v.skipped ? 'skipped' : fmt(v.paintedMs) + ' ms'}`).join(', ')}`);
    // Stage 9: selection and hides as palette writes, 3D view alone.
    const paint3d = await pageStep<Record<string, unknown>>(PAINT_JS, 'paint edits, 3D only');
    progress(`run ${run}: 3D-only paint edits ${JSON.stringify(paint3d)}`);
    await pageStep(layoutJs('split-h'), 'split layout');

    // Stage 11: 60-tick slider drags, per-tick commits against a gesture (split layout).
    const scrub = await pageStep<Record<string, Record<string, unknown>>>(SCRUB_JS, 'slider drags');
    progress(`run ${run}: slider drags ${Object.entries(scrub).map(([k, v]) => `${k} ${v.skipped ? 'skipped' : `${v.steps} steps, ${v.pipelines} pipelines, max ${v.maxPipelinesPerFrame}/frame, idle ${fmt(v.idleAfterMs as number)} ms`}`).join('; ')}`);

    let scrubUi: Record<string, unknown>;
    try {
      scrubUi = await withTimeout(uiScrub(page), STEP_TIMEOUT_MS, `run ${run} slider mouse drag`);
    } catch (err) {
      scrubUi = { skipped: true, reason: `failed: ${String(err).slice(0, 200)}` };
    }
    progress(`run ${run}: Fills slider mouse drag ${JSON.stringify(scrubUi)}`);

    const history = await pageStep<Record<string, unknown>>(HISTORY_JS, 'history');
    progress(`run ${run}: history ${history.skipped ? `skipped (${history.reason})` : `${fmt((history.bytesPerStep as number) / 1024)} KB per step over ${history.steps} wall moves`}`);

    const save = await pageStep<{ exportMs: number; bytes: number; partsSplitMs: number; partsFrameMs: number; partsBytes: number; partsDeltaBytes: number | null; partsSame: boolean }>(SAVE_JS, 'save');
    progress(
      `run ${run}: save ${save.exportMs.toFixed(0)} ms, ${(save.bytes / 1024).toFixed(0)} KB; parts ${(save.partsSplitMs + save.partsFrameMs).toFixed(0)} ms, ${(save.partsBytes / 1024).toFixed(0)} KB, delta ${save.partsDeltaBytes === null ? '-' : (save.partsDeltaBytes / 1024).toFixed(1) + ' KB'}, round trip ${save.partsSame ? 'same' : 'DIFFERENT'}`,
    );

    let print: Record<string, unknown>;
    try {
      print = await pageStep<Record<string, unknown>>(PRINT_JS, 'print');
    } catch (err) {
      print = { skipped: true, reason: `failed: ${String(err).slice(0, 200)}` };
    }
    progress(`run ${run}: print ${print.skipped ? `skipped (${print.reason})` : `${(print.totalMs as number).toFixed(0)} ms`}`);

    // Opt-in, last run only: live WebGL buffers over RETENTION wall moves, then with the history emptied.
    const retention = RETENTION && run === RUNS ? await pageStep<Record<string, unknown>>(retentionJs(RETENTION), 'retention') : null;
    if (retention) say(`run ${run}: retention after ${RETENTION} moves ${JSON.stringify(retention.afterEdits)}, history emptied ${JSON.stringify(retention.afterClear)}`);

    return {
      load,
      coldLoad,
      orbit,
      orbitShadows,
      census,
      paint3d,
      click3d,
      plan,
      edit,
      edit3d,
      pick,
      history,
      scrub,
      scrubUi,
      save: { ...save, overOnlineLimit: overOnlineLimit(save.chars) },
      print,
      retention,
      memory: { heapStart, heapAfterLoad, heapAfterOrbit },
      consoleErrors: errors.slice(0, 20),
    };
  } finally {
    await withTimeout(ctx.close(), 30_000, 'close context').catch(() => undefined);
  }
};

const fmt = (n: number | null | undefined, d = 0) => (n === null || n === undefined || !Number.isFinite(n) ? '-' : n.toFixed(d));

/** Stops the server and the browser when the process is interrupted (the `finally` below never runs then). */
let cleanupOnSignal: (() => void) | null = null;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
  try {
    process.on(sig, () => {
      say(`${sig}: stopping the server tree`);
      cleanupOnSignal?.();
      process.exit(130);
    });
  } catch {
    /* signal not supported on this platform */
  }
}

const main = async (): Promise<number> => {
  const savePath = path.join(ROOT, 'stress', 'out', `${SIZE}.json`);
  if (!fs.existsSync(savePath)) {
    say(`no ${path.relative(ROOT, savePath)}: run npm run stress:generate -- --size ${SIZE} first`);
    return 3;
  }
  const pwPkg = path.join(LAB, 'node_modules', 'playwright-core', 'package.json');
  if (!fs.existsSync(pwPkg)) {
    say('playwright-core is missing from lab/node_modules: run npm run lab:install first');
    return 3;
  }
  fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
  if (!(await freeStalePort())) {
    say(`port ${PORT} is in use; stop whatever listens there or pass --port`);
    return 2;
  }
  const saveBody = fs.readFileSync(savePath);
  let saveSrv: http.Server | null = null;
  if (saveBody.length > ROUTE_LIMIT) {
    saveSrv = await serveSave(saveBody, PORT + 1000);
    saveServer = `http://127.0.0.1:${PORT + 1000}/save.json`;
    say(`save of ${(saveBody.length / 1048576).toFixed(0)} MB served from ${saveServer}`);
  }
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
  const logFile = path.join(ROOT, 'stress', 'results', `.server-${PORT}.log`);
  const log = fs.openSync(logFile, 'w');
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const server = spawn(process.execPath, [vite, '--mode', 'stable', '--port', String(PORT), '--strictPort'], { cwd: ROOT, env: process.env, stdio: ['ignore', log, log], windowsHide: true });
  if (server.pid) fs.writeFileSync(PID_FILE, String(server.pid));
  let browser: Browser | null = null;
  // Chromium runs over a pipe to this process and exits when the pipe closes, so killing the server is enough here.
  cleanupOnSignal = () => {
    killTree(server);
    fs.rmSync(PID_FILE, { force: true });
  };
  try {
    // Stage 4: dev builds freeze committed models; production does not, so pages open with
    // ?freezeModels=0 unless --freeze (the server probe below still waits on the bare origin).
    const origin = `http://localhost:${PORT}/`;
    // --query a=b&c=d adds page switches (stage 15: textBatch=0 turns the batched annotation text off, planBatch=0 the plan chunks).
    const extra = flag('query', '');
    const url = (FREEZE ? origin : `${origin}?freezeModels=0`) + (extra ? (FREEZE ? '?' : '&') + extra : '');
    if (!(await waitFor(origin, 120_000))) throw new Error(`dev server did not answer on ${PORT} (log ${logFile})`);
    progress(`dev server up on ${PORT} (pid ${server.pid})`);

    const { chromium } = createRequire(path.join(LAB, 'package.json'))('playwright-core') as typeof import('../../lab/node_modules/playwright-core');
    browser = await chromium.launch({ headless: !HEADED, args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
    const b = browser;

    // Warm-up: Vite transforms every module on its first request; that must not count in run 1.
    {
      const ctx = await b.newContext({ viewport: { width: 1600, height: 900 } });
      await ctx.addInitScript({ content: INIT_SCRIPT });
      await ctx.route('**/api/load-latest*', (r) => r.fulfill({ status: 204, body: '' }));
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: 'load', timeout: 300_000 });
      await page.waitForFunction('!!window.__caddStore && document.querySelectorAll("[data-tile] canvas").length > 0', null, { timeout: 300_000 });
      // Pull the modules the print step imports, so their first transform is not timed either.
      await page.evaluate(`Promise.all(['/src/render/projection/sectionExport.ts','/src/render/projection/planExport.ts','/src/state/itemDrawings.ts'].map((u) => import(u)))`);
      const gpu = (await page.evaluate('window.__stress.gpu()')) as { vendor: string | null; renderer: string | null };
      (globalThis as { __gpu?: typeof gpu }).__gpu = gpu;
      await ctx.close();
    }
    const gpu = (globalThis as { __gpu?: { vendor: string | null; renderer: string | null } }).__gpu ?? { vendor: null, renderer: null };
    const softwareGL = /swiftshader|llvmpipe|software/i.test(gpu.renderer ?? '');
    progress(`browser warm (chromium ${b.version()}, ${HEADED ? 'headed' : 'headless'}, ${gpu.renderer ?? 'no GPU string'})`);

    const runs = [];
    for (let i = 1; i <= RUNS; i++) runs.push(await measureRun(b, url, saveBody, i));

    // Summary: median, min and max of every numeric field across the runs.
    const flat = runs.map((r) => flatten({ load: r.load, coldLoad: r.coldLoad, orbit: r.orbit, orbitShadows: r.orbitShadows, census: r.census, paint3d: r.paint3d, plan: r.plan, edit: r.edit, edit3d: r.edit3d, pick: r.pick, click3d: r.click3d, history: r.history, scrub: r.scrub, scrubUi: r.scrubUi, save: r.save, print: r.print, memory: r.memory }));
    const keys = [...new Set(flat.flatMap((f) => Object.keys(f)))].filter((k) => !k.startsWith('load.tiles') && !k.startsWith('load.counts'));
    const summary: Record<string, { median: number | null; min: number; max: number; n: number }> = {};
    for (const k of keys) {
      const xs = flat.map((f) => f[k]).filter((x): x is number => typeof x === 'number');
      if (xs.length) summary[k] = { median: median(xs), min: Math.min(...xs), max: Math.max(...xs), n: xs.length };
    }
    // Anything that did not measure what its label says, so a reader of the table sees it.
    const warnings: string[] = [];
    for (const [i, r] of runs.entries()) {
      if (r.orbit.moved === false) warnings.push(`run ${i + 1}: the orbit did not change the 3D view`);
      if (r.plan.moved === false) warnings.push(`run ${i + 1}: the pan did not change the plan view`);
      for (const [k, v] of Object.entries(r.edit)) if (v.timedOut) warnings.push(`run ${i + 1}: edit ${k} did not settle within 120 s`);
    }
    const result = {
      schema: 'cadd-stress-measure/2',
      size: SIZE,
      save: path.relative(ROOT, savePath).replace(/\\/g, '/'),
      startedAt: startedAt.toISOString(),
      runs: RUNS,
      machine: {
        os: `${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? null,
        totalMemGB: Math.round(os.totalmem() / 1024 ** 3),
        headed: HEADED,
        chromium: b.version(),
        gpuVendor: gpu.vendor,
        gpuRenderer: gpu.renderer,
        frameLabel: softwareGL ? 'software GL' : 'GPU',
      },
      model: runs[0]?.load.counts ?? null,
      summary,
      skipped: {
        ...Object.fromEntries(Object.entries(runs[0]?.edit ?? {}).filter(([, v]) => v.skipped).map(([k, v]) => [`edit.${k}`, v.reason ?? 'skipped'])),
        ...(runs[0]?.print.skipped ? { print: String(runs[0].print.reason) } : {}),
        ...(runs[0]?.orbit.skipped ? { orbit: runs[0].orbit.skipped } : {}),
        ...(runs[0]?.plan.skipped ? { plan: runs[0].plan.skipped } : {}),
      },
      warnings,
      retention: runs[runs.length - 1]?.retention ?? null,
      raw: runs,
    };
    const outFile = path.join(ROOT, 'stress', 'results', `${SIZE}-${stamp}.json`);
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n');
    progress(`wrote ${path.relative(ROOT, outFile)}`);
    printTable(result.summary, result.machine.frameLabel, result.machine, SIZE);
    for (const [k, v] of Object.entries(result.skipped)) say(`SKIPPED ${k}: ${v}`);
    for (const w of warnings) say(`WARNING ${w}`);
    return 0;
  } finally {
    await browser?.close().catch(() => undefined);
    killTree(server);
    saveSrv?.close();
    fs.closeSync(log);
    for (let i = 0; i < 20 && !(await portFree(PORT)); i++) await new Promise((r) => setTimeout(r, 500));
    const free = await portFree(PORT);
    if (free) fs.rmSync(PID_FILE, { force: true });
    cleanupOnSignal = null;
    say(`server tree stopped; port ${PORT} ${free ? 'free' : 'STILL IN USE'} (${secs()})`);
  }
};

const printTable = (
  s: Record<string, { median: number | null; min: number; max: number; n: number }>,
  frameLabel: string,
  machine: { chromium: string; headed: boolean; gpuRenderer: string | null; cpus: number },
  size: string,
) => {
  const rows: [string, string, number][] = [
    // [label, summary key, divisor]
    ['load: loadJson (ms)', 'load.loadJsonMs', 1],
    ['load: 2 rAF after load (ms)', 'load.twoRafMs', 1],
    ['load: plan first draw (ms)', 'load.planFirstDrawMs', 1],
    ['load: 3D first draw (ms)', 'load.view3dFirstDrawMs', 1],
    ['load: views idle after load (ms)', 'load.idleMs', 1],
    ['load: 3D solids first drawn (ms)', 'load.solidsMs', 1],
    ['load: 3D fill done (ms)', 'load.fillMs', 1],
    ['load: main-thread long tasks, total (ms)', 'load.longTaskMs', 1],
    ['load: main-thread longest task (ms)', 'load.longestTaskMs', 1],
    ['cold load (3D view emptied first): 3D first draw (ms)', 'coldLoad.view3dFirstDrawMs', 1],
    ['cold load: 3D solids first drawn (ms)', 'coldLoad.solidsMs', 1],
    ['cold load: views idle (ms)', 'coldLoad.idleMs', 1],
    ['cold load: main-thread long tasks, total (ms)', 'coldLoad.longTaskMs', 1],
    ['cold load: main-thread longest task (ms)', 'coldLoad.longestTaskMs', 1],
    ['cold load: worker creasing, gate held (ms)', 'coldLoad.warmup.ms', 1],
    ['cold load: bodies from worker arrays', 'coldLoad.crease.primedUsed', 1],
    ['cold load: bodies creased on the main thread', 'coldLoad.crease.mainCreases', 1],
    [`orbit 3D frame median (ms, ${frameLabel})`, 'orbit.medianMs', 1],
    [`orbit 3D frame p95 (ms, ${frameLabel})`, 'orbit.p95Ms', 1],
    ['orbit 3D frames drawn', 'orbit.frames', 1],
    ['3D pick front ray, bucket trees (ms)', 'click3d.treeMedianMs', 1],
    ['3D pick front ray, linear buckets (ms)', 'click3d.linearMedianMs', 1],
    ['3D click handling, window capture to bubble (ms)', 'click3d.clickMedianMs', 1],
    ['3D click that selected something (ms)', 'click3d.clickSelectedMedianMs', 1],
    ['3D click that selected nothing (ms)', 'click3d.clickNothingMedianMs', 1],
    [`plan pan+zoom frame median (ms, ${frameLabel}, plan only)`, 'plan.medianMs', 1],
    [`plan pan+zoom frame p95 (ms, ${frameLabel}, plan only)`, 'plan.p95Ms', 1],
    ['plan pan+zoom frames drawn', 'plan.frames', 1],
    ['edit: move wall to views idle (ms)', 'edit.moveWall.paintedMs', 1],
    ['3D only: move wall to view idle (ms)', 'edit3d.moveWall.paintedMs', 1],
    ['3D only: change parameter to view idle (ms)', 'edit3d.changeParameter.paintedMs', 1],
    ['3D only: undo to view idle (ms)', 'edit3d.undo.paintedMs', 1],
    ['3D only: object width to view idle (ms)', 'edit3d.objectWidth.paintedMs', 1],
    ['3D only: move wall, longest frame (ms)', 'edit3d.moveWall.longestFrameMs', 1],
    ['3D only: undo, 3D buffers created', 'edit3d.undo.buffers.3d.create', 1],
    ['edit: move wall, SolidMesh renders', 'edit.moveWall.solidMeshRenders', 1],
    ['edit: move wall, batch sync (ms)', 'edit.moveWall.batchSyncMs', 1],
    ['edit: object width, batch sync (ms)', 'edit.objectWidth.batchSyncMs', 1],
    ['edit: change parameter to views idle (ms)', 'edit.changeParameter.paintedMs', 1],
    ['edit: undo to views idle (ms)', 'edit.undo.paintedMs', 1],
    ['edit: no-op commit, store call (ms)', 'edit.noop.callMs', 1],
    ['edit: object width to views idle (ms)', 'edit.objectWidth.paintedMs', 1],
    ['edit: move wall, commit only (ms)', 'edit.moveWall.commit.totalMs', 1],
    ['edit: move wall, shareUnchanged (ms)', 'edit.moveWall.commit.phases.shareUnchanged', 1],
    ['edit: change parameter, commit only (ms)', 'edit.changeParameter.commit.totalMs', 1],
    ['edit: undo, longest frame (ms)', 'edit.undo.longestFrameMs', 1],
    ['edit: change parameter, 3D buffers created', 'edit.changeParameter.buffers.3d.create', 1],
    ['edit: change parameter, 3D MB uploaded', 'edit.changeParameter.buffers.3d.dataBytes', 1024 * 1024],
    ['edit: undo, 3D buffers created', 'edit.undo.buffers.3d.create', 1],
    ['orbit 3D draw calls per frame', 'orbit.drawsPerFrame', 1],
    ['orbit 3D render() CPU per frame (ms)', 'orbit.renderCpuMsPerFrame', 1],
    ['orbit 3D colour draws per frame', 'orbit.colourDrawsPerFrame', 1],
    ['orbit, shadows on: draw calls per frame', 'orbitShadows.drawsPerFrame', 1],
    ['orbit, shadows on: shadow pass draws per frame', 'orbitShadows.shadowDrawsPerFrame', 1],
    ['orbit, shadows on: render() CPU per frame (ms)', 'orbitShadows.renderCpuMsPerFrame', 1],
    ['3D buckets: face (opaque)', 'census.batcher.faceBuckets', 1],
    ['3D buckets: glass', 'census.batcher.glassBuckets', 1],
    ['3D instanced classes (stage 16)', 'census.batcher.instBuckets', 1],
    ['3D instanced classes, mirroring', 'census.batcher.mirroredInstBuckets', 1],
    ['3D solids drawn instanced', 'census.batcher.instances', 1],
    ['3D batched entries', 'census.batcher.entries', 1],
    ['3D buckets: edge', 'census.batcher.edgeBuckets', 1],
    ['3D opaque meshes outside the buckets', 'census.meshOpaque', 1],
    ['3D only: select a solid to view idle (ms)', 'paint3d.selectSolid.paintedMs', 1],
    ['3D only: select a solid, bucket merges', 'paint3d.selectSolid.merges', 1],
    ['3D only: clear selection to view idle (ms)', 'paint3d.clearSelection.paintedMs', 1],
    ['3D only: hide a layer to view idle (ms)', 'paint3d.hideLayer.paintedMs', 1],
    ['3D only: hide a layer, bucket merges', 'paint3d.hideLayer.merges', 1],
    ['3D only: hide a layer, palette writes', 'paint3d.hideLayer.paints', 1],
    ['3D only: show the layer to view idle (ms)', 'paint3d.showLayer.paintedMs', 1],
    ['3D only: show the layer, bucket merges', 'paint3d.showLayer.merges', 1],
    ['3D only: member focus (ghosts) to view idle (ms)', 'paint3d.memberFocus.paintedMs', 1],
    ['3D only: member focus, bucket merges', 'paint3d.memberFocus.merges', 1],
    ['3D only: member focus, ghost passes drawn (scene meshes)', 'paint3d.memberFocus.ghostMeshes', 1],
    ['3D only: member focus, buckets holding ghosts (batcher)', 'paint3d.memberFocus.ghostPasses', 1],
    ['3D only: leave focus to view idle (ms)', 'paint3d.leaveFocus.paintedMs', 1],
    ['3D only: hide an element to view idle (ms)', 'paint3d.hideElement.paintedMs', 1],
    ['3D only: hide an element, bucket merges', 'paint3d.hideElement.merges', 1],
    ['edit: change parameter, plan buffers created', 'edit.changeParameter.buffers.plan.create', 1],
    ['edit: move wall, plan buffers created', 'edit.moveWall.buffers.plan.create', 1],
    ['edit: object width, plan buffers created', 'edit.objectWidth.buffers.plan.create', 1],
    ['edit: undo, plan buffers created', 'edit.undo.buffers.plan.create', 1],
    ['pick: occlusion test (ms)', 'pick.frontHitMs', 1],
    ['pick: face meshes walked', 'pick.faceMeshes', 1],
    ['pick: r3f event path (ms)', 'pick.eventMs', 1],
    ['history: heap per wall-move step (KB)', 'history.bytesPerStep', 1024],
    ['history: plan buffers left alive per wall move', 'history.livePerStep.plan', 1],
    ['history: 3D buffers left alive per wall move', 'history.livePerStep.3d', 1],
    ['edit: move wall, plan buffers left alive', 'edit.moveWall.buffers.plan.live', 1],
    ['edit: move wall, 3D buffers left alive', 'edit.moveWall.buffers.3d.live', 1],
    ['scrub parameter, per tick: undo steps', 'scrub.parameterPerTick.steps', 1],
    ['scrub parameter, per tick: pipelines', 'scrub.parameterPerTick.pipelines', 1],
    ['scrub parameter, per tick: max pipelines per frame', 'scrub.parameterPerTick.maxPipelinesPerFrame', 1],
    ['scrub parameter, per tick: frames during drag', 'scrub.parameterPerTick.frames', 1],
    ['scrub parameter, per tick: frame intervals with 2+ pipelines', 'scrub.parameterPerTick.intervalsWithTwoOrMore', 1],
    ['scrub parameter, per tick: longest frame (ms)', 'scrub.parameterPerTick.longestFrameMs', 1],
    ['scrub parameter, per tick: drag wall time (ms)', 'scrub.parameterPerTick.dragMs', 1],
    ['scrub parameter, per tick: views idle after the last tick (ms)', 'scrub.parameterPerTick.idleAfterMs', 1],
    ['scrub parameter, gesture: undo steps', 'scrub.parameterGesture.steps', 1],
    ['scrub parameter, gesture: pipelines', 'scrub.parameterGesture.pipelines', 1],
    ['scrub parameter, gesture: frames during drag', 'scrub.parameterGesture.frames', 1],
    ['scrub parameter, gesture: max pipelines per frame', 'scrub.parameterGesture.maxPipelinesPerFrame', 1],
    ['scrub parameter, gesture: frame intervals with 2+ pipelines', 'scrub.parameterGesture.intervalsWithTwoOrMore', 1],
    ['scrub parameter, gesture: end reused the last frame', 'scrub.parameterGesture.endReused', 1],
    ['scrub parameter, gesture: end ran a pipeline', 'scrub.parameterGesture.endPipelines', 1],
    ['scrub parameter, gesture: longest frame (ms)', 'scrub.parameterGesture.longestFrameMs', 1],
    ['scrub parameter, gesture: tick call (ms)', 'scrub.parameterGesture.tickCallMs', 1],
    ['scrub parameter, gesture: end call (ms)', 'scrub.parameterGesture.endCallMs', 1],
    ['scrub parameter, gesture: drag wall time (ms)', 'scrub.parameterGesture.dragMs', 1],
    ['scrub parameter, gesture: views idle after the end (ms)', 'scrub.parameterGesture.idleAfterMs', 1],
    ['scrub fill, per tick: undo steps', 'scrub.fillPerTick.steps', 1],
    ['scrub fill, per tick: max pipelines per frame', 'scrub.fillPerTick.maxPipelinesPerFrame', 1],
    ['scrub fill, per tick: drag wall time (ms)', 'scrub.fillPerTick.dragMs', 1],
    ['scrub fill, gesture: undo steps', 'scrub.fillGesture.steps', 1],
    ['scrub fill, gesture: pipelines', 'scrub.fillGesture.pipelines', 1],
    ['scrub fill, gesture: max pipelines per frame', 'scrub.fillGesture.maxPipelinesPerFrame', 1],
    ['scrub fill, gesture: drag wall time (ms)', 'scrub.fillGesture.dragMs', 1],
    ['Fills slider mouse drag, per tick: input events', 'scrubUi.perTick.inputs', 1],
    ['Fills slider mouse drag, per tick: undo steps', 'scrubUi.perTick.steps', 1],
    ['Fills slider mouse drag, per tick: pipelines', 'scrubUi.perTick.pipelines', 1],
    ['Fills slider mouse drag, per tick: max pipelines per frame', 'scrubUi.perTick.maxPipelinesPerFrame', 1],
    ['Fills slider mouse drag, per tick: drag wall time (ms)', 'scrubUi.perTick.wallMs', 1],
    ['Fills slider mouse drag, per tick: views idle after release (ms)', 'scrubUi.perTick.idleAfterReleaseMs', 1],
    ['Fills slider mouse drag, gesture: input events', 'scrubUi.gesture.inputs', 1],
    ['Fills slider mouse drag, gesture: undo steps', 'scrubUi.gesture.steps', 1],
    ['Fills slider mouse drag, gesture: pipelines', 'scrubUi.gesture.pipelines', 1],
    ['Fills slider mouse drag, gesture: max preview pipelines per frame', 'scrubUi.gesture.maxPipelinesPerFrame', 1],
    ['Fills slider mouse drag, gesture: end ran a pipeline', 'scrubUi.gesture.endPipelines', 1],
    ['Fills slider mouse drag, gesture: drag wall time (ms)', 'scrubUi.gesture.wallMs', 1],
    ['Fills slider mouse drag, gesture: views idle after release (ms)', 'scrubUi.gesture.idleAfterReleaseMs', 1],
    ['save: exportJson (ms)', 'save.exportMs', 1],
    ['save: size (KB)', 'save.bytes', 1024],
    ['save parts: split (ms)', 'save.partsSplitMs', 1],
    ['save parts: compress + frame, all parts (ms)', 'save.partsFrameMs', 1],
    ['save parts: full frame (KB)', 'save.partsBytes', 1024],
    ['save parts: longest string built (KB)', 'save.partsMaxChars', 1024],
    ['save parts: one-wall delta, split + frame (ms)', 'save.partsDeltaMs', 1],
    ['save parts: one-wall delta frame (KB)', 'save.partsDeltaBytes', 1024],
    ['load: JSON.parse of the JSON save (ms)', 'save.jsonParseMs', 1],
    ['load parts: decode + assemble the frame (ms)', 'save.partsAssembleMs', 1],
    ['print: one sheet PDF (ms)', 'print.totalMs', 1],
    ['print: PDF size (KB)', 'print.bytes', 1024],
    ['heap after load (MB)', 'memory.heapAfterLoad', 1024 * 1024],
    ['heap after orbit (MB)', 'memory.heapAfterOrbit', 1024 * 1024],
  ];
  const w = Math.max(...rows.map((r) => r[0].length));
  const out = [`${size}: chromium ${machine.chromium}, ${machine.headed ? 'headed' : 'headless'}, ${machine.cpus} CPUs, GL ${machine.gpuRenderer ?? '-'}`];
  out.push(`${'metric'.padEnd(w)}  ${'median'.padStart(9)}  ${'min'.padStart(9)}  ${'max'.padStart(9)}`);
  for (const [label, key, div] of rows) {
    const v = s[key];
    const d = div === 1 && !key.endsWith('frames') ? 1 : div === 1 ? 0 : 1;
    out.push(`${label.padEnd(w)}  ${(v ? fmt((v.median ?? NaN) / div, d) : 'skipped').padStart(9)}  ${(v ? fmt(v.min / div, d) : '').padStart(9)}  ${(v ? fmt(v.max / div, d) : '').padStart(9)}`);
  }
  process.stdout.write(out.join('\n') + '\n');
};

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
