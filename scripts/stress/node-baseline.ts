/**
 * Node timings for the incremental scale baseline (roadmap stage 0). Every later stage re-runs this and compares against the stage 0 numbers.
 *
 *   npm run stress:node -- --size large [--reps 5] [--out <file.json>]
 *
 * Loads stress/out/<size>.json through the real store (loadJson) and measures, in node:
 * - the commit breakdown per pipeline phase (src/state/commitProfile.ts) for a no-op, a wall move,
 *   a global parameter edit and an object variable (width) edit, each `--reps` times after one warm-up;
 * - how many records each edit re-identifies (identity changed) and how many ids diffModelIds names;
 * - stage 2: a one-edge edit (moveEdge); the commit's ChangeSet per edit, checked against
 *   diffModelIds (superset) and against the re-identified records (equal); the action log is on
 *   while commits are measured, so its phase (now reading the ChangeSet) is timed; and the
 *   records the commit passes write in place or copy on a no-op (noopInPlaceWrites, write recorder);
 * - history memory per undo step (20 steps each of a wall move, a parameter edit and an object
 *   width edit): the GC heap delta as a min-max range over 3 runs, and the deterministic footprint
 *   (historyFootprint.ts) that later stages compare against;
 * - undo and redo time (store call only: no renderer runs in node);
 * - derived work the later stages target: daScheduleRows, stairwellRings over every extrusion,
 *   stage 5 deps index lookups (resolveAppearance over grouped edges warm and cold, relation builds),
 *   siteSurfaceAreas, extrusionMeshes, wallMeshes, planCutJobs per level, resolveModel on load;
 * - save: exportJson time and bytes, JSON.parse time, and gzip size and time for reference.
 *
 * Timings vary about 2x between runs on this machine: compare medians, and repeat a surprise.
 */
import '../../tests/ui/indexedDBStub';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { useStore } from '@state/store';
import { setFreezeModels } from '@state/commitDraft';
import { startCommitProfile, stopCommitProfile, COMMIT_PHASES, type CommitRecord } from '@state/commitProfile';
import { diffModelIds } from '@core/review/diff';
import { changeSetRecordCount } from '@core/changeSet';
import { enableActionLog, _resetActionLogForTests } from '@state/actionLog';
import { runCommitPasses } from '@core/commitPipeline';
import { recordWrites } from '../../tests/helpers/writeRecorder';
import { daScheduleRows } from '@core/schedule/area';
import { siteSurfaceAreas } from '@core/schedule/surfaces';
import { stairwellRings } from '@core/slabs';
import { resolveHeight } from '@core/mesh/height';
import { extrusionMeshes } from '@core/mesh/extrude';
import { wallMeshes } from '@core/wall/mesh';
import { planCutJobs } from '@core/view/planCutJobs';
import { resolveModel, type SceneModel } from '@core/index';
import { lastSolveStats } from '@core/solver/resolve';
import { chainFootprints } from './historyFootprint';
import { resolveAppearance } from '@core/appearance/resolve';
import { groupEdgeIds } from '@core/group';
import { buildRelation, sealModel } from '@core/deps/depsIndex';
import { ALL_RELATIONS } from '@core/deps/relations';

v8.setFlagsFromString('--expose_gc');
const gc = vm.runInNewContext('gc') as () => void;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = opt('size', 'large');
const REPS = Math.max(1, Number(opt('reps', '5')));
const OUT = opt('out', '');
// Stage 4: dev builds deep-freeze every committed model (state/commitDraft.ts); production never
// does, and frozen tables read measurably slower in V8, so the timings run unfrozen unless --freeze.
const FREEZE = args.includes('--freeze');
setFreezeModels(FREEZE);

const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const say = (s: string) => process.stdout.write(`[stress:node] ${s}\n`);
let step = 0;
const STEPS = 5 + 4 + 2 + 1 + 1 + 1 + 1 + 1;
const progress = (item: string) => {
  step++;
  say(`step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${secs()} ${item}`);
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : NaN;
};
const stat = (xs: number[]) => ({ median: median(xs), min: Math.min(...xs), max: Math.max(...xs), n: xs.length });
const time = <T,>(fn: () => T): [T, number] => {
  const a = performance.now();
  const r = fn();
  return [r, performance.now() - a];
};
const timeN = (n: number, fn: () => unknown) => {
  fn(); // warm
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(time(fn)[1]);
  return stat(xs);
};

