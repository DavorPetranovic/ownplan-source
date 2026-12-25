/**
 * Named **plan fills** (2D poché). Renders the `Fill` assigned (`fillId`) to any
 * closed plan region — a closed polyline, a wall body, a terrain (and its material
 * regions), an extrusion face, or a filled region — as an optional **solid
 * background** polygon plus scale-aware **hatch** lines clipped to the region
 * (reusing the vector hatch library + earcut tessellation). A `solid` pattern
 * paints just the background.
 *
 * Two passes on the active storey: top-level regions drawn flat, and each visible
 * group's fillable **members** (solids / closed polylines / filled regions) drawn
 * wrapped in the group's transform (their geometry is local) — so a component's
 * poché paints in place. A closed group's members follow the group's renovation
 * status as a unit; the open group's members draw untinted (reno is suspended in
 * an open context, like the edges). Region selection is resolved by `fillCollect`
 * (pure, shared with tests); this module only turns regions into Three.js meshes.
 * An explicit fill **wins over** a material's hatch (which still renders via
 * `Hatch2D` when no `fillId` is set).
 */
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import * as THREE from 'three';
import {
  type SceneModel,
  type ClipRegion,
  type Group,
  fillPaintOf,
  isGroupHidden,
  isRenoHidden,
  isShownOnLevel,
  buildLevelIndex,
  planFillKept,
  isModelFillOwner,
} from '@core/index';
import { useStore } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { type FillRegion, collectFillRegions, collectGroupFillRegions } from './fillCollect';
import { usePlanCutOn } from './PlanCut2D';
import { useRoofPlanOn } from './Roofs2D';
import { itemPlacement, STACK_SUB, useAnnoStack, type StackPlacement } from './annoStack';
import type { StackItem } from '@core/index';

const ZBG = -0.6; // solid fill background: behind the face highlight (z=-0.5)
/**
 * A wall's or solid's fill background once the plan has a display order
 * (v106): over the elements sent behind the model (z up to -0.552), under the
 * room tints (-0.55).
 */
const ZBG_MODEL_STACKED = -0.551;
const ZHATCH = -0.43; // hatch lines: just above the face fill, below edges (z=0)

/** A region resolved to renderable poché: an optional background mesh + hatch lines. */
interface FillPatch {
  id: string;
  geom: THREE.BufferGeometry | null;
  bgColor: string | null;
  opacity: number;
  hatchColor: string;
  hatch: [number, number, number][];
  /** A display-order unit (v106): its background and hatch placements. Absent = the plain fill band. */
  place?: { area: StackPlacement; lines?: StackPlacement };
}

