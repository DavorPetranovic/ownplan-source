/**
 * Stage 12 golden diff (incremental scale, behaviour fixes): what each fix
 * changes in drawn output on real and generated models.
 *
 * For every model (the dev saves, every Space of each; examples/demo.json; the
 * generated medium and large stress projects; the solver fixtures, settled and
 * after their edit) it runs the reference commit (tests/oracle/referenceCommit.ts,
 * frozen copies only) twice: once as up to stage 11 and once with the stage 12
 * fixes, from the same input, and lists every record whose data differs and
 * every warning that differs. Two inputs per model: the model as saved (a
 * no-op commit, which is also what the first edit after load computes) and,
 * for the fixtures, their edit.
 *
 *   npx vite-node scripts/stress/stage12Diff.ts -- [--fix all|1|2|3] [--large]
 *
 * Prints one line per model with a difference and a summary.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { deserializeSaveFile, type Id, type SceneModel } from '../../src/core/index';
import { generateStressProject } from '../../src/state/stress/catalog';
import { referenceCommit, type CommitOutcome, type ReferenceMode } from '../../tests/oracle/referenceCommit';
import { SOLVER_FIXTURES } from '../../tests/oracle/fixtures';
import { oracleGlueViolations } from '../../tests/oracle/glueOracle';

const args = process.argv.slice(2);
const argOf = (k: string): string | undefined => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const fix = argOf('--fix') ?? 'all';
const withLarge = args.includes('--large');

/** The stage 12 mode the "after" side runs (each fix alone, or all of them). */
const after: ReferenceMode = fix === 'all' ? 'stage12' : (`fix${fix}` as ReferenceMode);

type Edit = [string, (d: SceneModel) => SceneModel];
const models: { name: string; model: SceneModel; edits?: Edit[] }[] = [];

/** Edits on a generated stress project that reach each fix: a ceiling panel depth, a scribe's object width, the cupboard depth parameter, a glued wall moved. */
const stressEdits = (m: SceneModel): Edit[] => {
  const out: Edit[] = [];
  const byName = (name: string) => Object.values(m.extrusions).filter((e) => e.name === name);
  const panel = byName('Ceiling panel')[0];
  if (panel) {
    const [e0, , e2] = m.profiles[panel.outerProfileId].edgeIds;
    const link = Object.values(m.links).find((l) => l.referenceEdgeId === e0 && l.dependentEdgeId === e2);
    if (link) out.push(['ceiling panel depth 700', (d) => ((d.links[link.id] = { ...d.links[link.id], distance: 700 } as never), d)]);
  }
  const scribe = byName('Scribe')[0];
  if (scribe) {
    const dep = m.profiles[scribe.outerProfileId].edgeIds[0];
    const link = Object.values(m.links).find((l) => l.dependentEdgeId === dep);
    const refEdge = link && m.edges[link.referenceEdgeId];
    const member = refEdge && Object.values(m.extrusions).find((e) => m.profiles[e.outerProfileId].edgeIds.includes(refEdge.id));
    const g = member && Object.values(m.groups).find((x) => m.componentDefs[x.defId]?.memberIds.includes(member.id));
    const v = g && Object.values(g.variables ?? {}).find((x) => x.name === 'Width' && !x.expr);
    if (g && v) out.push(['scribe object width +100', (d) => {
      const gg = d.groups[g.id];
      gg.variables = { ...gg.variables, [v.id]: { ...gg.variables![v.id], value: v.value + 100 } };
      return d;
    }]);
  }
  const p = Object.values(m.parameters).find((x) => x.name === 'Overhead cupboard depth');
  if (p) out.push(['cupboard depth parameter +40', (d) => ((d.parameters[p.id] = { ...d.parameters[p.id], value: p.value + 40 }), d)]);
  const glue = Object.values(m.glues).find((x) => x.a.kind === 'wall');
  if (glue && glue.a.kind === 'wall') {
    const wallId = glue.a.wallId;
    out.push(['glued wall moved 50', (d) => {
      const w = d.walls[wallId];
      d.walls[wallId] = { ...w, baseline: w.baseline.map((q) => [q[0], q[1] + 50] as [number, number]) };
      return d;
    }]);
  }
  return out;
};
const root = join(__dirname, '..', '..');
for (const f of readdirSync(join(root, 'dev-saves')).filter((x) => /^save-\d{4}\.json$/.test(x)).sort()) {
  try {
    const parsed = deserializeSaveFile(readFileSync(join(root, 'dev-saves', f), 'utf8'));
    if ('project' in parsed) for (const [sid, m] of Object.entries(parsed.project.models)) models.push({ name: `${f} ${sid}`, model: m });
    else models.push({ name: f, model: parsed.model });
  } catch (e) {
    console.log(`skip ${f}: ${(e as Error).message}`);
  }
}
if (existsSync(join(root, 'examples', 'demo.json'))) {
  const parsed = deserializeSaveFile(readFileSync(join(root, 'examples', 'demo.json'), 'utf8'));
  if ('project' in parsed) for (const [sid, m] of Object.entries(parsed.project.models)) models.push({ name: `demo.json ${sid}`, model: m });
  else models.push({ name: 'demo.json', model: parsed.model });
}
const medium = generateStressProject('medium', 1);
models.push({ name: 'generated medium', model: medium, edits: stressEdits(medium) });
if (withLarge) {
  const large = generateStressProject('large', 1);
  models.push({ name: 'generated large', model: large, edits: stressEdits(large) });
}
for (const build of SOLVER_FIXTURES) {
  const f = build();
  models.push({ name: `fixture ${f.name}`, model: f.model, edits: [['edit', f.edit]] });
}

