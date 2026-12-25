/**
 * Where the stair editor's drawing sits in its tile, without React (tested in
 * node): the plan on top, the section under it on the same x origin and scale,
 * and the enlarged step detail in the empty corner above the flight. With the
 * concrete on and a tile tall enough, the two end details (the foot and the top
 * of the flight, `scene.ends`) take a band under the section: Bottom and Top
 * side by side, the step detail between them or in a row of its own when its
 * corner has no room. Each end detail is judged on its own: one that would be
 * hardly larger than the section is left out and the other takes the row. Also
 * the screen geometry of one dimension (its line, ticks and label) and which
 * view draws it, where its typed field sits and how the typed text is read,
 * and the measure of a handle drag.
 *
 * Scene coordinates are millimetres in the stair frame (core/stairs/editors.ts);
 * everything returned here is CSS pixels in the drawing's box, y down.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { StairEditBox, StairEditDim, StairEditEnd, StairEditScene, StairEditView, StairGhostBox } from '@core/index';

/** One view's placement: scene point (x0, y0) lands on pixel (ox, oy); scene y (or z) runs up. */
export interface ViewFrame {
  ox: number;
  oy: number;
  x0: number;
  y0: number;
  /** Pixels per millimetre. */
  k: number;
}

export const toPx = (f: ViewFrame, p: Vec2): Vec2 => [f.ox + (p[0] - f.x0) * f.k, f.oy - (p[1] - f.y0) * f.k];

export interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One end detail: an enlarged window of the section in a box of its own. */
export interface StairEndTile {
  id: StairEditEnd;
  frame: ViewFrame;
  box: PxRect;
  /**
   * What the tile shows: its whole box, in section mm. That is the scene's
   * window of this end with at most `END_REACH` around it.
   */
  window: StairGhostBox;
}

export interface StairEditorLayout {
  plan: ViewFrame;
  section: ViewFrame;
  /**
   * The step detail: its box in the drawing and the frame inside it; null = no
   * room (or no plates). `caption` = it is drawn with its name: it sits in the
   * band beside the end details.
   */
  detail: { frame: ViewFrame; box: PxRect; caption: boolean } | null;
  /** The end details, bottom then top; [] = none. */
  ends: StairEndTile[];
}

/**
 * Room kept around the geometry for what is drawn outside it (px): the width
 * dimension on the left, the rise dimension on the right, the run dimension
 * above the plan, the arrival storey's name between plan and section, the home
 * storey's name under the section.
 */
export const STAIR_EDITOR_PAD = { left: 40, right: 64, top: 36, gap: 38, bottom: 22 };

/** A dimension line sits this far from the points it measures (px). */
export const DIM_OFFSET = 16;
/** Its label sits this far beyond the line (px). */
const LABEL_GAP = 6;

/** The step detail is drawn this many times larger than the section, room allowing. */
const DETAIL_ZOOM = 4;
/** Margin inside the detail box, for its dimensions (px). */
const DETAIL_INSET = 24;
/** Narrower than this the detail is left out (px). */
export const DETAIL_MIN_PX = 120;
/**
 * The detail box's width and height, as shares of the section's, add up to at
 * most this: under 1 keeps the box inside the triangle above the pitch line.
 */
const DETAIL_SHARE = 0.85;

/** How far the ghost of the model reaches past the stair's own drawing (mm). */
const GHOST_REACH = { x: 350, below: 450, above: 150 };

/**
 * The part of the section the ghost of the model is cut and drawn in: the
 * scene's bounds, grown. With the one going the scene itself keeps past each
 * end, that shows about 600 mm of the floors and walls past the foot and the top.
 */
export const ghostWindowOf = (b: Pick<StairEditScene['bounds'], 'xMin' | 'xMax' | 'zMin' | 'zMax'>): StairGhostBox => ({
  xMin: b.xMin - GHOST_REACH.x,
  xMax: b.xMax + GHOST_REACH.x,
  zMin: b.zMin - GHOST_REACH.below,
  zMax: b.zMax + GHOST_REACH.above,
});

