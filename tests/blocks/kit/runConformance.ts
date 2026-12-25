/**
 * The conformance harness (design section 5.9).
 *
 * strict  production adapters, in-process, tiers s + m; asserts: an expect-ok
 *         fixture must `pass`, a may-fail one `pass` or `graceful`; a fixture with
 *         `knownDefect[<adapter id>]` runs as `it.fails` (fixing the defect fails
 *         the test, which prompts removing the entry). Silent: the reporter is
 *         the progress.
 * measure every candidate through the lab's Runner (worker host); records
 *         outcomes, never asserts; writes lab/results/<block>/<run>-conformance.json
 *         and progress lines (stdout and .progress.log beside the results, flushed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyAdapter } from '@core/blocks/port';
import type { PortSpec, Runner, RunnerSource } from './port-spec';
import type { Tier } from './fixture';
import { loadFixtures, readFixtures, REPO_ROOT, tiersFromEnv } from './load';
import { explain, type OutcomeRecord } from './outcome';
import { runOne, type RunOneOptions } from './runOne';

export { runOne, type RunOneOptions } from './runOne';

export type Mode = 'strict' | 'measure';

export interface ConformanceOptions {
  tiers?: readonly Tier[];
  heldoutModels?: readonly string[];
  /** Per-call deadline handed to the runner (in-process runners cannot enforce it). */
  deadlineMs?: number;
  /** Membership samples in the joint bbox: 256 strict, 4,096 lab. */
  samples?: number;
  /** Pieces per MultiPoly that get 16 stratified samples: 64 strict, unlimited lab. */
  pieceSampleCap?: number;
  /** Fixture directory override (kit self-tests). */
  dir?: string;
}

// ---------- progress and results (measure mode) ----------

/** Beside the results (writeResults' rule): a scratch run with CADD_RESULTS_DIR writes nothing under lab/results/. */
const PROGRESS_LOG = process.env.CADD_PROGRESS_LOG ?? path.join(process.env.CADD_RESULTS_DIR ?? path.join(REPO_ROOT, 'lab', 'results'), '.progress.log');

const progress = (block: string, id: string, done: number, total: number, ms: number, item: string, state: { decile: number; at: number }): void => {
  const pct = total ? Math.floor((100 * done) / total) : 100;
  const decile = Math.floor(pct / 10);
  if (done !== total && decile === state.decile && Date.now() - state.at < 15_000) return;
  state.decile = decile;
  state.at = Date.now();
  const line = `[${block}] ${id} ${done}/${total} (${pct}%) ${(ms / 1000).toFixed(1)}s ${item}`;
  process.stdout.write(`${line}\n`);
  try {
    fs.mkdirSync(path.dirname(PROGRESS_LOG), { recursive: true });
    fs.appendFileSync(PROGRESS_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* best effort: stdout carries the same line */
  }
};

const runName = (): string => {
  if (process.env.CADD_RUN_ID) return process.env.CADD_RUN_ID;
  const d = new Date();
  const yymmdd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  let sha = 'nogit';
  try {
    sha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {
    /* outside a checkout */
  }
  return `${yymmdd}-${sha}`;
};

/**
 * Measure-mode results: the records and each runner's claimed caps (Infinity is written as the string "Infinity").
 * lab/results/<block>/<run>-conformance.json; CADD_RESULTS_DIR is one directory for every block, so there the name
 * carries the block, <run>-<block>-conformance.json (the rule of lab/score/run.ts resultName).
 */
export const writeResults = (block: string, records: readonly OutcomeRecord[], caps: Record<string, object> = {}): string => {
  const shared = process.env.CADD_RESULTS_DIR;
  const dir = shared ?? path.join(REPO_ROOT, 'lab', 'results', block);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, shared ? `${runName()}-${block}-conformance.json` : `${runName()}-conformance.json`);
  const json = JSON.stringify({ schema: 'cadd-block-conformance/1', block, caps, records }, (_k, v: unknown) => (v === Infinity ? 'Infinity' : v), 1);
  fs.writeFileSync(file, `${json}\n`);
  return file;
};

// ---------- the suite ----------

export const runConformance = <A extends AnyAdapter, In, Out>(
  spec: PortSpec<A, In, Out>,
  source: RunnerSource<In, Out>,
  mode: Mode,
  options: ConformanceOptions = {},
): void => {
  const tiers = options.tiers ?? tiersFromEnv(mode === 'strict' ? ['s', 'm'] : ['s', 'm', 'l']);
  const heldout = process.env.CADD_HELDOUT === '1';
  const fixtures = loadFixtures(spec, tiers, { heldout, heldoutModels: options.heldoutModels, dir: options.dir });
  const everything = new Map(readFixtures(spec.block, options.dir, { heldout }).map((f) => [f.id, f]));
  const runOpts: RunOneOptions = {
    deadlineMs: options.deadlineMs ?? (mode === 'strict' ? 30_000 : 2_000),
    ctx: { samples: options.samples ?? (mode === 'strict' ? 256 : 4_096), pieceSampleCap: options.pieceSampleCap ?? (mode === 'strict' ? 64 : Infinity) },
    baseOf: (id) => everything.get(id),
  };
  const records: OutcomeRecord[] = [];
  const runners = new Map<string, Runner<In, Out>>();
  const t0 = performance.now();
  const shown = { decile: -1, at: 0 };

  beforeAll(async () => {
    for (const r of await source.create()) runners.set(r.id, r);
    const missing = source.ids.filter((id) => !runners.has(id));
    if (missing.length) throw new Error(`[kit] ${spec.block}: runners not created: ${missing.join(', ')}`);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([...runners.values()].map((r) => r.close()));
    if (mode === 'measure') writeResults(spec.block, records, Object.fromEntries([...runners].map(([id, r]) => [id, r.caps])));
  });

  for (const id of source.ids) {
    describe(`${spec.port} · ${id}`, () => {
      for (const fx of fixtures) {
        const known = mode === 'strict' && fx.knownDefect[id] ? fx.knownDefect[id] : null;
        const test = known ? it.fails : it;
        test(known ? `${fx.id} [knownDefect ${known}]` : fx.id, async (ctx) => {
          const runner = runners.get(id) as Runner<In, Out>;
          const rec = await runOne(spec, runner, fx, runOpts);
          records.push(rec);
          if (mode === 'measure') {
            progress(spec.block, id, records.length, fixtures.length * source.ids.length, performance.now() - t0, fx.id, shown);
            return; // lab: record, never assert outcomes
          }
          if (rec.class === 'skipped-cap') return ctx.skip();
          if (fx.expect === 'ok') expect(rec.class, explain(rec)).toBe('pass');
          else expect(['pass', 'graceful'], explain(rec)).toContain(rec.class);
        });
      }
    });
  }
};
