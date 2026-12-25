/**
 * The 3D draw list of walls and extrusions (incremental scale stage 7 guard):
 * per solid, its body (fingerprint of the face geometry and outline), its
 * placement matrix, its look, and how it draws (batched entry, own faces, own
 * outline, ghost). Built two ways:
 * - `oldDrawList`: the frozen code of a096661e (tests/oracle/frozen3d);
 * - `newDrawList`: the stage 7 derive (drawItems3d.ts) and plan (solidPlan.ts),
 *   with the caller's caches, so a warm run can be compared with a cold one.
 *
 * Stage 9 moved glass, the x-ray style and member-focus ghosts into the
 * batcher, so an entry no longer records which path draws a solid. It records
 * what is drawn: the face material state (a batch look through the palette
 * bucket's material props, or SolidMesh's own props as the frozen code drew
 * them) and the outline's colour and width.
 */
import type { Id, RenoContext, SceneModel } from "@core/index";
import { ElementMeshCache } from "@core/mesh/elementMeshCache";
import {
  faceClassOf,
  placementMatrix,
  type FaceLook,
} from "../../src/render/scene3d/solidBatch";
import {
  batchedFaceMaterialProps,
  GHOST_OPACITY,
} from "../../src/render/scene3d/batchMaterials";
import {
  solidBatchPlan,
  type PlanStyle,
} from "../../src/render/scene3d/solidPlan";
import type { SolidBody } from "../../src/render/scene3d/solidBody";
import { BodyLease, BodyStore } from "../../src/render/scene3d/bodyStore";
import {
  extrusionItems3d,
  wallItems3d,
  WallSeamCache,
  type SolidItem3d,
} from "../../src/render/scene3d/drawItems3d";
import {
  oldExtrusionItems,
  oldSolidMeshDraw,
  oldWallItems,
  type OldItem,
} from "../oracle/frozen3d/oldDraw3d";
import { COLORS } from "../../src/render/edgeStyle";

export interface DrawView {
  reno: RenoContext | null;
  hiddenLayerIds: Record<Id, boolean>;
  smoothAngle: number;
  style: PlanStyle;
  /** Selected extrusion ids and the member-focus id (ghosts every other extrusion). */
  selected?: ReadonlySet<Id>;
  focusMemberId?: Id;
}

export const DEFAULT_VIEW: DrawView = {
  reno: null,
  hiddenLayerIds: {},
  smoothAngle: 30,
  style: { faceStyle: "by-material", edges: true, edgeWidth: 1, shadows: true },
};

type Edges = ArrayLike<number> | readonly (readonly number[])[];

const fp = (parts: (ArrayLike<number> | null | undefined)[]): string => {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  for (const arr of parts) {
    const n = arr ? arr.length : -1;
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ n, 0x5bd1e995);
    if (!arr) continue;
    for (let i = 0; i < arr.length; i++) {
      f[0] = arr[i];
      a = Math.imul(a ^ u[0], 0x01000193);
      b = Math.imul(b ^ u[0], 0x5bd1e995);
      b ^= b >>> 15;
    }
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
};

const flat = (e: Edges | null | undefined): number[] | null => {
  if (!e) return null;
  if (e.length > 0 && Array.isArray((e as readonly number[][])[0])) {
    const out: number[] = [];
    for (const p of e as readonly (readonly number[])[])
      out.push(p[0], p[1], p[2]);
    return out;
  }
  return Array.from(e as ArrayLike<number>);
};

const bodyFp = (b: SolidBody): string =>
  fp([
    b.geom.getAttribute("position").array as Float32Array,
    b.geom.getAttribute("normal")?.array as Float32Array,
    b.geom.index?.array as Uint32Array,
  ]);

export interface DrawEntry {
  layer: "wall" | "extrusion";
  key: string;
  body: string;
  /** The outline the solid draws, batched or its own (fingerprint), or null. */
  outline: string | null;
  matrix: number[];
  look: string;
  /** The face material as drawn (JSON), the ghost look, or null. */
  faces: string | null;
  /** The outline as drawn: colour and pixel width (JSON), or null. */
  edges: string | null;
}

type Item = (OldItem | SolidItem3d) & { selected: boolean; ghost: boolean };
type Draw = {
  spec: {
    face: FaceLook | null;
    edge: { width: number } | null;
    edgePoints: Edges | null;
    ghost?: boolean;
  } | null;
  ownEdges: boolean;
  ownFaces: boolean;
  ghost: boolean;
};

