/**
 * The 2D drawings sheets can place (A4, K-07 / follow-up 1 B), resolved for
 * the store-free sheet renderers: `buildItemDrawings` hands `sheetToSvg`,
 * `sheetsToPdf` and the on-screen sheet one {@link ItemDrawingSource} per 2D
 * drawing, the sibling of `mastersForRender` for sheet templates.
 *
 * A 2D drawing's own model is read active or parked (an item edit lands in
 * the active model only, so the parked copy is current). Its DXF underlays
 * come from the parsed-DXF cache: each is flattened into model coordinates
 * once (placement and crop applied, layers the file hides dropped) and kept
 * while the reference record and the parsed file stay the same objects, so a
 * redraw never re-walks a large survey. On screen a file still loading draws
 * without its underlay (`ensure` starts the load and the cache's change
 * redraws); an export goes through `itemsForRenderReady`, which waits for it.
 */
import {
  DEFAULT_PLACEMENT,
  clipPolylineToRegion,
  drawingItemIdOf,
  drawsAsVector,
  pdfFallbackImage,
  pdfPicturesImage,
  pointInRegion,
  polyBool,
  referenceBytesKey,
  refWorldFromLocal,
  type Id,
  type ItemDrawings,
  type Reference,
  type SceneModel,
  type UnderlayPrint,
  type ImageUnderlayPrint,
  type PdfImageData,
  type EmbeddedImage,
  preparePdfImage,
  imageReferencePrint,
  planImagePrints,
} from '@core/index';
import { projectItemsOf, type LensState } from '@core/doc/items';
import type { Vec2 } from '@core/geometry/vec2';
import { useDxfDrawings } from './dxf/dxfDrawings';
import type { PreparedDxf } from './dxf/prepareDxf';

/** The store fields the resolver reads (structural, so tests can pass a plain object). */
export type ItemDrawingsState = LensState;

/** Paper fallback for DXF linework with no colour of its own. */
const UNDERLAY_INK = '#475569';

const numToHex = (n: number): string => '#' + Math.abs(n).toString(16).padStart(6, '0');

/**
 * Entity colour, else its layer's, else the fallback (References2D's rule). A
 * PDF page (`trueColor`) prints an explicit colour 0 as black; in a DXF 0
 * means no colour of its own.
 */
const inkOf = (prepared: PreparedDxf, layer: string, entity: number | null): string => {
  if (entity != null && entity > 0) return numToHex(entity);
  if (entity === 0 && prepared.trueColor) return '#000000';
  const def = prepared.layers[layer];
  return def && def.color > 0 ? numToHex(def.color) : UNDERLAY_INK;
};

/** One DXF reference flattened for paper, in model coordinates. */
export const underlayPrintOf = (ref: Reference, prepared: PreparedDxf): UnderlayPrint => {
  const pl = ref.placement ?? DEFAULT_PLACEMENT;
  const hidden = new Set(
    Object.entries(prepared.layers)
      .filter(([, d]) => !d.visible)
      .map(([name]) => name),
  );
  const world = (p: Vec2): Vec2 => refWorldFromLocal(pl, p);
  // Fills (a vector PDF), in paint order. A fill keeps its own colour on paper
  // (no near-white-to-dark mapping), so a white mask prints white.
  const fills: NonNullable<UnderlayPrint['fills']> = [];
  for (const fl of prepared.fills ?? []) {
    if (hidden.has(fl.layer)) continue;
    let polys = fl.polys as { outer: Vec2[]; holes: Vec2[][] }[];
    if (ref.clip) {
      // Crops are stored in the drawing's own frame: clip there, then place.
      const clip = [{ outer: ref.clip.outer, holes: ref.clip.holes }];
      const cut: { outer: Vec2[]; holes: Vec2[][] }[] = [];
      for (const p of polys) {
        if (p.outer.length < 3) continue;
        const r = polyBool('intersection', [p], clip);
        if (r.ok) cut.push(...r.value);
      }
      polys = cut;
    }
    const rings = polys.flatMap((p) => [p.outer, ...p.holes]).filter((r) => r.length >= 3).map((r) => r.map(world));
    if (!rings.length) continue;
    fills.push({
      rings,
      color: inkOf(prepared, fl.layer, fl.color),
      ...(fl.alpha != null && fl.alpha < 1 ? { opacity: fl.alpha } : {}),
    });
  }
  const lines: UnderlayPrint['lines'] = [];
  prepared.polylines.forEach((pts, i) => {
    const meta = prepared.polylineMeta[i];
    const layer = meta?.layer ?? '0';
    // A fill's outline prints as the fill, never as a line.
    if (hidden.has(layer) || pts.length < 2 || meta?.fillEdge) return;
    const color = inkOf(prepared, layer, meta?.color ?? null);
    const pen = meta?.width != null ? { weight: meta.width * pl.scale } : {};
    if (ref.clip) {
      for (const [a, b] of clipPolylineToRegion(pts as Vec2[], ref.clip)) lines.push({ color, points: [world(a), world(b)], ...pen });
    } else {
      lines.push({ color, points: (pts as Vec2[]).map(world), ...pen });
    }
  });
  const texts: UnderlayPrint['texts'] = prepared.textLabels
    .filter((t) => !hidden.has(t.layer) && (!ref.clip || pointInRegion([t.x, t.y], ref.clip)))
    .map((t) => ({
      text: t.text,
      at: world([t.x, t.y]),
      height: t.height * pl.scale,
      rotation: ((t.rotation + pl.rotation) * Math.PI) / 180,
      color: inkOf(prepared, t.layer, t.color),
      anchorX: t.anchorX,
      anchorY: t.anchorY,
    }));
  return { ...(fills.length ? { fills } : {}), lines, texts };
};

