/**
 * Pictures of 3D views on sheets (v129): a drawing of a 3D view prints as
 * lines, or as the rendered view (`Viewport.picture`). The picture is taken
 * once, at print resolution, and kept in `SceneModel.pictures`, so the screen,
 * the PDF and the SVG print the same one on every machine.
 *
 * Which pixels a frame shows ({@link pictureFit}), how many it asks for
 * ({@link pictureSize}) and whether the picture is still what the view shows
 * ({@link pictureState}) are decided here; taking one is the render layer's
 * (render/picture).
 */
import type { EmbeddedImage, Id, SceneModel, SheetPicture, View, Viewport } from '../types';
import type { Writes } from '../modelWriter';
import type { PaperRect } from '../paper/scale';
import { exprRefs } from '../expr';
import { resolveViewSettings, viewScaleOf } from './viewSettings';

/** Pixels per inch of paper a picture is taken at. */
export const PICTURE_DPI = 200;
/** The longest side of a picture, in pixels. */
export const PICTURE_MAX_PX = 3000;
/** The most bytes one picture may take in the project file. */
export const PICTURE_MAX_BYTES = 1_000_000;

type Size = Pick<PaperRect, 'w' | 'h'>;

/** The 3D view a drawing prints as a picture, or null when it prints lines or anything else. */
export const pictureViewOf = (m: SceneModel, vp: Viewport): View | null => {
  const view = vp.picture && !vp.itemId && !vp.scheduleId ? m.views[vp.viewId] : undefined;
  return view?.kind === '3d' ? view : null;
};

/** The picture a drawing prints, or null (none taken yet, or it prints lines). */
export const drawingPicture = (m: SceneModel, vp: Viewport): SheetPicture | null =>
  (vp.picture?.id && pictureViewOf(m, vp) && m.pictures?.[vp.picture.id]) || null;

/** The pixels of a picture that fills a frame of this paper size. */
export const pictureSize = (frame: Size): { width: number; height: number } => {
  const px = PICTURE_DPI / 25.4;
  const k = Math.min(px, PICTURE_MAX_PX / Math.max(frame.w, frame.h, 1e-6));
  return { width: Math.max(16, Math.round(frame.w * k)), height: Math.max(16, Math.round(frame.h * k)) };
};

/** Where a picture lands on paper: centred in its frame and filling it, its own proportions kept; the frame cuts what stands over. */
export const pictureFit = (image: Pick<EmbeddedImage, 'width' | 'height'>, frame: PaperRect): PaperRect => {
  const k = Math.max(frame.w / image.width, frame.h / image.height);
  const w = image.width * k;
  const h = image.height * k;
  return { x: frame.x + (frame.w - w) / 2, y: frame.y + (frame.h - h) / 2, w, h };
};

/** Bytes a picture takes in the file (its JPEG). */
export const pictureBytes = (p: SheetPicture): number => Math.floor((p.image.data.length * 3) / 4);

// --- What it was taken of ---------------------------------------------------

const fnv = (h: number, s: string): number => {
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
};
const hashText = (s: string): string => fnv(0x811c9dc5, s).toString(36);

/**
 * Tables that do not show in a 3D view. Any other, a future one included,
 * counts. What a 3D view takes from these reaches the stamp another way: its
 * own settings, presets, style and filter by {@link resolveViewSettings}, the
 * parameters its elements name by {@link namedParameters}, and what links,
 * glues and fillets drive by the elements they have moved. tests/pictureStamp
 * reads the 3D view's source for any other use of one.
 */
export const NOT_IN_3D: ReadonlySet<string> = new Set([
  'version', 'sheets', 'sheetOrder', 'sheetGroups', 'pictures', 'views', 'viewFolders', 'viewPresets', 'layerPresets', 'docSettings', 'issueSets',
  'projectInfo', 'schedules', 'styles3d', 'renovationFilters', 'layers', 'parameters', 'links', 'glues', 'filletLinks', 'annotations',
  'sectionLines', 'references', 'pens', 'lineTypes', 'fills', 'hatchPatterns', 'textStyles', 'dimStyles', 'rooms', 'planRegions', 'filledRegions', 'keynotes',
]);

/** Hashes of tables and of records that carry a content `rev`, kept as long as they are. */
const hashes = new WeakMap<object, string>();

