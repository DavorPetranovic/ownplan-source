/**
 * Deep copy of model data, safe inside a commit's copy-on-write draft
 * (incremental scale, stage 4).
 *
 * The store's commit runs the user's transform on a Mutative draft: the model
 * and every record the transform reads are Proxies. `structuredClone` refuses
 * a Proxy (DataCloneError), so code a transform calls copies model data through
 * `cloneData` instead. Outside a draft it is exactly `structuredClone`. While a
 * draft is open the store installs an unwrap step (store.ts) that replaces each
 * draft in the value by a plain snapshot of its current state first.
 *
 * src/core must not import src/state (or the draft library): the store hands
 * the unwrap step in.
 */
let unwrap: (<T>(v: T) => T) | null = null;

/** Install (or with null, remove) the draft unwrap step. The store's commit only. */
export const setCloneUnwrap = (f: (<T>(v: T) => T) | null): void => {
  unwrap = f;
};

/** structuredClone for model data, also when `v` is or holds a commit draft. */
export const cloneData = <T>(v: T): T => structuredClone(unwrap ? unwrap(v) : v);

let snapshot: (<T>(v: T) => T) | null = null;

/** Install (or with null, remove) the draft snapshot step. The store's commit only. */
export const setReadSnapshot = (f: (<T>(v: T) => T) | null): void => {
  snapshot = f;
};

/**
 * A plain snapshot of `v` for read-only work inside a commit's transform: a
 * draft comes back as its current state (the base objects where the
 * transform wrote nothing, so it costs the written part), anything else as
 * itself. Reading through a draft creates a Proxy per object touched, which
 * makes heavy read-only geometry (polygon unions over a storey) several times
 * slower; such work takes the snapshot first. Never write into the result.
 */
export const readSnapshot = <T>(v: T): T => (snapshot ? snapshot(v) : v);