/** Triangulated fill geometry for a region (outer minus holes), flat at z=0. */
const buildGeometry = (region: ClipRegion): THREE.BufferGeometry | null => {
  if (region.outer.length < 3) return null;
  const flat: number[] = [];
  for (const p of region.outer) flat.push(p[0], p[1]);
  const holeStarts: number[] = [];
  let cursor = region.outer.length;
  for (const h of region.holes) {
    if (h.length < 3) continue;
    holeStarts.push(cursor);
    for (const p of h) flat.push(p[0], p[1]);
    cursor += h.length;
  }
  const tris = triangulateFlat(flat, holeStarts);
  if (tris.length === 0) return null;
  const count = flat.length / 2;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = flat[i * 2];
    positions[i * 3 + 1] = flat[i * 2 + 1];
    positions[i * 3 + 2] = 0;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

/** Resolve one {@link FillRegion} to its renderable {@link FillPatch} (bg + hatch).
 *  What it paints comes from core (`fillPaintOf`), shared with the sheet emitters. */
const buildPatch = (model: SceneModel, fr: FillRegion, item?: StackItem, modelOverStack = false): FillPatch => {
  const paint = fillPaintOf(model, fr);
  const geom = paint.bgColor ? buildGeometry(fr.region) : null;
  const hatch: [number, number, number][] = [];
  // A stacked fill (v106) carries its z on the object, so three can order it.
  const hz = item ? 0 : ZHATCH;
  for (const [a, b] of paint.hatch) hatch.push([a[0], a[1], hz], [b[0], b[1], hz]);
  const place = item
    ? { area: itemPlacement(item, STACK_SUB.area), lines: itemPlacement(item, STACK_SUB.lines) }
    : modelOverStack
      ? { area: { tier: -1 as const, z: ZBG_MODEL_STACKED, renderOrder: -2 } }
      : undefined;
  return { id: fr.id, geom, bgColor: paint.bgColor, opacity: paint.opacity, hatchColor: paint.hatchColor, hatch, ...(place ? { place } : {}) };
};

/** Draw a set of resolved poché patches (each an optional bg mesh + hatch lines). */
const FillPatches = ({ patches }: { patches: FillPatch[] }) => (
  <>
    {patches.map((d, i) => (
      // A wall cut into pieces yields one patch per piece under the same id.
      <group key={`${d.id}:${i}`}>
        {d.geom && d.bgColor && (
          <mesh
            geometry={d.geom}
            position={[0, 0, d.place ? d.place.area.z : ZBG]}
            renderOrder={d.place ? d.place.area.renderOrder : -2}
            frustumCulled={false}
          >
            <meshBasicMaterial color={d.bgColor} transparent opacity={d.opacity} depthWrite={false} />
          </mesh>
        )}
        {d.hatch.length >= 2 &&
          (d.place?.lines ? (
            <group position={[0, 0, d.place.lines.z]}>
              <Line
                points={d.hatch}
                segments
                color={d.hatchColor}
                lineWidth={0.8}
                transparent
                opacity={Math.min(1, d.opacity + 0.1)}
                depthWrite={false}
                renderOrder={d.place.lines.renderOrder}
              />
            </group>
          ) : (
            <Line points={d.hatch} segments color={d.hatchColor} lineWidth={0.8} transparent opacity={Math.min(1, d.opacity + 0.1)} />
          ))}
      </group>
    ))}
  </>
);

export const Fills2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;
  // Renovation filter: top-level context only (suspended inside an open context).
  const reno = useRenoContext(!modelActive);
  // Plan cut (v73): a solid's footprint fill (extrusion face, wall band)
  // contradicts the cut (it would paint across a door opening, or show a solid
  // that lies above the cut), so only 2D fills stay: filled regions, closed
  // polylines, terrain. Material fill on the cut poché is a later item. A roof
  // plan (v87) has no cut and drops only the wall fills (planFillKept, shared
  // with the sheet print).
  const planCut = usePlanCutOn();
  const roofPlan = useRoofPlanOn();
  const keep = (fr: FillRegion): boolean => planFillKept(model, fr.id, { planCut, roofPlan });
  // A display order (v106): a stacked polyline's or filled region's fill draws at its place in the stack.
  const stack = useAnnoStack();
  const stackItemOf = (id: string): StackItem | undefined => stack?.get(`polyline:${id}`) ?? stack?.get(`region:${id}`);

  // Top-level poché (flat) — only when no context is open.
  const topPatches = useMemo(
    () =>
      modelActive
        ? collectFillRegions(model, activeLevelId, reno, hiddenLayerIds)
            .filter(keep)
            .map((fr) => buildPatch(model, fr, stackItemOf(fr.id), !!stack && isModelFillOwner(model, fr.id)))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, activeLevelId, modelActive, reno, hiddenLayerIds, planCut, roofPlan, stack],
  );

  // Grouped poché: closed groups when the model is active; the open group when one
  // is open. Each group's members render in the group's transform (their geometry
  // is local). A terrain/reveal context suspends group poché too (nothing shows).
  const groupPatches = useMemo(() => {
    const levelIndex = buildLevelIndex(model);
    const out: { group: Group; patches: FillPatch[] }[] = [];
    const contextOpen = activeTerrainId !== null || revealHidden;
    for (const g of Object.values(model.groups)) {
      if (isGroupHidden(g, hiddenLayerIds)) continue;
      const isOpen = g.id === activeGroupId;
      if (activeGroupId !== null) {
        if (!isOpen) continue; // a group is open → only its own fills show
      } else {
        if (contextOpen) continue; // terrain / reveal open → no group poché
        if (!isShownOnLevel(g, activeLevelId, levelIndex)) continue;
        if (isRenoHidden(g, reno)) continue;
      }
      const frs = collectGroupFillRegions(model, g, isOpen ? null : reno, hiddenLayerIds).filter(keep);
      if (frs.length === 0) continue;
      out.push({ group: g, patches: frs.map((fr) => buildPatch(model, fr)) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, activeGroupId, activeTerrainId, revealHidden, modelActive, activeLevelId, reno, hiddenLayerIds, planCut, roofPlan]);

  return (
    <>
      <FillPatches patches={topPatches} />
      {groupPatches.map(({ group, patches }) => (
        <TransformedGroup key={group.id} group={group}>
          <FillPatches patches={patches} />
        </TransformedGroup>
      ))}
    </>
  );
};
