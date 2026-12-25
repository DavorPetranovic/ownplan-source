/**
 * 3D pixel parity (incremental scale stage 9, design section 10 decision 7).
 *
 *   npx vite-node scripts/stress/parity.ts -- capture --size medium --out <dir> [--port 5184] [--headed]
 *   npx vite-node scripts/stress/parity.ts -- compare --before <dir> --after <dir> --out <dir> [--port 5184]
 *
 * capture: starts the dev server on the working tree's src, loads stress/out/<size>.json into a
 * 3D-only layout, and for every shot (a view state and a camera pose) renders the 3D scene once
 * more by hand (the renderer, scene and camera the app drew last, found through three's devtools
 * hook) and saves the canvas as <size>-<shot>.png. The view states: the default style, shadows on,
 * a selection (a solid and an opening), Navigator hides, a renovation filter, member focus (ghosts),
 * the x-ray style, the white style with edges off, and overlapping glass (two glass looks, a tinted
 * pane behind a clear one and a clear pane behind a tinted one, each pair in neighbouring 16 m glass
 * cells, seen through each other from the shot's own two poses); each from an overview and a close
 * pose. `--only glass,xray` captures a subset. Run it once on the old src and once on the new one.
 *
 * compare: in Chromium, per shot, counts the pixels whose largest channel difference exceeds 8/255
 * and the largest difference, and writes one JPEG per shot (before | after | difference x4) plus
 * parity.json with the numbers. No new dependency: decoding and drawing happen in the browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LAB = path.join(ROOT, 'lab');
const args = process.argv.slice(2);
const flag = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const MODE = args[0];
const SIZE = flag('size', 'medium');
const PORT = Number(flag('port', '5184'));
const OUT = path.resolve(flag('out', path.join(ROOT, 'stress', 'results', 'parity')));
const HEADED = args.includes('--headed');
const ONLY = args.includes('--only') ? new Set(flag('only', '').split(',')) : null;
const THRESHOLD = 8;
/** Extra page query for capture (e.g. `instancing=0`: the same src with stage 16 instancing off). */
const QUERY = flag('query', '');

const t0 = performance.now();
const say = (s: string) => process.stdout.write(`[parity] ${((performance.now() - t0) / 1000).toFixed(1)}s ${s}\n`);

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

/** Installed before the app: remembers each WebGL renderer and the scene and camera it drew last. */
const INIT = String.raw`
  window.__parity = { renderers: [] };
  const dev = new EventTarget();
  dev.addEventListener('observe', (e) => {
    const r = e.detail;
    if (!r || !r.isWebGLRenderer) return;
    window.__parity.renderers.push(r);
    const orig = r.render;
    r.__scenes = new Map();
    r.render = function (scene, camera) { r.__scenes.set(scene, camera); return orig.apply(this, arguments); };
  });
  window.__THREE_DEVTOOLS__ = dev;
  try { localStorage.setItem('cadd.whatsnew.lastSeen', '9999-12-31'); } catch (e) {}
`;

/** Page side: waits until the views are idle (the batcher has merged every slice, frames passed). */
const SETTLE = String.raw`async () => {
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  for (let i = 0; i < 4; i++) await raf();
  const until = performance.now() + 60000;
  while (window.__caddBatcher && window.__caddBatcher.deferred > 0 && performance.now() < until) await raf();
  for (let i = 0; i < 12; i++) await raf();
  await new Promise((r) => setTimeout(r, 300));
  for (let i = 0; i < 4; i++) await raf();
}`;

