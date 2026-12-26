/**
 * 3D bodies for imported external models (v61). Each record renders one
 * `SolidMesh` per texture part (`importedOrientedParts` — scale / mirror /
 * tilt baked, identity-cached), with the crease OUTLINE built once from the
 * position-welded union (per-part edges would draw every UV seam as a false
 * crease and miss dihedral edges along part boundaries). The cheap placement
 * fields ride on the object3D: position (plan XY + storey Z + base offset)
 * and plan rotation about Z — a move or plan-rotate re-renders with the SAME
 * geometries, mirroring the plan projection's memoisation split.
 *
 * Textures: embedded compressed bytes → object-URL → THREE.Texture, cached by
 * content. glTF UV convention is flipY = false (FBX / OBJ / 3DS UVs arrive
 * already V-flipped from the decode, decodePartUvs); colour maps are sRGB. An
 * untextured part draws in its source colour (captured at import) and, below
 * opacity 1, translucent like glass; one without a colour (imports from before
 * colours, loader stand-ins) and the white/transparent face styles (handled in
 * SolidMesh) fall back to the record's Ownplan material colour.
 *
 * Imported models are always top level (never group members) and can't be
 * boolean operands, so placement is a plain iteration — no `solidPlacements`
 * analogue needed.
 *
 * Levels of detail (incremental scale stage 17, `importedLod.ts`): while the
 * view's imported triangles fit the full budget every placement draws as
 * above. Past it, placements nearest the camera (and the selected one) stay
 * full; the rest draw their def's simplified parts, or its box, instanced per
 * def, part and look, without the outline. The plan re-runs as the camera
 * moves (throttled) and when a simplified level arrives from the worker.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  importedOutlineMesh,
  importedOrientedParts,
  importedPartTexture,
  isTranslucentPart,
  importedPartColor,
  resolveLook,
  CLEAR_COAT_ROUGHNESS,
  LEVEL_0_ID,
  isRenoHidden,
  isLayerHidden,
  renoStyle,
  statusOf,
  type FaceStyle3D,
  type MeshData,
  type OrientedPart,
  type PickCandidate,
  type SurfaceExtras,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { lazyPick3d } from './usePick3d';
import { solidClick3d, type SolidClickCommit } from './solidClick3d';
import { useStyle3d } from '../useStyle3d';
import { COLORS } from '../edgeStyle';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';
import { SolidMesh, buildEdgePoints, type SolidBody } from './SolidMesh';
import { TINT_ORDER, tintMaterialProps } from './batchMaterials';
import { TINT_USER_DATA } from './SolidBatchLayer';
import { setGhostRaycast, useGhostOthers } from './ghostOthers';
import { underPressure } from './renderScale';
import { pageLodBudget, planLod, sharedImportedLod, type ImportedLodStore, type LodLevel, type LodPlan } from './importedLod';
import { useTextureLease } from './useTextureLease';
import { partFinish, partFinishKey, partMaps, type Emissive, type PartFinish } from './importedFinish';
import { drawMaps, type DrawnMaps } from './materialMapSet';
import { BLEND_ORDER, CLOTH_ORDER, CLOTH_PROPS, clothShades, faceProps } from './clothLayers';
import { finishPatch, finishUniforms, isCloth, setFinishUniforms } from './realGloss';

const LOD_BUDGET = pageLodBudget();
import { faceColor, TRANSPARENT_OPACITY } from './solidPlan';
import { GHOST_OPACITY } from './batchMaterials';

// --- Geometry caches (keyed on identity-stable oriented meshes) -------------

interface PartBodyEntry {
  /** The crease angle the normals were made at; null = the part's own. */
  angle: number | null;
  geom: THREE.BufferGeometry;
}

/** Display geometry per oriented part mesh — its own normals, else creased ones, + UVs. Imported
 *  meshes can be heavy, and the oriented mesh is identity-stable across
 *  unrelated commits, so the Three geometry must not rebuild per commit. */
const partGeomCache = new WeakMap<MeshData, PartBodyEntry>();