/** The face material SolidMesh gives a solid it draws itself (its JSX props, a frozen copy). */
export const ownFaceMaterial = (it: Item, style: PlanStyle) => {
  const { faceStyle, shadows, edges } = style;
  const edgesOn =
    (edges || faceStyle === "wireframe" || it.selected) &&
    it.body.edgePoints.length > 0;
  const glass = faceStyle === "by-material" && it.opacity < 1;
  const transparent = faceStyle === "transparent" || glass;
  return {
    color:
      it.renoTint ??
      (faceStyle === "white" || faceStyle === "transparent"
        ? "#ffffff"
        : it.color),
    emissive: it.selected ? COLORS.selected : "#000000",
    emissiveIntensity: it.selected ? 0.28 : 0,
    metalness: faceStyle === "by-material" ? it.metalness : 0,
    roughness: faceStyle === "by-material" ? it.roughness : 0.9,
    transparent,
    opacity:
      faceStyle === "transparent" ? 0.35 : glass ? Math.max(0, it.opacity) : 1,
    depthWrite: !transparent,
    polygonOffset: edgesOn,
    castShadow: shadows && !glass,
    receiveShadow: shadows,
    renderOrder: glass ? 1 : 0,
  };
};

/** The face material the frozen code's batch bucket drew (its old material props: opaque, look colour). */
const oldBatchedFaceMaterial = (l: FaceLook) => ({
  color: l.color,
  emissive: "#000000",
  emissiveIntensity: 0,
  metalness: l.metalness,
  roughness: l.roughness,
  transparent: false,
  opacity: 1,
  depthWrite: true,
  polygonOffset: l.polygonOffset,
  castShadow: l.castShadow,
  receiveShadow: l.receiveShadow,
  renderOrder: 0,
});

/** The face material of a palette bucket slot: its class's material props, the palette colour. */
export const newBatchedFaceMaterial = (face: FaceLook) => {
  const cls = faceClassOf(face);
  const p = batchedFaceMaterialProps(cls);
  return {
    color: face.color,
    emissive: p.emissive,
    emissiveIntensity: p.emissiveIntensity,
    metalness: p.metalness,
    roughness: p.roughness,
    transparent: p.transparent,
    opacity: p.opacity,
    depthWrite: p.depthWrite,
    polygonOffset: p.polygonOffset,
    castShadow: cls.castShadow,
    receiveShadow: cls.receiveShadow,
    renderOrder: cls.renderOrder,
  };
};

/** SolidMesh's ghost mesh and the buckets' ghost pass draw this one look. */
const GHOST = JSON.stringify({
  ghost: COLORS.gridMajor,
  opacity: GHOST_OPACITY,
});

const mark = <T extends { id: Id }>(
  it: T,
  v: DrawView,
): T & { selected: boolean; ghost: boolean } => ({
  ...it,
  selected: !!v.selected?.has(it.id),
  ghost: v.focusMemberId !== undefined && v.focusMemberId !== it.id,
});

const ghostDrawn = (d: Draw): boolean => d.ghost || !!d.spec?.ghost;

const entry = (
  layer: DrawEntry["layer"],
  it: Item,
  d: Draw,
  style: PlanStyle,
  old: boolean,
): DrawEntry => ({
  layer,
  key: it.key,
  body: bodyFp(it.body),
  // SolidMesh draws a ghost as its ghost mesh alone (it returns before the outline).
  outline:
    !ghostDrawn(d) && (d.spec?.edgePoints || d.ownEdges)
      ? fp([flat((d.spec?.edgePoints ?? it.body.edgePoints) as Edges)])
      : null,
  matrix: Array.from(placementMatrix(it.position, it.rotation).elements),
  look: JSON.stringify([
    it.color,
    it.renoTint ?? null,
    it.metalness,
    it.roughness,
    it.opacity,
    it.selected,
    it.ghost,
  ]),
  faces: ghostDrawn(d)
    ? GHOST
    : d.spec?.face
      ? JSON.stringify(
          old
            ? oldBatchedFaceMaterial(d.spec.face)
            : newBatchedFaceMaterial(d.spec.face),
        )
      : d.ownFaces
        ? JSON.stringify(ownFaceMaterial(it, style))
        : null,
  edges: ghostDrawn(d)
    ? null
    : d.spec?.edge
      ? JSON.stringify({ color: COLORS.edge3d, width: d.spec.edge.width })
      : d.ownEdges
        ? JSON.stringify({
            color: it.selected ? COLORS.selected : COLORS.edge3d,
            width: it.selected ? Math.max(style.edgeWidth, 2) : style.edgeWidth,
          })
        : null,
});

