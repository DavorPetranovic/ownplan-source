/**
 * Plan chunk oracle (incremental scale stage 15, 2D chunks): in the running
 * app, the plan's line and fill chunks after edits equal the chunks a fresh
 * mount of the same plan builds (scoped == full).
 *
 *   npx vite-node scripts/stress/planBatchOracle.ts -- --size medium [--port 5187] [--headed]
 *
 * Loads stress/out/<size>.json into a plan-only layout. Per case it applies
 * one or more edits (wall move, a link-driving parameter, undo, redo, object
 * width, moving and rotating a placed object, moving the wall an object hangs
 * on, an object's renovation status, wall, dimension and tag selection,
 * clearing it, opening and closing a group), waits for the plan to settle and
 * reads every chunk the plan batches hold (window.__caddPlanBatches, dev
 * builds) as a multiset of segments (with their dash distances) and fill
 * triangles per layer and look, plus the draw order of the looks as three's
 * render list sorts them. Then it remounts the plan canvas (a 3D-only layout
 * and back) and reads them again. Any difference fails the run, and so does a
 * case whose edits changed nothing it was meant to change. The camera does not survive the remount, so the
 * cases leave the zoom alone.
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
const PORT = Number(flag('port', '5187'));
const HEADED = args.includes('--headed');

const t0 = performance.now();
const say = (s: string) => process.stdout.write(`[plan-oracle] ${((performance.now() - t0) / 1000).toFixed(1)}s ${s}\n`);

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

const SETTLE = String.raw`(async () => {
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  for (let i = 0; i < 6; i++) await raf();
  await new Promise((r) => setTimeout(r, 800));
  for (let i = 0; i < 4; i++) await raf();
})()`;

/** Page side: every chunk's GPU data as sorted strings per layer and look. */
const SNAP = String.raw`(() => {
  const R = window.__caddPlanBatches;
  if (!R) return null;
  const f = (v) => (Math.round(v * 1000) / 1000).toString();
  const out = {};
  let dirty = 0;
  for (const [name, set] of R) {
    const looks = (out[name] = out[name] || {});
    for (const b of set) {
      for (const c of b.lines.chunksOf()) {
        const list = (looks['line ' + c.key] = looks['line ' + c.key] || []);
        if (!c.obj) { if (c.members.some((m) => m.seg && m.seg.length)) dirty++; continue; }
        const g = c.obj.geometry;
        const a = g.getAttribute('instanceStart').data.array;
        const d = g.getAttribute('instanceDistanceStart');
        const da = d ? d.data.array : null;
        for (let i = 0; i < a.length; i += 6) list.push([a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4], a[i + 5]].map(f).join(',') + (da ? ' d' + f(da[i / 3]) + ',' + f(da[i / 3 + 1]) : ''));
        // The chunk drew what its members hold (no change left unflushed).
        let n = 0; for (const m of c.members) n += m.seg ? m.seg.length : 0;
        if (n !== a.length) dirty++;
      }
      for (const c of b.fills.chunksOf()) {
        const list = (looks['fill ' + c.key] = looks['fill ' + c.key] || []);
        if (!c.obj) continue;
        const pos = c.obj.geometry.getAttribute('position').array;
        const idx = c.obj.geometry.getIndex().array;
        for (let i = 0; i < idx.length; i += 3) list.push([idx[i], idx[i + 1], idx[i + 2]].map((k) => f(pos[k * 3]) + ',' + f(pos[k * 3 + 1]) + ',' + f(pos[k * 3 + 2])).join(' '));
      }
    }
    for (const k of Object.keys(looks)) { looks[k].sort(); if (!looks[k].length) delete looks[k]; }
  }
  // Draw order: per batch (one layer of one tile), the looks in the order three's render list
  // sorts the chunk objects (WebGLRenderLists painterSortStable for opaque, reversePainterSortStable
  // for transparent; depth from the object's z under a top-down camera), consecutive chunks of one
  // look merged. Two different looks at the same renderOrder fall through to material and object
  // ids, which depend on history: counted as ties.
  const order = {};
  let ties = 0;
  const painter = (a, b) => a.ro - b.ro || a.mid - b.mid || a.z - b.z || a.id - b.id;
  const reverse = (a, b) => a.ro - b.ro || b.z - a.z || a.id - b.id;
  for (const [name, set] of R) {
    const seqs = (order[name] = order[name] || []);
    for (const b of set) {
      const items = [];
      for (const [kind, batch] of [['fill', b.fills], ['line', b.lines]])
        for (const c of batch.chunksOf())
          if (c.obj) items.push({ key: kind + ' ' + c.key, t: !!c.obj.material.transparent, ro: c.obj.renderOrder, mid: c.obj.material.id, z: -c.obj.position.z, id: c.obj.id });
      const names = (list) => list.map((i) => i.key).filter((k, i, a) => i === 0 || a[i - 1] !== k);
      const op = items.filter((i) => !i.t).sort(painter);
      const tr = items.filter((i) => i.t).sort(reverse);
      for (const list of [op, tr]) {
        const byRo = new Map();
        for (const i of list) { const s = byRo.get(i.ro) || new Set(); s.add(i.key); byRo.set(i.ro, s); }
        for (const s of byRo.values()) if (s.size > 1) ties += s.size - 1;
      }
      seqs.push('opaque: ' + names(op).join(' > ') + ' || transparent: ' + names(tr).join(' > '));
    }
    seqs.sort();
  }
  return { out, dirty, order, ties };
})()`;

