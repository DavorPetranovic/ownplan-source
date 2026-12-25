/**
 * scripts/health/schema-bump-check.mjs: a saved top-level key added, removed
 * or retyped without raising SCHEMA_VERSION fails; comments, formatting and
 * behaviour fixes in serialize.ts pass. The cases edit the real sources, so
 * the check also proves it can still read them.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkSchemaBump,
  sceneModelMembers,
  schemaVersion,
  serializeKeys,
  SERIALIZE_FILE,
  TYPES_FILE,
  type SchemaSource,
} from '../scripts/health/schema-bump-check.mjs';
import { emptyModel, SCHEMA_VERSION } from '@core/index';

const ROOT = path.join(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const BASE: SchemaSource = { types: read(TYPES_FILE), serialize: read(SERIALIZE_FILE) };

const swap = (text: string, from: string, to: string): string => {
  expect(text.split(from).length - 1, `"${from}" is in the source once`).toBe(1);
  return text.replace(from, () => to);
};
const TYPE_LINE = '  roofs?: Record<Id, Roof>;';
const KEY_LINE = '    stairs: m.stairs ?? {},';
const VERSION_LINE = `export const SCHEMA_VERSION = ${SCHEMA_VERSION};`;
const withType = (s: SchemaSource): SchemaSource => ({ ...s, types: swap(s.types, TYPE_LINE, `${TYPE_LINE}\n  ceilings?: Record<Id, Roof>;`) });
const withKey = (s: SchemaSource): SchemaSource => ({ ...s, serialize: swap(s.serialize, KEY_LINE, `${KEY_LINE}\n    ceilings: m.ceilings ?? {},`) });
const bumped = (s: SchemaSource, by = 1): SchemaSource => ({ ...s, types: swap(s.types, VERSION_LINE, `export const SCHEMA_VERSION = ${SCHEMA_VERSION + by};`) });
const check = (head: SchemaSource, tip?: SchemaSource) => checkSchemaBump({ base: BASE, tip, head });

describe('reading the real sources', () => {
  it('finds the version and every key a new model has', () => {
    expect(schemaVersion(BASE.types)).toBe(SCHEMA_VERSION);
    const members = [...sceneModelMembers(BASE.types)!.keys()];
    expect(members).toEqual(expect.arrayContaining(Object.keys(emptyModel())));
    // Today the load names every key of the interface, conditional ones included.
    expect([...serializeKeys(BASE.serialize)!].sort()).toEqual([...members].sort());
  });
});

describe('passes', () => {
  it('no change', () => {
    expect(check(BASE)).toEqual({ errors: [], changes: [], from: SCHEMA_VERSION, to: SCHEMA_VERSION });
  });

  it('comments and formatting', () => {
    const head = {
      types: swap(BASE.types, TYPE_LINE, '  // a note: ceilings?: Record<Id, Roof>;\n  roofs?:\n    Record<\n      Id, Roof // here too\n    >;'),
      serialize: swap(BASE.serialize, KEY_LINE, '    // ceilings: m.ceilings ?? {},\n    stairs:\n      m.stairs ?? /* none */ {},'),
    };
    expect(check(head)).toMatchObject({ errors: [], changes: [] });
  });

  it('another value for the same key, another migration, the same keys in another order', () => {
    let serialize = swap(BASE.serialize, KEY_LINE, '    stairs: keepStairs(m.stairs ?? { }),');
    serialize = swap(serialize, '  migrateStairSeeds(model);', '  migrateStairSeeds(model);\n  for (const s of Object.values(model.stairs ?? {})) Object.assign(s, { notAKey: 1 });');
    const types = swap(swap(BASE.types, `${TYPE_LINE}\n`, ''), '  stairs?: Record<Id, Stair>;', `  stairs?: Record<Id, Stair>;\n${TYPE_LINE}`);
    expect(check({ types, serialize })).toMatchObject({ errors: [], changes: [] });
  });

  it('a new key with a higher version', () => {
    expect(check(bumped(withKey(withType(BASE))))).toMatchObject({ errors: [], from: SCHEMA_VERSION, to: SCHEMA_VERSION + 1 });
  });

  it("a tree that only has the base ref's own new key", () => {
    const tip = bumped(withKey(withType(BASE)));
    expect(check(tip, tip).errors).toEqual([]);
    expect(check(BASE, tip).errors).toEqual([]);
  });
});