/**
 * An end detail shows no more than this around its window (mm): where its cell
 * has room for more, its box is smaller than the cell. The ghost is cut that
 * far around each end window (`ghostReachOf`), so a detail never shows a place
 * the ghost was not cut in.
 */
export const END_REACH = 600;

/**
 * Everything of the section the editor may draw a ghost in: the section's own
 * ghost window (`ghostWindowOf`) and, for a scene with end windows, each of
 * those with `END_REACH` around it. One box around them all.
 */
export const ghostReachOf = (scene: Pick<StairEditScene, 'bounds' | 'ends'>): StairGhostBox => {
  const box = ghostWindowOf(scene.bounds);
  for (const e of scene.ends ? [scene.ends.bottom, scene.ends.top] : []) {
    box.xMin = Math.min(box.xMin, e.xMin - END_REACH);
    box.xMax = Math.max(box.xMax, e.xMax + END_REACH);
    box.zMin = Math.min(box.zMin, e.zMin - END_REACH);
    box.zMax = Math.max(box.zMax, e.zMax + END_REACH);
  }
  return box;
};

/** Height share and cap (px) of the band the step detail takes under the section when it is there alone. */
const DETAIL_BAND_SHARE = 0.36;
const DETAIL_BAND_MAX = 280;
/** Gap between the home storey's name and the band (px). */
const DETAIL_BAND_GAP = 10;

/** The band of end details: its inset from the tile's left and right edges, and the gap between tiles and between rows (px). */
const END_SIDE = 8;
const END_GAP = 6;
/** Kept free under the band, so its boxes do not stand on the tile's bottom edge (px). */
const END_FOOT = 8;
/** A row lower than this is not drawn (px); a row of end details is no higher than `END_ROW_MAX`. */
export const END_ROW_MIN = 130;
const END_ROW_MAX = 240;
/** Height of a row that holds the step detail alone (px). */
const STEP_ROW = 200;
/** A cell of the band narrower than this is not used (px). An end detail's box is its cell, or smaller where `END_REACH` holds it. */
export const END_CELL_MIN = 150;
/** Margin inside an end detail, around its window, and the room for its caption at the top (px). */
const END_INSET = 8;
const END_CAPTION = 14;
/** With the band, plan and section keep at least this share of the scale they have without it. */
export const END_SHRINK_MIN = 0.72;
/**
 * An end detail is at least this many times the scale of the section drawn
 * above it (the section as it is with the band): under it the detail is not
 * worth its room.
 */
export const END_ZOOM_MIN = 1.4;
/**
 * End details that fit in the height the drawing leaves free are taken as they
 * are from this many times the section's scale. Smaller ones give way to
 * larger ones that plan and section make room for, where there are such.
 */
export const END_ZOOM_GOOD = 1.8;

/** Plan and section fitted, with what the detail boxes are placed from. */
interface MainFit {
  plan: ViewFrame;
  section: ViewFrame;
  k: number;
  /** Left edge of both views, and the top of the section (px). */
  left: number;
  sectionTop: number;
  /** What was fitted (mm): the section's height, and the plan's depth plus that height. */
  spanZ: number;
  span: number;
  /** The corner of the fitted section the frames start from (mm). */
  xMin: number;
  zMax: number;
}

