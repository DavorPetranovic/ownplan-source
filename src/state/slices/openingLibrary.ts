/**
 * Starter door and window library and the opening demo room (v81, doors and
 * windows as object types, stage 6).
 *
 * `addStarterOpeningLibrary` builds three ordinary, editable opening type
 * Spaces the way a user would in the Object Editor: a hosted editor
 * (addOpeningObjectSpace), Add Frame, boxes sized by parallel links, plain and
 * calculated variables bound to link distances, member heights, offsets and
 * rotation, materials, and a member array. Each box is created in one commit
 * from a closed outline (the route Add Frame uses), since the draw tool would
 * snap and merge boxes that touch.
 *
 * Order matters inside a type whose members are linked to each other (the door
 * handle to its leaf, the casement sash bars to the left stile): every member
 * of the swinging part gets the same offsets and rotation BEFORE the links
 * between them exist. Placement moves each member's own edges, so a link
 * created while two members sat under different transforms would carry one
 * member's offset into the other.
 *
 * Variable names and the IFC 4.3 names they map to (for a later IFC export;
 * names used as vocabulary only):
 *
 * | Variable        | IFC property                                              |
 * | --------------- | --------------------------------------------------------- |
 * | Width, Height   | IfcDoor / IfcWindow OverallWidth, OverallHeight           |
 * | WallThickness   | Pset_DoorLiningProperties / IfcWindowLiningProperties LiningDepth |
 * | Frame           | LiningThickness                                           |
 * | Leaf Thickness  | IfcDoorPanelProperties PanelDepth                         |
 * | OpenAngle       | (no IFC property; operation is IfcDoorTypeOperationEnum)  |
 * | Sash            | IfcWindowPanelProperties FrameThickness                   |
 * | Sash Depth      | IfcWindowPanelProperties FrameDepth                       |
 * | Bars            | IfcWindowLiningProperties MullionThickness count (approx.) |
 * | Glass Thickness | (glazing; no lining property)                             |
 */
import {
  createOpening,
  createPolygonProfile,
  createWall,
  makeId,
  type Id,
  type OpeningKind,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { stampOpeningType } from './openingTypes';
import type { VariableOwner } from './variables';
import type { AppState } from '../store';
import type { Commit, StoreGet, StoreSlice } from './types';

type OpeningLibrarySlice = Pick<AppState, 'addStarterOpeningLibrary' | 'insertOpeningDemo'>;

/** The Space ids of the three starter types. */
export interface StarterOpeningLibrary {
  door: Id;
  fixed: Id;
  casement: Id;
}

/** The names the starter Spaces carry (also how a second run finds them). */
export const STARTER_NAMES = {
  door: 'Door - Single Hinged',
  fixed: 'Window - Fixed',
  casement: 'Window - Casement',
} as const;

/** The name of the demo room's wall (a second insert is refused while it exists). */
export const DEMO_WALL_NAME = 'Opening demo room';

/** True for a wall of the opening demo room ('Opening demo room 1' to '4'). */
export const isDemoWall = (w: { name: string }): boolean => w.name.startsWith(DEMO_WALL_NAME);

const MODEL: VariableOwner = { kind: 'model' };

const COLORS = {
  doorFrame: '#b98b5e',
  leaf: '#d9c3a0',
  handle: '#8d939a',
  windowFrame: '#ecebe6',
  glass: '#9ec4dc',
  sill: '#cfc9bd',
} as const;

/** The edges of an extrusion's outline in drawing order: bottom, right, top, left. */
interface BoxEdges {
  bottom: Id;
  right: Id;
  top: Id;
  left: Id;
}

/**
 * The store-driving helpers for the active editor. Every call is an ordinary
 * store action (one undo step each), except `box`, which adds a named
 * rectangle extrusion in one commit.
 */
const editorKit = (get: StoreGet, commit: Commit) => {
  const s = get;
  const varByName = (name: string): Id => {
    const v = Object.values(s().model.variables ?? {}).find((x) => x.name === name);
    if (!v) throw new Error(`starter library: no variable ${name}`);
    return v.id;
  };
  const plain = (name: string, value: number): Id => {
    const id = s().addVariable(MODEL, null, name);
    if (!id) throw new Error(`starter library: variable ${name} refused`);
    s().setVariableValue(MODEL, id, value);
    return id;
  };
  /** A hidden calculated variable bound to `binding`. */
  const calc = (name: string, expr: string, binding: Parameters<AppState['addVariable']>[1]): Id => {
    const id = s().addVariable(MODEL, binding, name);
    if (!id) throw new Error(`starter library: variable ${name} refused`);
    s().setVariableExpr(MODEL, id, expr);
    s().setVariableHidden(MODEL, id, true);
    return id;
  };
  const bind = (varId: Id, binding: Parameters<AppState['bindVariable']>[2]): void => s().bindVariable(MODEL, varId, binding);
  const box = (name: string, x0: number, y0: number, x1: number, y1: number, height: number): Id => {
    const exId = makeId('extrusion');
    commit((m: SceneModel) => {
      const pid = createPolygonProfile(m, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], `${name} outline`);
      m.extrusions[exId] = { id: exId, name, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height };
      return m;
    }, 'opening.library.member');
    return exId;
  };
  const edges = (ex: Id): BoxEdges => {
    const m = s().model;
    const [bottom, right, top, left] = m.profiles[m.extrusions[ex].outerProfileId].edgeIds;
    return { bottom, right, top, left };
  };
  /** A parallel link from `ref` to `dep`, its distance driven by `varId` when given. */
  const link = (ref: Id, dep: Id, varId?: Id): Id => {
    const before = new Set(Object.keys(s().model.links));
    s().createParallelLink(ref, dep);
    const id = Object.keys(s().model.links).find((l) => !before.has(l));
    if (!id) throw new Error('starter library: link refused');
    if (varId) bind(varId, { target: 'linkDistance', linkId: id });
    return id;
  };
  const material = (name: string, color: string, patch: { opacity?: number; metalness?: number; roughness?: number } = {}): Id => {
    const id = s().addMaterial(name);
    s().updateMaterial(id, { color, ...patch });
    return id;
  };
  const paint = (matId: Id, ids: Id[]): void => ids.forEach((id) => s().setExtrusionMaterial(id, matId));
  return { varByName, plain, calc, bind, box, edges, link, material, paint };
};