const s = () => useStore.getState();
const savePath = path.join(ROOT, 'stress', 'out', `${SIZE}.json`);
const text = fs.readFileSync(savePath, 'utf8');
const load = () => {
  s().loadJson(text);
  gc();
};

/** Records whose identity differs between two models, per table (top-level non-table fields count as one each). */
const reidentified = (a: SceneModel, b: SceneModel) => {
  const A = a as unknown as Record<string, unknown>;
  const B = b as unknown as Record<string, unknown>;
  let records = 0;
  let tables = 0;
  const byTable: Record<string, number> = {};
  /** `table/id` of every re-identified record (`key` for a top-level field that is not a table). */
  const ids: string[] = [];
  for (const k of Object.keys(B)) {
    if (A[k] === B[k]) continue;
    const pa = A[k];
    const nb = B[k];
    if (pa && nb && typeof pa === 'object' && typeof nb === 'object' && !Array.isArray(nb)) {
      tables++;
      let n = 0;
      for (const id of Object.keys(nb)) if ((pa as Record<string, unknown>)[id] !== (nb as Record<string, unknown>)[id]) (n++, ids.push(`${k}/${id}`));
      for (const id of Object.keys(pa)) if (!(id in (nb as object))) (n++, ids.push(`${k}/${id}`));
      if (n) byTable[k] = n;
      records += n;
    } else {
      byTable[k] = 1;
      records++;
      ids.push(k);
    }
  }
  return { records, tables, byTable, ids };
};

// ---------------------------------------------------------------- edits

type Edit = { name: string; run: (i: number) => void };
const edits = (): Edit[] => {
  const m = s().model;
  const wallId = Object.keys(m.walls)[0];
  const pid = Object.keys(m.parameters).find((id) => !m.parameters[id].expr)!;
  const groupId = Object.keys(m.groups).find((id) => Object.values(m.groups[id].variables ?? {}).some((v) => v.name === 'Width' && !v.expr));
  const out: Edit[] = [
    {
      name: 'noop',
      // Setting a parameter to its own value runs the whole pipeline and changes nothing.
      run: () => s().setParameterValue(pid, s().model.parameters[pid].value),
    },
    {
      name: 'moveWall',
      run: (i) => {
        const refs = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [wallId], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] };
        s().startSelectionMove(refs as never);
        s().setMoveBase([0, 0]);
        s().setMoveDelta('x', i % 2 ? -500 : 500);
        s().commitMove();
      },
    },
    {
      name: 'changeParameter',
      run: (i) => s().setParameterValue(pid, s().model.parameters[pid].value + (i % 2 ? -10 : 10)),
    },
  ];
  if (groupId) {
    const g = s().model.groups[groupId];
    const vid = Object.values(g.variables!).find((v) => v.name === 'Width')!.id;
    out.push({
      name: 'objectWidth',
      run: (i) => s().setVariableValue({ kind: 'group', id: groupId } as never, vid, s().model.groups[groupId].variables![vid].value + (i % 2 ? -20 : 20)),
    });
  }
  // Stage 2: a one-edge commit (a profile edge no link touches, moved 37 mm back and forth).
  const linked = new Set<string>();
  for (const l of Object.values(m.links)) (linked.add(l.referenceEdgeId), linked.add(l.dependentEdgeId));
  const inProfile = new Set(Object.values(m.profiles).flatMap((p) => p.edgeIds));
  const edgeId = Object.keys(m.edges).find((id) => !linked.has(id) && inProfile.has(id));
  if (edgeId) {
    out.push({
      name: 'moveEdge',
      run: (i) => {
        const refs = { edgeIds: [edgeId], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [] };
        s().startSelectionMove(refs as never);
        s().setMoveBase([0, 0]);
        s().setMoveDelta('x', i % 2 ? -37 : 37);
        s().commitMove();
      },
    });
  }
  return out;
};