const hashOf = (v: unknown): string => {
  if (typeof v !== 'object' || v === null) return String(v);
  let h = hashes.get(v);
  if (h === undefined) {
    // Images and imported meshes carry a content hash of their own: their bytes are never read here.
    h = hashText(JSON.stringify(v, (_, x: unknown) => {
      const rev = typeof x === 'object' && x !== null ? (x as { rev?: unknown }).rev : undefined;
      if (typeof rev !== 'string') return x;
      // An opening type's hash leaves out which project materials it draws with.
      const { materials } = x as { materials?: unknown };
      return materials ? [rev, materials] : rev;
    }) ?? '');
    hashes.set(v, h);
  }
  return h;
};

/** Ids of the parameters each table names, kept as long as it is. */
const named = new WeakMap<object, ReadonlySet<Id>>();

/**
 * The parameters the records of a table are sized by: the ones a field names
 * (`heightParameterId` and its like) and the ones in the formulas and limits
 * of variables, inside opening types too. A calculated parameter carries its
 * result, so the ones its own formula names do not count.
 */
const namedParameters = (table: object): ReadonlySet<Id> => {
  const had = named.get(table);
  if (had) return had;
  const out = new Set<Id>();
  const walk = (o: object): void => {
    // Numbers only: coordinates and meshes.
    if (ArrayBuffer.isView(o) || (Array.isArray(o) && typeof o[0] === 'number')) return;
    for (const [k, v] of Object.entries(o) as [string, unknown][]) {
      if (typeof v === 'string') {
        if (k.endsWith('arameterId')) out.add(v);
        else if (k === 'expr' || k === 'min' || k === 'max') for (const id of exprRefs(v)) out.add(id);
      } else if (typeof v === 'object' && v !== null && k !== 'parameters') walk(v);
    }
  };
  walk(table);
  named.set(table, out);
  return out;
};

/**
 * A hash of everything a picture of a 3D view shows: its camera, its settings
 * with their style, and the model. A parallel view is shown at its scale, so
 * the height of the frame counts too. `m` is a settled model.
 */
export const pictureStamp = (m: SceneModel, view: View, frame: Size): string => {
  const resolved = resolveViewSettings(view, m);
  const parts: string[] = [
    JSON.stringify([
      view.camera3d ?? null,
      [...resolved.hiddenLayers].sort(),
      resolved.renovationFilterId ? (m.renovationFilters[resolved.renovationFilterId] ?? null) : null,
      resolved.style3dId ? (m.styles3d[resolved.style3dId] ?? null) : null,
      m.docSettings.trueNorth ?? 0,
      m.docSettings.site ?? null,
      resolved.openingLines,
      ...(view.projection3d === 'parallel' ? ['parallel', viewScaleOf(view, m), Math.round(frame.h * 10)] : []),
    ]),
  ];
  const sizes = new Set<Id>();
  const tables = m as unknown as Record<string, unknown>;
  for (const k of Object.keys(tables).sort()) {
    const t = tables[k];
    if (NOT_IN_3D.has(k) || t === undefined || (typeof t === 'object' && t !== null && Object.keys(t).length === 0)) continue;
    parts.push(`${k}:${hashOf(t)}`);
    if (typeof t === 'object' && t !== null) for (const id of namedParameters(t)) sizes.add(id);
  }
  for (const id of [...sizes].sort()) if (m.parameters[id]) parts.push(`${id}=${m.parameters[id].value}`);
  return hashText(parts.join('|'));
};

/**
 * Whether a drawing's picture is still what its view shows: none taken yet,
 * taken of an earlier state of the view or the model, or for a frame of other
 * proportions (the frame then cuts it).
 */
export const pictureState = (m: SceneModel, vp: Viewport): 'none' | 'changed' | 'current' => {
  const p = drawingPicture(m, vp);
  const view = pictureViewOf(m, vp);
  if (!p || !view) return 'none';
  const want = vp.sheetRect.w / vp.sheetRect.h;
  if (Math.abs(p.image.width / p.image.height / want - 1) > 0.01) return 'changed';
  return pictureStamp(m, view, vp.sheetRect) === p.of ? 'current' : 'changed';
};

// --- Edits (each mutates the draft and says whether it changed) ---------------