type Snap = { out: Record<string, Record<string, string[]>>; dirty: number; order: Record<string, string[]>; ties: number };

interface Case {
  name: string;
  /** Run before the base snapshot (state the case needs, not part of what it checks). */
  setup?: string[];
  edits: string[];
  /**
   * What the edits must change in the batched pieces: 'some' (the default; a case that changes
   * nothing fails, so it cannot pass vacuously), 'none' (an edit that must leave the plan's
   * batched pieces alone), or 'any' (a round trip, which may come back to where it started).
   */
  expect?: 'some' | 'none' | 'any';
}

const REFS = (k: 'wallIds' | 'groupIds', id: string) =>
  `{ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ${k}: [${id}] }`;
const MOVE_WALL = (dx: number) =>
  `const w = Object.keys(st.getState().model.walls)[0]; st.getState().startSelectionMove(${REFS('wallIds', 'w')}); st.getState().setMoveBase([0, 0]); st.getState().setMoveDelta('x', ${dx}); st.getState().commitMove();`;
// A plain parameter that a link's distance reads: it moves the link's dependent edge and its plan markers.
const PARAM = `const m = st.getState().model; const pid = Object.values(m.links).map((l) => l.distanceParameterId).find((id) => id && m.parameters[id] && !m.parameters[id].expr); if (!pid) throw new Error('no link-driving parameter'); st.getState().setParameterValue(pid, m.parameters[pid].value + 40);`;
// A placed object's Width: its plan symbol is a snapshot of its type (PlanSymbols2D draws g.planSymbol at
// g.transform), so the batched plan must not change ('none'); its 3D members and their links do.
const WIDTH = `const gs = st.getState().model.groups; const gid = Object.keys(gs).find((id) => Object.values(gs[id].variables || {}).some((v) => v.name === 'Width' && !v.expr)); if (!gid) throw new Error('no object with a Width'); const v = Object.values(gs[gid].variables).find((x) => x.name === 'Width'); st.getState().setVariableValue({ kind: 'group', id: gid }, v.id, v.value + 20);`;
// The first tree on the site: a placed object whose plan symbol has a fill and arcs.
const TREE = `const g = Object.values(st.getState().model.groups).find((x) => x.planSymbol && x.name.startsWith('Tree')); if (!g) throw new Error('no tree');`;
const MOVE_OBJ = (dx: number) => `${TREE} st.getState().startSelectionMove(${REFS('groupIds', 'g.id')}); st.getState().setMoveBase([0, 0]); st.getState().setMoveDelta('x', ${dx}); st.getState().commitMove();`;
const ROTATE_OBJ = `${TREE} st.getState().startSelectionRotate(${REFS('groupIds', 'g.id')}); st.getState().addRotatePoint([g.transform.position[0] + 300, g.transform.position[1]]); st.getState().setRotateAngle(30); st.getState().commitRotate();`;
// The wall a wall-mounted object (a basin) hangs on: moving it carries the object's plan symbol.
const MOVE_HOST = `const g = Object.values(st.getState().model.groups).find((x) => x.planSymbol && x.wallHost && st.getState().model.walls[x.wallHost.wallId]); if (!g) throw new Error('no hosted object'); st.getState().startSelectionMove(${REFS('wallIds', 'g.wallHost.wallId')}); st.getState().setMoveBase([0, 0]); st.getState().setMoveDelta('y', 200); st.getState().commitMove();`;
const RENO_FILTER = `st.getState().setActiveRenovationFilter('reno-demolition');`;
const DEMOLISH = `${TREE} st.setState({ selectedGroupId: g.id }); st.getState().assignSelectionRenovation('demolition'); st.setState({ selectedGroupId: null });`;
const SELECT_WALL = `const w = Object.keys(st.getState().model.walls)[1]; st.setState({ selectedWallId: w });`;
const SELECT_DIM = `const a = Object.values(st.getState().model.annotations).find((x) => x.kind === 'dimension' && !x.hostViewId); if (a) st.getState().selectAnnotation(a.id);`;
const SELECT_TAG = `const a = Object.values(st.getState().model.annotations).find((x) => x.kind === 'elementTag'); if (a) st.getState().selectAnnotation(a.id);`;
const CLEAR = `st.setState({ selectedWallId: null, selectedAnnotationId: null, multiSelection: [] });`;
// A placed object refuses enterGroup (sealed); the plan only reads activeGroupId, so set it directly.
const ENTER = `const g = Object.values(st.getState().model.groups)[0]; if (g) st.setState({ activeGroupId: g.id });`;
const EXIT = `st.setState({ activeGroupId: null });`;