/** Plan over section in a `w` x `h` box, with `reserve` px kept free under the section. */
const fitMain = (scene: StairEditScene, w: number, h: number, reserve: number, extra: StairGhostBox | null): MainFit | null => {
  const b = scene.bounds;
  // What is fitted: the scene, with the ghost window around it when there is one.
  const xMin = extra ? Math.min(b.xMin, extra.xMin) : b.xMin;
  const xMax = extra ? Math.max(b.xMax, extra.xMax) : b.xMax;
  const zMin = extra ? Math.min(b.zMin, extra.zMin) : b.zMin;
  const zMax = extra ? Math.max(b.zMax, extra.zMax) : b.zMax;
  const spanX = xMax - xMin;
  const spanY = b.yMax - b.yMin;
  const spanZ = zMax - zMin;
  const pad = STAIR_EDITOR_PAD;
  const availW = w - pad.left - pad.right;
  const availH = h - pad.top - pad.gap - pad.bottom - reserve;
  if (!(spanX > 0) || !(spanY + spanZ > 0) || !(availW > 0) || !(availH > 0)) return null;
  const k = Math.min(availW / spanX, availH / (spanY + spanZ));
  const left = pad.left + (availW - spanX * k) / 2;
  const top = pad.top + (availH - (spanY + spanZ) * k) / 2;
  const sectionTop = top + spanY * k + pad.gap;
  return {
    plan: { ox: left, oy: top, x0: xMin, y0: b.yMax, k },
    section: { ox: left, oy: sectionTop, x0: xMin, y0: zMax, k },
    k,
    left,
    sectionTop,
    spanZ,
    span: spanY + spanZ,
    xMin,
    zMax,
  };
};

/** The step detail in the empty corner above the flight; null = no room there (or no plates). */
const cornerDetail = (scene: StairEditScene, fit: MainFit): StairEditorLayout['detail'] => {
  const d = scene.detail;
  const b = scene.bounds;
  const { k, left, sectionTop } = fit;
  // The stair's own section box (px): the corner detail is kept clear of the flight in it.
  const sw = (b.xMax - b.xMin) * k;
  const sh = (b.zMax - b.zMin) * k;
  // How far that box sits in from the corner of the section (0 without a ghost window).
  const inX = (b.xMin - fit.xMin) * k;
  const inZ = (fit.zMax - b.zMax) * k;
  if (!d || !(sw > 0) || !(sh > 0)) return null;
  const dw = d.xMax - d.xMin;
  const dh = d.zMax - d.zMin;
  // The box starts in the section's corner; its far corner stays inside the
  // triangle above the pitch line of the stair's own box.
  const room = DETAIL_SHARE + inX / sw + inZ / sh - 2 * DETAIL_INSET * (1 / sw + 1 / sh);
  const kd = dw > 0 && dh > 0 ? Math.min(DETAIL_ZOOM * k, room / (dw / sw + dh / sh)) : 0;
  const box: PxRect = { x: left, y: sectionTop, w: dw * kd + 2 * DETAIL_INSET, h: dh * kd + 2 * DETAIL_INSET };
  // Worth drawing only when it is larger than the section it enlarges.
  if (!(kd > k && box.w >= DETAIL_MIN_PX)) return null;
  return { frame: { ox: left + DETAIL_INSET, oy: sectionTop + DETAIL_INSET, x0: d.xMin, y0: d.zMax, k: kd }, box, caption: false };
};

/** The step detail alone in a band `band` px high under the section; null = too small to be worth it. */
const bandDetail = (scene: StairEditScene, w: number, fit: MainFit, band: number): StairEditorLayout['detail'] => {
  const d = scene.detail;
  if (!d) return null;
  const pad = STAIR_EDITOR_PAD;
  const dw = d.xMax - d.xMin;
  const dh = d.zMax - d.zMin;
  const bw = w - pad.left - pad.right;
  const kd = dw > 0 && dh > 0 ? Math.min((bw - 2 * DETAIL_INSET) / dw, (band - 2 * DETAIL_INSET) / dh) : 0;
  const box: PxRect = {
    x: 0,
    y: fit.sectionTop + fit.spanZ * fit.k + pad.bottom + DETAIL_BAND_GAP,
    w: dw * kd + 2 * DETAIL_INSET,
    h: dh * kd + 2 * DETAIL_INSET,
  };
  box.x = pad.left + (bw - box.w) / 2;
  if (!(kd > fit.k && box.w >= DETAIL_MIN_PX)) return null;
  return { frame: { ox: box.x + DETAIL_INSET, oy: box.y + DETAIL_INSET, x0: d.xMin, y0: d.zMax, k: kd }, box, caption: false };
};

