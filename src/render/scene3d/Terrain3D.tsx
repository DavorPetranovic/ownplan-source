/**
 * 3D terrain (site mesh) surfaces. Mirrors `Extrusions3D`: it turns the core's
 * renderer-agnostic surface data into Three.js geometry. Each terrain vertex
 * already carries its elevation (Z), and the model's +Z is up, so the surface
 * drapes directly with no transform — terrains are world-coordinate and top-level
 * only.
 *
 * A terrain is split into one mesh **per material region** (`terrainSurfaces`):
 * each slice shares the terrain's vertex buffer and indexes its own triangles, so
 * soil / grass / paving render in their assigned material colour. Triangles
 * outside every region use the terrain's base material (or the default earthy
 * look when unassigned).
 *
 * Terrain solid ops (v76): Terrain3D keeps drawing every terrain. A terrain that
 * is a boolean target is drawn from its classified cut slices
 * (`terrainCutSurfaces`: the surviving top split per region, plus one slice of
 * exposed earth in GROUND_POCHE; an empty list draws nothing), falling back to
 * the plain surfaces only when there is no cut body: while the
 * CSG engine loads or when the cut failed. A terrain that is only an operator
 * draws as normal ground (BooleanSolids3D skips terrains entirely).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import {
  terrainSurfaces,
  terrainCutSurfaces,
  isBooleanTarget,
  onBooleanEngineReady,
  GROUND_POCHE,
  LOOK_BASE,
  resolveOwnLook,
  type ResolvedTexture,
  type SurfaceExtras,
  CLEAR_COAT_ROUGHNESS,
  isRenoHidden,
  renoStyle,
  statusOf,
  type TerrainSurface,
  type TerrainCutSurface,
  type Id,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useDrawnMaps } from './materialMaps';
import { drawMaps } from './materialMapSet';
import { CLOTH_PROPS, clothShades, faceProps } from './clothLayers';
import { finishPatch, finishUniforms, isCloth, setFinishUniforms, type Finish } from './realGloss';
import { ensureProjectionUv } from './projectionUv';
import { COLORS } from '../edgeStyle';
import { solidClick3d, type SolidClickCommit } from './solidClick3d';
import { lazyPick3d } from './usePick3d';
import { useStyle3d } from '../useStyle3d';
import { useHiddenLayerIds3d, useRenoContext3d } from '../usePane3dView';

/** One drawn slice of a terrain: its geometry and what its colour and filter read. */
interface BuiltSlice {
  isCut: boolean;
  regionId: Id | null;
  materialId: Id | null;
  geom: THREE.BufferGeometry;
}
/** A terrain's slices, built from `source` (the terrain record, or its cached cut slices). */
interface BuiltTerrain {
  source: object;
  slices: BuiltSlice[];
}

/** The earthy default when a triangle resolves to no material. */
const DEFAULT_TERRAIN_COLOR = '#b08968';
const TERRAIN_USER_DATA = { ssr: 'ground' };
/** Bare ground: what a slice with no material draws, and every slice in the plain face styles. */
const GROUND_FINISH = { metalness: 0.02, roughness: 0.95 };
const TERRAIN_LOOK = { ...LOOK_BASE, ...GROUND_FINISH, color: DEFAULT_TERRAIN_COLOR };

type MaterialProps = Pick<JSX.IntrinsicElements['meshStandardMaterial'], 'emissive' | 'emissiveIntensity' | 'side' | 'flatShading' | 'transparent' | 'opacity' | 'depthWrite'>;

/**
 * A terrain slice's material: its region's images when it has them (laid flat,
 * seen from above, at the site's coordinates), else the flat colour, with the
 * material's own finish.
 */