const partGeometry = (part: OrientedPart, smoothAngleDeg: number): THREE.BufferGeometry => {
  const hit = partGeomCache.get(part.mesh);
  if (hit && (hit.angle === null || hit.angle === smoothAngleDeg)) return hit.geom;
  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.BufferAttribute(part.mesh.positions, 3));
  if (part.uvs) indexed.setAttribute('uv', new THREE.BufferAttribute(part.uvs, 2));
  indexed.setIndex(new THREE.BufferAttribute(part.mesh.indices, 1));
  if (part.normals) {
    // The file says how its surface bends (v127): no crease angle to apply.
    indexed.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
    partGeomCache.set(part.mesh, { angle: null, geom: indexed });
    return indexed;
  }
  // toCreasedNormals expands every attribute through toNonIndexed, so the UVs
  // stay aligned with the creased positions.
  const geom = toCreasedNormals(indexed, THREE.MathUtils.degToRad(smoothAngleDeg));
  indexed.dispose();
  partGeomCache.set(part.mesh, { angle: smoothAngleDeg, geom });
  return geom;
};

interface EdgeEntry {
  angle: number;
  points: [number, number, number][];
}

/** Crease outline per welded-union mesh (one outline per record). */
const edgeCache = new WeakMap<MeshData, EdgeEntry>();

const unionEdgePoints = (union: MeshData, smoothAngleDeg: number): [number, number, number][] => {
  const hit = edgeCache.get(union);
  if (hit && hit.angle === smoothAngleDeg) return hit.points;
  const points = buildEdgePoints(union, smoothAngleDeg);
  edgeCache.set(union, { angle: smoothAngleDeg, points });
  return points;
};

const NO_EDGES: [number, number, number][] = [];

/** One visible placement, what it draws at full detail and where. */
export interface Placement {
  id: string;
  parts: OrientedPart[];
  tris: number;
  color: string;
  renoTint?: string;
  metalness: number;
  roughness: number;
  surface?: SurfaceExtras;
  /** Glass or cloth by source material (`ImportedModel.cloth`). */
  cloth?: Record<string, boolean>;
  /** The placement material's opacity: what a part with no look of its own draws with. Absent = opaque. */
  opacity?: number;
  position: [number, number, number];
  rotation: [number, number, number];
}

/** Least time between two LOD plans while the camera moves (ms). */
const LOD_THROTTLE_MS = 250;

const sameLevels = (a: Map<string, LodLevel> | null, b: Map<string, LodLevel>): boolean => {
  if (!a || a.size !== b.size) return false;
  for (const [k, v] of b) if (a.get(k) !== v) return false;
  return true;
};

/** DEV: the last plan (the stress driver reads it). */
const lodSeen = { total: 0, full: 0, simplified: 0, box: 0, plans: 0 };
if (import.meta.env.DEV && typeof window !== 'undefined')
  (window as unknown as Record<string, unknown>).__caddImportedLod = { plan: lodSeen, store: () => sharedImportedLod().stats };

/**
 * Stage 17: the level of each placement, or null while every placement is
 * full (under budget: the drawing of before this stage). Re-plans when the
 * placements change, when a simplified level arrives, and (throttled) when the
 * camera moves.
 */
