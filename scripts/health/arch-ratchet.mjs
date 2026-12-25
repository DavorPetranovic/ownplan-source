// Architecture ratchet: the arch-health numbers against scripts/health/arch-baseline.json, which may only go down.
// tests/architecture.test.ts runs it in CI. Exit 1 with the offending list when a number is over its limit.
// usage: node scripts/health/arch-ratchet.mjs            compare
//        npm run arch:lower                              write the numbers that went down
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const BASELINE = path.join(HERE, 'arch-baseline.json');

/** The two big files may grow by this much, so a feature is not blocked by a few lines. */
export const HEADROOM = { storeLines: 0.02, workerLines: 0.02 };
export const limitOf = (key, base) => Math.floor(base * (1 + (HEADROOM[key] ?? 0)));

const count = (v) => (Array.isArray(v) ? v.length : v);
/** One message per number over its limit, naming what is counted. */
export const overLimit = (metrics, baseline) =>
  Object.keys(baseline)
    .filter((k) => !(count(metrics[k]) <= limitOf(k, baseline[k])))
    .map((k) => {
      const list = Array.isArray(metrics[k]) ? metrics[k].map((x) => `\n    ${x}`).join('') : '';
      return `${k} ${count(metrics[k])}, limit ${limitOf(k, baseline[k])}${list}`;
    });
/** The baseline with every number that went down; nothing goes up. */
export const lowered = (metrics, baseline) =>
  Object.fromEntries(Object.entries(baseline).map(([k, v]) => [k, Math.min(v, count(metrics[k]))]));

export const readMetrics = () =>
  JSON.parse(execFileSync(process.execPath, [path.join(HERE, 'arch-health.mjs'), 'metrics'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 24 }));
export const readBaseline = () => JSON.parse(fs.readFileSync(BASELINE, 'utf8'));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const metrics = readMetrics();
  const baseline = readBaseline();
  for (const [k, v] of Object.entries(baseline)) console.log(`  ${k} ${count(metrics[k])}, baseline ${v}, limit ${limitOf(k, v)}`);
  const low = lowered(metrics, baseline);
  if (JSON.stringify(low) !== JSON.stringify(baseline)) {
    if (process.argv.includes('--lower')) fs.writeFileSync(BASELINE, `${JSON.stringify(low, null, 2)}\n`, 'utf8');
    console.log(process.argv.includes('--lower') ? '  baseline lowered' : '  below the baseline: npm run arch:lower');
  }
  const over = overLimit(metrics, baseline);
  if (over.length) {
    console.error(`over the architecture limit:\n  ${over.join('\n  ')}`);
    process.exit(1);
  }
}