/** Page side: render the model scene from a pose (0 overview, 1 close) and return the canvas as a PNG data URL. */
const SHOOT = String.raw`(pose) => {
  const rs = window.__parity.renderers.filter((r) => r.domElement && r.domElement.isConnected);
  let best = null, scene = null, camera = null, n = -1;
  for (const r of rs) for (const [sc, cam] of r.__scenes) { let k = 0; sc.traverse(() => k++); if (k > n) { n = k; best = r; scene = sc; camera = cam; } }
  if (!best) throw new Error('no 3D renderer drew');
  const V3 = camera.position.constructor;
  // A shot that sets its own poses (the glass panes): eye and target per pose.
  const own = window.__parityPoses && window.__parityPoses[pose];
  if (own) {
    camera.up.set(0, 0, 1);
    camera.position.set(own.eye[0], own.eye[1], own.eye[2]);
    camera.lookAt(new V3(own.target[0], own.target[1], own.target[2]));
    camera.updateMatrixWorld(true);
    best.render(scene, camera);
    return best.domElement.toDataURL('image/png');
  }
  // The model box: every visible mesh, as the app's zoom extents reads it.
  scene.updateMatrixWorld(true);
  let min = new V3(Infinity, Infinity, Infinity), max = new V3(-Infinity, -Infinity, -Infinity);
  scene.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry) return;
    // An instanced class (stage 16) carries its world box on the object, as zoom extents reads it.
    if (!o.isInstancedMesh && !o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const bb = o.isInstancedMesh ? o.boundingBox : o.geometry.boundingBox;
    if (!bb || bb.isEmpty()) return;
    const box = bb.clone().applyMatrix4(o.matrixWorld);
    min.min(box.min); max.max(box.max);
  });
  if (!window.__parityBox) window.__parityBox = { min: min.clone(), max: max.clone() };
  min = window.__parityBox.min; max = window.__parityBox.max;
  const c = min.clone().add(max).multiplyScalar(0.5);
  const r = max.clone().sub(min).length() / 2;
  const dir = pose === 0 ? new V3(1, -1.1, 0.8) : new V3(-0.6, -1, 0.35);
  dir.normalize();
  const target = pose === 0 ? c : c.clone().add(new V3(-r * 0.15, -r * 0.1, -r * 0.1));
  const dist = pose === 0 ? r * 2.2 : r * 0.55;
  camera.up.set(0, 0, 1);
  camera.position.copy(target).add(dir.multiplyScalar(dist));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  best.render(scene, camera);
  return best.domElement.toDataURL('image/png');
}`;

interface Shot {
  name: string;
  /** Page-side function body applied before the shot (receives the store and the prefs module). */
  setup: string;
}