const useLodLevels = (placements: Placement[], isSelected: (id: string) => boolean): Map<string, LodLevel> | null => {
  const lod = sharedImportedLod();
  const camera = useThree((s) => s.camera);
  const total = useMemo(() => placements.reduce((a, p) => a + p.tris, 0), [placements]);
  const over = total > LOD_BUDGET.full;
  const gl = useThree((s) => s.gl);
  // Only reprioritise imports already using LOD. Starting a simplification
  // job for a smaller model on the first drag would slow that drag down.
  const [reduced, setReduced] = useState(false);
  // Bumped when the camera moved (throttled) or a simplified level arrived: the plan runs again.
  const [tick, bump] = useReducer((x: number) => x + 1, 0);
  const last = useRef({ at: -Infinity, matrix: new THREE.Matrix4(), timer: 0 as ReturnType<typeof setTimeout> | 0, levels: null as Map<string, LodLevel> | null });
  // Planned during render, so a load past the budget never draws every placement at full detail first.
  const levels = useMemo(() => {
    const l = last.current;
    l.at = performance.now();
    if (!over) return (l.levels = null);
    const eye = new THREE.Vector3();
    if (camera) {
      camera.updateMatrixWorld();
      l.matrix.copy(camera.matrixWorld);
      eye.setFromMatrixPosition(camera.matrixWorld);
    }
    const p: LodPlan = planLod(
      placements.map((x) => {
        // Asking starts the simplification (once per def and orientation).
        const simple = lod.simplified(x.parts);
        return {
          id: x.id,
          tris: x.tris,
          simpleTris: simple ? lod.simplifiedTris(x.parts) : null,
          dist: eye.distanceTo(new THREE.Vector3(...x.position)),
          forceFull: isSelected(x.id),
        };
      }),
      reduced ? { ...LOD_BUDGET, full: LOD_BUDGET.full / 2 } : LOD_BUDGET,
    );
    Object.assign(lodSeen, { total: p.total, full: p.full, simplified: p.simplified, box: p.box, plans: lodSeen.plans + 1 });
    // An equal plan keeps the old map, so the drawing below is not rebuilt.
    if (!sameLevels(l.levels, p.levels)) l.levels = p.levels;
    return l.levels;
    // `tick` re-plans for a camera move or a simplified level.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placements, isSelected, over, camera, lod, tick, reduced]);
  useEffect(() => lod.subscribe(bump), [lod]);
  useEffect(() => () => void (last.current.timer && clearTimeout(last.current.timer)), []);
  useFrame(() => {
    const l = last.current;
    if (!over) return;
    if (reduced !== underPressure(gl)) {
      setReduced(!reduced);
      return;
    }
    if (!camera || l.matrix.equals(camera.matrixWorld)) return;
    const wait = l.at + LOD_THROTTLE_MS - performance.now();
    if (wait <= 0) bump();
    else if (!l.timer)
      l.timer = setTimeout(() => {
        l.timer = 0;
        bump();
      }, wait);
  });
  return over ? levels : null;
};

/** One instanced class of LOD placements: one geometry, one look, a matrix per placement. */
export interface LodClass {
  key: string;
  geom: THREE.BufferGeometry;
  color: string;
  map?: THREE.Texture;
  /** The map's alpha mode (cutout foliage and decals draw `mask`). */
  alpha?: 'mask' | 'blend';
  /** The part's source opacity (glass), 1 = opaque. */
  opacity: number;
  metalness: number;
  roughness: number;
  surface?: SurfaceExtras;
  emissive?: Emissive;
  /** The part's own images as one set, `map` among them (v125). */
  maps?: DrawnMaps;
  matrices: THREE.Matrix4[];
  /** The imported model each instance draws (parallel to `matrices`), for the click. */
  ids: string[];
}

/** What a LOD class draws with: the instanced mesh's flags and its material (null: nothing, wireframe). */
export interface LodLook {
  renderOrder: number;
  castShadow: boolean;
  receiveShadow: boolean;
  /** Member focus: the neutral ghost (a basic material). */
  ghost: boolean;
  color: string;
  map: THREE.Texture | null;
  alphaTest: number;
  metalness: number;
  roughness: number;
  transparent: boolean;
  opacity: number;
  depthWrite: boolean;
  /** By-material only (v125). */
  surface?: SurfaceExtras;
  emissive?: Emissive;
  maps?: DrawnMaps;
  /** The colour a tinted pane multiplies what is behind it by. */
  tint?: THREE.Color;
}

/**
 * The look of one LOD class, as SolidMesh draws the same part at full detail:
 * glass blends without depth writes after the opaque faces (cloth with them), and a ghost is the
 * neutral member-focus grey whatever the part's colour or opacity.
 */
export const lodLook = (c: LodClass, ghost: boolean, faceStyle: FaceStyle3D, shadows: boolean): LodLook | null => {
  if (faceStyle === 'wireframe') return null;
  if (ghost)
    return {
      renderOrder: 0,
      castShadow: false,
      receiveShadow: false,
      ghost: true,
      color: COLORS.gridMajor,
      map: null,
      alphaTest: 0,
      metalness: 0,
      roughness: 0.9,
      transparent: true,
      opacity: GHOST_OPACITY,
      depthWrite: false,
    };
  const mapOn = faceStyle === 'by-material' && !!c.map;
  const alphaBlend = mapOn && c.alpha === 'blend';
  const glass = faceStyle === 'by-material' && c.opacity < 1;
  const cloth = glass && isCloth(c);
  const transparent = faceStyle === 'transparent' || alphaBlend || glass;
  const tint = glass && !cloth ? c.surface?.tint : undefined;
  return {
    renderOrder: cloth ? CLOTH_ORDER : glass ? 1 : alphaBlend ? BLEND_ORDER : 0,
    castShadow: shadows && (cloth ? clothShades(c.opacity) : !glass),
    receiveShadow: shadows,
    ghost: false,
    // The class colour under an image is white or the image's tint.
    color: mapOn ? c.color : faceColor(faceStyle, c.color),
    map: mapOn ? c.map ?? null : null,
    alphaTest: mapOn && c.alpha === 'mask' ? 0.5 : 0,
    metalness: faceStyle === 'by-material' ? c.metalness : 0,
    roughness: faceStyle === 'by-material' ? c.roughness : 0.9,
    transparent,
    opacity: faceStyle === 'transparent' ? TRANSPARENT_OPACITY : glass ? c.opacity : 1,
    depthWrite: !transparent || cloth,
    ...(faceStyle === 'by-material' ? { surface: c.surface, emissive: c.emissive, maps: c.maps } : {}),
    ...(tint ? { tint: new THREE.Color('#ffffff').lerp(new THREE.Color(mapOn ? c.color : faceColor(faceStyle, c.color)), tint) } : {}),
  };
};

/** The imported model a click on instance `instanceId` of a LOD class lands on, or null. */
export const lodInstanceModelId = (c: Pick<LodClass, 'ids'>, instanceId: number | undefined): string | null =>
  instanceId == null ? null : c.ids[instanceId] ?? null;

/**
 * The commit of a click on instance `instanceId`: the model's pick, read at
 * click time by the plan's rules (pick3d.ts). Undefined when the instance
 * maps to no model; a pick that selects nothing commits nothing.
 */
export const lodInstanceCommit = (c: Pick<LodClass, 'ids'>, instanceId: number | undefined): SolidClickCommit | undefined => {
  const id = lodInstanceModelId(c, instanceId);
  if (!id) return undefined;
  return (shiftKey, clientX, clientY) => {
    const candidate = lazyPick3d({ kind: 'importedModel', id })();
    if (candidate) useStore.getState().commitPick3d(candidate, shiftKey, clientX, clientY);
  };
};

const NO_RAYCAST = (): void => {};

const LodInstances = ({ c, ghost }: { c: LodClass; ghost: boolean }) => {
  const { faceStyle, shadows } = useStyle3d();
  const scene = useThree((s) => s.scene);
  const ref = useRef<THREE.InstancedMesh>(null);
  const tintRef = useRef<THREE.InstancedMesh>(null);
  // A far or over-budget model selects like a full-detail one; the nearest
  // drawn instance always takes the click, so it never reads as a miss. A
  // ghost (member focus) takes no click, like a ghosted SolidMesh, so the
  // focused member behind it stays clickable.
  const onClick = (e: ThreeEvent<MouseEvent>) =>
    solidClick3d(e, () => scene, lodInstanceCommit(c, e.instanceId));
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    c.matrices.forEach((x, i) => m.setMatrixAt(i, x));
    m.count = c.matrices.length;
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingBox();
    m.computeBoundingSphere();
  }, [c]);
  const look = lodLook(c, ghost, faceStyle, shadows);
  const tinted = !!look?.tint;
  // The tint stands where the panes stand: it draws with their matrices.
  useLayoutEffect(() => {
    const [m, t] = [ref.current, tintRef.current];
    if (!m || !t) return;
    t.instanceMatrix = m.instanceMatrix;
    t.count = m.count;
    t.boundingBox = m.boundingBox;
    t.boundingSphere = m.boundingSphere;
  }, [tinted, c]);
  // A ghost answers no ray (setGhostRaycast); set again whenever the mesh is replaced (its key) or the ghost flips.
  const ghosted = !!look?.ghost;
  useLayoutEffect(() => {
    if (ref.current) setGhostRaycast(ref.current, ghosted);
  }, [ghosted, c]);
  // The finish goes through the same uniforms as a solid's (realGloss.ts): a change of 3D style recompiles nothing.
  const { opacity: lookOpacity = 1, roughness, metalness, surface, emissive } = look ?? {};
  const [uniforms] = useState(() => finishUniforms({ opacity: lookOpacity, roughness, metalness, surface }));
  setFinishUniforms(uniforms, { opacity: lookOpacity, roughness, metalness, surface }, !!emissive);
  const patch = useMemo(() => finishPatch(uniforms), [uniforms]);
  if (!look) return null;
  const FaceMaterial = surface?.clearCoat ? 'meshPhysicalMaterial' : 'meshStandardMaterial';
  return (
    <>
      <instancedMesh
        ref={ref}
        // A new class size needs a new mesh (three sizes the matrix buffer once).
        key={c.matrices.length}
        args={[c.geom, undefined, c.matrices.length]}
        castShadow={look.castShadow}
        receiveShadow={look.receiveShadow}
        {...(look.renderOrder === CLOTH_ORDER ? CLOTH_PROPS : faceProps(look.renderOrder))}
        userData={{ batch: 'importedLod' }}
        onClick={look.ghost ? undefined : onClick}
      >
        {look.ghost ? (
          <meshBasicMaterial color={look.color} transparent opacity={look.opacity} depthWrite={false} side={THREE.DoubleSide} />
        ) : (
          <FaceMaterial
            key={look.maps?.id ?? ''}
            color={look.color}
            {...(look.maps ? { ...drawMaps(look.maps), emissiveMap: look.maps.emissive } : { map: look.map })}
            {...(surface?.clearCoat ? { clearcoat: surface.clearCoat, clearcoatRoughness: surface.clearCoatRoughness ?? CLEAR_COAT_ROUGHNESS } : null)}
            emissive={emissive?.color ?? '#000000'}
            emissiveIntensity={emissive?.intensity ?? 0}
            onBeforeCompile={patch}
            userData={{ finish: look }}
            side={THREE.DoubleSide}
            metalness={look.metalness}
            roughness={look.roughness}
            alphaTest={look.alphaTest}
            transparent={look.transparent}
            opacity={look.opacity}
            depthWrite={look.depthWrite}
          />
        )}
      </instancedMesh>
      {look.tint && (
        <instancedMesh key={`tint${c.matrices.length}`} ref={tintRef} args={[c.geom, undefined, c.matrices.length]} renderOrder={TINT_ORDER} raycast={NO_RAYCAST} userData={TINT_USER_DATA}>
          <meshBasicMaterial {...tintMaterialProps} color={look.tint} />
        </instancedMesh>
      )}
    </>
  );
};

