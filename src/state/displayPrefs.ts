/**
 * Display-only preferences — view-time toggles that affect how the model is
 * drawn but never the model data (not undoable, not part of the SceneModel).
 * Kept in a small standalone Zustand store (like `dxf/dxfDrawings`) so it's
 * independent of the main store, and persisted to localStorage so the choice
 * survives a reload (matching the split-fraction / settings-panel convention).
 *
 * `lineWeightMode`:
 *   - `true` — render edges at their true plotted pen weight, drawn at paper size
 *     in model units so it scales with zoom (see `scene2d/BatchedEdges.trueWeightLine`).
 *   - `thin` — draw every edge as a 1px hairline, regardless of pen weight, for
 *     fast/legible editing (Archicad's "Thin / True Line Weight" display switch).
 *
 * `planScale` is the active **drawing scale denominator** of the model canvas
 * (e.g. 100 = 1:100). The scale-less model plan needs a scale so scale-dependent
 * styling — paper-space text today; true line weights / dashes next — can size
 * against it. The View settings card sets it; it defaults to the nominal 1:100
 * and is persisted like `lineWeightMode`. While a view is open its scale
 * applies instead (`viewScale`, D9 A), never written to storage.
 */
import { create } from 'zustand';
import type { FaceStyle3D } from '@core/index';
import { capNavOpen } from './navOpenKeys';

export type LineWeightMode = 'true' | 'thin';

// The face-style union lives in core (Views persist it in `View.style3d`);
// re-exported here for the display-prefs consumers.
export type { FaceStyle3D } from '@core/index';

const LINE_WEIGHT_KEY = 'cadd.lineWeightMode';
const PLAN_SCALE_KEY = 'cadd.planScale';
const OVERLAY_SCALE_KEY = 'cadd.overlayScale';
const FACE_STYLE_3D_KEY = 'cadd.faceStyle3d';
const EDGES_3D_KEY = 'cadd.edges3d';
const EDGE_WIDTH_3D_KEY = 'cadd.edgeWidth3d';
const SMOOTH_ANGLE_3D_KEY = 'cadd.smoothAngle3d';
const SHADOWS_3D_KEY = 'cadd.shadows3d';
const ZOOM_3D_KEY = 'cadd.zoom3d';
const PLAN_CUT_KEY = 'cadd.planCut';
const NAV_TAB_KEY = 'cadd.nav.tab';
const NAV_STYLE_KEY = 'cadd.nav.style';
const NAV_LENS_KEY = 'cadd.nav.lens';
const NAV_MARKS_KEY = 'cadd.nav.inheritanceMarks';
const NAV_OPEN_KEY = 'cadd.nav.open';

/** The Navigator's tabs (D18 B): Project, Views, Sheets, Issues. */
export type NavTab = 'project' | 'views' | 'sheets' | 'issues';
export const NAV_TABS: readonly NavTab[] = ['project', 'views', 'sheets', 'issues'];
/** The Navigator's style (D17 B): one preference over the same rows. */
export type NavStyle = 'tabs' | 'tree';
export const NAV_STYLES: readonly NavStyle[] = ['tabs', 'tree'];
/**
 * The Tree style's lens (D17 B / D20 B): Documentation (the four tabs' rows
 * as one tree), Model by type, Model by storey, Unused.
 */
export type NavLens = 'doc' | 'type' | 'storey' | 'unused';
export const NAV_LENSES: readonly NavLens[] = ['doc', 'type', 'storey', 'unused'];
/**
 * How the Navigator shows who inherits a folder's view preset (UI-2 A / UI-37):
 * the exception tone, the branch lines, both (the default) or neither.
 */
export type InheritanceMarks = 'off' | 'tone' | 'lines' | 'both';
export const INHERITANCE_MARKS: readonly InheritanceMarks[] = ['off', 'tone', 'lines', 'both'];

/**
 * What the wheel does in a 3D view: toward the orbit point, or toward the
 * cursor and on past what is under it (in trial).
 */
export type Zoom3D = 'orbit' | 'cursor';
export const ZOOMS_3D: readonly Zoom3D[] = ['orbit', 'cursor'];

/** Default drawing-scale denominator for the model plan (1:100). */
export const DEFAULT_PLAN_SCALE = 100;