/** The layout without end details. `band` = 0: the step detail goes in the corner above the flight; else in a band that high under the section. */
const layoutWithBand = (scene: StairEditScene, w: number, h: number, band: number, extra: StairGhostBox | null): StairEditorLayout | null => {
  const fit = fitMain(scene, w, h, band > 0 ? band + DETAIL_BAND_GAP : 0, extra);
  if (!fit) return null;
  return { plan: fit.plan, section: fit.section, detail: band > 0 ? bandDetail(scene, w, fit, band) : cornerDetail(scene, fit), ends: [] };
};

/** Plan, section and the step detail, as a stair with no end details is laid out. */
const layoutPlain = (scene: StairEditScene, w: number, h: number, extra: StairGhostBox | null): StairEditorLayout | null => {
  const corner = layoutWithBand(scene, w, h, 0, extra);
  if (!corner || corner.detail || !scene.detail) return corner;
  // A narrow, tall tile has no room in the corner above the flight: the detail
  // takes a band of its own under the section.
  const band = Math.min(DETAIL_BAND_MAX, h * DETAIL_BAND_SHARE);
  const stacked = layoutWithBand(scene, w, h, band, extra);
  return stacked?.detail ? stacked : corner;
};

/** What a cell of the band holds. */
type RowTile = StairEditEnd | 'step';

/**
 * The band of details under the section, in `rows`. `corner` = the step detail
 * is not in the band: it is tried in its corner above the flight. `free` = the
 * band may take only the height the fitted drawing leaves free; else plan and
 * section give way to it, down to `END_SHRINK_MIN` of their scale. null = this
 * arrangement has no room: a cell too narrow, a row too low, or an end detail
 * hardly larger than the section drawn above it.
 */
const withRows = (
  scene: StairEditScene,
  ends: Record<StairEditEnd, StairEditBox>,
  w: number,
  h: number,
  extra: StairGhostBox | null,
  rows: RowTile[][],
  corner: boolean,
  free: boolean,
): StairEditorLayout | null => {
  const pad = STAIR_EDITOR_PAD;
  // Plan and section as they are without the band: what the band's height is measured against.
  const fit0 = fitMain(scene, w, h, 0, extra);
  if (!fit0) return null;
  const H0 = h - pad.top - pad.gap - pad.bottom;
  const bandW = w - 2 * END_SIDE;
  const cellW = rows.map((row) => (bandW - (row.length - 1) * END_GAP) / row.length);
  if (cellW.some((c) => c < END_CELL_MIN)) return null;
  // A row of end details wants the height at which its tiles are fitted by width.
  const want = rows.map((row, r) => {
    const e = row.filter((t): t is StairEditEnd => t !== 'step');
    if (!e.length) return STEP_ROW;
    return Math.min(
      END_ROW_MAX,
      Math.max(
        ...e.map(
          (id) => ((ends[id].zMax - ends[id].zMin) * (cellW[r] - 2 * END_INSET)) / (ends[id].xMax - ends[id].xMin) + 2 * END_INSET + END_CAPTION,
        ),
      ),
    );
  });
  const gaps = (rows.length - 1) * END_GAP;
  // The height the band may take: what is free under the fitted drawing, or that with plan and section at their floor.
  const limit = H0 - (free ? 1 : END_SHRINK_MIN) * fit0.k * fit0.span - DETAIL_BAND_GAP - END_FOOT;
  const scale = Math.min(1, (limit - gaps) / want.reduce((a, c) => a + c, 0));
  const rowH = want.map((x) => x * scale);
  if (rowH.some((x) => !(x >= END_ROW_MIN))) return null;
  const bandH = rowH.reduce((a, c) => a + c, 0) + gaps;
  const fit = fitMain(scene, w, h, bandH + DETAIL_BAND_GAP + END_FOOT, extra);
  if (!fit) return null;

  let y = fit.sectionTop + fit.spanZ * fit.k + pad.bottom + DETAIL_BAND_GAP;
  let detail: StairEditorLayout['detail'] = null;
  const tiles: StairEndTile[] = [];
  for (let r = 0; r < rows.length; r++) {
    let x = END_SIDE;
    for (const id of rows[r]) {
      const cell: PxRect = { x, y, w: cellW[r], h: rowH[r] };
      if (id === 'step') {
        const d = scene.detail;
        if (!d) return null;
        const dw = d.xMax - d.xMin;
        const dh = d.zMax - d.zMin;
        const iw = cell.w - 2 * DETAIL_INSET;
        const ih = cell.h - 2 * DETAIL_INSET;
        const kd = dw > 0 && dh > 0 ? Math.min(iw / dw, ih / dh) : 0;
        if (!(kd > fit.k)) return null;
        detail = {
          frame: { ox: cell.x + DETAIL_INSET + (iw - dw * kd) / 2, oy: cell.y + DETAIL_INSET + (ih - dh * kd) / 2, x0: d.xMin, y0: d.zMax, k: kd },
          box: cell,
          caption: true,
        };
      } else {
        const win = ends[id];
        const ww = win.xMax - win.xMin;
        const wh = win.zMax - win.zMin;
        const kt = ww > 0 && wh > 0 ? Math.min((cell.w - 2 * END_INSET) / ww, (cell.h - 2 * END_INSET - END_CAPTION) / wh) : 0;
        // Against the section as it is drawn with this band, the one the detail is read beside.
        if (!(kt >= END_ZOOM_MIN * fit.k)) return null;
        // So small that its margins alone show more than the reach: no detail.
        if (!(END_REACH * kt >= END_INSET + END_CAPTION)) return null;
        // The box is the cell, or less: it shows no more than `END_REACH` around
        // the window. A narrower box stands in the middle of its cell, a lower
        // one at its top. The caption's room counts as margin over the window.
        const box: PxRect = {
          x: cell.x,
          y: cell.y,
          w: Math.min(cell.w, (ww + 2 * END_REACH) * kt),
          h: Math.min(cell.h, (wh + 2 * END_REACH) * kt - END_CAPTION),
        };
        box.x += (cell.w - box.w) / 2;
        const frame: ViewFrame = {
          ox: box.x + (box.w - ww * kt) / 2,
          oy: box.y + END_CAPTION + (box.h - END_CAPTION - wh * kt) / 2,
          x0: win.xMin,
          y0: win.zMax,
          k: kt,
        };
        tiles.push({ id, frame, box, window: shownBox(frame, box) });
      }
      x += cellW[r] + END_GAP;
    }
    y += rowH[r] + END_GAP;
  }
  if (corner) detail = cornerDetail(scene, fit);
  return { plan: fit.plan, section: fit.section, detail, ends: tiles };
};