/** A new hosted editor of `kind` named `name`, with its frame (3 sides for a door, 4 for a window). */
const startType = (get: StoreGet, kind: OpeningKind, name: string): { spaceId: Id; frame: Id[] } => {
  const spaceId = get().addOpeningObjectSpace(kind);
  get().renameSpace(spaceId, name);
  const frame = get().addFrameMembers({ sides: kind === 'door' ? 3 : 4 });
  if (!frame) throw new Error('starter library: Add Frame refused');
  return { spaceId, frame };
};

/** (a) Door, single hinged: frame as deep as the wall, a leaf hinged at the origin, a lever handle through it. */
const buildDoor = (get: StoreGet, commit: Commit): Id => {
  const k = editorKit(get, commit);
  const { spaceId, frame } = startType(get, 'door', STARTER_NAMES.door);
  const F = k.varByName('Frame');
  const open = k.varByName('OpenAngle');
  const leafT = k.plain('Leaf Thickness', 40);
  const handleZ = k.plain('Handle Height', 1000);

  // Sizes at the editor's current host values (920 x 2040, Frame 50).
  const lw = 920 - 2 * 50;
  const leaf = k.box('Leaf', 0, 0, lw, 40, 2040 - 50);
  const handle = k.box('Handle', lw - 180, -55, lw - 60, 40 + 55, 20);

  // Placement first: both swing together about the hinge at the origin.
  for (const id of [leaf, handle]) {
    k.bind(F, { target: 'memberOffsetX', memberId: id });
    k.bind(open, { target: 'memberRotation', memberId: id });
  }
  const leafY = k.calc('Leaf Y', '-[Leaf Thickness] / 2', { target: 'memberOffsetY', memberId: leaf });
  k.bind(leafY, { target: 'memberOffsetY', memberId: handle });
  k.bind(handleZ, { target: 'memberOffsetZ', memberId: handle });

  // Then the links that size the leaf and keep the handle on it.
  const le = k.edges(leaf);
  const he = k.edges(handle);
  k.link(le.left, le.right, k.calc('Leaf Width', 'Width - 2 * Frame', null));
  k.link(le.bottom, le.top, leafT);
  k.calc('Leaf Height', 'Height - Frame', { target: 'memberHeight', memberId: leaf });
  k.link(le.right, he.left);
  k.link(le.right, he.right);
  k.link(le.bottom, he.bottom);
  k.link(le.top, he.top);

  k.paint(k.material('Door frame', COLORS.doorFrame, { roughness: 0.8 }), frame);
  k.paint(k.material('Door leaf', COLORS.leaf, { roughness: 0.7 }), [leaf]);
  k.paint(k.material('Steel', COLORS.handle, { metalness: 0.8, roughness: 0.35 }), [handle]);
  get().setVariableValue(MODEL, open, 30);
  return spaceId;
};

