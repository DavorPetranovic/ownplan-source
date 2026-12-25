/**
 * Headless authoring kit: author models through the REAL geometry kernel with
 * no browser and no store. `@core` is React-free by design, so these helpers
 * run under plain Node via vite-node, with the vite config supplying the path
 * aliases. Tests and demo scripts use them to build models in code.
 *
 * An agent can drive these helpers (or hand-author the same JSON); the output
 * is a byte-normal `cad-d-project` save the app opens unchanged.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSectionDrawingContent,
  createPolygonProfile,
  elevationDrawingExtent,
  emptyModel,
  encodeBinary,
  makeId,
  planContentBounds,
  serializeProject,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
  type Space,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';

/** Mirror of the draw slice's region finalization (slices/draw.ts) — a closed
 *  profile plus a watertight extruded solid. Returns the extrusion id. */
export const authorRegion = (
  m: SceneModel,
  points: Vec2[],
  name: string,
  opts: { height?: number; levelId?: Id } = {},
): Id => {
  const profileId = createPolygonProfile(m, points, `${name} outline`);
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name,
    type: 'extrudeRegion',
    outerProfileId: profileId,
    holeProfileIds: [],
    height: opts.height ?? 2700,
    ...(opts.levelId ? { levelId: opts.levelId } : {}),
  };
  return exId;
};

/** Axis-aligned rectangle as a Vec2 ring (counter-clockwise). */
export const rect = (x: number, y: number, w: number, h: number): Vec2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** Minimal flat site terrain: a closed boundary at Z=0, no contours/spots.
 *  Enough for `siteAreaM2` / coverage / landscaping to compute. */
export const authorSiteTerrain = (m: SceneModel, ring: Vec2[], name = 'Site'): Id => {
  const id = makeId('terrain');
  m.terrains[id] = {
    id,
    name,
    boundary: ring.map(([x, y]) => [x, y, 0] as [number, number, number]),
    points: {},
    contours: {},
    regions: {},
  };
  return id;
};

export const DEMO_SPACE_ID = 'space_model';

export interface SpaceEntry {
  space: Space;
  model: SceneModel;
}

/** Wrap Space entries as a complete `cad-d-project` JSON string. */
export const multiSpaceProject = (entries: SpaceEntry[], activeId?: Id): string => {
  const spaces: Record<Id, Space> = {};
  const models: Record<Id, SceneModel> = {};
  for (const e of entries) {
    spaces[e.space.id] = e.space;
    models[e.space.id] = e.model;
  }
  return serializeProject({
    activeSpaceId: activeId ?? entries[0].space.id,
    spaceOrder: entries.map((e) => e.space.id),
    spaces,
    models,
  });
};

/** Wrap one model as a complete single-Space `cad-d-project` JSON string. */
export const singleSpaceProject = (model: SceneModel, name = 'Model'): string =>
  multiSpaceProject([{ space: { id: DEMO_SPACE_ID, name, kind: '2d3d' }, model }]);

/** Width/height from a PNG's IHDR chunk (bytes 16..24, big-endian). */
export const pngDimensions = (bytes: Uint8Array): { width: number; height: number } => {
  if (bytes.length < 24 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    throw new Error('not a PNG');
  }
  const be = (o: number) => (bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3];
  return { width: be(16) >>> 0, height: be(20) >>> 0 };
};

/**
 * A 2D Space carrying one rasterized source sheet as an image underlay
 * (Reference kind 'image', v63 embedded pixels — the exact record the in-app
 * import produces, so trace/snap/crop all work on it). `mmPerPx` maps page
 * pixels to world mm: paperWidthMm × drawingScale ÷ pxWidth.
 */
export const imageUnderlaySpace = (
  name: string,
  png: Uint8Array,
  mmPerPx: number,
  fileName: string,
): SpaceEntry => {
  const spaceId = makeId('space');
  const model = emptyModel();
  const refId = makeId('reference');
  const { width, height } = pngDimensions(png);
  model.references[refId] = {
    id: refId,
    name,
    kind: 'image',
    fileName,
    mimeType: 'image/png',
    size: png.length,
    addedAt: Date.now(),
    placement: { x: 0, y: 0, scale: mmPerPx, rotation: 0 },
    image: { mime: 'image/png', data: encodeBinary(png), width, height },
  };
  return { space: { id: spaceId, name, kind: '2d' }, model };
};

const SAVE_RE = /^save-(\d+)\.json$/;

/** Newest dev save (the same convention the dev middleware uses), or null. */
export const latestDevSave = (dir = path.resolve('dev-saves')): string | null => {
  if (!fs.existsSync(dir)) return null;
  const versions = fs
    .readdirSync(dir)
    .map((f) => SAVE_RE.exec(f))
    .filter((x): x is RegExpExecArray => x !== null)
    .map((x) => Number(x[1]));
  if (versions.length === 0) return null;
  const v = Math.max(...versions);
  return path.join(dir, `save-${String(v).padStart(4, '0')}.json`);
};