/**
 * The arrangements of the band for the end details `shown`, in order of
 * preference: [rows, the step detail keeps its corner above the flight]. With
 * both, Bottom and Top side by side come first: half the band each makes them
 * about twice as large as a row of three would. Last, each in a row of its own
 * at the band's full width: for a tile too narrow for two cells, and for a
 * window so long (a slab piece of metres) that half the band shows it hardly
 * enlarged. One alone has a row to itself, or shares it with the step detail
 * on the side the flight has it.
 */
const endTries = (shown: readonly StairEditEnd[]): [RowTile[][], boolean][] => {
  if (shown.length > 1) {
    return [
      [[['bottom', 'top']], true],
      [[['bottom', 'step', 'top']], false],
      [[['bottom', 'top'], ['step']], false],
      [[['bottom'], ['top']], true],
      [[['bottom'], ['step'], ['top']], false],
    ];
  }
  const e = shown[0];
  return [
    [[[e]], true],
    [[e === 'bottom' ? ['bottom', 'step'] : ['step', 'top']], false],
    [[[e], ['step']], false],
  ];
};

/** The scale of the smallest end detail of a layout. */
const leastEnd = (l: StairEditorLayout): number => Math.min(...l.ends.map((t) => t.frame.k));

/**
 * The best layout with the end details `shown` in a band; null = none has room.
 * The height the drawing leaves free is used first. Details that fit there but
 * come out under `END_ZOOM_GOOD` times the section are kept in reserve, for
 * when letting plan and section give way makes none larger. `stepless` = the
 * stair's layout without end details has no step detail: only then may the
 * band cost the step detail its place.
 */
