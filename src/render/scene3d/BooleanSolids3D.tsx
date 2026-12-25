/**
 * 3D bodies for Solid Element Operations. A solid that is a boolean **target** is
 * rendered from its derived cut body (`booleanMeshes`), and a solid that is only
 * an **operator** (cutter) is rendered as a translucent ghost. Both kinds are
 * skipped by `Extrusions3D` / `Walls3D` (which own only un-operated solids), so
 * each solid is drawn exactly once. A cut revolve, sweep or loft draws here too
 * (Revolves3D / Sweeps3D / Lofts3D skip it), with its own material, renovation,
 * selection and pick; so does a cut beam or column (Structural3D skips it). A
 * member that only cuts draws as the operator ghost, like every other cutter.
 *
 * The CSG engine loads asynchronously (WASM); until it's ready `booleanMeshes`
 * returns nothing and each target falls back to its plain (un-cut) body, so a
 * solid never disappears. An `onBooleanEngineReady` subscription bumps a tick to
 * re-derive once the engine arrives.
 *
 * A target or a ghost whose layer is hidden is not drawn (its own layer, or its
 * group's). The cut itself stays: a target keeps the hole of a cutter on a
 * hidden layer.
 *
 * Terrains are skipped in both loops (v76): Terrain3D owns every terrain, cut or
 * not, so layer hiding, region slices and per-region renovation stay in one
 * place, and a terrain operator draws as normal ground with no ghost.
 */
import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import {
  booleanMeshes,
  solidOperandMesh,
  onBooleanEngineReady,
  resolveLook,
  type ResolvedTexture,
  type SurfaceExtras,
  isRenoHidden,
  isOperandLayerHidden,
  renoStyle,
  statusOf,
  meshZRange,
  resolveWallBands,
  wallSeams3d,
  wallOpeningGaps3d,
  dropSeamEdges3d,
  booleanTarget3d,
  pickCandidate3d,
  type MeshData,
} from '@core/index';
import { useStore } from '@state/store';
import { useStyle3d } from '../useStyle3d';
import { useRenoContext3d, useHiddenLayerIds3d } from '../usePane3dView';
import { SolidMesh, type SolidBody } from './SolidMesh';
import { useBodyLease, useReleaseRetired } from './useBodyLease';
import { drawnWallZ, wallSeamEdges } from './wallSeamZ';
import { usePick3dContext } from './usePick3d';

type TargetItem = {
  id: string;
  body: SolidBody;
  color: string;
  renoTint?: string;
  texture?: ResolvedTexture | null;
  surface?: SurfaceExtras;
  metalness: number;
  roughness: number;
  opacity: number;
};
type GhostItem = { id: string; geom: THREE.BufferGeometry };

const buildGeom = (data: MeshData): THREE.BufferGeometry => {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geom.computeVertexNormals();
  return geom;
};