/** Write a project JSON as the next dev save (the app's load-latest picks it up). */
export const writeDevSave = (json: string, dir = path.resolve('dev-saves')): string => {
  fs.mkdirSync(dir, { recursive: true });
  const latest = latestDevSave(dir);
  const next = latest ? Number(SAVE_RE.exec(path.basename(latest))![1]) + 1 : 1;
  const file = path.join(dir, `save-${String(next).padStart(4, '0')}.json`);
  fs.writeFileSync(file, json, 'utf8');
  return file;
};

/** Fresh model with the default seeds (levels, pens, styles) — the same start
 *  the app gives a new project. */
export const newModel = (): SceneModel => emptyModel();

/** Master-layout Spaces of a loaded project as the emitters' MasterRef map
 *  (the app's `mastersForRender`, headless). */
export const mastersOf = (project: {
  spaces: Record<Id, Space>;
  models: Record<Id, SceneModel>;
}): Record<Id, { size: NonNullable<Space['master']>['size']; model: SceneModel }> => {
  const out: Record<Id, { size: NonNullable<Space['master']>['size']; model: SceneModel }> = {};
  for (const [spaceId, space] of Object.entries(project.spaces)) {
    const model = project.models[spaceId];
    if (space.master && model) out[spaceId] = { size: space.master.size, model };
  }
  return out;
};

// ── Viewport fitting (iteration 7, visual findings V10 + V7): derive a
// viewport's sheetRect FROM its drawing content instead of hand-placing it.
// Plan drawings place their content at planContentBounds(level).min — a
// per-level origin — so a hand-placed frame drifts from where the crop lands
// (V7's overlapping boundaries); elevation/section drawings anchor content at
// the frame's bottom-left corner, so an oversized frame is all dead space
// above the drawing (V10). Fitting kills both by construction.

/** Sheet rect + crop for a plan viewport such that the crop's paper footprint
 *  lands exactly at `at` (paper-mm, bottom-left). Null on an empty level.
 *  NOTE the returned sheetRect is a PLACEMENT DEVICE, not what occupies paper:
 *  plan content anchors at the level's planContentBounds origin, so the rect
 *  is offset (possibly off-page) to steer the crop onto `at`. Lay drawings
 *  out from `paperFootprint` — the crop's actual on-sheet rectangle. */
export const fitPlanViewport = (
  m: SceneModel,
  levelId: Id,
  scale: number,
  clipOuter: Vec2[],
  at: [number, number],
): {
  sheetRect: { x: number; y: number; w: number; h: number };
  clip: { outer: Vec2[]; holes: Vec2[][] };
  paperFootprint: { x: number; y: number; w: number; h: number };
} | null => {
  const b = planContentBounds(m, levelId);
  if (!b) return null;
  const xs = clipOuter.map((p) => p[0]);
  const ys = clipOuter.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = (Math.max(...xs) - minX) / scale;
  const h = (Math.max(...ys) - minY) / scale;
  return {
    sheetRect: {
      x: at[0] - (minX - b.min[0]) / scale,
      y: at[1] - (minY - b.min[1]) / scale,
      w,
      h,
    },
    clip: { outer: clipOuter, holes: [] },
    paperFootprint: { x: at[0], y: at[1], w, h },
  };
};

/** Sheet rect hugging an elevation drawing's content (building + ground
 *  line), placed at `at`. `marginMm` pads the top/right so ridge lines
 *  don't sit on the frame. `groundAt` must match the view's `groundAt`
 *  (v70) so the fitted frame sizes the same ground line the emitters draw.
 *  Null when nothing projects on that axis. */
export const fitElevationViewport = (
  m: SceneModel,
  axis: 'x' | 'y',
  scale: number,
  at: [number, number],
  marginMm = 4,
  groundAt?: number,
): { x: number; y: number; w: number; h: number } | null => {
  const ext = elevationDrawingExtent(m, axis, groundAt);
  if (!ext) return null;
  return {
    x: at[0],
    y: at[1],
    w: (ext.maxH - ext.minH) / scale + marginMm,
    h: (ext.maxV - ext.minV) / scale + marginMm,
  };
};

/** Sheet rect hugging a section drawing's cut content, placed at `at`.
 *  Null for a degenerate/empty section. */
export const fitSectionViewport = (
  m: SceneModel,
  sectionLineId: Id,
  scale: number,
  at: [number, number],
  marginMm = 4,
): { x: number; y: number; w: number; h: number } | null => {
  const line = m.sectionLines[sectionLineId];
  if (!line) return null;
  const content = buildSectionDrawingContent(m, line);
  if (!content) return null;
  const b = content.bounds;
  return {
    x: at[0],
    y: at[1],
    w: (b.hMax - b.hMin) / scale + marginMm,
    h: (b.vMax - b.vMin) / scale + marginMm,
  };
};

export { LEVEL_0_ID };