const phaseStats = (recs: CommitRecord[]) => {
  const out: Record<string, ReturnType<typeof stat>> = {};
  for (const p of COMMIT_PHASES) {
    const xs = recs.map((r) => r.phases[p]).filter((x): x is number => typeof x === 'number');
    if (xs.length) out[p] = stat(xs);
  }
  out.total = stat(recs.map((r) => r.totalMs));
  return out;
};

// ---------------------------------------------------------------- main

const result: Record<string, unknown> = {
  schema: 'cadd-scale-node-baseline/1',
  size: SIZE,
  startedAt: new Date().toISOString(),
  node: process.version,
  reps: REPS,
  freezeModels: FREEZE,
};

{
  const [, parseMs] = time(() => JSON.parse(text));
  const [, loadMs] = time(() => s().loadJson(text));
  const m = s().model;
  const count = (o: unknown) => (o && typeof o === 'object' ? Object.keys(o).length : 0);
  let records = 0;
  for (const v of Object.values(m)) if (v && typeof v === 'object' && !Array.isArray(v)) records += count(v);
  result.model = {
    saveBytes: Buffer.byteLength(text),
    records,
    walls: count(m.walls),
    edges: count(m.edges),
    links: count(m.links),
    extrusions: count(m.extrusions),
    openings: count(m.openings),
    groups: count(m.groups),
    annotations: count(m.annotations),
  };
  result.load = { jsonParseMs: parseMs, loadJsonMs: loadMs, resolveModel: timeN(REPS, () => resolveModel(s().model)) };
  progress(`loaded ${SIZE}: ${records} records, loadJson ${loadMs.toFixed(0)} ms`);
}

// Commit breakdown, per edit kind.
const commits: Record<string, unknown> = {};
for (const e of edits()) {
  load();
  e.run(0); // warm (JIT, lazy caches)
  e.run(1);
  enableActionLog(); // stage 2: the action log reads the ChangeSet, so its phase is measured too
  startCommitProfile({ keepModels: true });
  const solver: (typeof lastSolveStats)[] = [];
  for (let i = 0; i < REPS; i++) {
    e.run(i);
    solver.push({ ...lastSolveStats, ms: { ...lastSolveStats.ms } });
  }
  const recs = stopCommitProfile();
  _resetActionLogForTests();
  const changed = recs.map((r) => reidentified(r.before, r.after));
  const diff = recs.map((r) => time(() => diffModelIds(r.before, r.after)));
  const diffIds = diff.map(([d]) => Object.values(d).reduce((n, ids) => n + ids.length, 0));
  // Same records, not only the same number: the ids re-identified against the ids diffModelIds names.
  const setDiff = recs.map((_r, i) => {
    const named = new Set(Object.entries(diff[i][0]).flatMap(([t, ids]) => ids.map((id) => `${t}/${id}`)));
    const reid = new Set(changed[i].ids);
    return { onlyReidentified: [...reid].filter((x) => !named.has(x)), onlyDiffModelIds: [...named].filter((x) => !reid.has(x)) };
  });
  const mismatched = setDiff.filter((d) => d.onlyReidentified.length || d.onlyDiffModelIds.length);
  // Stage 2: the commit's own ChangeSet against diffModelIds and the identity diff.
  const csKeys = recs.map((r) => new Set([...(r.changes?.tables ?? new Map())].flatMap(([t, ids]) => [...ids].map((id) => `${t}/${id}`))));
  const csNotSuperset = recs.filter((_r, i) => Object.entries(diff[i][0]).some(([t, ids]) => ids.some((id) => !csKeys[i].has(`${t}/${id}`)))).length;
  const csNotIdentity = recs.filter((_r, i) => {
    const reid = changed[i].ids.filter((k) => k.includes('/'));
    return reid.length !== csKeys[i].size || reid.some((k) => !csKeys[i].has(k));
  }).length;
  commits[e.name] = {
    commits: recs.length,
    unchanged: recs.filter((r) => r.unchanged).length,
    refused: recs.filter((r) => r.refused).length,
    phasesMs: phaseStats(recs),
    // Stage 10: the link solve of each measured commit (cells solved of all, memo reuse, contact, passes).
    solver: solver.map((x) => ({ cells: x.cells, solvedCells: x.solvedCells, reused: x.reused, rebuild: x.rebuild, contact: x.contact, passes: x.passes, ms: x.ms })),
    reidentifiedRecords: stat(changed.map((c) => c.records)),
    reidentifiedByTable: changed[0]?.byTable ?? {},
    diffModelIds: {
      ids: stat(diffIds),
      ms: stat(diff.map(([, ms]) => ms)),
      // commits whose re-identified id set differs from the set diffModelIds names, with a sample of each side
      idSetMismatches: mismatched.length,
      idSetSample: mismatched[0] ? { onlyReidentified: mismatched[0].onlyReidentified.slice(0, 10), onlyDiffModelIds: mismatched[0].onlyDiffModelIds.slice(0, 10) } : null,
    },
    changeSet: {
      records: stat(recs.map((r) => (r.changes ? changeSetRecordCount(r.changes) : 0))),
      byTable: recs[0]?.changes ? Object.fromEntries([...recs[0].changes.tables].map(([t, ids]) => [t, ids.size])) : {},
      // commits whose ChangeSet misses an id diffModelIds names (must be 0)
      notSupersetOfDiffModelIds: csNotSuperset,
      // commits whose ChangeSet differs from the re-identified records (must be 0: identity means unchanged)
      differsFromIdentityDiff: csNotIdentity,
    },
  };
  const tot = (commits[e.name] as { phasesMs: { total: { median: number } } }).phasesMs.total.median;
  progress(`commit ${e.name}: median ${tot.toFixed(0)} ms over ${recs.length}, re-identified ${median(changed.map((c) => c.records))} records, id sets differ from diffModelIds in ${mismatched.length}/${recs.length} commits, ChangeSet ${median(recs.map((r) => (r.changes ? changeSetRecordCount(r.changes) : 0)))} records, not a superset in ${csNotSuperset}, differs from identity in ${csNotIdentity}`);
}
result.commit = commits;