const TerrainMaterial = ({
  texture,
  geom,
  color,
  renoTint,
  finish,
  ...rest
}: MaterialProps & { texture: ResolvedTexture | null; geom: THREE.BufferGeometry; color: string; renoTint?: string; finish: Finish }) => {
  const drawn = useDrawnMaps(texture);
  useMemo(() => {
    if (drawn) ensureProjectionUv(geom, true);
  }, [drawn, geom]);
  const [uniforms] = useState(() => ({ ...finishUniforms(finish), surfFloor: { value: 0 } }));
  setFinishUniforms(uniforms, finish);
  const patch = useMemo(() => finishPatch(uniforms), [uniforms]);
  const coat = finish.surface?.clearCoat;
  const GroundMaterial = coat ? 'meshPhysicalMaterial' : 'meshStandardMaterial';
  return (
    <GroundMaterial
      // A map toggles a shader define: remount the material on change.
      key={drawn ? `maps${drawn.id}` : 'flat'}
      {...(drawn ? drawMaps(drawn) : { map: null })}
      {...(coat ? { clearcoat: coat, clearcoatRoughness: finish.surface?.clearCoatRoughness ?? CLEAR_COAT_ROUGHNESS } : null)}
      onBeforeCompile={patch}
      userData={{ finish }}
      // The image replaces the colour (three multiplies the colour over the map).
      color={renoTint ?? (drawn?.map ? '#ffffff' : color)}
      metalness={finish.metalness}
      roughness={finish.roughness}
      {...rest}
    />
  );
};

/** The commit of a click on terrain `terrainId`: its pick, read at click time by the plan's rules (pick3d.ts). */
export const terrainCommit =
  (terrainId: Id): SolidClickCommit =>
  (shiftKey, clientX, clientY) => {
    const candidate = lazyPick3d({ kind: 'terrain', id: terrainId })();
    if (candidate) useStore.getState().commitPick3d(candidate, shiftKey, clientX, clientY);
  };