const bandLayout = (
  scene: StairEditScene,
  ends: Record<StairEditEnd, StairEditBox>,
  w: number,
  h: number,
  extra: StairGhostBox | null,
  shown: readonly StairEditEnd[],
  stepless: boolean,
): StairEditorLayout | null => {
  // Without a step detail to place, only the arrangements that leave it out of the band differ.
  const tries = endTries(shown).filter(([, corner]) => corner || scene.detail);
  let weak: StairEditorLayout | null = null;
  // The end details fit but the step detail has no room in its corner.
  let noStep: StairEditorLayout | null = null;
  for (const free of [true, false]) {
    for (const [rows, corner] of tries) {
      const l = withRows(scene, ends, w, h, extra, rows, corner && !!scene.detail, free);
      if (!l) continue;
      if (scene.detail && !l.detail) {
        if (corner && !noStep) noStep = l;
        continue;
      }
      if (free) {
        if (leastEnd(l) >= END_ZOOM_GOOD * l.section.k) return l;
        if (!weak) weak = l;
        continue;
      }
      // Plan and section give way only for details larger than the ones they need not give way for.
      if (weak && !(leastEnd(l) > leastEnd(weak))) continue;
      return l;
    }
  }
  return weak ?? (stepless ? noStep : null);
};

/**
 * Fit a scene into a `w` x `h` pixel box. Plan and section share the x origin
 * and the scale. `extra` (the ghost window) is fitted too: it widens the x span
 * and the section's z span. Null = no room, or nothing to draw.
 *
 * A scene with end windows (`scene.ends`: its concrete is on) also gets the end
 * details in a band under the section, when the tile has room for useful ones:
 * first in the height the drawing leaves free, then with plan and section
 * giving way. Both show where both are worth their room. Where only one is (a
 * very long slab piece makes its Top detail too small, a narrow tile has a
 * single cell), that one shows alone: the end with more handles first, then
 * the other. Where neither does, and for a scene without end windows, the
 * layout is the one of plan, section and step detail alone, number for number.
 */
export const layoutStairEditor = (
  scene: StairEditScene,
  w: number,
  h: number,
  extra?: StairGhostBox | null,
): StairEditorLayout | null => {
  const plain = layoutPlain(scene, w, h, extra ?? null);
  if (!plain || !scene.ends) return plain;
  const handles = (end: StairEditEnd): number => scene.handles.filter((hd) => hd.end === end).length;
  const alone: StairEditEnd[] = handles('top') > handles('bottom') ? ['top', 'bottom'] : ['bottom', 'top'];
  for (const shown of [['bottom', 'top'], [alone[0]], [alone[1]]] as StairEditEnd[][]) {
    const l = bandLayout(scene, scene.ends, w, h, extra ?? null, shown, !plain.detail);
    if (l) return l;
  }
  return plain;
};

/** The frame a view's points are drawn in; null = that view is not shown. */
export const frameOf = (l: StairEditorLayout, view: StairEditView): ViewFrame | null =>
  view === 'plan' ? l.plan : view === 'section' ? l.section : l.detail?.frame ?? null;

/** The section window a box shows through a frame (mm). */
export const shownBox = (f: ViewFrame, b: PxRect): StairGhostBox => ({
  xMin: f.x0 + (b.x - f.ox) / f.k,
  xMax: f.x0 + (b.x + b.w - f.ox) / f.k,
  zMax: f.y0 - (b.y - f.oy) / f.k,
  zMin: f.y0 - (b.y + b.h - f.oy) / f.k,
});

/** The part two windows share; null = none. */
export const boxMeet = (a: StairGhostBox, b: StairGhostBox): StairGhostBox | null => {
  const m: StairGhostBox = {
    xMin: Math.max(a.xMin, b.xMin),
    xMax: Math.min(a.xMax, b.xMax),
    zMin: Math.max(a.zMin, b.zMin),
    zMax: Math.min(a.zMax, b.zMax),
  };
  return m.xMin <= m.xMax && m.zMin <= m.zMax ? m : null;
};

/** A point this far outside a window (mm) still counts as in it. */
const WINDOW_SLACK = 1e-6;