/** User multiplier for overlay glyph sizes (1 = nominal). Clamped to this range. */
export const OVERLAY_SCALE_MIN = 0.25;
export const OVERLAY_SCALE_MAX = 4;
const clampOverlayScale = (v: number): number =>
  Math.min(OVERLAY_SCALE_MAX, Math.max(OVERLAY_SCALE_MIN, v));

const loadLineWeightMode = (): LineWeightMode => {
  try {
    return localStorage.getItem(LINE_WEIGHT_KEY) === 'thin' ? 'thin' : 'true';
  } catch {
    return 'true';
  }
};
const saveLineWeightMode = (mode: LineWeightMode): void => {
  try {
    localStorage.setItem(LINE_WEIGHT_KEY, mode);
  } catch {
    // Storage unavailable (private mode / SSR) — keep the in-memory state only.
  }
};

const loadPlanScale = (): number => {
  try {
    const v = Number(localStorage.getItem(PLAN_SCALE_KEY));
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_PLAN_SCALE;
  } catch {
    return DEFAULT_PLAN_SCALE;
  }
};
const savePlanScale = (scale: number): void => {
  try {
    localStorage.setItem(PLAN_SCALE_KEY, String(scale));
  } catch {
    // Storage unavailable — keep the in-memory state only.
  }
};

/** 3D edge line thickness (screen px). Clamped to this range. */
export const EDGE_WIDTH_3D_MIN = 0.5;
export const EDGE_WIDTH_3D_MAX = 8;
const clampEdgeWidth3d = (v: number): number =>
  Math.min(EDGE_WIDTH_3D_MAX, Math.max(EDGE_WIDTH_3D_MIN, v));

/** 3D smooth angle (degrees): dihedral edges sharper than this get outlined
 *  (and shade with a hard crease); smoother ones stay smooth. */
export const SMOOTH_ANGLE_3D_MIN = 1;
export const SMOOTH_ANGLE_3D_MAX = 89;
export const DEFAULT_SMOOTH_ANGLE_3D = 35;
const clampSmoothAngle3d = (v: number): number =>
  Math.min(SMOOTH_ANGLE_3D_MAX, Math.max(SMOOTH_ANGLE_3D_MIN, v));

const FACE_STYLES_3D: readonly FaceStyle3D[] = ['by-material', 'white', 'transparent', 'wireframe'];

const loadFaceStyle3d = (): FaceStyle3D => {
  try {
    const v = localStorage.getItem(FACE_STYLE_3D_KEY) as FaceStyle3D | null;
    return v && FACE_STYLES_3D.includes(v) ? v : 'by-material';
  } catch {
    return 'by-material';
  }
};

const loadBool = (key: string, fallback: boolean): boolean => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === 'true';
  } catch {
    return fallback;
  }
};

const loadClampedNumber = (key: string, fallback: number, clamp: (v: number) => number): number => {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && localStorage.getItem(key) !== null ? clamp(v) : fallback;
  } catch {
    return fallback;
  }
};

const loadChoice = <T extends string>(key: string, choices: readonly T[], fallback: T): T => {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && choices.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
};

/** Expanded / collapsed Navigator rows by key (only the ones the user toggled). */
const loadNavOpen = (): Record<string, boolean> => {
  try {
    const raw = localStorage.getItem(NAV_OPEN_KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return capNavOpen(Object.fromEntries(Object.entries(v).filter(([, b]) => typeof b === 'boolean')) as Record<string, boolean>);
  } catch {
    return {};
  }
};

const save = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable — keep the in-memory state only.
  }
};

const loadOverlayScale = (): number => {
  try {
    const v = Number(localStorage.getItem(OVERLAY_SCALE_KEY));
    return Number.isFinite(v) && v > 0 ? clampOverlayScale(v) : 1;
  } catch {
    return 1;
  }
};
const saveOverlayScale = (scale: number): void => {
  try {
    localStorage.setItem(OVERLAY_SCALE_KEY, String(scale));
  } catch {
    // Storage unavailable — keep the in-memory state only.
  }
};