// Stage 2: records the commit passes write in place on a settled model with a no-op transform
// (tests/helpers/writeRecorder.ts). Since stage 4 the passes write through a ModelWriter, so the
// in-place count is 0 by construction; writerWrites counts the records they wrote through it.
// copiedRecords: records of the result that are new objects (identity oracle). Since stage 4
// the solver's edge clones are merged back only where an edge moved (commitPipeline mergeSolved).
{
  load();
  const rec = recordWrites(structuredClone(s().model));
  const writerOps: string[] = [];
  const r = runCommitPasses(rec.model, rec.model, { trace: (o) => writerOps.push(o.op === 'setTop' ? `top:${o.field}` : `${o.table}/${o.id}`) });
  const tableOf = (k: string) => (k.startsWith('top:') ? 'top' : k.split('/')[0]);
  const byTable: Record<string, number> = {};
  let equalOnly = 0;
  for (const [k, v] of rec.log.records) {
    byTable[tableOf(k)] = (byTable[tableOf(k)] ?? 0) + 1;
    if (v.equal === v.writes) equalOnly++;
  }
  const copies = rec.copiedRecords(r.next);
  const copiedByTable: Record<string, number> = {};
  let copiedNotEqual = 0;
  for (const [k, v] of copies) {
    copiedByTable[tableOf(k)] = (copiedByTable[tableOf(k)] ?? 0) + 1;
    if (!v.dataEqual) copiedNotEqual++;
  }
  result.noopInPlaceWrites = {
    records: rec.log.records.size,
    equalValueOnly: equalOnly,
    byTable,
    copiedRecords: copies.size,
    copiedNotDataEqual: copiedNotEqual,
    copiedByTable,
    // Stage 4: writes the passes made through the ModelWriter (each one a private copy).
    writerWrites: new Set(writerOps).size,
  };
  progress(`no-op passes: ${rec.log.records.size} records written in place, ${new Set(writerOps).size} through the writer, ${copies.size} copied (${copiedNotEqual} not data-equal) ${JSON.stringify(copiedByTable)}`);
}

