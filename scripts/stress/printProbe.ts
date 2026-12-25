/**
 * Stage 17: where one sheet print spends its time, in node.
 *
 *   node --max-old-space-size=16000 node_modules/vite-node/dist/cli.mjs scripts/stress/printProbe.ts -- [--size large] [--sheet <id>] [--reps 2]
 *
 * Loads stress/out/<size>.json through the store (loadJson), installs the
 * projection simplifier as the app does at start, then prints the first sheet
 * in book order the way stress:measure's print step does (file.exportPdf without
 * the download), timing each part: section beyond lines, plan projections, 3D
 * view drawings and the PDF writer. --reps repeats the print (the second run
 * shows what the caches keep). Prints a progress line per step and a JSON
 * summary.
 */
import '../../tests/ui/indexedDBStub';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useStore, hostModel } from '@state/store';
import { setFreezeModels } from '@state/commitDraft';
import { sheetsInBookOrder, sheetsToPdf, draftIssueContexts, planProjectionJobs, projectionJobMeshes, renoContext, hiddenLayerMap, resolveViewSettings } from '@core/index';
import { precomputeSectionBeyond } from '@render/projection/sectionExport';
import { precomputePlanProjections } from '@render/projection/planExport';
import { precomputeView3d } from '@render/projection/view3dExport';
import { installProjectionSimplifier } from '@render/projection/projectionSimplifier';
import { hlrKey } from '@render/projection/hlr';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
const SIZE = opt('size', 'large');
const REPS = Math.max(1, Number(opt('reps', '2')));
setFreezeModels(false);

const t0 = performance.now();
const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`;
const STEPS = 3 + REPS;
let step = 0;
const progress = (s: string) => {
  step++;
  console.log(`[print] step ${step}/${STEPS} (${Math.floor((100 * step) / STEPS)}%) ${secs()} ${s}`);
};

const main = async () => {
  const text = fs.readFileSync(path.join(ROOT, 'stress', 'out', `${SIZE}.json`), 'utf8');
  progress(`read ${SIZE} (${(text.length / 1e6).toFixed(0)} M chars)`);
  await installProjectionSimplifier();
  useStore.getState().loadJson(text);
  progress('loaded');
  const s = useStore.getState();
  const m = hostModel(s);
  const sheets = sheetsInBookOrder(m);
  const sheetId = opt('sheet', sheets[0]?.id ?? '');
  const ids = [sheetId];
  const sheet = m.sheets[sheetId];
  const views = Object.values(sheet.viewports).map((vp) => m.views[vp.viewId]).filter(Boolean);
  const shape: Record<string, unknown> = { sheetId, viewports: views.map((v) => ({ id: v.id, kind: v.kind, section: !!v.sectionLineId, level: v.levelId })) };
  // What the plan views project: job count, unique contents, triangles.
  let jobs = 0;
  const contents = new Map<string, number>();
  for (const v of views) {
    if (v.kind !== 'plan' || v.sectionLineId) continue;
    const j = planProjectionJobs(m, { levelId: v.levelId ?? 'level-0', reno: renoContext(m, resolveViewSettings(v, m).renovationFilterId), hidden: hiddenLayerMap(resolveViewSettings(v, m)) });
    for (const [, meshes] of projectionJobMeshes(j)) {
      jobs++;
      contents.set(hlrKey(meshes), meshes.reduce((a, x) => a + x.indices.length / 3, 0));
    }
  }
  shape.planJobs = jobs;
  shape.planContents = contents.size;
  shape.planTriangles = [...contents.values()].reduce((a, b) => a + b, 0);
  progress(`sheet ${sheetId}: ${JSON.stringify(shape)}`);
  const runs: Record<string, number>[] = [];
  for (let r = 0; r < REPS; r++) {
    const lap: Record<string, number> = {};
    let t = performance.now();
    const beyond = precomputeSectionBeyond(m, ids);
    lap.sectionBeyondMs = performance.now() - t;
    t = performance.now();
    const planProjections = precomputePlanProjections(m, ids);
    lap.planProjectionsMs = performance.now() - t;
    t = performance.now();
    const view3d = precomputeView3d(m, ids);
    lap.view3dMs = performance.now() - t;
    t = performance.now();
    const bytes = sheetsToPdf(m, ids, s.mastersForRender(), beyond, { issueBySheet: draftIssueContexts(useStore.getState().issues), planCut: false, planProjections, view3d });
    lap.pdfMs = performance.now() - t;
    lap.bytes = (bytes as Uint8Array).byteLength;
    runs.push(lap);
    progress(`print ${r + 1}/${REPS}: ${JSON.stringify(Object.fromEntries(Object.entries(lap).map(([k, v]) => [k, Math.round(v)])))}`);
  }
  console.log(JSON.stringify({ size: SIZE, shape, runs }, null, 2));
};

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