interface DisplayPrefsState {
  lineWeightMode: LineWeightMode;
  setLineWeightMode: (mode: LineWeightMode) => void;
  toggleLineWeightMode: () => void;
  /** The scale the model canvas draws at: the open view's (`viewScale`), else the browser default. */
  planScale: number;
  /** The browser's default scale (persisted), used while no view scale applies (D9 A). */
  defaultPlanScale: number;
  /** Set the browser's default scale. */
  setPlanScale: (scale: number) => void;
  /** The working scale of the open view (S7, mirrored from the store); null = the default. */
  viewScale: number | null;
  setViewScale: (scale: number | null) => void;
  /** Multiplier applied to every 2D overlay glyph's on-screen pixel size. */
  overlayScale: number;
  setOverlayScale: (scale: number) => void;
  /** 3D face style (by-material / white / transparent / wireframe). */
  faceStyle3d: FaceStyle3D;
  setFaceStyle3d: (style: FaceStyle3D) => void;
  /** Show crease edges in the 3D view (wireframe style forces them on). */
  edges3d: boolean;
  setEdges3d: (on: boolean) => void;
  /** 3D edge thickness in screen px. */
  edgeWidth3d: number;
  setEdgeWidth3d: (px: number) => void;
  /** Crease threshold (degrees) for 3D edge extraction + normal splitting. */
  smoothAngle3d: number;
  setSmoothAngle3d: (deg: number) => void;
  /** Sun shadows in the 3D view (off by default — costs performance). */
  shadows3d: boolean;
  setShadows3d: (on: boolean) => void;
  /**
   * Stage 17: shadows suspended because the shadow pass ran over its frame
   * budget (ShadowSun). Not saved. Any shadow toggle (here or in a 3D style)
   * ends it, and after that toggle it never fires again in this session.
   */
  shadowsAutoOff: boolean;
  /** Whether a shadow pass over budget may still switch shadows off. */
  shadowsAutoOffArmed: boolean;
  /** Switch shadows off for the budget (no-op once disarmed). Returns whether it did. */
  suspendShadows: () => boolean;
  /** A shadow toggle by the user: ends a suspension (and disarms it). */
  shadowsToggled: () => void;
  /** The wheel zoom of a 3D view (File > Settings). */
  zoom3d: Zoom3D;
  setZoom3d: (zoom: Zoom3D) => void;
  /** Plan display (v73): real horizontal cut + projection below it, drawn over the plan symbols. */
  planCut: boolean;
  setPlanCut: (on: boolean) => void;
  /** The Navigator tab showing (UI-10: persists per browser). */
  navTab: NavTab;
  setNavTab: (tab: NavTab) => void;
  /** The Navigator style (D17 B). */
  navStyle: NavStyle;
  setNavStyle: (style: NavStyle) => void;
  /** The Tree style's lens (persists per browser, like the tab). */
  navLens: NavLens;
  setNavLens: (lens: NavLens) => void;
  /** Options > Navigator > Inheritance marks (default Both, UI-37). */
  inheritanceMarks: InheritanceMarks;
  setInheritanceMarks: (marks: InheritanceMarks) => void;
  /** Rows the user expanded (true) or collapsed (false); others use their default. */
  navOpen: Record<string, boolean>;
  setNavOpen: (key: string, open: boolean) => void;
  /** Drop the remembered rows `live` rejects (a project just loaded), within the size cap. */
  pruneNavOpen: (live: (key: string) => boolean) => void;
}