// Undo / redo (store call only).
{
  load();
  const e = edits().find((x) => x.name === 'changeParameter')!;
  const undo: number[] = [];
  const redo: number[] = [];
  for (let i = 0; i < REPS + 1; i++) {
    e.run(i);
    const [, u] = time(() => s().undo());
    const [, r] = time(() => s().redo());
    if (i) (undo.push(u), redo.push(r));
  }
  result.undoRedo = { undoMs: stat(undo), redoMs: stat(redo) };
  progress(`undo median ${median(undo).toFixed(2)} ms, redo ${median(redo).toFixed(2)} ms`);
}

// History memory per step, after a forced GC. The GC heap delta spreads up to about 400 KB per
// step between runs on large (stage 0 review: object width 475 to 891 KB per step), so it is taken
// HIST_RUNS times and reported as a min-max range. The comparison gate for later stages is the
// deterministic footprint (historyFootprint.ts), which every run must reproduce exactly.
const STEPS_MEM = 20;
const HIST_RUNS = 3;
const historyBytes: Record<string, unknown> = {};
for (const name of ['moveWall', 'changeParameter', 'objectWidth']) {
  const deltas: number[] = [];
  const perStep: number[] = [];
  let steps = 0;
  let own: number[] = [];
  let entries: number[] = [];
  let reproduced = true;
  for (let run = 0; run < HIST_RUNS; run++) {
    load();
    const e = edits().find((x) => x.name === name);
    if (!e) break;
    gc();
    const h0 = process.memoryUsage().heapUsed;
    const past0 = s().history.past.length;
    for (let i = 0; i < STEPS_MEM; i++) e.run(i);
    gc();
    gc();
    const h1 = process.memoryUsage().heapUsed;
    steps = s().history.past.length - past0;
    deltas.push(h1 - h0);
    perStep.push(steps ? (h1 - h0) / steps : NaN);
    const fp = chainFootprints([...s().history.past.slice(past0), s().model]);
    const o = fp.map((f) => f.unsharedRecordJsonBytes);
    const en = fp.map((f) => f.recreatedTableEntries);
    if (run && (o.join() !== own.join() || en.join() !== entries.join())) reproduced = false;
    own = o;
    entries = en;
  }
  if (!deltas.length) continue;
  historyBytes[name] = {
    steps,
    runs: deltas.length,
    heapDeltaBytes: median(deltas),
    bytesPerStep: median(perStep),
    bytesPerStepRange: { min: Math.min(...perStep), max: Math.max(...perStep), runs: perStep },
    unsharedRecordJsonBytesPerStep: stat(own),
    recreatedTableEntriesPerStep: stat(entries),
    footprintReproduced: reproduced,
  };
  const kb = (x: number) => (x / 1024).toFixed(0);
  progress(
    `history ${name}: ${steps} steps, ${kb(Math.min(...perStep))} to ${kb(Math.max(...perStep))} KB per step over ${deltas.length} runs, footprint ${reproduced ? 'reproduced' : 'DIFFERED between runs'}`,
  );
}
result.historyMemory = historyBytes;

