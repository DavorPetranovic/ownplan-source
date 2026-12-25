/**
 * Edits to the model's documentation (its one view list, folders, presets)
 * while another Space is open (v115: a 2D drawing's views live in the model's
 * list). With the model open it is an ordinary commit. With a drawing or
 * another item open, the model is parked: the op runs on a copy of it and the
 * copy replaces it with its own undo step on the model's history, there when
 * the model is open again (the `setDefaultTemplate` precedent). Undo inside
 * the open drawing does not take it back.
 */
import { cloneData } from '@core/cloneData';
import { hostModelOf, hostSpaceIdOf, isHostActiveOf, viewContentModelOf, viewOf, viewResolveModel, type Id, type SceneModel } from '@core/index';
import type { AppState } from '../store';
import { MAX_HISTORY } from './history';
import type { Commit, StoreGet, StoreSet } from './types';

/**
 * Run `op` on the model's documentation and record it once. On the parked
 * model a refused op (false or null) records nothing; its value comes back
 * either way.
 */
export const commitOnHost = <T>(
  get: StoreGet,
  set: StoreSet,
  commit: Commit,
  label: string,
  op: (m: SceneModel) => T,
): T => {
  const s = get();
  // No Spaces (a slice test harness): the open model is the model.
  if (!s.spaceOrder || isHostActiveOf(s)) {
    // Callers that can refuse probe first (the doc slice's tryCommit).
    let out!: T;
    commit((m) => {
      out = op(m);
      return m;
    }, label);
    return out;
  }
  const hostId = hostSpaceIdOf(s);
  const parked = s.inactiveSpaceData[hostId];
  if (!parked) return false as T;
  const next = cloneData(parked.model);
  const out = op(next);
  if (out === false || out === null) return out;
  set({
    inactiveSpaceData: {
      ...s.inactiveSpaceData,
      [hostId]: {
        ...parked,
        model: next,
        history: { past: [...parked.history.past, parked.model].slice(-MAX_HISTORY), future: [] },
      },
    },
  });
  return out;
};

/**
 * The model a view op runs on: the model's documentation, with a 2D drawing
 * view's own content (its layers, layer presets, renovation filters) laid
 * under it. The op's writes to views, folders and view presets land on the
 * model's own objects (the overlay shares them).
 */
const opModel = (s: AppState, viewId: Id | null, m: SceneModel): SceneModel => {
  const view = viewId ? viewOf(s, viewId) : undefined;
  const content = view?.itemId ? viewContentModelOf(s, view) : null;
  return content ? viewResolveModel(content, m) : m;
};

/**
 * `commitOnHost` for an op on one view (or a preset made from one): a 2D
 * drawing's view resolves its layers against its drawing, so baking, Update
 * view and a layer preset pick keep the drawing's layers. With the model
 * open, a refused op (probed on a copy) records nothing.
 */
export const commitOnView = <T>(
  get: StoreGet,
  set: StoreSet,
  commit: Commit,
  label: string,
  viewId: Id | null,
  op: (m: SceneModel) => T,
): T => {
  const s = get();
  if (!s.spaceOrder || isHostActiveOf(s)) {
    const probe = op(opModel(s, viewId, cloneData(s.model)));
    if (probe === false || probe === null) return probe;
  }
  return commitOnHost(get, set, commit, label, (m) => op(opModel(s, viewId, m)));
};

/**
 * Edit one view where it lives: the model's view list holds every model and
 * 2D drawing view; a view only the open item holds (an editor's own) is
 * edited there, as before.
 */
export const commitView = <T>(
  get: StoreGet,
  set: StoreSet,
  commit: Commit,
  label: string,
  viewId: Id,
  op: (m: SceneModel) => T,
): T => {
  const s = get();
  if (!s.spaceOrder || isHostActiveOf(s) || hostModelOf(s).views[viewId]) return commitOnHost(get, set, commit, label, op);
  let out!: T;
  commit((m) => {
    out = op(m);
    return m;
  }, label);
  return out;
};