/** (b) Window, fixed: four-bar frame, a glass pane at opacity 0.3, a sill board projecting past the +Y face. */
const buildFixedWindow = (get: StoreGet, commit: Commit): Id => {
  const k = editorKit(get, commit);
  const { spaceId, frame } = startType(get, 'window', STARTER_NAMES.fixed);
  const W = k.varByName('Width');
  const F = k.varByName('Frame');
  const inner = k.varByName('Frame Inner');
  const glassT = k.plain('Glass Thickness', 10);
  const overhang = k.plain('Overhang', 40);
  const sillT = k.plain('Sill Board', 25);

  // At 1200 x 1200 x 110, Frame 50.
  const glass = k.box('Glass', 0, 0, 1100, 10, 1100);
  k.bind(F, { target: 'memberOffsetX', memberId: glass });
  k.bind(F, { target: 'memberOffsetZ', memberId: glass });
  k.calc('Glass Y', '-[Glass Thickness] / 2', { target: 'memberOffsetY', memberId: glass });
  const ge = k.edges(glass);
  k.link(ge.left, ge.right, inner);
  k.link(ge.bottom, ge.top, glassT);
  k.calc('Glass Height', 'Height - 2 * Frame', { target: 'memberHeight', memberId: glass });

  const sill = k.box('Sill Board', 0, 0, 1200, 40, 25);
  k.calc('Sill Y', 'WallThickness / 2', { target: 'memberOffsetY', memberId: sill });
  const se = k.edges(sill);
  k.link(se.left, se.right, W);
  k.link(se.bottom, se.top, overhang);
  k.bind(sillT, { target: 'memberHeight', memberId: sill });

  k.paint(k.material('Window frame', COLORS.windowFrame, { roughness: 0.6 }), frame);
  k.paint(k.material('Glass', COLORS.glass, { opacity: 0.3, roughness: 0.05 }), [glass]);
  k.paint(k.material('Sill board', COLORS.sill, { roughness: 0.8 }), [sill]);
  return spaceId;
};

/**
 * (c) Window, casement with glazing bars: frame, then a sash of two stiles,
 * two rails, glass and vertical bars, all hinged at the origin and sharing the
 * OpenAngle rotation and the sash offsets. The bars are one member arrayed
 * along X, as many as Bars, evenly spread over the glass.
 */