// Derived work.
{
  load();
  const m = s().model;
  const exs = Object.values(m.extrusions);
  const levels = Object.keys(m.levels);
  // Each call gets a new model object holding the same records: what a renderer sees after a
  // commit that left those records alone (per-model WeakMap caches miss, per-record ones hit).
  const fresh = () => ({ ...m }) as SceneModel;
  const derived: Record<string, unknown> = {
    daScheduleRows: timeN(REPS, () => daScheduleRows(fresh())),
    stairwellRingsAllExtrusions: {
      ...timeN(REPS, () => {
        const f = fresh();
        for (const ex of exs) stairwellRings(f, ex, resolveHeight(f, ex));
      }),
      extrusions: exs.length,
    },
    siteSurfaceAreas: timeN(REPS, () => siteSurfaceAreas(fresh())),
    extrusionMeshes: timeN(Math.min(REPS, 3), () => extrusionMeshes(fresh())),
    wallMeshes: timeN(Math.min(REPS, 3), () => wallMeshes(fresh())),
    planCutJobsPerLevel: Object.fromEntries(levels.map((l) => [m.levels[l].name ?? l, timeN(Math.min(REPS, 3), () => planCutJobs(fresh(), {}, l))])),
  };
  progress('derived: schedules, stairwells, meshes, plan cut');

  // Stage 5: reverse lookups through the shared deps index. `warm` reuses the store's tables
  // (relations already built, as for a renderer after a commit that left those tables alone);
  // `cold` copies every table and seals the copy, so each rep builds the relations it reads.
  const grouped: string[] = [];
  for (const g of Object.values(m.groups)) for (const e of groupEdgeIds(m, g.id)) grouped.push(e);
  const cold = () => {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(m)) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as object) } : v;
    sealModel(o as unknown as SceneModel);
    return o as unknown as SceneModel;
  };
  const appearance = (mm: SceneModel) => {
    for (const e of grouped) resolveAppearance(mm, e);
  };
  derived.depsLookups = {
    groupedEdges: grouped.length,
    resolveAppearanceGroupedWarm: timeN(REPS, () => appearance(fresh())),
    resolveAppearanceGroupedCold: timeN(REPS, () => appearance(cold())),
    stairwellRingsAllExtrusionsCold: timeN(REPS, () => {
      const f = cold();
      for (const ex of Object.values(f.extrusions)) stairwellRings(f, ex, resolveHeight(f, ex));
    }),
    freshBuildAllRelations: timeN(REPS, () => {
      for (const spec of ALL_RELATIONS) buildRelation(spec, (m as unknown as Record<string, Record<string, unknown>>)[spec.table]);
    }),
  };
  progress('derived: deps index lookups');
  result.derived = derived;
}

// Contact under repeated rounds (stage 12 review): each ceiling panel's depth to 700 and back to
// its original + 1 mm. From the second panel on, the back-edit's slowly converging cell meets
// another cell; up to the review fix that ran every link of the model per round (5.5 s on large).
{
  load();
  s().addParameter('warm', 1);
  const m = s().model;
  const panels = Object.values(m.extrusions).filter((e) => e.name === 'Ceiling panel').slice(0, 3);
  const back: { ms: number; contact: boolean; solvedCells: number }[] = [];
  for (const p of panels) {
    const [e0, , e2] = m.profiles[p.outerProfileId].edgeIds;
    const l = Object.values(m.links).find((x) => x.referenceEdgeId === e0 && x.dependentEdgeId === e2);
    if (!l || l.type !== 'parallelOffset') continue;
    s().setLinkDistance(l.id, 700);
    const [, ms] = time(() => s().setLinkDistance(l.id, (l.distance ?? 0) + 1));
    back.push({ ms, contact: lastSolveStats.contact, solvedCells: lastSolveStats.solvedCells });
  }
  result.panelContact = { backEdits: back, maxMs: Math.max(...back.map((b) => b.ms)), contacts: back.filter((b) => b.contact).length };
  progress(`panel to 700 and back: ${back.map((b) => `${b.ms.toFixed(0)} ms${b.contact ? ' (contact)' : ''}`).join(', ')}`);
}

// Save.
{
  load();
  const xs: number[] = [];
  let json = '';
  for (let i = 0; i < REPS; i++) {
    const [j, ms] = time(() => s().exportJson());
    json = j;
    xs.push(ms);
  }
  const [gz, gzMs] = time(() => zlib.gzipSync(json));
  result.save = { exportJsonMs: stat(xs), bytes: Buffer.byteLength(json), gzipBytes: gz.length, gzipMs: gzMs, parseMs: time(() => JSON.parse(json))[1] };
  progress(`save ${(Buffer.byteLength(json) / 1048576).toFixed(2)} MB in ${median(xs).toFixed(0)} ms (gzip ${(gz.length / 1048576).toFixed(2)} MB)`);
}

const json = JSON.stringify(result, null, 2) + '\n';
if (OUT) {
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(OUT, json);
}
progress(`done${OUT ? `, wrote ${OUT}` : ''}`);
if (!OUT) process.stdout.write(json);
process.exit(0);
