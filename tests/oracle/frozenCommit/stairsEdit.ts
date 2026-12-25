/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/stairs/edit.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The stair builders (fitToSite) and the stair seed readers stay live: they compute values and write nothing. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * Seed edits. A stair's parameters change through `setStairParams` and nowhere
 * else, so every caller (store, agents, scripts) gets the same builder gate.
 * The Stair tool's values for the next stair are a seed too and take the same
 * gate (`patchStairSeed`).
 */
import type { Id, SceneModel, Stair, StairParams } from '../../../src/core/types';
import { DEFAULT_STAIR_BUILDER, stairBuilder } from '../../../src/core/stairs/registry';
import { readStairSeed, stairSite } from '../../../src/core/stairs/resolve';
import type { StairSeed } from '../../../src/core/stairs/types';
import { sameModelData } from './changeSet';

/**
 * A params bag without its `undefined` entries. An option left `undefined` means
 * "not given": merged as is, it would overwrite the stored value and the builder's
 * `parse` would then read the hole as its default.
 */
export const definedParams = (p: StairParams | null | undefined): StairParams =>
  Object.fromEntries(Object.entries(p ?? {}).filter(([, v]) => v !== undefined));

/**
 * The builder gate of every seed edit: `patch` merged into `seed.params`, read by
 * the seed's builder and checked. null = refused. A seed lives on a stair record
 * (`setStairParams`) or in the Stair tool's values for the next stair, and both
 * go through here. Never mutates `seed`.
 */
export const patchStairSeed = (seed: StairSeed, patch: StairParams): StairSeed | null => {
  const b = stairBuilder(seed.builder);
  if (!b) return null; // unknown builder: its seed is never rewritten
  const stored: unknown = seed.params;
  // A stored value that is no bag at all (a string, a number, an array from a damaged
  // file) is unreadable and kept verbatim: there is nothing to merge a patch into.
  if (stored != null && (typeof stored !== 'object' || Array.isArray(stored))) return null;
  const base = (stored ?? {}) as StairParams; // absent / null: nothing stored, the builder's defaults apply
  const given = definedParams(patch);
  // A riser count the user picks stops the automatic count (v80), and a split
  // picked stops the automatic split of a turned stair, unless the same patch
  // says otherwise. Only builders that have the switch.
  const switches = b.defaults();
  if ('risersAuto' in switches && 'risers' in given && !('risersAuto' in given)) given.risersAuto = false;
  if ('splitAuto' in switches && 'split' in given && !('splitAuto' in given)) given.splitAuto = false;
  const next = b.parse({ ...base, ...given });
  if (!next || !b.valid(next)) return null;
  return { builder: seed.builder, params: { ...base, ...next } }; // keeps params keys a newer build wrote
};

/** A fresh seed of a registered builder (its defaults); null = this build does not have that builder. */
export const newStairSeed = (builderId: string = DEFAULT_STAIR_BUILDER): StairSeed | null => {
  const b = stairBuilder(builderId);
  return b ? { builder: b.id, params: b.defaults() } : null;
};

/**
 * A seed of another builder that keeps what the two builders share (width,
 * going, risers, the parts and their sizes): the new builder's defaults with
 * every shared key of `from` that its gate takes. A shared value the new
 * builder refuses (three risers for a turned stair) is left at its default.
 * null = this build does not have that builder.
 */
export const carryStairSeed = (from: StairSeed, builderId: string): StairSeed | null => {
  const fresh = newStairSeed(builderId);
  if (!fresh) return null;
  if (builderId === from.builder) return { builder: from.builder, params: { ...(from.params as StairParams) } };
  const src = readStairSeed(from);
  if (src.status !== 'ok') return fresh;
  const shared = Object.keys(fresh.params).filter((k) => k in src.builder.defaults());
  let seed = fresh;
  for (const k of shared) seed = patchStairSeed(seed, { [k]: src.params[k], ...(k === 'risers' ? { risersAuto: src.params.risersAuto } : {}) }) ?? seed;
  return seed;
};

/** A placed stair moved to another builder, keeping what the two share (`carryStairSeed`). Mutates `m`; false = no-op. */
export const setStairBuilder = (m: SceneModel, id: Id, builderId: string): boolean => {
  const s = m.stairs?.[id];
  if (!s || s.builder === builderId) return false;
  const next = carryStairSeed(s, builderId);
  if (!next) return false;
  m.stairs![id] = { ...s, builder: next.builder, params: next.params };
  return true;
};

/** The one validation path for a seed edit on a placed stair (store, agents, scripts). Mutates `m`; false = no-op. */
export const setStairParams = (m: SceneModel, id: Id, patch: StairParams): boolean => {
  const s = m.stairs?.[id];
  const next = s ? patchStairSeed(s, patch) : null;
  if (!s || !next) return false;
  m.stairs![id] = { ...s, params: next.params }; // every other key of the record rides along
  return true;
};

/**
 * Every stair's seed fitted to its site (v80): a builder value that follows the
 * stair height (the automatic riser count of 'basic') is written back, so plan,
 * print, snap and the editor, which read the stored params, all see it. The
 * store runs this on every commit, so a storey moved, a top relinked or a going
 * changed recounts the risers in the same undo step. Mutates `m`; returns
 * whether anything changed. A seed this build cannot read is left alone.
 */
export const fitStairsToSites = (m: SceneModel): boolean => {
  let changed = false;
  for (const [id, s] of Object.entries(m.stairs ?? {})) {
    const seed = readStairSeed(s);
    if (seed.status !== 'ok' || !seed.builder.fitToSite) continue;
    let next: StairParams | null;
    try {
      next = seed.builder.fitToSite(seed.params, stairSite(m, s));
    } catch {
      next = null;
    }
    if (!next || !seed.builder.valid(next)) continue;
    const params = { ...(s.params as StairParams), ...next };
    // Write only if different (identity spine): a stair already fitted to its
    // site keeps its record, so a no-op commit writes nothing here.
    if (sameModelData(s.params, params)) continue;
    m.stairs![id] = { ...s, params };
    changed = true;
  }
  return changed;
};

/**
 * The stair as drawn while a handle of the stair editor is dragged: the record
 * with the draft's parameters when the draft is for this stair, the record
 * itself (same object) otherwise. The draft is never stored on the model.
 */
export const stairWithDraft = (stair: Stair, draft: { id: Id; params: StairParams } | null): Stair =>
  draft && draft.id === stair.id ? { ...stair, params: draft.params } : stair;