const buildCasementWindow = (get: StoreGet, commit: Commit): Id => {
  const k = editorKit(get, commit);
  const { spaceId, frame } = startType(get, 'window', STARTER_NAMES.casement);
  const F = k.varByName('Frame');
  const inner = k.varByName('Frame Inner');
  const sash = k.plain('Sash', 50);
  const sashD = k.plain('Sash Depth', 50);
  const glassT = k.plain('Glass Thickness', 10);
  const barW = k.plain('Bar Width', 20);

  // At 1200 x 1200, Frame 50: the sash is 1100 x 1100, its bars 50, the pane 1000 x 1000.
  const sw = 1100;
  const sh = 1100;
  const sb = 50;
  const sd = 50;
  const bars = 2;
  const sp = (sw - 2 * sb) / (bars + 1);
  const stileL = k.box('Sash Stile Left', 0, 0, sb, sd, sh);
  const stileR = k.box('Sash Stile Right', sw - sb, 0, sw, sd, sh);
  const railB = k.box('Sash Rail Bottom', sb, 0, sw - sb, sd, sb);
  const railT = k.box('Sash Rail Top', sb, 0, sw - sb, sd, sb);
  const glass = k.box('Glass', sb, (sd - 10) / 2, sw - sb, (sd + 10) / 2, sh - 2 * sb);
  const bar = k.box('Glazing Bar', sb + sp - 10, 0, sb + sp + 10, sd, sh - 2 * sb);
  const members = [stileL, stileR, railB, railT, glass, bar];

  // Placement first (see the module note).
  const open = get().addVariable(MODEL, { target: 'memberRotation', memberId: stileL }, 'OpenAngle');
  if (!open) throw new Error('starter library: OpenAngle refused');
  get().setVariableValue(MODEL, open, 0);
  const sashY = k.calc('Sash Y', '-[Sash Depth] / 2', { target: 'memberOffsetY', memberId: stileL });
  for (const id of members) {
    k.bind(F, { target: 'memberOffsetX', memberId: id });
    if (id !== stileL) {
      k.bind(open, { target: 'memberRotation', memberId: id });
      k.bind(sashY, { target: 'memberOffsetY', memberId: id });
    }
  }
  for (const id of [stileL, stileR, railB]) k.bind(F, { target: 'memberOffsetZ', memberId: id });
  k.calc('Sash Top Z', 'Height - Frame - Sash', { target: 'memberOffsetZ', memberId: railT });
  const paneZ = k.calc('Pane Z', 'Frame + Sash', { target: 'memberOffsetZ', memberId: glass });
  k.bind(paneZ, { target: 'memberOffsetZ', memberId: bar });

  // Heights.
  const sashH = k.calc('Sash Height', 'Height - 2 * Frame', { target: 'memberHeight', memberId: stileL });
  k.bind(sashH, { target: 'memberHeight', memberId: stileR });
  k.bind(sash, { target: 'memberHeight', memberId: railB });
  k.bind(sash, { target: 'memberHeight', memberId: railT });
  const paneH = k.calc('Pane Height', 'Height - 2 * Frame - 2 * Sash', { target: 'memberHeight', memberId: glass });
  k.bind(paneH, { target: 'memberHeight', memberId: bar });

  // Links, every X position measured from the left stile's hinge edge.
  const L = k.edges(stileL);
  const R = k.edges(stileR);
  const rb = k.edges(railB);
  const rt = k.edges(railT);
  const g = k.edges(glass);
  const b = k.edges(bar);
  const innerRight = k.calc('Sash Inner Right', 'Width - 2 * Frame - Sash', null);
  k.link(L.left, L.right, sash);
  k.link(L.left, R.right, inner);
  k.link(L.left, R.left, innerRight);
  for (const e of [rb, rt, g]) {
    k.link(L.left, e.left, sash);
    k.link(L.left, e.right, innerRight);
  }
  for (const e of [L, R, rb, rt, b]) k.link(e.bottom, e.top, sashD);
  k.link(L.bottom, g.bottom, k.calc('Glass Y', '([Sash Depth] - [Glass Thickness]) / 2', null));
  k.link(g.bottom, g.top, glassT);

  // The bars: one member, arrayed along X by Bars at an even spacing.
  get().setMemberArray(bar, { axis: 'x' });
  const count = get().addVariable(MODEL, { target: 'memberArrayCount', memberId: bar }, 'Bars');
  if (!count) throw new Error('starter library: Bars refused');
  get().setVariableValue(MODEL, count, bars);
  k.calc('Bar Spacing', '(Width - 2 * Frame - 2 * Sash) / (Bars + 1)', { target: 'memberArraySpacing', memberId: bar });
  k.link(L.left, b.left, k.calc('Bar X', 'Sash + [Bar Spacing] - [Bar Width] / 2', null));
  k.link(b.left, b.right, barW);

  const frameMat = k.material('Window frame', COLORS.windowFrame, { roughness: 0.6 });
  k.paint(frameMat, [...frame, stileL, stileR, railB, railT, bar]);
  k.paint(k.material('Glass', COLORS.glass, { opacity: 0.3, roughness: 0.05 }), [glass]);
  return spaceId;
};

/** The starter Spaces already in the project, found by name and host kind. */
const existingStarters = (get: StoreGet): Partial<StarterOpeningLibrary> => {
  const out: Partial<StarterOpeningLibrary> = {};
  for (const sp of Object.values(get().spaces)) {
    if (sp.name === STARTER_NAMES.door && sp.object?.host === 'door') out.door ??= sp.id;
    if (sp.name === STARTER_NAMES.fixed && sp.object?.host === 'window') out.fixed ??= sp.id;
    if (sp.name === STARTER_NAMES.casement && sp.object?.host === 'window') out.casement ??= sp.id;
  }
  return out;
};

