/**
 * One-model lens (K-01 / OM-02..05): the project reads as ONE model plus a
 * few project items, while the storage underneath stays per-Space.
 *
 * - The **host** is the first Space in `spaceOrder` that is a 2D+3D model and
 *   carries no editor or master flag (`space_model` in the demo). Its
 *   SceneModel is "the model": every view, folder, preset, sheet and issue set
 *   lives there.
 * - Every other Space is a **project item**, classified by its flags:
 *   2D-only Spaces are 2D drawings (OM-03 A), master Spaces are sheet
 *   templates, revolve, object and profile editors are definitions. A plain 2D+3D Space
 *   that is not the host (only older files have one) is listed as another
 *   model so nothing a file holds is ever hidden.
 *
 * Everything here is derived and stores nothing; `hostModelOf` is the reader
 * every documentation surface uses instead of the active `model`, so the
 * Navigator, export and (later) publish keep showing the model's views and
 * sheets while a 2D drawing or definition is open (A1).
 */
import type { Id, SceneModel, Space } from '../types';

/** What a project item is, by the Space flags under it. */
export type ProjectItemKind = 'drawing-2d' | 'sheet-template' | 'definition' | 'model';

/** One listed project item: the id is the Space id it stands for. */
export interface ProjectItem {
  id: Id;
  kind: ProjectItemKind;
  name: string;
  /** Definitions only: which editor opens it. */
  editor?: 'revolve' | 'object' | 'profile';
}

/** Project items grouped as the Navigator lists them. */
export interface ProjectItems {
  drawings2d: ProjectItem[];
  sheetTemplates: ProjectItem[];
  definitions: ProjectItem[];
  /** Plain 2D+3D Spaces other than the host (older files only). */
  otherModels: ProjectItem[];
}

/** The slice of store state the lens reads (structural, so core stays store-free). */
export interface LensState {
  spaces: Record<Id, Space>;
  spaceOrder: Id[];
  activeSpaceId: Id;
  model: SceneModel;
  inactiveSpaceData: Record<Id, { model: SceneModel } | undefined>;
}

/** Whether a Space can be the host model (a plain 2D+3D model). */
const isModelSpace = (sp: Space | undefined): boolean =>
  !!sp && sp.kind === '2d3d' && !sp.revolve && !sp.object && !sp.profile && !sp.master;

/**
 * The host Space id: the first plain 2D+3D Space in order. A project with none
 * (only possible in a hand-built file) falls back to the first Space, so every
 * caller always gets an id.
 */
export const hostSpaceIdOf = (s: Pick<LensState, 'spaces' | 'spaceOrder' | 'activeSpaceId'>): Id => {
  for (const id of s.spaceOrder) if (isModelSpace(s.spaces[id])) return id;
  return s.spaceOrder[0] ?? s.activeSpaceId;
};

/** True while the host model is the active one (no item open). */
export const isHostActiveOf = (s: Pick<LensState, 'spaces' | 'spaceOrder' | 'activeSpaceId'>): boolean =>
  s.activeSpaceId === hostSpaceIdOf(s);

/**
 * The host model whether it is active or parked. Parked, it is the copy
 * `switchSpace` left in `inactiveSpaceData`; that copy is current, because
 * edits only ever reach the active model.
 */
export const hostModelOf = (s: LensState): SceneModel => {
  const hostId = hostSpaceIdOf(s);
  if (hostId === s.activeSpaceId) return s.model;
  return s.inactiveSpaceData[hostId]?.model ?? s.model;
};

/** What item a Space stands for (the host, and any plain 2D+3D Space, reads as a model). */
export const itemKindOfSpace = (
  sp: Pick<Space, 'kind' | 'revolve' | 'object' | 'profile' | 'master'> | undefined,
): ProjectItemKind => {
  if (!sp) return 'model';
  if (sp.master) return 'sheet-template';
  if (sp.revolve || sp.object || sp.profile) return 'definition';
  if (sp.kind === '2d') return 'drawing-2d';
  return 'model';
};

/** Whether an item kind has a 3D view (a 2D drawing and a sheet template do not). */
export const itemHas3D = (kind: ProjectItemKind | null): boolean =>
  kind !== 'drawing-2d' && kind !== 'sheet-template';

/** Every project item, grouped, in `spaceOrder`. Stores nothing. */
export const projectItemsOf = (s: Pick<LensState, 'spaces' | 'spaceOrder' | 'activeSpaceId'>): ProjectItems => {
  const out: ProjectItems = { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] };
  const hostId = hostSpaceIdOf(s);
  for (const id of s.spaceOrder) {
    const sp = s.spaces[id];
    if (!sp || id === hostId) continue;
    const kind = itemKindOfSpace(sp);
    const item: ProjectItem = { id, kind, name: sp.name };
    if (kind === 'drawing-2d') out.drawings2d.push(item);
    else if (kind === 'sheet-template') out.sheetTemplates.push(item);
    else if (kind === 'definition') out.definitions.push({ ...item, editor: sp.object ? 'object' : sp.profile ? 'profile' : 'revolve' });
    else out.otherModels.push(item);
  }
  return out;
};

/** The item open in the work area, or null while the host model is. */
export const openItemOf = (
  s: Pick<LensState, 'spaces' | 'spaceOrder' | 'activeSpaceId'>,
): { kind: ProjectItemKind; id: Id } | null => {
  if (isHostActiveOf(s)) return null;
  return { kind: itemKindOfSpace(s.spaces[s.activeSpaceId]), id: s.activeSpaceId };
};

/** The breadcrumb section label for an item kind (neutral vocabulary). */
export const ITEM_KIND_LABELS: Record<ProjectItemKind, string> = {
  'drawing-2d': '2D drawings',
  'sheet-template': 'Sheet templates',
  definition: 'Objects',
  model: 'Other models',
};
