// @vitest-environment jsdom
/**
 * The frozen commit pipeline (incremental scale, stage 3 review fix; design
 * section 7 rule 5): today's commit passes, finish compare and their write
 * helpers kept as separate copies in tests/oracle/frozenCommit, so the
 * reference commit (tests/oracle/referenceCommit.ts) shares no pass with the
 * store once stage 4 moves the passes onto a ModelWriter and stage 13 scopes
 * them.
 *
 * - every frozen file is pinned by content hash;
 * - the frozen files, and referenceCommit.ts, import from live src only types,
 *   pure geometry and the named read-only helpers listed here (each was read:
 *   it returns a value and writes nothing);
 * - today's live pipeline (src/core/commitPipeline.ts + shareUnchanged) equals
 *   the frozen one on every solver fixture, along its edit and later commits.
 */
import '../ui/indexedDBStub'; // must load before @state/store
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SceneModel } from '@core/index';
import { runCommitPasses } from '@core/commitPipeline';
import { shareUnchanged } from '@core/changeSet';
import { sameModelData } from './frozenCommit/changeSet';
import { SOLVER_FIXTURES } from './fixtures';
import { referenceCommit } from './referenceCommit';

const DIR = path.resolve(__dirname, 'frozenCommit');
/** sha256 of each frozen file (line endings normalised to LF). Update only with a deliberate oracle change, and say why in the build log. */
const FROZEN_HASHES: Record<string, string> = {
  'anchor.ts': 'd6f9253c9ae45cda59d3d7ac5172e314062d8769cd814d13a0c7fe97a62e3455',
  'changeSet.ts': '8d96ab0e9a9c71ab8dd5ce88f8337f757f98614754053fe37d6a1515c8f3024f',
  'commitPipeline.ts': '02f649346d9f94fa00f1b2f791c2455142a352a10e7d97db350b308c9cb69478',
  'glue.ts': 'c29fa28c4d58a90656395c8fbdc35f065b28ac4db21cd80cd4e07bd37f9ed794',
  'objectMembers.ts': '9180c59b742df01174b89a47cb44e5aaf8d294a782a621d1bef244e5acb3fa51',
  'openings.ts': '81158f534b31fb8aebb3e812eb9a18b35ac051fdb5451cbd512c557475e3fe4e', // v118: free openings skipped (deliberate)
  'parameters.ts': '77ca519ed85c207d4c7d162f9fb5354f4471df1ae574cc83a17ef647c2ec40ce',
  'stairsEdit.ts': '64af2e766f4c1b415cd8f53c0780b8eb0d78b9642916ceb0a21ed3f42fd7173c',
  'tags.ts': '80d39a85e8842c923c03f5d3b8318c07a2f8cca9be6b8269a87648779d0c4214',
  'wallHost.ts': 'd648a58c49b45e6c956d45a5ec21b69749ee67f96dfc25d4b06036ce749755c1',
  'writers.ts': '209c8d975ca8abe0319ff78a131ed46be9fd68d255a80a51f25c207d4e1c56e1',
};

const textOf = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

/** Every value (non-type) import of `file` that does not come from a frozen copy, as "spec: a,b". */
const liveValueImports = (file: string): string[] => {
  const out: string[] = [];
  for (const m of textOf(file).matchAll(/^import\s+(type\s+)?(\{[^}]*\}|[^'{]*)\s+from\s+'([^']+)'/gms)) {
    const spec = m[3];
    if (m[1] || spec.startsWith('./') || spec.startsWith('../frozenSolver') || spec.startsWith('./frozen')) continue;
    const names = m[2]
      .replace(/[{}]/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('type '))
      .sort();
    if (names.length) out.push(`${path.basename(file)} ${spec.replace('../../../src/', '@')}: ${names.join(',')}`);
  }
  return out;
};

describe('frozen commit pipeline copy', () => {
  it('is pinned by content hash', () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).sort();
    expect(files).toEqual(Object.keys(FROZEN_HASHES).sort());
    for (const f of files) expect(createHash('sha256').update(textOf(path.join(DIR, f))).digest('hex'), f).toBe(FROZEN_HASHES[f]);
  });

  it('imports from live src only types, pure geometry and the listed read-only helpers', () => {
    const live = Object.keys(FROZEN_HASHES).flatMap((f) => liveValueImports(path.join(DIR, f)));
    expect(live.sort()).toEqual([
      'glue.ts @core/model: makeId',
      'objectMembers.ts @core/group: defMemberIds',
      'objectMembers.ts @core/model: revolveEdgeIds',
      'openings.ts @core/geometry/vec2: length,sub',
      'stairsEdit.ts @core/stairs/registry: DEFAULT_STAIR_BUILDER,stairBuilder',
      'stairsEdit.ts @core/stairs/resolve: readStairSeed,stairSite',
      'wallHost.ts @core/model: wallThickness',
      'wallHost.ts @core/types: LEVEL_0_ID',
      'wallHost.ts @core/wall/outline: wallOffsets',
      'writers.ts @core/geometry/vec2: equals',
      'writers.ts @core/wall/segments: wallNodeDragSet',
    ]);
  });

  // The reference commit itself: every pass and the finish compare come from the frozen copies;
  // only the live solver (for `solver: 'current'`, the solver differential) is imported live.
  it('referenceCommit.ts runs only frozen passes', () => {
    expect(liveValueImports(path.resolve(__dirname, 'referenceCommit.ts'))).toEqual(['referenceCommit.ts @core/solver/resolve: linkViolations,resolveModel']);
  });
});

describe('today equals the frozen commit pipeline', () => {
  /** Live passes + live finish compare on a copy (what the store computes, minus the store). */
  const liveCommit = (before: SceneModel, edit: (d: SceneModel) => SceneModel) => {
    const r = runCommitPasses(before, edit(structuredClone(before)));
    if (r.refusal) return { refusal: r.refusal, model: before, unchanged: true };
    const shared = shareUnchanged(before, r.next);
    return { refusal: null, model: shared.same ? before : shared.model, unchanged: shared.same };
  };

  it('on every solver fixture: a settle, the edit and three later commits (live solver on both sides)', () => {
    let commits = 0;
    for (const build of SOLVER_FIXTURES) {
      const f = build();
      let m = f.model;
      for (const step of [(d: SceneModel) => d, f.edit, (d: SceneModel) => d, (d: SceneModel) => d, (d: SceneModel) => d]) {
        const live = liveCommit(m, step);
        const ref = referenceCommit(m, step, { solver: 'current' });
        expect(live.refusal).toBe(ref.refusal);
        expect(live.unchanged).toBe(ref.unchanged);
        expect(sameModelData(live.model, ref.model)).toBe(true);
        m = ref.model;
        commits++;
      }
    }
    expect(commits).toBe(SOLVER_FIXTURES.length * 5);
  });
});