const UNDO = 'st.getState().undo();';
const REDO = 'st.getState().redo();';

const CASES: Case[] = [
  { name: 'move wall', edits: [MOVE_WALL(500)] },
  { name: 'parameter (link distance)', edits: [PARAM] },
  { name: 'parameter then undo', edits: [PARAM, UNDO], expect: 'any' },
  { name: 'undo then redo', edits: [MOVE_WALL(-300), UNDO, REDO] },
  { name: 'object width (symbol unchanged)', edits: [WIDTH], expect: 'none' },
  { name: 'move object', edits: [MOVE_OBJ(700)] },
  { name: 'rotate object', edits: [ROTATE_OBJ] },
  { name: 'move object, undo, redo', edits: [MOVE_OBJ(-450), UNDO, REDO] },
  { name: 'rotate object then undo', edits: [ROTATE_OBJ, UNDO], expect: 'any' },
  { name: 'move host wall', edits: [MOVE_HOST] },
  { name: 'renovation status', setup: [RENO_FILTER], edits: [DEMOLISH] },
  { name: 'renovation status, undo, redo', setup: [RENO_FILTER], edits: [DEMOLISH, UNDO, REDO] },
  { name: 'select wall', edits: [SELECT_WALL] },
  { name: 'select dimension', edits: [SELECT_DIM] },
  { name: 'select tag', edits: [SELECT_TAG] },
  { name: 'select tag then clear', edits: [SELECT_TAG, CLEAR], expect: 'any' },
  { name: 'open group', edits: [ENTER] },
  { name: 'open and close group', edits: [ENTER, EXIT], expect: 'any' },
  { name: 'chain of seven', edits: [MOVE_WALL(400), PARAM, SELECT_WALL, MOVE_OBJ(300), WIDTH, UNDO, CLEAR] },
];