/** The texture a LOD part draws (the simplified level's quarter-resolution map), if any. */
export type LodMapOf = (p: Placement, part: OrientedPart, level: Exclude<LodLevel, 'full'>) => THREE.Texture | undefined;
/** The images of a LOD part's finish with its colour image `map`, if any (v125). */
export type LodMapsOf = (p: Placement, part: OrientedPart, map: THREE.Texture | undefined) => DrawnMaps | null;

/**
 * A part's opacity: its own (source glass), else, like its colour, the
 * placement material's. A textured or coloured part keeps its source look, its
 * image loaded or not.
 */
export const partOpacity = (part: { color?: string; opacity?: number }, textured: boolean, materialOpacity = 1): number =>
  part.opacity ?? (textured || part.color !== undefined ? 1 : materialOpacity);

/**
 * The simplified and box placements, instanced per def, part and look (colour,
 * opacity, texture, alpha, finish): every look a part has at full detail keeps
 * its own class, so colours and glass survive the lower levels.
 */
export const buildLodClasses = (
  placements: readonly Placement[],
  levels: ReadonlyMap<string, LodLevel>,
  lod: Pick<ImportedLodStore, 'simplified' | 'box'>,
  mapOf: LodMapOf,
  smoothAngleDeg: number,
  mapsOf: LodMapsOf = () => null,
): LodClass[] => {
  const byKey = new Map<string, LodClass>();
  for (const p of placements) {
    const level = levels.get(p.id);
    if (!level || level === 'full') continue;
    const parts = level === 'simplified' ? lod.simplified(p.parts) : lod.box(p.parts);
    if (!parts) continue;
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(...p.position),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...p.rotation)),
      new THREE.Vector3(1, 1, 1),
    );
    parts.forEach((part, i) => {
      const map = mapOf(p, part, level);
      // The part's own colour (the box's average colour) unless a renovation tint overrides it.
      const color = p.renoTint ?? importedPartColor(part, !!map, p.color);
      const finish = partFinish(part, p);
      const maps = mapsOf(p, part, map);
      const opacity = partOpacity(part, part.texture !== undefined, p.opacity);
      const alpha = map ? part.alpha : undefined;
      const key = `${level}|${idOf(p.parts)}|${i}|${color}|${opacity}|${map ? idOf(map) : 0}|${alpha ?? ''}|${partFinishKey(finish)}|${maps?.id ?? ''}`;
      let c = byKey.get(key);
      if (!c) {
        c = { key, geom: partGeometry(part, smoothAngleDeg), color, opacity, ...(map ? { map } : {}), ...(alpha ? { alpha } : {}), ...finish, ...(maps ? { maps } : {}), matrices: [], ids: [] };
        byKey.set(key, c);
      }
      c.matrices.push(matrix);
      c.ids.push(p.id);
    });
  }
  return [...byKey.values()];
};

