/**
 * What the 3D view draws for typed wall openings (v81, doors and windows as
 * object types), without React or Three.js (tested in node): which openings
 * are visible, the LOCAL parts of each (shared by every opening of the same
 * type and size), the placement that puts them in the wall hole, and the
 * signature the drawn body depends on.
 *
 * A hosted opening has no layer or renovation status of its own: it follows
 * its wall. A free one (v118) carries its own. An untyped opening draws
 * nothing here (the wall cut is the hole).
 *
 * Opening lines (v81): each operable panel carries its two lines (or a
 * slider's arrow) on both faces, in the convention the 3D view's settings
 * name, moved with the panel to where the opening's own OpenAngle and
 * OpenSlide put it (openingObjects/motion.ts).
 */
import {
  evaluateOpeningTypeTraced,
  paintOpeningParts,
  parameterSignature,
  type OpeningMotion,
  type OpeningObjectType,
  type ParamReads,
  isLayerHidden,
  isRenoHidden,
  openingHostFrame,
  openingLines3dLocal,
  openingTypeMotion,
  projectOpeningLines,
  type Id,
  type OpeningHostFrame,
  type OpeningLinesMode,
  type OpeningPart,
  type RenoContext,
  type SceneModel,
  type WallOpening,
  isFreeOpening,
} from '@core/index';

/** One typed opening as the 3D view draws it. */
export interface OpeningItem3d {
  id: Id;
  /** The host wall; absent for a free opening (v118). */
  wallId?: Id;
  /** Everything the drawn body depends on; equal strings mean an equal body in an equal place. */
  bodyKey: string;
  /** Local parts in the object frame. Shared and cached: never mutate. */
  parts: OpeningPart[];
  /** The opening lines convention `lines` is drawn in. */
  linesMode: OpeningLinesMode;
  /** Opening lines as local segment pairs [x0, y0, z0, x1, y1, z1, ...] (empty when off or nothing operates). Shared: never mutate. */
  lines: Float32Array;
  /** Group transform: world = T(position) * Rz(rotation[2]) * S(scale) * local. */
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

/**
 * The typed openings the 3D view draws: wall present, not on a hidden layer and
 * not hidden by the renovation filter or the Navigator eye. A free opening is
 * judged by its own layer, status and eye.
 */
export const visibleOpenings3d = (
  model: Pick<SceneModel, 'openings' | 'openingTypes' | 'walls'>,
  reno: RenoContext | null,
  hiddenLayerIds: Record<Id, boolean>,
): WallOpening[] =>
  Object.values(model.openings ?? {}).filter((o) => {
    if (!o.typeId || !model.openingTypes?.[o.typeId]) return false;
    if (isFreeOpening(o)) return !isLayerHidden(o.layerId, hiddenLayerIds) && !isRenoHidden(o, reno);
    const wall = model.walls[o.wallId];
    if (!wall) return false;
    return !isLayerHidden(wall.layerId, hiddenLayerIds) && !isRenoHidden(wall, reno);
  });

/** The group transform of a host frame (see {@link OpeningItem3d.position}). */
export const openingPlacement3d = (
  f: OpeningHostFrame,
): Pick<OpeningItem3d, 'position' | 'rotation' | 'scale'> => ({
  position: [f.origin[0], f.origin[1], f.sillZ],
  rotation: [0, 0, f.angle],
  scale: [f.scale[0], f.scale[1], 1],
});

/** The body key of a typed opening whose evaluation read `reads` (incremental scale stage 6: only those parameters' values). */
const bodyKeyOf = (type: OpeningObjectType, f: OpeningHostFrame, o: WallOpening, reads: ParamReads, parameters: SceneModel['parameters']): string => {
  const values = Object.entries(o.values ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([type.id, type.rev, f, values, parameterSignature(reads, parameters ?? {})]);
};

/**
 * Everything the body of an opening depends on, as one string, or null when it
 * draws nothing (untyped, type missing, invalid span). The store clones the
 * model on every commit, so record identity says nothing. Of the parameters it
 * holds only the values the type's evaluation read (recorded; evaluating here
 * if the evaluation is not cached), so an edit of any other parameter keeps it.
 */
export const openingBodyKey = (model: SceneModel, o: WallOpening): string | null => {
  const type = o.typeId ? model.openingTypes?.[o.typeId] : undefined;
  if (!type) return null;
  const f = openingHostFrame(model, o);
  if (!f) return null;
  const { reads } = evaluateOpeningTypeTraced(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, model.parameters);
  return bodyKeyOf(type, f, o, reads, model.parameters);
};

/**
 * Opening lines per motion analysis, drawn parts array and mode: one array for
 * as long as the caches keep both. The parts alone no longer stand for the
 * motion (stage 6): an entry of each keys on the parameters its own
 * evaluations read, so the motion is part of this key.
 */
const linesCache = new WeakMap<OpeningMotion, WeakMap<OpeningPart[], Map<OpeningLinesMode, Float32Array>>>();
const NO_LINES: Float32Array = new Float32Array(0);

/** One typed opening's parts and placement, or null when it draws nothing. `mode` defaults to the project's opening lines. */
export const openingItem3d = (model: SceneModel, o: WallOpening, mode: OpeningLinesMode = projectOpeningLines(model)): OpeningItem3d | null => {
  const type = o.typeId ? model.openingTypes?.[o.typeId] : undefined;
  if (!type) return null;
  const f = openingHostFrame(model, o);
  if (!f) return null;
  const host = { width: f.width, height: f.height, thickness: f.thickness };
  const { parts, reads } = evaluateOpeningTypeTraced(type, host, o.values, model.parameters);
  const bodyKey = bodyKeyOf(type, f, o, reads, model.parameters);
  let lines: Float32Array = NO_LINES;
  if (mode !== 'off') {
    const motion = openingTypeMotion(type, host, o.values, model.parameters);
    let byParts = linesCache.get(motion);
    if (!byParts) linesCache.set(motion, (byParts = new WeakMap()));
    let byMode = byParts.get(parts);
    if (!byMode) byParts.set(parts, (byMode = new Map()));
    const hit = byMode.get(mode);
    if (hit) lines = hit;
    else {
      lines = openingLines3dLocal(motion, parts, mode);
      byMode.set(mode, lines);
    }
  }
  return { id: o.id, ...(o.wallId !== undefined ? { wallId: o.wallId } : {}), bodyKey, parts: paintOpeningParts(model, type, parts), linesMode: mode, lines, ...openingPlacement3d(f) };
};

/** Every visible typed opening with a body, in model order. */
export const openingItems3d = (
  model: SceneModel,
  reno: RenoContext | null,
  hiddenLayerIds: Record<Id, boolean>,
  mode: OpeningLinesMode = projectOpeningLines(model),
): OpeningItem3d[] =>
  visibleOpenings3d(model, reno, hiddenLayerIds)
    .map((o) => openingItem3d(model, o, mode))
    .filter((x): x is OpeningItem3d => x !== null && x.parts.length > 0);