describe('fails', () => {
  it('a key added to SceneModel only, to the load only, or to both', () => {
    for (const head of [withType(BASE), withKey(BASE), withKey(withType(BASE))]) {
      const r = check(head);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]).toContain('"ceilings"');
      expect(r.errors[0]).toContain(`above ${SCHEMA_VERSION}`);
    }
  });

  it('a key written through a conditional spread', () => {
    const head = { ...BASE, serialize: swap(BASE.serialize, KEY_LINE, `${KEY_LINE}\n    ...(m.ceilings ? { ceilings: m.ceilings } : {}),`) };
    expect(check(head).errors[0]).toContain('normalizeModel now writes "ceilings"');
  });

  it('a key removed, made optional or retyped', () => {
    expect(check({ ...BASE, types: swap(BASE.types, `${TYPE_LINE}\n`, '') }).errors[0]).toContain('SceneModel lost "roofs"');
    expect(check({ ...BASE, types: swap(BASE.types, TYPE_LINE, '  roofs: Record<Id, Roof>;') }).errors[0]).toContain('"roofs" changed type');
    expect(check({ ...BASE, serialize: swap(BASE.serialize, `${KEY_LINE}\n`, '') }).errors[0]).toContain('no longer writes "stairs"');
  });

  it('a version that is lower, or that the base ref has taken since', () => {
    expect(check(bumped(withType(BASE), -1)).errors).toHaveLength(1);
    const tip = bumped(BASE);
    expect(check(bumped(withType(BASE)), tip).errors).toHaveLength(1);
    expect(check(bumped(withType(BASE), 2), tip).errors).toEqual([]);
  });

  it('a source it can no longer read', () => {
    expect(check({ ...BASE, serialize: 'export const x = 1;' }).errors[0]).toContain('update scripts/health/schema-bump-check.mjs');
    expect(check({ ...BASE, types: VERSION_LINE }).errors[0]).toContain('SceneModel');
  });
});

describe('the command', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  const write = (src: SchemaSource) => {
    for (const [f, text] of [[TYPES_FILE, src.types], [SERIALIZE_FILE, src.serialize]] as const) {
      const p = path.join(dir!, f);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    }
  };
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: dir!, stdio: 'pipe' });
  // The runner's own GitHub variables must not leak into a case.
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_') && k !== 'CI'));
  const runIn = (env: Record<string, string>, ...args: string[]) =>
    spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'health', 'schema-bump-check.mjs'), ...args], {
      cwd: dir!,
      encoding: 'utf8',
      env: { ...cleanEnv, ...env },
    });
  const run = (...args: string[]) => runIn({}, ...args);

  it('exits 0 and 1, reading the working tree against the named ref', { timeout: 60_000 }, () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-bump-'));
    git('init', '-q');
    write(BASE);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    expect(run('HEAD')).toMatchObject({ status: 0, stdout: expect.stringContaining('ok') });
    write(withKey(withType(BASE)));
    expect(run('HEAD')).toMatchObject({ status: 1, stderr: expect.stringContaining('SceneModel gained "ceilings"') });
    write(bumped(withKey(withType(BASE))));
    expect(run('HEAD')).toMatchObject({ status: 0, stdout: expect.stringContaining(`${SCHEMA_VERSION} -> ${SCHEMA_VERSION + 1}`) });
    expect(run('no-such-ref')).toMatchObject({ status: 1, stderr: expect.stringContaining('fetch it first') });
  });

  // On a push to main, origin/main is the pushed commit itself: comparing with
  // it checks nothing. The push's previous tip is the base there.
  it('on GitHub, takes the base from the event: the previous tip on a push, the target branch on a pull request', { timeout: 60_000 }, () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-bump-'));
    git('init', '-q');
    write(BASE);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const before = git('rev-parse', 'HEAD').toString().trim();
    write(withKey(withType(BASE)));
    git('commit', '-q', '-am', 'a key without a bump');
    // What actions/checkout leaves after a push: origin/main is the pushed commit.
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const event = path.join(dir, 'event.json');
    const push = (b: string) => {
      fs.writeFileSync(event, JSON.stringify({ before: b }));
      return { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event };
    };
    expect(runIn(push(before))).toMatchObject({ status: 1, stderr: expect.stringContaining('SceneModel gained "ceilings"') });
    // A base that is the commit under test compares nothing: fail, do not pass.
    expect(runIn(push(before), 'origin/main')).toMatchObject({ status: 1, stderr: expect.stringContaining('is the commit under test') });
    // The first push of a branch has no previous tip.
    expect(runIn(push('0'.repeat(40)))).toMatchObject({ status: 0, stdout: expect.stringContaining('no previous tip') });
    // A pull request into main: the base is origin/main.
    git('update-ref', 'refs/remotes/origin/main', before);
    const pr = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' };
    expect(runIn(pr)).toMatchObject({ status: 1, stderr: expect.stringContaining('SceneModel gained "ceilings"') });
    write(bumped(withKey(withType(BASE))));
    git('commit', '-q', '-am', 'bump');
    expect(runIn(push(before))).toMatchObject({ status: 0, stdout: expect.stringContaining(`${SCHEMA_VERSION} -> ${SCHEMA_VERSION + 1}`) });
  });
});
