/**
 * Write a seeded stress project (PLAT-STRESS) as a model save.
 *
 *   npx vite-node scripts/stress/generate.ts -- --size medium [--seed 1] [--out stress/out]
 *   npm run stress:generate -- --size large
 *   npm run stress:generate -- --size large --scale 10        (stage 17: writes large-x10.json)
 *
 * Writes <out>/<size>.json (serializeModel output, a single-model save the app
 * loads through File > Open or loadJson) and prints the census and the file
 * size, with a progress line per storey. The core generator is
 * src/core/stress/generate.ts; the catalog doors, windows and objects come
 * from src/state/stress/catalog.ts.
 *
 * --scale N (stage 17) repeats the project as a campus of N sites
 * (core/stress/replicate.ts) and writes <size>-x<N>.json. A save too big for
 * one string (100x of large) is written as a stage 14 parts frame instead,
 * <size>-x<N>.frame, which the measuring scripts read back part by part.
 */
import fs from 'node:fs';
import path from 'node:path';
import { serializeModel, type SceneModel } from '@core/index';
import { stressCensus, STRESS_SIZES, type StressSize } from '@core/stress/generate';
import { stressLinkCensus } from '@core/stress/linkCoverage';
import { replicateModel } from '@core/stress/replicate';
import { encodeSaveFrame, splitSave } from '@core/persistence/saveParts';
import { generateStressProject } from '@state/stress/catalog';

const args = process.argv.slice(2).filter((a) => a !== '--');
const opt = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const size = opt('size', 'medium') as StressSize;
if (!(size in STRESS_SIZES)) {
  console.error(`Unknown --size "${size}". Sizes: ${Object.keys(STRESS_SIZES).join(', ')}.`);
  process.exit(1);
}
const seed = Number(opt('seed', '1'));
if (!Number.isInteger(seed)) {
  console.error(`--seed must be an integer, got "${opt('seed', '')}".`);
  process.exit(1);
}
const scale = Number(opt('scale', '1'));
if (!Number.isInteger(scale) || scale < 1) {
  console.error(`--scale must be a positive integer, got "${opt('scale', '')}".`);
  process.exit(1);
}
const outDir = path.resolve(opt('out', path.join('stress', 'out')));

const t0 = performance.now();
const elapsed = (): string => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
console.log(`stress: generating ${size} (seed ${seed})${scale > 1 ? `, ${scale} sites` : ''}`);
const progress = (step: string, done: number, total: number) => {
  console.log(`  ${step} ${done}/${total} (${Math.round((done / total) * 100)}%), ${elapsed()}`);
};

const main = async () => {
  let model: SceneModel = generateStressProject(size, seed, progress);
  console.log(`  model built, ${elapsed()}`);
  if (scale > 1) {
    model = replicateModel(model, scale, { onProgress: (d, t) => progress('copies', d, t) });
    console.log(`  campus built, ${elapsed()}`);
  }
  const name = `${size}${scale > 1 ? `-x${scale}` : ''}`;
  fs.mkdirSync(outDir, { recursive: true });

  let bytes: number;
  let file: string;
  try {
    const json = serializeModel(model);
    file = path.join(outDir, `${name}.json`);
    fs.writeFileSync(file, json);
    bytes = Buffer.byteLength(json);
  } catch (e) {
    // Past V8's longest string: write the stage 14 parts frame (no model-sized string).
    if (!(e instanceof RangeError)) throw e;
    console.log(`  ${String(e)}: writing a parts frame instead, ${elapsed()}`);
    const project = {
      format: 'cad-d-project',
      version: model.version,
      activeSpaceId: 's1',
      spaceOrder: ['s1'],
      spaces: { s1: { id: 's1', name: 'Model', kind: '2d3d' } },
      models: { s1: model },
    };
    const frame = await encodeSaveFrame(await splitSave(project));
    file = path.join(outDir, `${name}.frame`);
    fs.writeFileSync(file, frame);
    bytes = frame.length;
  }

  const census = stressCensus(model);
  const width = Math.max(...Object.keys(census).map((k) => k.length));
  console.log('census:');
  for (const [k, v] of Object.entries(census)) console.log(`  ${k.padEnd(width)}  ${v}`);
  const links = stressLinkCensus(model);
  const lw = Math.max(...Object.keys(links).map((k) => k.length));
  console.log('link coverage:');
  for (const [k, v] of Object.entries(links)) console.log(`  ${k.padEnd(lw)}  ${v}`);
  const records = Object.values(model as unknown as Record<string, unknown>).reduce<number>(
    (a, t) => a + (t && typeof t === 'object' && !Array.isArray(t) ? Object.keys(t).length : 0),
    0,
  );
  console.log(`records ${records}`);
  console.log(`wrote ${file}: ${bytes} bytes (${(bytes / 1024 / 1024).toFixed(2)} MB), ${elapsed()}`);
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