const sorted = (xs: DrawEntry[]): DrawEntry[] =>
  xs.sort((a, b) =>
    a.layer + a.key < b.layer + b.key
      ? -1
      : a.layer + a.key > b.layer + b.key
        ? 1
        : 0,
  );

export const oldDrawList = (
  m: SceneModel,
  v: DrawView = DEFAULT_VIEW,
): DrawEntry[] => {
  const out: DrawEntry[] = [];
  const style = { ...v.style };
  for (const it of oldWallItems(m, v.reno, v.hiddenLayerIds, v.smoothAngle)) {
    const w = { ...it, selected: false, ghost: false };
    out.push(entry("wall", w, oldSolidMeshDraw(w, style, true), style, true));
  }
  for (const it of oldExtrusionItems(
    m,
    v.reno,
    v.hiddenLayerIds,
    v.smoothAngle,
  )) {
    const x = mark(it, v);
    out.push(
      entry("extrusion", x, oldSolidMeshDraw(x, style, true), style, true),
    );
  }
  return sorted(out);
};

/** The caches a run of the new derive keeps between models (fresh ones = a cold run). */
export interface NewDerive {
  meshes: ElementMeshCache;
  store: BodyStore;
  wallLease: BodyLease;
  extrusionLease: BodyLease;
  seams: WallSeamCache;
}

export const newDerive = (): NewDerive => {
  const store = new BodyStore();
  return {
    meshes: new ElementMeshCache(),
    store,
    wallLease: new BodyLease(store),
    extrusionLease: new BodyLease(store),
    seams: new WallSeamCache(),
  };
};

const newDraw = (
  it: SolidItem3d & { selected: boolean; ghost: boolean },
  style: PlanStyle,
) => {
  const plan = solidBatchPlan(it, style, true, true);
  const batched = !!plan.spec;
  const ownEdges = plan.edgesOn && !batched;
  const ownFaces =
    style.faceStyle !== "wireframe" && !(batched && plan.batchFaces);
  const nothing = batched && !ownFaces;
  const spec = plan.spec
    ? {
        ...plan.spec,
        edge: plan.spec.edge ? { width: plan.spec.edge.width } : null,
      }
    : null;
  if (plan.spec?.edge && plan.spec.edge.color !== COLORS.edge3d)
    throw new Error("edge colour");
  return {
    spec,
    ownEdges: !nothing && ownEdges,
    ownFaces: !nothing && ownFaces,
    ghost: !nothing && it.ghost,
  };
};

export const newDrawList = (
  m: SceneModel,
  d: NewDerive,
  v: DrawView = DEFAULT_VIEW,
): DrawEntry[] => {
  const view = {
    reno: v.reno,
    hiddenLayerIds: v.hiddenLayerIds,
    smoothAngle: v.smoothAngle,
  };
  const out: DrawEntry[] = [];
  for (const it of wallItems3d(m, view, {
    meshes: d.meshes,
    lease: d.wallLease,
    seams: d.seams,
  })) {
    const w = { ...it, selected: false, ghost: false };
    out.push(entry("wall", w, newDraw(w, v.style), v.style, false));
  }
  for (const it of extrusionItems3d(m, view, {
    meshes: d.meshes,
    lease: d.extrusionLease,
  })) {
    const x = mark(it, v);
    out.push(entry("extrusion", x, newDraw(x, v.style), v.style, false));
  }
  return sorted(out);
};

/** The first entries that differ (for a readable failure), or [] when equal. */
export const drawListDiff = (
  a: DrawEntry[],
  b: DrawEntry[],
  max = 5,
): string[] => {
  const out: string[] = [];
  if (a.length !== b.length) out.push(`length ${a.length} != ${b.length}`);
  const ka = new Map(a.map((e) => [`${e.layer}/${e.key}`, e]));
  for (const e of b) {
    const o = ka.get(`${e.layer}/${e.key}`);
    const sa = JSON.stringify(o);
    const sb = JSON.stringify(e);
    if (sa !== sb) out.push(`${e.layer}/${e.key}: ${sa} != ${sb}`);
    if (out.length >= max) break;
  }
  return out;
};