const differingRecords = (a: SceneModel, b: SceneModel): string[] => {
  const out: string[] = [];
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
    const ta = ra[k];
    const tb = rb[k];
    if (ta === tb) continue;
    if (ta && tb && typeof ta === 'object' && typeof tb === 'object' && !Array.isArray(ta)) {
      const A = ta as Record<Id, unknown>;
      const B = tb as Record<Id, unknown>;
      for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) if (JSON.stringify(A[id]) !== JSON.stringify(B[id])) out.push(`${k}.${id}`);
    } else if (JSON.stringify(ta) !== JSON.stringify(tb)) out.push(k);
  }
  return out;
};

const maxEdgeMove = (a: SceneModel, b: SceneModel): number => {
  let d = 0;
  for (const id of Object.keys(a.edges)) {
    const x = a.edges[id];
    const y = b.edges[id];
    if (!y) continue;
    d = Math.max(d, Math.abs(x.start[0] - y.start[0]), Math.abs(x.start[1] - y.start[1]), Math.abs(x.end[0] - y.end[0]), Math.abs(x.end[1] - y.end[1]));
  }
  return d;
};

const warn = (o: CommitOutcome): string => JSON.stringify([...(o.violations ?? []).map((v) => `link ${v.linkId} ${v.error.toFixed(2)}`), ...(o.glueViolations ?? []).map((v) => `glue ${v.glueId} ${v.error.toFixed(2)}`)]);

// Fix 3 reports open glues on the next changed commit; list the models that already hold one as saved.
if (fix === 'all' || fix === '3') {
  let open = 0;
  for (const entry of models) {
    const g = oracleGlueViolations(entry.model);
    if (g.length) {
      open++;
      console.log(`${entry.name}: ${g.length} glue(s) open as saved: ${g.map((v) => `${v.glueId} ${v.error.toFixed(2)} mm`).join(', ')}`);
    }
  }
  console.log(`open glues as saved: ${open} of ${models.length} models`);
}

let changed = 0;
const t0 = Date.now();
models.forEach((entry, i) => {
  const runs: Edit[] = [['as saved', (d) => d], ...(entry.edits ?? [])];
  for (const [what, edit] of runs) {
    let a: CommitOutcome;
    let b: CommitOutcome;
    try {
      a = referenceCommit(entry.model, edit, { mode: 'stage11' });
      b = referenceCommit(entry.model, edit, { mode: after });
    } catch (e) {
      console.log(`${entry.name} (${what}): error ${(e as Error).message}`);
      continue;
    }
    const recs = differingRecords(a.model, b.model);
    const wa = warn(a);
    const wb = warn(b);
    if (recs.length || wa !== wb || a.refusal !== b.refusal) {
      changed++;
      console.log(`${entry.name} (${what}): ${recs.length} records differ (edges moved up to ${maxEdgeMove(a.model, b.model).toFixed(3)} mm)${recs.length ? ': ' + recs.slice(0, 12).join(', ') + (recs.length > 12 ? ', ...' : '') : ''}`);
      if (wa !== wb) console.log(`  warnings before ${wa}`);
      if (wa !== wb) console.log(`  warnings after  ${wb}`);
      if (a.refusal !== b.refusal) console.log(`  refusal before ${a.refusal} after ${b.refusal}`);
    }
  }
  if ((i + 1) % 10 === 0 || i + 1 === models.length) console.log(`progress ${i + 1}/${models.length} (${Math.round(((i + 1) * 100) / models.length)}%) ${((Date.now() - t0) / 1000).toFixed(1)} s`);
});
console.log(`fix ${fix}: ${changed} of ${models.length} models (plus fixture edits) differ`);