/** `p` held to a window: itself when it lies inside, else the nearest point on the window's border. */
export const heldIn = (win: StairGhostBox, p: Vec2): Vec2 => [
  Math.min(Math.max(p[0], win.xMin), win.xMax),
  Math.min(Math.max(p[1], win.zMin), win.zMax),
];

/**
 * The ends whose connection sizes are drawn in their end detail. An end's
 * dimensions and second grips go together: all of them in its detail when that
 * is drawn and shows every one of their points, else all of them in the
 * section. The drawing asks this once per fit and keeps the answer for the
 * length of a drag, so nothing changes its view while a handle is in hand.
 */
export const endsInDetail = (l: StairEditorLayout, scene: Pick<StairEditScene, 'dims' | 'handles'>): StairEditEnd[] =>
  l.ends
    .filter((t) => {
      const win = t.window;
      const pts: Vec2[] = [
        ...scene.dims.filter((d) => d.end === t.id).flatMap((d) => [d.a, d.b]),
        ...scene.handles.filter((hd) => hd.end === t.id).map((hd) => hd.at),
      ];
      return pts.every(
        (p) =>
          p[0] >= win.xMin - WINDOW_SLACK && p[0] <= win.xMax + WINDOW_SLACK && p[1] >= win.zMin - WINDOW_SLACK && p[1] <= win.zMax + WINDOW_SLACK,
      );
    })
    .map((t) => t.id);

/** The end detail that draws what is tagged `end`, given the ends drawn in their details (`endsInDetail`); null = the section does. */
export const detailFor = (l: StairEditorLayout, end: StairEditEnd | undefined, inDetail: readonly StairEditEnd[]): StairEndTile | null =>
  (end !== undefined && inDetail.includes(end) ? l.ends.find((t) => t.id === end) : undefined) ?? null;

/**
 * Where a dimension is drawn, once: in its end detail (see `endsInDetail`),
 * else in its own view (`tile` null). `dim` is what is drawn there: the
 * dimension itself, or in a detail the dimension with its measured points held
 * to the window, so that a size dragged past the detail's border keeps its
 * line and its value inside it. null = not drawn.
 */
export const dimPlace = (
  l: StairEditorLayout,
  d: StairEditDim,
  inDetail: readonly StairEditEnd[],
): { frame: ViewFrame; tile: StairEditEnd | null; dim: StairEditDim } | null => {
  const t = detailFor(l, d.end, inDetail);
  if (t) return { frame: t.frame, tile: t.id, dim: { ...d, a: heldIn(t.window, d.a), b: heldIn(t.window, d.b) } };
  const f = frameOf(l, d.view);
  return f ? { frame: f, tile: null, dim: d } : null;
};

/** One dimension on screen. */
export interface DimDraw {
  /** The measured points. */
  a: Vec2;
  b: Vec2;
  /** The ends of the dimension line. */
  la: Vec2;
  lb: Vec2;
  /** Unit direction of the measurement and of the offset, on screen. */
  axis: Vec2;
  normal: Vec2;
  /** Where the label is anchored, and how its text sits on that point. */
  label: Vec2;
  anchor: 'start' | 'middle' | 'end';
  baseline: 'auto' | 'central' | 'hanging';
}

export const dimDraw = (f: ViewFrame, d: StairEditDim): DimDraw => {
  const a = toPx(f, d.a);
  const b = toPx(f, d.b);
  // Screen y runs down: the axis flips its y, and so does its left-hand normal.
  const axis: Vec2 = [d.axis[0], -d.axis[1]];
  const left: Vec2 = [-d.axis[1], -d.axis[0]];
  const side = d.side < 0 ? -1 : 1;
  const normal: Vec2 = [left[0] * side, left[1] * side];
  const off = d.side === 0 ? 0 : DIM_OFFSET;
  const la: Vec2 = [a[0] + normal[0] * off, a[1] + normal[1] * off];
  const lb: Vec2 = [b[0] + normal[0] * off, b[1] + normal[1] * off];
  const reach = off + LABEL_GAP;
  const label: Vec2 = [(a[0] + b[0]) / 2 + normal[0] * reach, (a[1] + b[1]) / 2 + normal[1] * reach];
  return {
    a,
    b,
    la,
    lb,
    axis,
    normal,
    label,
    anchor: normal[0] < -0.5 ? 'end' : normal[0] > 0.5 ? 'start' : 'middle',
    baseline: normal[1] < -0.5 ? 'auto' : normal[1] > 0.5 ? 'hanging' : 'central',
  };
};

