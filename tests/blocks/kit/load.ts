/**
 * Fixture loading (design sections 5.1 and 5.2). Reads every committed
 * `tests/fixtures/blocks/<block>/**.json` (not heavy.lock.json), validates it,
 * keeps the requested tiers and port, and applies the held-out split:
 * fixtures whose `source.model` is held out are excluded from development
 * runs and included with `heldout: true` (verdict runs).
 *
 * Synchronous on purpose: tests are named from the fixture list when Vitest
 * collects the file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureErrors, type FixtureJson, type Tier } from './fixture';

/** Repo root (this file is tests/blocks/kit/load.ts). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** The block's committed fixture folder, tests/fixtures/blocks/<block>/. */
export const blockFixturesDir = (block: string): string => path.join(REPO_ROOT, 'tests', 'fixtures', 'blocks', block);

/**
 * Held-out fixtures (D25, design 5.2): `tests/fixtures/blocks/<block>/heldout/`, gitignored until the user
 * approves committing them. The folder has the block folder's own layout (`heldout/real/<model>/<site>/<hash8>.json`)
 * and fixture ids are relative to it, so a held-out fixture is a `real/` fixture like any other. Readers see it only
 * when they ask for held-out fixtures (verdict runs: lab:test --heldout); the committed corpus, its lints and the
 * root suite never read it.
 */
export const HELDOUT_DIR = 'heldout';
export const heldoutFixturesDir = (block: string, dir = blockFixturesDir(block)): string => path.join(dir, HELDOUT_DIR);

/**
 * Where fixture WRITERS (capture, harvest, robust) put a block's groups: the block folder, or its held-out folder
 * while CADD_FIXTURES_HELDOUT=1 (set only by `lab:capture -- <block> --heldout`). Readers use blockFixturesDir.
 */
export const fixturesDir = (block: string): string =>
  process.env.CADD_FIXTURES_HELDOUT === '1' ? heldoutFixturesDir(block) : blockFixturesDir(block);

/** Default held-out source groups (D25). */
export const DEFAULT_HELDOUT_MODELS: readonly string[] = ['repro:example-1'];

export interface LoadOptions {
  heldout?: boolean;
  heldoutModels?: readonly string[];
  /** Directory override (kit self-tests). */
  dir?: string;
}

/** JSON files under `dir`; the top-level held-out folder is skipped (it is a second root, read on request). */
const walkJson = (dir: string, top = true): string[] => {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!(top && e.name === HELDOUT_DIR)) out.push(...walkJson(abs, false));
    } else if (e.name.endsWith('.json') && e.name !== 'heavy.lock.json') out.push(abs);
  }
  return out;
};

const readRoot = (root: string, bad: string[], label = ''): FixtureJson[] => {
  const out: FixtureJson[] = [];
  for (const abs of walkJson(root)) {
    const relId = path.relative(root, abs).split(path.sep).join('/').replace(/\.json$/, '');
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (err) {
      bad.push(`${label}${relId}: ${(err as Error).message}`);
      continue;
    }
    const errs = fixtureErrors(raw, relId);
    if (errs.length) bad.push(`${label}${relId}: ${errs.join('; ')}`);
    else out.push(raw as FixtureJson);
  }
  return out;
};

/**
 * Every committed fixture of a block, validated, sorted by id; with `heldout`, the held-out folder too (ids must
 * not collide). Throws on any malformed file (a kit error, never an adapter's).
 */
export const readFixtures = (block: string, dir = blockFixturesDir(block), opts: { heldout?: boolean } = {}): FixtureJson[] => {
  const bad: string[] = [];
  const out = readRoot(dir, bad);
  if (opts.heldout) {
    const seen = new Set(out.map((f) => f.id));
    for (const fx of readRoot(heldoutFixturesDir(block, dir), bad, `${HELDOUT_DIR}/`)) {
      if (seen.has(fx.id)) bad.push(`${HELDOUT_DIR}/${fx.id}: the id of a committed fixture`);
      else out.push(fx);
    }
  }
  if (bad.length) throw new Error(`[kit/load] ${block}: ${bad.length} malformed fixture(s):\n${bad.join('\n')}`);
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
};

/** Ids of the fixtures in the block's held-out folder (empty without one). */
export const heldoutFixtureIds = (block: string, dir = blockFixturesDir(block)): Set<string> => {
  const bad: string[] = [];
  const ids = new Set(readRoot(heldoutFixturesDir(block, dir), bad).map((f) => f.id));
  if (bad.length) throw new Error(`[kit/load] ${block}: ${bad.length} malformed held-out fixture(s):\n${bad.join('\n')}`);
  return ids;
};

/**
 * The fixtures of a run: the requested tiers and port. Development runs drop every fixture whose source group is
 * held out (and never read the held-out folder); `heldout: true` (verdict runs) includes both.
 */
export const loadFixtures = (
  spec: { block: string; port: string; migrateFixture?(fx: FixtureJson): FixtureJson },
  tiers: readonly Tier[],
  opts: LoadOptions = {},
): FixtureJson[] => {
  const held = new Set(opts.heldoutModels ?? DEFAULT_HELDOUT_MODELS);
  const all = readFixtures(spec.block, opts.dir ?? blockFixturesDir(spec.block), { heldout: opts.heldout }).map((fx) =>
    fx.port === spec.port || !spec.migrateFixture ? fx : spec.migrateFixture(fx),
  );
  const wrongPort = all.filter((fx) => fx.port !== spec.port);
  if (wrongPort.length) throw new Error(`[kit/load] ${spec.block}: ${wrongPort.map((f) => `${f.id} is ${f.port}`).join(', ')}; the spec is ${spec.port} and has no migrateFixture`);
  return all.filter((fx) => tiers.includes(fx.tier) && (opts.heldout || !held.has(fx.source.model ?? '')));
};

/** Tiers from CADD_TIERS (`s,m`), else the mode's default. */
export const tiersFromEnv = (fallback: readonly Tier[]): Tier[] => {
  const env = process.env.CADD_TIERS;
  if (!env) return [...fallback];
  return env.split(',').map((t) => t.trim()).filter((t): t is Tier => ['s', 'm', 'l', 'xl'].includes(t));
};
