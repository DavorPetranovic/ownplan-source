/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim extract of tagTargetPresent and pruneOrphanElementTags from src/core/annotation/annoKit.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
import type { SceneModel, TagTarget } from '../../../src/core/types';

/** Whether the element a tag names exists, by a record lookup only (cheap enough for every commit). */
export const tagTargetPresent = (m: SceneModel, t: TagTarget): boolean => {
  switch (t.kind) {
    case 'wall':
      return !!m.walls[t.id];
    case 'opening':
      return !!m.openings?.[t.id];
    case 'room':
      return !!m.rooms?.[t.id];
    case 'roof':
      return !!m.roofs?.[t.id];
    case 'stair':
      return !!m.stairs?.[t.id];
    case 'structural':
      return !!m.structuralMembers?.[t.id];
    default:
      return false;
  }
};

/**
 * Element tags whose element is gone leave with it: every commit runs this, so
 * the delete and its tags are one undo step and no invisible tag lingers.
 */
export const pruneOrphanElementTags = (m: SceneModel): SceneModel => {
  for (const [id, a] of Object.entries(m.annotations))
    if (a.kind === 'elementTag' && !(a.target && tagTargetPresent(m, a.target))) delete m.annotations[id];
  return m;
};