/** The demo room's walls and openings (mm; a 6 x 4 m room, its seam at `at`).
 *  An opening's `segIndex` names the side, and each side is its own wall. */
export const demoRoomPlan = (at: Vec2) => {
  const [x, y] = at;
  const baseline: Vec2[] = [
    [x, y],
    [x + 6000, y],
    [x + 6000, y + 4000],
    [x, y + 4000],
    [x, y],
  ];
  const openings: { type: keyof StarterOpeningLibrary; kind: OpeningKind; segIndex: number; distance: number; width: number; sillHeight?: number; headHeight: number }[] = [
    { type: 'door', kind: 'door', segIndex: 0, distance: 700, width: 920, headHeight: 2040 },
    { type: 'fixed', kind: 'window', segIndex: 0, distance: 2600, width: 1800, sillHeight: 900, headHeight: 2100 },
    { type: 'casement', kind: 'window', segIndex: 1, distance: 1550, width: 900, sillHeight: 900, headHeight: 2100 },
    { type: 'fixed', kind: 'window', segIndex: 2, distance: 2700, width: 600, sillHeight: 1500, headHeight: 2100 },
  ];
  return { baseline, openings };
};

export const createOpeningLibrarySlice: StoreSlice<OpeningLibrarySlice> = (_set, get, commit) => ({
  addStarterOpeningLibrary: () => {
    get().ensureHostActive();
    const home = get().activeSpaceId;
    const have = existingStarters(get);
    let lib: StarterOpeningLibrary;
    try {
      lib = {
        door: have.door ?? buildDoor(get, commit),
        fixed: have.fixed ?? buildFixedWindow(get, commit),
        casement: have.casement ?? buildCasementWindow(get, commit),
      };
    } catch (e) {
      if (get().activeSpaceId !== home) get().switchSpace(home);
      get().setNotice(`Starter doors and windows stopped: ${(e as Error).message}`);
      return null;
    }
    if (get().activeSpaceId !== home) get().switchSpace(home);
    get().setToolDefaults('openingType', { door: lib.door, window: lib.fixed });
    return lib;
  },

  insertOpeningDemo: () => {
    get().ensureHostActive();
    if (Object.values(get().model.walls).some(isDemoWall)) {
      get().setNotice('The opening demo room is already in the model.');
      return null;
    }
    const lib = get().addStarterOpeningLibrary();
    if (!lib) return null;
    // Beside whatever the model holds already, on the storey in hand.
    let maxX = -Infinity;
    let minY = Infinity;
    for (const w of Object.values(get().model.walls))
      for (const p of w.baseline) {
        maxX = Math.max(maxX, p[0]);
        minY = Math.min(minY, p[1]);
      }
    const at: Vec2 = Number.isFinite(maxX) ? [Math.ceil((maxX + 3000) / 1000) * 1000, Math.floor(minY / 1000) * 1000] : [0, 0];
    const plan = demoRoomPlan(at);
    const levelId = get().activeLevelId;
    let wallId: Id | null = null;
    commit((m) => {
      // One single-run wall per side sharing a chainId, as the Wall tool draws
      // a chain (v77), so a save and load keeps the walls and their names.
      const runs: Id[] = [];
      for (let i = 0; i + 1 < plan.baseline.length; i++) {
        const wid = createWall(m, [plan.baseline[i], plan.baseline[i + 1]], `${DEMO_WALL_NAME} ${i + 1}`, {
          thickness: 200,
          ...(m.levels[levelId] ? { levelId } : {}),
        });
        m.walls[wid].chainId = runs[0] ?? wid;
        runs.push(wid);
      }
      wallId = runs[0];
      for (const o of plan.openings) {
        const { type, segIndex, ...spec } = o;
        const id = createOpening(m, { wallId: runs[segIndex], segIndex: 0, ...spec });
        if (id) stampOpeningType(get(), m, id, lib[type]);
      }
      return m;
    }, 'opening.demo');
    return wallId;
  },
});