const main = async (): Promise<number> => {
  const savePath = path.join(ROOT, 'stress', 'out', `${SIZE}.json`);
  if ((await accepts(PORT, '::1')) || (await accepts(PORT, '127.0.0.1'))) throw new Error(`port ${PORT} is in use`);
  const logDir = path.join(ROOT, 'stress', 'results');
  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.openSync(path.join(logDir, `.server-${PORT}.log`), 'w');
  const server = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), '--mode', 'stable', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: ['ignore', log, log], windowsHide: true });
  const pw = createRequire(path.join(LAB, 'package.json'))('playwright-core') as typeof import('../../lab/node_modules/playwright-core');
  const browser = await pw.chromium.launch({ headless: !HEADED });
  let failures = 0;
  try {
    if (!(await waitFor(`http://localhost:${PORT}/`, 120_000))) throw new Error('dev server did not answer');
    say(`dev server up on ${PORT}`);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript({ content: `try { localStorage.setItem('cadd.whatsnew.lastSeen', '9999-12-31'); } catch (e) {}` });
    await ctx.route('**/api/load-latest*', (r) => r.fulfill({ status: 204, body: '' }));
    const body = fs.readFileSync(savePath);
    await ctx.route('**/__oracle/save.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body }));
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 300))));
    await page.goto(`http://localhost:${PORT}/?freezeModels=0`, { waitUntil: 'load', timeout: 300_000 });
    await page.waitForFunction('!!window.__caddStore && document.querySelectorAll("[data-tile] canvas").length > 0', null, { timeout: 300_000 });
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    let done = 0;
    let compared = 0;
    for (const c of CASES) {
      await page.evaluate(
        `(async () => { const st = window.__caddStore; st.getState().setViewportLayout('2d'); st.getState().loadJson(await (await fetch('/__oracle/save.json')).text()); st.getState().setActiveRenovationFilter(null); st.setState({ activeGroupId: null, selectedGroupId: null, selectedWallId: null, selectedAnnotationId: null, multiSelection: [] }); st.getState().setViewportLayout('2d'); })()`,
      );
      await page.evaluate(SETTLE);
      for (const e of c.setup ?? []) await page.evaluate(`(() => { const st = window.__caddStore; ${e} })()`);
      await page.evaluate(SETTLE);
      const base = (await page.evaluate(SNAP)) as Snap | null;
      let editError = '';
      for (const e of c.edits) {
        try {
          await page.evaluate(`(() => { const st = window.__caddStore; ${e} })()`);
        } catch (err) {
          editError ||= String(err).split('\n')[0].slice(0, 200);
        }
        await page.evaluate(SETTLE);
      }
      const inc = (await page.evaluate(SNAP)) as Snap | null;
      if (!inc) throw new Error('no window.__caddPlanBatches (a dev build with plan batching on is needed)');
      // Remount: a 3D-only layout unmounts the plan canvas; the plan comes back with fresh batches.
      await page.evaluate(`(() => window.__caddStore.getState().setViewportLayout('3d'))()`);
      await page.evaluate(SETTLE);
      await page.evaluate(`(() => window.__caddStore.getState().setViewportLayout('2d'))()`);
      await page.evaluate(SETTLE);
      await page.evaluate(SETTLE);
      const full = (await page.evaluate(SNAP)) as Snap;
      const diffs: string[] = [];
      if (editError) diffs.push(`an edit threw: ${editError}`);
      if (inc.dirty) diffs.push(`${inc.dirty} chunks left unflushed after the edits`);
      if (inc.ties || full.ties) diffs.push(`${inc.ties} incremental and ${full.ties} fresh draw-order ties between different looks`);
      for (const layer of new Set([...Object.keys(inc.order), ...Object.keys(full.order)])) {
        const x = (inc.order[layer] ?? []).join(' ## ');
        const y = (full.order[layer] ?? []).join(' ## ');
        if (x !== y) diffs.push(`${layer}: draw order of looks differs (incremental ${x.slice(0, 160)} / fresh ${y.slice(0, 160)})`);
      }
      for (const layer of new Set([...Object.keys(inc.out), ...Object.keys(full.out)])) {
        const a = inc.out[layer] ?? {};
        const b = full.out[layer] ?? {};
        for (const look of new Set([...Object.keys(a), ...Object.keys(b)])) {
          const x = a[look] ?? [];
          const y = b[look] ?? [];
          compared += y.length;
          if (x.length !== y.length || x.some((s, i) => s !== y[i])) diffs.push(`${layer} / ${look}: ${x.length} incremental vs ${y.length} fresh`);
        }
      }
      const pieces = Object.values(full.out).reduce((s, l) => s + Object.values(l).reduce((t, v) => t + v.length, 0), 0);
      // What the edits changed: pieces present after them and not before, or before and not after (per
      // layer and look). A case expected to change something fails when it changed nothing, so it cannot
      // pass vacuously; a case expected to change nothing fails when it changed something.
      const delta = (from: Snap['out'] | undefined, to: Snap['out']): number => {
        let n = 0;
        for (const [layer, looks] of Object.entries(to))
          for (const [look, list] of Object.entries(looks)) {
            const there = new Set(from?.[layer]?.[look] ?? []);
            for (const s of list) if (!there.has(s)) n++;
          }
        return n;
      };
      const changed = delta(base?.out, inc.out) + (base ? delta(inc.out, base.out) : 0);
      const want = c.expect ?? 'some';
      if (want === 'some' && changed === 0) diffs.push('the edits changed no batched piece (a vacuous case)');
      if (want === 'none' && changed > 0) diffs.push(`the edits changed ${changed} batched pieces, none expected`);
      const looks = Object.values(full.out).reduce((s, l) => s + Object.keys(l).length, 0);
      done++;
      if (diffs.length) failures++;
      say(`${done}/${CASES.length} (${Math.floor((100 * done) / CASES.length)}%) ${c.name}: ${diffs.length ? 'DIFF ' + diffs.slice(0, 6).join('; ') : `equal, same draw order (${pieces} segments and triangles, ${looks} looks, ${Object.keys(full.out).length} layers; the edits changed ${changed}, ${want} expected)`}`);
    }
    say(`${failures ? 'FAILED' : 'passed'}: ${CASES.length - failures}/${CASES.length} cases equal with the same draw order, ${compared} pieces compared; console errors ${errors.length}`);
    if (errors.length) say(errors.slice(0, 5).join(' | '));
    await ctx.close();
    return failures || errors.length ? 1 : 0;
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