const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
const idOf = (o: object): number => {
  let n = objectIds.get(o);
  if (!n) objectIds.set(o, (n = nextObjectId++));
  return n;
};

export const ImportedModels3D = () => {
  const model = useStore((s) => s.model);
  const selectedId = useStore((s) => s.selectedImportedModelId);
  const multiSelection = useStore((s) => s.multiSelection);
  const isSelected = useCallback((id: string): boolean => id === selectedId || isMultiSelected(multiSelection, 'importedModel', id), [selectedId, multiSelection]);
  // One click-time pick per model, stable across renders (the batched outline compares it).
  const [picks] = useState(() => new Map<string, () => PickCandidate | null>());
  const pickOf = (id: string) => {
    let p = picks.get(id);
    if (!p) picks.set(id, (p = lazyPick3d({ kind: 'importedModel', id })));
    return p;
  };
  // Object Editor member focus (v60): imported models are never members, so
  // they ghost whenever any focus is active — same rule as revolves.
  const ghostOthers = useGhostOthers();
  const focusActive = useStore((s) => s.objectMemberFocus !== null) || ghostOthers;
  const hiddenLayerIds = useHiddenLayerIds3d();
  const reno = useRenoContext3d();
  const { smoothAngle: smoothAngle3d } = useStyle3d();
  const invalidate = useThree((s) => s.invalidate);
  // The tile's hold on the shared texture store; `texTick` moves when a level it should draw changed or arrived.
  const { lease, texTick } = useTextureLease();

  const placements = useMemo(() => {
    const out: Placement[] = [];
    for (const im of Object.values(model.importedModels)) {
      if (isLayerHidden(im.layerId, hiddenLayerIds)) continue;
      if (isRenoHidden(im, reno)) continue;
      const look = resolveLook(model, im.materialId);
      const parts = importedOrientedParts(model, im);
      const baseZ = (model.levels[im.levelId ?? LEVEL_0_ID]?.elevation ?? 0) + (im.baseOffset ?? 0);
      out.push({
        id: im.id,
        parts,
        tris: parts.reduce((a, p) => a + p.mesh.indices.length / 3, 0),
        color: look.color,
        renoTint: renoStyle(statusOf(im), reno)?.materialColor,
        metalness: look.metalness,
        roughness: look.roughness,
        surface: look.surface,
        cloth: im.cloth,
        opacity: look.opacity,
        position: [im.position[0], im.position[1], baseZ],
        rotation: [0, 0, im.rotation],
      });
    }
    return out;
  }, [model, reno, hiddenLayerIds]);
  const levels = useLodLevels(placements, isSelected);

  // One texture pass over everything this tile draws: the full-detail parts and the LOD classes.
  const { items, classes } = useMemo(() => {
    lease.begin();
    const items: {
      key: string;
      id: string;
      body: SolidBody;
      map?: THREE.Texture;
      alphaMode?: 'mask' | 'blend';
      color: string;
      opacity: number;
      renoTint?: string;
      finish: PartFinish;
      maps: DrawnMaps | null;
      position: [number, number, number];
      rotation: [number, number, number];
    }[] = [];
    for (const im of Object.values(model.importedModels)) {
      if (isLayerHidden(im.layerId, hiddenLayerIds)) continue;
      if (isRenoHidden(im, reno)) continue;
      // Stage 17: a placement at a lower level draws in the instanced classes below.
      if (levels && levels.get(im.id) !== 'full') continue;
      const look = resolveLook(model, im.materialId);
      const renoTint = renoStyle(statusOf(im), reno)?.materialColor;
      const baseZ = (model.levels[im.levelId ?? LEVEL_0_ID]?.elevation ?? 0) + (im.baseOffset ?? 0);
      const position: [number, number, number] = [im.position[0], im.position[1], baseZ];
      const rotation: [number, number, number] = [0, 0, im.rotation];
      const edgePoints = unionEdgePoints(importedOutlineMesh(model, im), smoothAngle3d);
      const force = isSelected(im.id);
      const parts = importedOrientedParts(model, im);
      // The union outline rides on one opaque part (a translucent part's faces sort late).
      const outlinePart = Math.max(0, parts.findIndex((p) => !isTranslucentPart(p)));
      parts.forEach((part, i) => {
        const tex = importedPartTexture(model, im, part);
        // Full level while the texture budget holds (the selected placement always); null until a level is made.
        const map = (tex && part.uvs ? lease.get(tex, { pos: position, force }) : null) ?? undefined;
        items.push({
          key: `${im.id}:${i}`,
          id: im.id,
          // The union outline rides on one part only — one outline per model.
          body: { geom: partGeometry(part, smoothAngle3d), edgePoints: i === outlinePart ? edgePoints : NO_EDGES },
          ...(map ? { map } : {}),
          ...(map && part.alpha ? { alphaMode: part.alpha } : {}),
          // A textured part must not tint: THREE multiplies color over the map.
          color: importedPartColor(part, !!map, look.color),
          opacity: partOpacity(part, part.texture !== undefined, look.opacity),
          renoTint,
          finish: partFinish(part, { ...look, cloth: im.cloth }),
          maps: part.uvs ? partMaps(part.finish, map, model.importedModelDefs[im.defId]?.textures, (t) => lease.get(t, { pos: position, force })) : null,
          position,
          rotation,
        });
      });
    }

    // Stage 17: the simplified and box placements, instanced per def, part and look.
    const classes: LodClass[] = levels
      ? buildLodClasses(
          placements,
          levels,
          sharedImportedLod(),
          (p, part, level) => {
            const im = model.importedModels[p.id];
            const tex = level === 'simplified' && im ? importedPartTexture(model, im, part) : null;
            // The simplified level draws the quarter-resolution texture.
            return (tex && part.uvs ? lease.get(tex, { pos: p.position, quarter: true }) : null) ?? undefined;
          },
          smoothAngle3d,
          (p, part, map) => {
            const im = model.importedModels[p.id];
            return im && part.uvs ? partMaps(part.finish, map, model.importedModelDefs[im.defId]?.textures, (t) => lease.get(t, { pos: p.position, quarter: true })) : null;
          },
        )
      : [];
    lease.end();
    return { items, classes };
    // `texTick` re-runs the pass when a texture level this tile should draw changed or arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, reno, hiddenLayerIds, smoothAngle3d, levels, placements, isSelected, lease, texTick]);
  useEffect(() => invalidate(), [items, classes, invalidate]);

  return (
    <>
      {items.map(({ key, id, body, map, maps, alphaMode, color, opacity, renoTint, finish, position, rotation }) => (
        <SolidMesh
          key={key}
          body={body}
          map={map}
          maps={maps}
          alphaMode={alphaMode}
          color={color}
          opacity={opacity}
          renoTint={renoTint}
          metalness={finish.metalness}
          roughness={finish.roughness}
          surface={finish.surface}
          emissive={finish.emissive}
          position={position}
          rotation={rotation}
          selected={isSelected(id)}
          ghost={focusActive}
          pick={pickOf(id)}
          // Outline only: every placement of a part draws the one cached
          // geometry (partGeomCache); batching the faces would copy it per
          // placement into world space (stage 9 review, instancing is stage 16).
          batch
          unbatchedFaces
        />
      ))}
      {classes.map((c) => (
        <LodInstances key={c.key} c={c} ghost={focusActive} />
      ))}
    </>
  );
};