const SHOTS: Shot[] = [
  { name: 'default', setup: '' },
  { name: 'shadows', setup: `prefs.useDisplayPrefs.getState().setShadows3d(true);` },
  {
    name: 'selection',
    setup: `const m = st.getState().model; const ex = Object.keys(m.extrusions)[5]; const op = Object.keys(m.openings || {})[0];
      st.setState({ selectedExtrusionId: ex, selectedOpeningId: op ?? null });`,
  },
  {
    name: 'hidden',
    setup: `const m = st.getState().model; const ids = Object.keys(m.walls).slice(0, 6); const h = {}; for (const id of ids) h[id] = true; st.setState({ hiddenElementIds: h });`,
  },
  {
    name: 'ghost',
    setup: `const m = st.getState().model; const ex = Object.keys(m.extrusions)[5]; st.setState({ objectMemberFocus: { memberId: ex, kind: 'extrusion' } });`,
  },
  { name: 'xray', setup: `prefs.useDisplayPrefs.getState().setFaceStyle3d('transparent');` },
  { name: 'white-noedges', setup: `prefs.useDisplayPrefs.getState().setFaceStyle3d('white'); prefs.useDisplayPrefs.getState().setEdges3d(false);` },
  {
    // Stage 16: a mirrored opening (flipHinge xor flipSwing: its parts draw in the instanced class
    // of mirroring instances, reversed winding) and a plain opening of the same type, under the
    // sun with shadows on, each seen close from the sunny side of its wall (pose 0 the flipped one,
    // pose 1 the plain one).
    name: 'flipped',
    setup: `const m = st.getState().model;
      const hf = await import('/src/core/openingObjects/hostFrame.ts');
      const ops = Object.values(m.openings || {}).filter((o) => o.typeId && hf.openingHostFrame(m, o));
      const flipped = ops.find((o) => !!o.flipHinge !== !!o.flipSwing);
      const plain = flipped && ops.find((o) => o.typeId === flipped.typeId && !o.flipHinge && !o.flipSwing);
      prefs.useDisplayPrefs.getState().setShadows3d(true);
      const sun = [10, -8, 15];
      const pose = (o) => {
        const f = hf.openingHostFrame(m, o);
        const c = Math.cos(f.angle), s = Math.sin(f.angle);
        const half = (f.scale[0] * f.width) / 2;
        const cx = f.origin[0] + c * half, cy = f.origin[1] + s * half, cz = f.sillZ + f.height / 2;
        let nx = -s, ny = c;
        if (nx * sun[0] + ny * sun[1] < 0) { nx = -nx; ny = -ny; }
        return { eye: [cx + nx * 2600 + c * 900, cy + ny * 2600 + s * 900, cz + 700], target: [cx, cy, cz] };
      };
      window.__parityPoses = flipped && plain ? [pose(flipped), pose(plain)] : null;`,
  },
  {
    // Last: it commits. Every fourth wall and extrusion marked for demolition, then the "Demolition Plan" filter.
    name: 'renovation',
    setup: `const m = st.getState().model;
      const pick = (o, kind) => Object.keys(o || {}).filter((_, i) => i % 4 === 0).map((id) => ({ kind, id }));
      st.setState({ multiSelection: [...pick(m.walls, 'wall'), ...pick(m.extrusions, 'extrusion')] });
      st.getState().assignSelectionRenovation('demolition');
      st.setState({ multiSelection: [] });
      const f = Object.values(st.getState().model.renovationFilters || {}).find((x) => /demolition plan/i.test(x.name));
      st.setState({ activeRenovationFilterId: f ? f.id : null });`,
  },
  {
    // Last: it reloads the save with four glass panes south of the model, in two looks (tinted
    // 0.5, clear 0.25). Pair A: clear pane near, tinted pane far; pair B the other way round.
    // Near and far panes are 17 m apart (different 16 m glass cells, so different buckets), the
    // pairs 16 m apart in x. Pose 0 looks straight through both pairs, pose 1 obliquely; in both
    // each near pane covers part of its far pane.
    name: 'glass',
    setup: `const m = JSON.parse(await (await fetch('/__parity/save.json')).text());
      let minX = Infinity, maxX = -Infinity, minY = Infinity;
      for (const e of Object.values(m.edges)) for (const p of [e.start, e.end]) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); }
      const cx = Math.round((minX + maxX) / 2), yNear = Math.round(minY) - 20000, yFar = yNear - 17000;
      m.materials['mat-parity-tint'] = { id: 'mat-parity-tint', name: 'Parity tinted glass', color: '#2563eb', roughness: 0.1, metalness: 0, opacity: 0.5 };
      m.materials['mat-parity-clear'] = { id: 'mat-parity-clear', name: 'Parity clear glass', color: '#dbeafe', roughness: 0.1, metalness: 0, opacity: 0.25 };
      let n = 0;
      const pane = (x0, x1, y, height, materialId) => {
        const id = 'parity-pane-' + (++n), pid = id + '-profile';
        const pts = [[x0, y], [x1, y], [x1, y + 30], [x0, y + 30]];
        const edgeIds = pts.map((p, i) => { const eid = pid + '-e' + i; m.edges[eid] = { id: eid, start: p, end: pts[(i + 1) % 4], profileId: pid }; return eid; });
        m.profiles[pid] = { id: pid, name: id, type: 'closedProfile', edgeIds };
        m.extrusions[id] = { id, name: id, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height, levelId: 'level-0', baseOffset: 0, materialId };
      };
      pane(cx - 10500, cx - 5500, yNear, 3000, 'mat-parity-clear');
      pane(cx - 15000, cx - 1000, yFar, 8000, 'mat-parity-tint');
      pane(cx + 5500, cx + 10500, yNear, 3000, 'mat-parity-tint');
      pane(cx + 1000, cx + 15000, yFar, 8000, 'mat-parity-clear');
      st.getState().loadJson(JSON.stringify(m));
      st.getState().setViewportLayout('3d');
      window.__parityPoses = [
        { eye: [cx, yNear + 26000, 2000], target: [cx, yFar, 2000] },
        { eye: [cx - 6000, yNear + 16000, 4500], target: [cx + 2000, yFar, 1500] },
      ];`,
  },
];

