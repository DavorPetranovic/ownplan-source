/**
 * The held-out folder (D25, design 5.2): tests/fixtures/blocks/<block>/heldout/ is gitignored, has the block
 * folder's own layout and is read only on request (verdict runs), so the committed corpus, its lints and the root
 * suite never depend on it. Fixture writers go there while CADD_FIXTURES_HELDOUT=1 (lab:capture --heldout).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureText, type FixtureJson } from './fixture';
import { blockFixturesDir, fixturesDir, heldoutFixtureIds, heldoutFixturesDir, loadFixtures, readFixtures } from './load';

const fixture = (over: Partial<FixtureJson>): FixtureJson => ({
  fixture: 1,
  port: 'polygon-boolean-2d@1',
  id: 'robust/degenerate/a',
  tier: 's',
  tags: [],
  source: { kind: 'hand' },
  expect: 'ok',
  requires: [],
  truths: {},
  tolerance: {},
  knownDefect: {},
  input: { subject: [], clip: [] },
  ...over,
});
const write = (root: string, fx: FixtureJson) => {
  const f = path.join(root, ...`${fx.id}.json`.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, fixtureText(fx));
};
const saved = process.env.CADD_FIXTURES_HELDOUT;
afterEach(() => {
  if (saved === undefined) delete process.env.CADD_FIXTURES_HELDOUT;
  else process.env.CADD_FIXTURES_HELDOUT = saved;
});

describe('kit held-out folder', () => {
  it('is read only on request, with ids relative to it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadd-heldout-'));
    try {
      write(dir, fixture({ id: 'robust/degenerate/a' }));
      const held = fixture({ id: 'real/repro-example-1/site/12345678', tags: ['real'], source: { kind: 'model', model: 'repro:example-1' } });
      write(heldoutFixturesDir('x', dir), held);
      const s = { block: 'x', port: 'polygon-boolean-2d@1' };
      expect(readFixtures('x', dir).map((f) => f.id)).toEqual(['robust/degenerate/a']);
      expect(readFixtures('x', dir, { heldout: true }).map((f) => f.id)).toEqual([held.id, 'robust/degenerate/a']);
      expect(loadFixtures(s, ['s'], { dir }).map((f) => f.id)).toEqual(['robust/degenerate/a']);
      expect(loadFixtures(s, ['s'], { dir, heldout: true }).map((f) => f.id)).toEqual([held.id, 'robust/degenerate/a']);
      expect([...heldoutFixtureIds('x', dir)]).toEqual([held.id]);
      // An id that collides with a committed fixture is a kit error.
      write(heldoutFixturesDir('x', dir), fixture({ id: 'robust/degenerate/a' }));
      expect(() => readFixtures('x', dir, { heldout: true })).toThrow(/the id of a committed fixture/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writers go to it only while CADD_FIXTURES_HELDOUT=1; readers never move', () => {
    delete process.env.CADD_FIXTURES_HELDOUT;
    expect(fixturesDir('polygon-boolean-2d')).toBe(blockFixturesDir('polygon-boolean-2d'));
    process.env.CADD_FIXTURES_HELDOUT = '1';
    expect(fixturesDir('polygon-boolean-2d')).toBe(path.join(blockFixturesDir('polygon-boolean-2d'), 'heldout'));
    expect(heldoutFixturesDir('polygon-boolean-2d')).toBe(fixturesDir('polygon-boolean-2d'));
  });

  it('is gitignored for every block', () => {
    const ignore = fs.readFileSync(path.join(blockFixturesDir('x'), '..', '..', '..', '..', '.gitignore'), 'utf8');
    expect(ignore.split(/\r?\n/)).toContain('tests/fixtures/blocks/*/heldout/');
  });
});
