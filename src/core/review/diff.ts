/**
 * Touched-id diff between two model snapshots — the payload of an
 * `ActionEvent` (see ./types.ts). Content-based on purpose: `commit()`
 * structured-clones the whole model before transforming it, so object
 * identity differs for EVERY record each commit and reference-diffing would
 * report everything as changed. Cost is ~two JSON serialisations of the
 * model per commit — comparable to the clone+resolve work commit() already
 * does — and the capture is off by default (`state/actionLog.ts:
 * enableActionLog`), so tests and un-instrumented sessions pay nothing.
 */

import type { SceneModel } from '../types';

/**
 * Every object-valued top-level `SceneModel` field is treated as a keyed
 * table generically — genuinely everything except `version` (a number,
 * filtered by the shape check) is one: even `projectInfo` is
 * `Record<Id, ProjectInfoEntry>`, and `renovationStyles`' keys are the three
 * status names, which diff just as meaningfully ("the demolition style
 * changed"). Tables added by future schema versions are covered without
 * touching this file.
 */
const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Per-table ids added, removed, or content-changed between `prev` and
 * `next`. Tables with no changes are omitted; an empty result means the
 * commit was a geometric no-op.
 */
export const diffModelIds = (prev: SceneModel, next: SceneModel): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  const p = prev as unknown as Record<string, unknown>;
  const n = next as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(p), ...Object.keys(n)])) {
    const pv = p[key];
    const nv = n[key];
    if (!isTable(pv) && !isTable(nv)) continue;
    const pTable = isTable(pv) ? pv : {};
    const nTable = isTable(nv) ? nv : {};
    const ids: string[] = [];
    for (const id of new Set([...Object.keys(pTable), ...Object.keys(nTable)])) {
      const a = pTable[id];
      const b = nTable[id];
      if (a === undefined || b === undefined) {
        ids.push(id); // added or removed
      } else if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) {
        ids.push(id);
      }
    }
    if (ids.length > 0) out[key] = ids;
  }
  return out;
};