const RESET = `window.__parityPoses = null; st.setState({ selectedExtrusionId: null, selectedOpeningId: null, hiddenElementIds: {}, activeRenovationFilterId: null, objectMemberFocus: null });
  const p = prefs.useDisplayPrefs.getState(); p.setShadows3d(false); p.setFaceStyle3d('by-material'); p.setEdges3d(true);`;

const chromium = () => {
  const pw = createRequire(path.join(LAB, 'package.json'))('playwright-core') as typeof import('../../lab/node_modules/playwright-core');
  return pw.chromium.launch({ headless: !HEADED, args: ['--force-device-scale-factor=1'] });
};

const capture = async (): Promise<number> => {
  const savePath = path.join(ROOT, 'stress', 'out', `${SIZE}.json`);
  if (!fs.existsSync(savePath)) throw new Error(`no ${savePath}`);
  if ((await accepts(PORT, '::1')) || (await accepts(PORT, '127.0.0.1'))) throw new Error(`port ${PORT} is in use`);
  fs.mkdirSync(OUT, { recursive: true });
  const log = fs.openSync(path.join(OUT, `.server-${PORT}.log`), 'w');
  const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--mode', 'stable', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: ['ignore', log, log], windowsHide: true });
  const browser = await chromium();
  try {
    if (!(await waitFor(`http://localhost:${PORT}/`, 120_000))) throw new Error('dev server did not answer');
    say(`dev server up on ${PORT}`);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    await ctx.addInitScript({ content: INIT });
    await ctx.route('**/api/load-latest*', (r) => r.fulfill({ status: 204, body: '' }));
    const body = fs.readFileSync(savePath);
    await ctx.route('**/__parity/save.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body }));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 300))));
    await page.goto(`http://localhost:${PORT}/?freezeModels=0${QUERY ? `&${QUERY}` : ''}`, { waitUntil: 'load', timeout: 300_000 });
    await page.waitForFunction('!!window.__caddStore && document.querySelectorAll("[data-tile] canvas").length > 0', null, { timeout: 300_000 });
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await page.evaluate(`(async () => {
      const st = window.__caddStore;
      const prefs = await import('/src/state/displayPrefs.ts');
      ${RESET}
      st.getState().setViewportLayout('3d');
      const text = await (await fetch('/__parity/save.json')).text();
      st.getState().loadJson(text);
      st.getState().setViewportLayout('3d');
    })()`);
    await page.evaluate(`(${SETTLE})()`);
    // What the batcher holds after the load (stage 16: instanced classes and their solids).
    const census = await page.evaluate('window.__caddBatcher ? window.__caddBatcher.stats() : null');
    fs.writeFileSync(path.join(OUT, `${SIZE}-batcher.json`), JSON.stringify(census, null, 2));
    say(`batcher ${JSON.stringify(census)}`);
    const shots = SHOTS.filter((s) => !ONLY || ONLY.has(s.name));
    const total = shots.length * 2;
    let done = 0;
    for (const shot of shots) {
      await page.evaluate(`(async () => { const st = window.__caddStore; const prefs = await import('/src/state/displayPrefs.ts'); ${RESET} })()`);
      await page.evaluate(`(${SETTLE})()`);
      await page.evaluate(`(async () => { const st = window.__caddStore; const prefs = await import('/src/state/displayPrefs.ts'); ${shot.setup} })()`);
      await page.evaluate(`(${SETTLE})()`);
      for (const pose of [0, 1]) {
        let url: string;
        try {
          url = (await page.evaluate(`(${SHOOT})(${pose})`)) as string;
        } catch (e) {
          // Keep what the page said before the failure.
          fs.writeFileSync(path.join(OUT, `${SIZE}-errors.json`), JSON.stringify(errors, null, 2));
          throw e;
        }
        fs.writeFileSync(path.join(OUT, `${SIZE}-${shot.name}-${pose ? 'close' : 'overview'}.png`), Buffer.from(url.split(',')[1], 'base64'));
        done++;
        say(`${done}/${total} (${Math.floor((100 * done) / total)}%) ${SIZE} ${shot.name} ${pose ? 'close' : 'overview'}`);
      }
    }
    fs.writeFileSync(path.join(OUT, `${SIZE}-errors.json`), JSON.stringify(errors, null, 2));
    if (errors.length) say(`${errors.length} console errors (see ${SIZE}-errors.json)`);
    await ctx.close();
    return 0;
  } finally {
    await browser.close().catch(() => undefined);
    if (server.pid) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
};

const COMPARE = String.raw`async ({ a, b, threshold }) => {
  const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const w = ia.width, h = ia.height;
  if (ib.width !== w || ib.height !== h) return { error: 'size ' + w + 'x' + h + ' vs ' + ib.width + 'x' + ib.height };
  const ca = document.createElement('canvas'); ca.width = w; ca.height = h;
  const xa = ca.getContext('2d'); xa.drawImage(ia, 0, 0); const da = xa.getImageData(0, 0, w, h).data;
  const cb = document.createElement('canvas'); cb.width = w; cb.height = h;
  const xb = cb.getContext('2d'); xb.drawImage(ib, 0, 0); const db = xb.getImageData(0, 0, w, h).data;
  const cd = document.createElement('canvas'); cd.width = w; cd.height = h;
  const xd = cd.getContext('2d'); const dd = xd.createImageData(w, h);
  let over = 0, maxDiff = 0, sum = 0;
  for (let i = 0; i < da.length; i += 4) {
    const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]));
    if (d > threshold) over++;
    if (d > maxDiff) maxDiff = d;
    sum += d;
    const v = Math.min(255, d * 4);
    dd.data[i] = v; dd.data[i + 1] = d > threshold ? 0 : v; dd.data[i + 2] = d > threshold ? 0 : v; dd.data[i + 3] = 255;
  }
  xd.putImageData(dd, 0, 0);
  // Contact sheet at half size: before | after | difference x4 (red above the threshold).
  const s = 0.5;
  const sheet = document.createElement('canvas'); sheet.width = Math.round(w * s) * 3; sheet.height = Math.round(h * s);
  const xs = sheet.getContext('2d');
  xs.drawImage(ca, 0, 0, w * s, h * s); xs.drawImage(cb, w * s, 0, w * s, h * s); xs.drawImage(cd, 2 * w * s, 0, w * s, h * s);
  return { pixels: w * h, over, overPct: (100 * over) / (w * h), maxDiff, meanDiff: sum / (w * h), sheet: sheet.toDataURL('image/jpeg', 0.82) };
}`;

const compare = async (): Promise<number> => {
  const before = path.resolve(flag('before', ''));
  const after = path.resolve(flag('after', ''));
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium();
  const results: Record<string, unknown> = {};
  try {
    const page = await (await browser.newContext()).newPage();
    const files = fs.readdirSync(before).filter((f) => f.endsWith('.png') && fs.existsSync(path.join(after, f)));
    let done = 0;
    for (const f of files) {
      const uri = (p: string) => `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`;
      const r = (await page.evaluate(`(${COMPARE})(${JSON.stringify({ a: uri(path.join(before, f)), b: uri(path.join(after, f)), threshold: THRESHOLD })})`)) as Record<string, unknown> & { sheet?: string };
      if (r.sheet) fs.writeFileSync(path.join(OUT, f.replace(/\.png$/, '.jpg')), Buffer.from(r.sheet.split(',')[1], 'base64'));
      delete r.sheet;
      results[f.replace(/\.png$/, '')] = r;
      done++;
      say(`${done}/${files.length} (${Math.floor((100 * done) / files.length)}%) ${f}: ${(r.overPct as number)?.toFixed(3)}% over ${THRESHOLD}/255, max ${r.maxDiff}`);
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  fs.writeFileSync(path.join(OUT, 'parity.json'), JSON.stringify({ threshold: THRESHOLD, results }, null, 2));
  return 0;
};

const main = async () => {
  if (MODE === 'capture') return capture();
  if (MODE === 'compare') return compare();
  say('usage: parity.ts capture|compare ...');
  return 2;
};

main().then(
  (code) => process.exit(code),
  (err) => {
    say(String(err && (err as Error).stack ? (err as Error).stack : err));
    process.exit(1);
  },
);
