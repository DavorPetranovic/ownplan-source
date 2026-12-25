/**
 * Stair editors: what the stair editor tile draws and how its handles and typed
 * dimensions turn into parameter patches. One editor per builder, pure in
 * (params, site); nothing here is persisted and nothing reads the store.
 *
 * Coordinates are the STAIR FRAME in millimetres. View 'plan' is (x, y): x up
 * the flight, y across it. Views 'section' and 'detail' are (x, z): the flight's
 * side view, z up from the home storey. The detail is an enlarged window of the
 * section, so its points are section points. So are the two end views (the foot
 * and the top of the flight, `StairEditScene.ends`): a dimension or a handle
 * tagged with an `end` belongs to the section and is shown in that window too.
 */
import type { Vec2 } from '../geometry/vec2';
import type { StairParams } from '../types';
import { basicStairEditor } from './basicEditor';
import { stringerStairEditor } from './stringerEditor';
import { halfStairEditor, quarterStairEditor } from './turnEditor';
import type { StairPart, StairSite } from './types';

export type StairEditView = 'plan' | 'section' | 'detail';

/** A window of the section (mm, stair frame). */
export interface StairEditBox {
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
}

/** The two ends of the flight that have an enlarged view. */
export type StairEditEnd = 'bottom' | 'top';

/** One dimension of the editor drawing. */
export interface StairEditDim {
  id: string;
  view: StairEditView;
  /** The measured points, in the view's coordinates. They coincide when the value is 0. */
  a: Vec2;
  b: Vec2;
  /** Unit direction of the measurement, a towards b. Defined also when a and b coincide. */
  axis: Vec2;
  /**
   * Where the dimension line sits: +1 to the left of `axis` (its counter-clockwise
   * normal), -1 to the right, 0 on the measured line itself.
   */
  side: number;
  /** Millimetres, as drawn. */
  value: number;
  /** Text shown in place of the plain value. */
  label?: string;
  /** false = read-only (`typed` refuses it). */
  editable: boolean;
  /** The end whose enlarged view also shows this (its `view` stays 'section'). */
  end?: StairEditEnd;
}

/** One drag handle of the editor drawing. */
export interface StairEditHandle {
  id: string;
  view: StairEditView;
  /** In the view's coordinates. */
  at: Vec2;
  /** Unit direction of a positive drag, in the view's coordinates. */
  dir: Vec2;
  /** Moves 1 mm along `dir` per 1 mm of travel while unclamped, and may snap to the ghost. */
  snap?: boolean;
  /**
   * With `snap`: the largest reach of the snap for this handle (mm). For a
   * handle whose whole travel is short, so the snap cannot swallow it. Absent =
   * the app's own reach.
   */
  snapReach?: number;
  /** The end whose enlarged view also shows this (its `view` stays 'section'). */
  end?: StairEditEnd;
}

export interface StairEditScene {
  plan: { outline: Vec2[]; treads: [Vec2, Vec2][]; arrow: [Vec2, Vec2][] };
  section: {
    /** The parts that are on, in the builder's body order (concrete, tread, riser; tread, stringer, post); closed rings, counter-clockwise. */
    shapes: { part: StairPart; rings: Vec2[][] }[];
    /** The home floor and the arrival floor. */
    floors: [Vec2, Vec2][];
  };
  /** The section window the step detail enlarges; null = no plates to detail. */
  detail: StairEditBox | null;
  /** The section windows the end views enlarge; null = no concrete, nothing to connect. */
  ends: Record<StairEditEnd, StairEditBox> | null;
  dims: StairEditDim[];
  handles: StairEditHandle[];
  readout: { riserHeight: number; twoRPlusG: number };
  /** Extent of the drawn geometry (dimension lines excluded). Plan and section share x. */
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number; zMin: number; zMax: number };
}

export interface StairEditor {
  /** The drawing for these parameters; null = nothing to draw (unreadable or degenerate). */
  scene(params: StairParams, site: StairSite): StairEditScene | null;
  /**
   * The patch of a drag: `delta` is the pointer travel along the handle's `dir`
   * in millimetres, measured from the drag's start, and `start` the parameters at
   * that moment. An unknown handle gives an empty patch. `exact` (a drag snapped
   * to the ghost) keeps the handle's limits but skips its grid: the value is
   * rounded to 0.1 mm only.
   */
  drag(handle: string, start: StairParams, site: StairSite, delta: number, opts?: { exact?: boolean }): StairParams;
  /** The patch of a typed dimension value; null = refused. */
  typed(dim: string, start: StairParams, site: StairSite, value: number): StairParams | null;
}

// A Map, so a stored builder id like "constructor" cannot hit a prototype key.
const editors = new Map<string, StairEditor>([
  ['basic', basicStairEditor],
  ['quarter', quarterStairEditor],
  ['half', halfStairEditor],
  ['stringer', stringerStairEditor],
]);

/** The editor of a builder; undefined = that builder has none (its stairs are edited in Properties only). */
export const stairEditor = (builderId: string): StairEditor | undefined => editors.get(builderId);