/**
 * An image reference ready for paper (G30), kept per reference record so the
 * sheet's drawing cache sees the same object until the reference changes.
 * Null for a reference with no embedded pixels. One cache with the plan
 * drawings' images (core `planImagePrints`), so a prepared PDF payload reaches both.
 */
export const imagePrintFor = imageReferencePrint;

/** Flattened underlays, kept per reference while its record and parsed file stay the same. */
const underlayCache = new WeakMap<Reference, { prepared: PreparedDxf; print: UnderlayPrint }>();

const underlayFor = (ref: Reference, prepared: PreparedDxf): UnderlayPrint => {
  const hit = underlayCache.get(ref);
  if (hit && hit.prepared === prepared) return hit.print;
  const print = underlayPrintOf(ref, prepared);
  underlayCache.set(ref, { prepared, print });
  return print;
};

/** A 2D drawing's model, active or parked. */
const itemModelOf = (s: ItemDrawingsState, id: Id): SceneModel | null =>
  id === s.activeSpaceId ? s.model : (s.inactiveSpaceData[id]?.model ?? null);

/**
 * Every 2D drawing of the project, ready for the sheet renderers. Starts the
 * load of any DXF underlay not parsed yet (it prints once the cache has it);
 * a render pass passes `load = false` and starts the load from an effect.
 */
export const buildItemDrawings = (s: ItemDrawingsState, load = true): ItemDrawings => {
  const out: ItemDrawings = {};
  const dxf = useDxfDrawings.getState();
  for (const item of projectItemsOf(s).drawings2d) {
    const model = itemModelOf(s, item.id);
    if (!model) continue;
    const underlays: UnderlayPrint[] = [];
    const images: ImageUnderlayPrint[] = [];
    for (const ref of Object.values(model.references ?? {})) {
      if (!drawsAsVector(ref)) {
        const img = imagePrintFor(ref);
        if (img) images.push(img);
        continue;
      }
      const entry = dxf.entries[ref.id];
      if (!entry && load) dxf.ensure(ref.id, ref.page, referenceBytesKey(ref));
      if (entry?.status === 'ready' && entry.prepared) {
        // A PDF page's pictures print as an image reference, under every underlay of the
        // drawing (images print first): two overlapping pages put both pictures under both line works.
        const pictures = entry.prepared.pictures && pdfPicturesImage(ref, entry.prepared.pictures);
        const pic = pictures && imagePrintFor(pictures);
        if (pic) images.push(pic);
        underlays.push(underlayFor(ref, entry.prepared));
      }
      // A vector PDF page whose bytes are not on this device prints its picture.
      const fallback = entry?.status === 'error' ? pdfFallbackImage(ref) : null;
      const img = fallback && imagePrintFor(fallback);
      if (img) images.push(img);
    }
    out[item.id] = { name: item.name, model, underlays, ...(images.length ? { images } : {}) };
  }
  return out;
};