export const useDisplayPrefs = create<DisplayPrefsState>((set, get) => ({
  lineWeightMode: loadLineWeightMode(),
  setLineWeightMode: (mode) => {
    set({ lineWeightMode: mode });
    saveLineWeightMode(mode);
  },
  toggleLineWeightMode: () => get().setLineWeightMode(get().lineWeightMode === 'true' ? 'thin' : 'true'),
  planScale: loadPlanScale(),
  defaultPlanScale: loadPlanScale(),
  setPlanScale: (scale) => {
    if (!(Number.isFinite(scale) && scale > 0)) return;
    set({ defaultPlanScale: scale, planScale: get().viewScale ?? scale });
    savePlanScale(scale);
  },
  viewScale: null,
  setViewScale: (scale) => {
    const v = scale !== null && Number.isFinite(scale) && scale > 0 ? scale : null;
    if (v === get().viewScale) return;
    set({ viewScale: v, planScale: v ?? get().defaultPlanScale });
  },
  overlayScale: loadOverlayScale(),
  setOverlayScale: (scale) => {
    if (!Number.isFinite(scale)) return;
    const clamped = clampOverlayScale(scale);
    set({ overlayScale: clamped });
    saveOverlayScale(clamped);
  },
  faceStyle3d: loadFaceStyle3d(),
  setFaceStyle3d: (style) => {
    if (!FACE_STYLES_3D.includes(style)) return;
    set({ faceStyle3d: style });
    save(FACE_STYLE_3D_KEY, style);
  },
  edges3d: loadBool(EDGES_3D_KEY, true),
  setEdges3d: (on) => {
    set({ edges3d: on });
    save(EDGES_3D_KEY, String(on));
  },
  edgeWidth3d: loadClampedNumber(EDGE_WIDTH_3D_KEY, 1.5, clampEdgeWidth3d),
  setEdgeWidth3d: (px) => {
    if (!Number.isFinite(px)) return;
    const clamped = clampEdgeWidth3d(px);
    set({ edgeWidth3d: clamped });
    save(EDGE_WIDTH_3D_KEY, String(clamped));
  },
  smoothAngle3d: loadClampedNumber(SMOOTH_ANGLE_3D_KEY, DEFAULT_SMOOTH_ANGLE_3D, clampSmoothAngle3d),
  setSmoothAngle3d: (deg) => {
    if (!Number.isFinite(deg)) return;
    const clamped = clampSmoothAngle3d(deg);
    set({ smoothAngle3d: clamped });
    save(SMOOTH_ANGLE_3D_KEY, String(clamped));
  },
  shadows3d: loadBool(SHADOWS_3D_KEY, false),
  setShadows3d: (on) => {
    get().shadowsToggled();
    set({ shadows3d: on });
    save(SHADOWS_3D_KEY, String(on));
  },
  shadowsAutoOff: false,
  shadowsAutoOffArmed: true,
  suspendShadows: () => {
    if (!get().shadowsAutoOffArmed || get().shadowsAutoOff) return false;
    set({ shadowsAutoOff: true });
    return true;
  },
  shadowsToggled: () => {
    if (get().shadowsAutoOff) set({ shadowsAutoOff: false, shadowsAutoOffArmed: false });
  },
  zoom3d: loadChoice(ZOOM_3D_KEY, ZOOMS_3D, 'orbit'),
  setZoom3d: (zoom) => {
    if (!ZOOMS_3D.includes(zoom)) return;
    set({ zoom3d: zoom });
    save(ZOOM_3D_KEY, zoom);
  },
  planCut: loadBool(PLAN_CUT_KEY, false),
  setPlanCut: (on) => {
    set({ planCut: on });
    save(PLAN_CUT_KEY, String(on));
  },
  navTab: loadChoice(NAV_TAB_KEY, NAV_TABS, 'project'),
  setNavTab: (tab) => {
    if (!NAV_TABS.includes(tab)) return;
    set({ navTab: tab });
    save(NAV_TAB_KEY, tab);
  },
  navStyle: loadChoice(NAV_STYLE_KEY, NAV_STYLES, 'tabs'),
  setNavStyle: (style) => {
    if (!NAV_STYLES.includes(style)) return;
    set({ navStyle: style });
    save(NAV_STYLE_KEY, style);
  },
  navLens: loadChoice(NAV_LENS_KEY, NAV_LENSES, 'doc'),
  setNavLens: (lens) => {
    if (!NAV_LENSES.includes(lens)) return;
    set({ navLens: lens });
    save(NAV_LENS_KEY, lens);
  },
  inheritanceMarks: loadChoice(NAV_MARKS_KEY, INHERITANCE_MARKS, 'both'),
  setInheritanceMarks: (marks) => {
    if (!INHERITANCE_MARKS.includes(marks)) return;
    set({ inheritanceMarks: marks });
    save(NAV_MARKS_KEY, marks);
  },
  navOpen: loadNavOpen(),
  setNavOpen: (key, open) => {
    // The key moves to the newest end, so the cap drops the rows left alone longest.
    const rest = { ...get().navOpen };
    delete rest[key];
    const navOpen = capNavOpen({ ...rest, [key]: open });
    set({ navOpen });
    save(NAV_OPEN_KEY, JSON.stringify(navOpen));
  },
  pruneNavOpen: (live) => {
    const cur = get().navOpen;
    const navOpen = capNavOpen(Object.fromEntries(Object.entries(cur).filter(([k]) => live(k))));
    if (Object.keys(navOpen).length === Object.keys(cur).length) return;
    set({ navOpen });
    save(NAV_OPEN_KEY, JSON.stringify(navOpen));
  },
}));