/** The typed-dimension field's box (px), as `.se-in` in global.css sizes it. */
export const STAIR_FIELD_PX = { w: 64, h: 22 };

/**
 * Where a dimension's field sits in a `w` x `h` drawing: on the label, the way
 * the label's text sits on its point, then moved inside the drawing so that no
 * part of the value being typed is cut off at an edge.
 */
export const fieldBox = (g: Pick<DimDraw, 'label' | 'anchor' | 'baseline'>, w: number, h: number): { left: number; top: number } => {
  const f = STAIR_FIELD_PX;
  const left = g.label[0] - (g.anchor === 'end' ? f.w : g.anchor === 'start' ? 0 : f.w / 2);
  const top = g.label[1] - (g.baseline === 'auto' ? f.h : g.baseline === 'hanging' ? 0 : f.h / 2);
  return {
    left: Math.max(0, Math.min(left, w - f.w)),
    top: Math.max(0, Math.min(top, h - f.h)),
  };
};

/**
 * How far the pointer has dragged a handle: millimetres along the handle's
 * direction. `dir` is that direction in its view (unit, y or z up), `k` the
 * view's scale, and (dx, dy) the pointer's travel on screen (y down).
 */
export const dragTravel = (dir: Vec2, k: number, dx: number, dy: number): number =>
  k > 0 ? (dx * dir[0] - dy * dir[1]) / k : 0;

/** A press becomes a drag once the pointer has moved this far from where it went down (px). */
export const DRAG_START_PX = 3;

/**
 * Which handle a press at (x, y) takes, among handles drawn at `at` (px) with
 * targets of radius `reach`: the one whose mark is nearest, so where two
 * targets overlap each mark still answers to a press on it, whichever is drawn
 * on top. `own` is the index of the handle the press landed on; it is kept when
 * the press is not inside its own target (nothing to compare: a synthetic
 * event), and on a tie.
 */
export const pickGrip = (own: number, at: readonly Vec2[], x: number, y: number, reach: number): number => {
  const gap = (i: number): number => Math.hypot(at[i][0] - x, at[i][1] - y);
  if (!at[own] || gap(own) > reach) return own;
  let best = own;
  for (let i = 0; i < at.length; i++) if (gap(i) < gap(best) - 1e-9) best = i;
  return best;
};

/** The resize cursor along a handle's direction (given in its view, y or z up). */
export const gripCursor = (dir: Vec2): string => {
  const ax = Math.abs(dir[0]);
  const ay = Math.abs(dir[1]);
  if (ax >= 2 * ay) return 'ew-resize';
  if (ay >= 2 * ax) return 'ns-resize';
  // Screen y runs down: a direction up and to the right is the north-east diagonal.
  return dir[0] * dir[1] > 0 ? 'nesw-resize' : 'nwse-resize';
};

/** A length as the editor writes it: millimetres, one decimal at most. */
export const formatMm = (v: number): string => String(Math.round(v * 10) / 10);

/**
 * A typed length (mm); null = not a number, so the entry is refused. The whole
 * text has to be one plain number. A comma is read as the decimal mark when one
 * or two digits follow it ("262,5"); "1,200" could mean 1200 or 1.2, so it is
 * refused, as is anything with other characters ("12abc", "2500/2").
 */
export const parseMm = (text: string): number | null => {
  const t = text.trim();
  const plain = /^[+-]?\d+,\d{1,2}$/.test(t) ? t.replace(',', '.') : t;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(plain)) return null;
  const v = Number(plain);
  return Number.isFinite(v) ? v : null;
};