/** Vector underlays (DXF, vector PDF page) of the 2D drawings placed on the given sheets of `sheetModel`, by id. */
const placedUnderlays = (s: ItemDrawingsState, sheetModel: SceneModel, sheetIds: Id[]): Map<string, Reference> => {
  const ids = new Map<string, Reference>();
  for (const sid of sheetIds) {
    for (const vp of Object.values(sheetModel.sheets[sid]?.viewports ?? {})) {
      // A placed 2D drawing, or a view of one (v115): both print its underlays.
      const itemId = drawingItemIdOf(sheetModel, vp);
      if (!itemId) continue;
      const model = itemModelOf(s, itemId);
      for (const ref of Object.values(model?.references ?? {})) if (drawsAsVector(ref)) ids.set(ref.id, ref);
    }
  }
  return ids;
};

/** Vector underlay reference ids of the 2D drawings placed on the given sheets of `sheetModel`. */
export const placedUnderlayIds = (s: ItemDrawingsState, sheetModel: SceneModel, sheetIds: Id[]): string[] => [
  ...placedUnderlays(s, sheetModel, sheetIds).keys(),
];

/** How long an export waits for a survey to load before refusing. */
const UNDERLAY_WAIT_MS = 30000;

/**
 * The 2D drawings for an export of `sheetIds` (A4): starts the load of every
 * DXF underlay a placed 2D drawing needs and waits until each is ready or has
 * failed, so a PDF or SVG never silently leaves the survey out. Resolves
 * `null` when a file is still loading after the wait (the caller refuses and
 * says so). `get` is read again after the wait, so the export prints the
 * project as it is then.
 */
export const itemsForRenderReady = async (
  get: () => ItemDrawingsState,
  sheetModel: SceneModel,
  sheetIds: Id[],
  waitMs = UNDERLAY_WAIT_MS,
): Promise<ItemDrawings | null> => {
  const placed = placedUnderlays(get(), sheetModel, sheetIds);
  const ids = [...placed.keys()];
  const dxf = useDxfDrawings;
  for (const [id, ref] of placed) dxf.getState().ensure(id, ref.page, referenceBytesKey(ref));
  const pending = (): boolean => ids.some((id) => dxf.getState().entries[id]?.status === 'loading');
  if (pending()) {
    const settled = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        unsub();
        resolve(false);
      }, waitMs);
      const unsub = dxf.subscribe(() => {
        if (pending()) return;
        clearTimeout(timer);
        unsub();
        resolve(true);
      });
    });
    if (!settled) return null;
  }
  const items = buildItemDrawings(get(), false);
  await preparePdfImages(items);
  // Plan drawings print the sheet model's own image references too.
  await prepareImagePrints(planImagePrints(sheetModel));
  return items;
};

/** PDF payloads per embedded image object, kept while the reference keeps it. */
const pdfImageCache = new WeakMap<EmbeddedImage, Promise<PdfImageData | null>>();

/**
 * Prepare every image reference of `items` for a PDF image XObject (G30): a
 * PNG with alpha is inflated and split into colour and a soft mask, once per
 * embedded image. The SVG ignores the payload; the PDF emitter uses it.
 */
export const preparePdfImages = async (items: ItemDrawings): Promise<void> => {
  for (const src of Object.values(items)) await prepareImagePrints(src.images ?? []);
};

/** {@link preparePdfImages} for a list of image prints (a plan drawing's, `planImagePrints`). */
export const prepareImagePrints = async (images: readonly ImageUnderlayPrint[]): Promise<void> => {
  for (const img of images) {
    let p = pdfImageCache.get(img.image);
    if (!p) {
      p = preparePdfImage(img.image).catch(() => null);
      pdfImageCache.set(img.image, p);
    }
    const data = await p;
    if (data) img.pdf = data;
  }
};

/** The notice an export shows when a placed survey has not loaded in time. */
export const UNDERLAY_LOADING_NOTICE = 'Survey still loading, try again.';