export const Terrain3D = () => {
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useHiddenLayerIds3d();
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  // The model alone doesn't change when the async CSG engine loads: bump a tick
  // so cut terrains re-derive once it is ready.
  const [engineTick, setEngineTick] = useState(0);
  useEffect(() => onBooleanEngineReady(() => setEngineTick((n) => n + 1)), []);

  // Final review of stream/scale: every model change built every slice's
  // geometry again and passed it as a prop, which R3F never disposes (the 15
  // WebGL buffers per wall move left alive since stage 0). A terrain's slices
  // are now kept while their source is the same object (the terrain record,
  // or the cached cut slices of a boolean target), and the effect below
  // disposes every geometry the view stops drawing.
  const committed = useRef(new Map<Id, BuiltTerrain>());
  const { meshes, built } = useMemo(() => {
    const out: { key: string; terrainId: Id; geom: THREE.BufferGeometry; color: string; renoTint?: string; opacity: number; metalness: number; roughness: number; texture: ResolvedTexture | null; surface?: SurfaceExtras }[] = [];
    const built = new Map<Id, BuiltTerrain>();
    for (const t of Object.values(model.terrains)) {
      // A terrain whose layer is hidden drops out of the preview.
      if (t.layerId && hiddenLayerIds[t.layerId]) continue;
      if (isRenoHidden(t, reno)) continue; // hidden by the renovation filter
      // null = no cut body (engine loading, or the cut failed): draw the plain
      // surfaces. An empty list is a valid cut that left nothing to draw.
      const cutSurfaces: TerrainCutSurface[] | null = isBooleanTarget(model, t.id) ? terrainCutSurfaces(model, t) : null;
      const source: object = cutSurfaces ?? t;
      const prev = committed.current.get(t.id);
      const slices =
        prev && prev.source === source
          ? prev.slices
          : (cutSurfaces ?? (terrainSurfaces(t) as (TerrainSurface | TerrainCutSurface)[])).map((s): BuiltSlice => {
              const geom = new THREE.BufferGeometry();
              geom.setAttribute('position', new THREE.BufferAttribute(s.positions, 3));
              geom.setIndex(new THREE.BufferAttribute(s.indices, 1));
              geom.computeVertexNormals();
              return { isCut: 'kind' in s && s.kind === 'cut', regionId: s.regionId, materialId: s.materialId, geom };
            });
      built.set(t.id, { source, slices });
      for (const s of slices) {
        // Each slice filters by its own region's status when explicit, else the
        // terrain's — the same fallback the 2D renderers and pick paths use. A
        // hidden slice drops out; an overridden one flat-tints (dev-note fix:
        // a demolition region was neither hidden nor tinted in 3D).
        const region = s.regionId ? t.regions?.[s.regionId] : undefined;
        const statusEl = region?.renovation !== undefined ? region : t;
        if (isRenoHidden(statusEl, reno)) continue;
        const renoTint = renoStyle(statusOf(statusEl), reno)?.materialColor;
        // null = base: the terrain's own material, else the default earthy colour.
        // The exposed earth of a cut takes the ground poche colour and the terrain's reno.
        const matId = s.materialId ?? t.materialId;
        const look = s.isCut ? null : resolveOwnLook(model, matId, TERRAIN_LOOK);
        const color = s.isCut ? GROUND_POCHE : look?.color ?? DEFAULT_TERRAIN_COLOR;
        out.push({ terrainId: t.id, key: `${t.id}:${s.isCut ? 'cut' : s.regionId ?? 'base'}`, geom: s.geom, color, renoTint, opacity: look?.opacity ?? 1, metalness: look?.metalness ?? GROUND_FINISH.metalness, roughness: look?.roughness ?? GROUND_FINISH.roughness, texture: look?.texture ?? null, surface: look?.surface });
      }
    }
    return { meshes: out, built };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, hiddenLayerIds, reno, engineTick]);
  // Commit: dispose the geometries of slices no longer built (three frees their buffers).
  useEffect(() => {
    const prev = committed.current;
    committed.current = built;
    const kept = new Set<THREE.BufferGeometry>();
    for (const b of built.values()) for (const s of b.slices) kept.add(s.geom);
    for (const b of prev.values()) for (const s of b.slices) if (!kept.has(s.geom)) s.geom.dispose();
  }, [built]);
  useEffect(
    () => () => {
      for (const b of committed.current.values()) for (const s of b.slices) s.geom.dispose();
      committed.current = new Map();
    },
    [],
  );

  // Terrain follows the white/transparent face styles but keeps its faces in
  // wireframe (a vanished site reads as data loss) and never draws crease edges
  // (a crease pass over an irregular TIN is noise). Reno tints stay semantic.
  const { faceStyle, shadows } = useStyle3d();
  const whiteFaces = faceStyle === 'white' || faceStyle === 'transparent';
  const transparent = faceStyle === 'transparent';

  const selectedTerrainId = useStore((s) => s.selectedTerrainId);
  const multiSelection = useStore((s) => s.multiSelection);
  const scene = useThree((s) => s.scene);
  // The terrain draws outside the solid batch, so it takes its own click, with
  // SolidMesh's guards. The ground always takes the click (it never reads as a
  // miss), and selects only where the plan's rules allow (pick3d.ts).
  const onClick = (terrainId: Id) => (e: ThreeEvent<MouseEvent>) =>
    solidClick3d(e, () => scene, terrainCommit(terrainId));

  return (
    <>
      {meshes.map(({ key, terrainId, geom, color, renoTint, opacity, metalness, roughness, texture, surface }) => {
        const selected = terrainId === selectedTerrainId || isMultiSelected(multiSelection, 'terrain', terrainId);
        // A see-through ground material blends as a solid's does (SolidMesh): glass after the opaque solids, casting no shadow; cloth with its depth.
        const glass = faceStyle === 'by-material' && opacity < 1;
        const cloth = glass && isCloth({ opacity, surface });
        return (
          // `ssr: 'ground'`: "All floors glossy" leaves the ground alone (ssrReflectPass.ts).
          <mesh
            key={key}
            geometry={geom}
            castShadow={shadows && (cloth ? clothShades(opacity) : !glass)}
            receiveShadow={shadows}
            {...(cloth ? CLOTH_PROPS : faceProps(glass ? 1 : 0))}
            onClick={onClick(terrainId)}
            userData={TERRAIN_USER_DATA}
          >
            <TerrainMaterial
              texture={faceStyle === 'by-material' ? texture : null}
              geom={geom}
              emissive={selected ? COLORS.selected : '#000000'}
              emissiveIntensity={selected ? 0.28 : 0}
              renoTint={renoTint}
              color={whiteFaces ? '#ffffff' : color}
              side={THREE.DoubleSide}
              finish={faceStyle === 'by-material' ? { metalness, roughness, opacity, surface } : { ...GROUND_FINISH, opacity: 1 }}
              flatShading
              transparent={transparent || glass}
              opacity={transparent ? 0.35 : glass ? opacity : 1}
              depthWrite={!transparent && (!glass || cloth)}
            />
          </mesh>
        );
      })}
    </>
  );
};