/** A picture just taken, and the drawing it is for. */
export interface TakenPicture {
  sheetId: Id;
  viewportId: Id;
  /** The view it was taken of: a drawing that shows another one by now does not take it. */
  viewId: Id;
  picture: SheetPicture;
}

/**
 * Give drawings the pictures just taken of their views; they print as pictures
 * from now on. Says how many took theirs, false for none. A picture is taken in
 * a page of its own, and an object from there would keep that whole page in
 * memory for as long as the model or its history names it: what is stored is
 * built here, from the values.
 */
export const setDrawingPictures = (m: SceneModel, taken: readonly TakenPicture[]): number | false => {
  let n = 0;
  for (const { sheetId, viewportId, viewId, picture } of taken) {
    const vp = m.sheets[sheetId]?.viewports[viewportId];
    if (!vp || vp.itemId || vp.scheduleId || vp.viewId !== viewId || m.views[viewId]?.kind !== '3d') continue;
    const { mime, data, width, height } = picture.image;
    (m.pictures ??= {})[picture.id] = { id: picture.id, image: { mime, data, width, height }, of: picture.of };
    vp.picture = { id: picture.id };
    n++;
  }
  return n || false;
};

/** Print a 3D view as lines again. Its picture goes with the edit ({@link dropUnusedPicturesW}). */
export const clearDrawingPicture = (m: SceneModel, sheetId: Id, viewportId: Id): boolean => {
  const vp = m.sheets[sheetId]?.viewports[viewportId];
  if (!vp?.picture) return false;
  delete vp.picture;
  return true;
};

const usedPictures = (m: Pick<SceneModel, 'sheets'>): Set<Id> =>
  new Set(Object.values(m.sheets).flatMap((s) => Object.values(s.viewports).flatMap((vp) => vp.picture?.id ?? [])));

/** The commit pass that drops the pictures no drawing names any more; undo brings them back. */
export const dropUnusedPicturesW = (before: SceneModel, w: Writes): void => {
  const m = w.model;
  if (!m.pictures || (m.pictures === before.pictures && m.sheets === before.sheets)) return;
  const used = usedPictures(m);
  for (const id of Object.keys(m.pictures)) if (!used.has(id)) w.remove('pictures', id);
};

// --- Load ---------------------------------------------------------------------

const isPositive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/**
 * Load normalisation (v129, absent-safe, idempotent): a picture that does not
 * read or that no drawing names is dropped, a drawing naming a missing one
 * prints an empty frame until it is taken, and a centre point that does not
 * read is dropped (the drawing is placed by the older rule).
 */
export const normalizePictures = (m: SceneModel): void => {
  const table: Record<Id, SheetPicture> = {};
  // A drawing whose view is gone, or prints lines only, names no picture: settled before the pictures in use are counted.
  for (const s of Object.values(m.sheets ?? {}))
    for (const vp of Object.values(s?.viewports ?? {}))
      if (vp.picture !== undefined && (typeof vp.picture !== 'object' || vp.picture === null || m.views?.[vp.viewId]?.kind !== '3d')) delete vp.picture;
  const raw = m.pictures && typeof m.pictures === 'object' && !Array.isArray(m.pictures) ? m.pictures : {};
  const used = usedPictures({ sheets: m.sheets ?? {} });
  for (const [id, v] of Object.entries(raw) as [Id, Partial<SheetPicture> | null][]) {
    const img = v?.image;
    if (!used.has(id) || !img || typeof img.data !== 'string' || !img.data || typeof img.mime !== 'string' || !isPositive(img.width) || !isPositive(img.height)) continue;
    table[id] = { id, image: { mime: img.mime, data: img.data, width: img.width, height: img.height }, of: typeof v.of === 'string' ? v.of : '' };
  }
  if (Object.keys(table).length) m.pictures = table;
  else delete m.pictures;
  for (const s of Object.values(m.sheets ?? {})) {
    for (const vp of Object.values(s?.viewports ?? {})) {
      if (vp.picture?.id !== undefined && !table[vp.picture.id]) vp.picture = {};
      const c = vp.center as unknown;
      if (c !== undefined && !(Array.isArray(c) && c.length === 2 && c.every((n) => typeof n === 'number' && Number.isFinite(n)))) delete vp.center;
    }
  }
};
