/**
 * Shared types for the Zustand **slices pattern** (P0). The store is one store
 * assembled from many *slice creators* — each a `(set, get, commit) => partial`
 * function that owns one command/domain family. They all share the same `set` /
 * `get` (typed against the whole `AppState`) so cross-slice `get().otherAction()`
 * calls keep working exactly as in the monolithic store; `commit` (the
 * apply-transform → resolve → push-history helper) is injected so every
 * model-editing slice records history identically.
 *
 * `AppState` and the per-command `*State` interfaces stay defined+exported from
 * [`store.ts`](../store.ts) (so external imports like `PaletteState` are
 * unaffected); we import them here as **types only** — that cycle is erased at
 * compile time.
 */
import type { Id, SceneModel } from '@core/index';
import type { AppState } from '../store';

/** The store's `set`: a partial state patch, or an updater over the full state. */
export type StoreSet = (
  partial: Partial<AppState> | ((s: AppState) => Partial<AppState>),
  replace?: false,
) => void;

/** The store's `get`: the whole composed `AppState`. */
export type StoreGet = () => AppState;

/**
 * Apply a pure model transform, re-solve, and push onto undo history. The
 * optional `label` names the action for the P1 trajectory log
 * (`state/actionLog.ts`) — unlabeled commits are recorded as 'unlabeled';
 * slices adopt labels incrementally. `opts.unhosted` names new wall-mount
 * objects this commit must not host yet (a placement whose drag follows).
 * `opts.history: false` (incremental scale stage 4) is a history-less commit:
 * the change goes through the pipeline and emits its ChangeSet, but records no
 * undo step and leaves the redo list as it is (Space trace cleanup, the
 * parameter carry on a Space switch). With `passes: true` (stage 12) a
 * history-less commit still runs the commit passes and sets the warnings:
 * the resolve of the incoming Space's parameter-driven geometry on a switch.
 * `opts.coalesceKey` (stage 11) merges this commit into the undo step the
 * previous commit with the same key made, while nothing else happened since
 * and within a short window (state/gesture.ts): a slider's keyboard steps.
 * A commit made inside `inGesture` (a slider or scrub tick) is a live
 * preview: no undo step until the gesture ends (state/gesture.ts).
 */
export type CommitOptions = { unhosted?: readonly Id[]; history?: boolean; coalesceKey?: string; passes?: boolean };
export type Commit = (transform: (m: SceneModel) => SceneModel, label?: string, opts?: CommitOptions) => void;

/**
 * A slice creator. `T` is the portion of `AppState` this slice contributes
 * (use `Pick<AppState, …>`); the root `create<AppState>` call type-checks that
 * the spread of every slice covers `AppState` exactly.
 */
export type StoreSlice<T> = (set: StoreSet, get: StoreGet, commit: Commit) => T;