export const BooleanSolids3D = () => {
  const model = useStore((s) => s.model);
  // Renovation filter applies to the whole-model 3D preview unconditionally.
  const reno = useRenoContext3d();
  const hiddenLayerIds = useHiddenLayerIds3d();
  // The model alone doesn't change when the async engine loads, so subscribe and
  // bump a tick to force the cut bodies to re-derive once it's ready.
  const [engineTick, setEngineTick] = useState(0);
  useEffect(() => onBooleanEngineReady(() => setEngineTick((t) => t + 1)), []);
  // Crease threshold rebuilds the target bodies; other style prefs live in SolidMesh.
  const { smoothAngle: smoothAngle3d } = useStyle3d();
  const lease = useBodyLease();
  // A cut wall or extrusion selects in 3D like a plain one (decision 6): read
  // outside the geometry memo, so a click never re-derives the cut bodies.
  const selectedWallId = useStore((s) => s.selectedWallId);
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);
  const selectedRevolveId = useStore((s) => s.selectedRevolveId);
  const selectedSweepId = useStore((s) => s.selectedSweepId);
  const selectedLoftId = useStore((s) => s.selectedLoftId);
  const selectedStructuralId = useStore((s) => s.selectedStructuralId);
  const multiSelection = useStore((s) => s.multiSelection);
  const pickCtx = usePick3dContext();

  const { targets, operators } = useMemo(() => {
    lease.begin();
    const cuts = booleanMeshes(model);
    const targetIds = new Set<string>();
    const operatorIds = new Set<string>();
    for (const op of Object.values(model.solidOps)) {
      targetIds.add(op.targetId);
      for (const o of op.operatorIds) operatorIds.add(o);
    }

    // A cut wall hides the lines on its seams with the walls it joins, as a
    // plain wall does (Walls3D); without this every join shows its miter line.
    // Built on first use: a model with no solid op never reads the walls here.
    let seamInputs: { wallZ: ReturnType<typeof drawnWallZ>; bands: ReturnType<typeof resolveWallBands>; seamEdges: ReturnType<typeof wallSeamEdges> } | null = null;
    const seamInputsOf = () =>
      (seamInputs ??= { wallZ: drawnWallZ(model, reno, hiddenLayerIds), bands: resolveWallBands(model), seamEdges: wallSeamEdges(model, smoothAngle3d) });

    const targets: TargetItem[] = [];
    for (const id of targetIds) {
      if (id in model.terrains) continue; // drawn by Terrain3D
      // Renovation hide: a hidden target's cut body drops out of the preview
      // (ghost operators stay as-is).
      const record = model.extrusions[id] ?? model.walls[id] ?? model.revolves[id] ?? model.sweeps[id] ?? model.lofts[id] ?? model.structuralMembers?.[id];
      if (isRenoHidden(record, reno)) continue;
      // A target on a hidden layer is dropped from the preview, like a plain solid.
      if (isOperandLayerHidden(model, id, hiddenLayerIds)) continue;
      const data = cuts[id] ?? solidOperandMesh(model, id);
      if (!data) continue;
      // Every operand reads its own `materialId` (a revolve's is its default section material).
      const wall = model.walls[id];
      const look = resolveLook(model, record?.materialId);
      let body: SolidBody = lease.get(data, smoothAngle3d);
      if (wall) {
        const { wallZ, bands, seamEdges } = seamInputsOf();
        const ownZ = meshZRange(data);
        const seams = wallSeams3d(bands, id, (w) => wallZ.get(w), (w) => wallOpeningGaps3d(model, w), seamEdges.forWall(id));
        if (ownZ && seams.length > 0) {
          // A new body object: the stored body is shared.
          body = { geom: body.geom, edgePoints: dropSeamEdges3d(body.edgePoints, bands.get(id)?.polys ?? [], ownZ, seams, smoothAngle3d) };
        }
      }
      targets.push({
        id,
        body,
        color: look.color,
        renoTint: renoStyle(statusOf(record), reno)?.materialColor,
        metalness: look.metalness,
        roughness: look.roughness,
        opacity: look.opacity,
        texture: look.texture,
        surface: look.surface,
      });
    }

    // A solid that is *only* a cutter (not itself a target) renders as a ghost.
    const operators: GhostItem[] = [];
    for (const id of operatorIds) {
      if (targetIds.has(id)) continue;
      if (id in model.terrains) continue; // a terrain operator draws as normal ground (Terrain3D)
      if (isOperandLayerHidden(model, id, hiddenLayerIds)) continue; // no ghost for a hidden cutter
      const data = solidOperandMesh(model, id);
      if (data) operators.push({ id, geom: buildGeom(data) });
    }
    lease.end();
    return { targets, operators };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, engineTick, reno, hiddenLayerIds, smoothAngle3d, lease]);
  useReleaseRetired(lease, targets);

  // The plan's selection rule of each operand's own renderer (ungrouped: solid
  // ops relate top-level operands only).
  const isSelected = (id: string): boolean =>
    id === selectedWallId ||
    id === selectedExtrusionId ||
    id === selectedRevolveId ||
    id === selectedSweepId ||
    id === selectedLoftId ||
    id === selectedStructuralId ||
    multiSelection.some((r) => (r.kind === 'wall' || r.kind === 'extrusion' || r.kind === 'revolve' || r.kind === 'structural') && r.id === id);

  return (
    <>
      {targets.map((t) => {
        const target = booleanTarget3d(model, t.id);
        // Batched: the bucket's click resolves the hit to this target and
        // commits `pick`; once selected it draws its own faces and clicks there.
        return (
          <SolidMesh
            key={t.id}
            body={t.body}
            color={t.color}
            renoTint={t.renoTint}
            metalness={t.metalness}
            roughness={t.roughness}
            opacity={t.opacity}
            texture={t.texture}
            surface={t.surface}
            selected={isSelected(t.id)}
            pick={target ? pickCandidate3d(model, target, pickCtx) : null}
            batch
          />
        );
      })}
      {operators.map((o) => (
        <mesh key={o.id} geometry={o.geom}>
          <meshStandardMaterial
            color="#f59e0b"
            transparent
            opacity={0.18}
            side={THREE.DoubleSide}
            depthWrite={false}
          />
        </mesh>
      ))}
    </>
  );
};
