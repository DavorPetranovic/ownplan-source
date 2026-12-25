/**
 * HLR **plan projections** for solids without exact symbolic plan linework —
 * revolves, sweeps, lofts, sloped or rolled beams (v82, see
 * `structuralNeedsProjection`), and **tilted extrusions** (v59). A plumb
 * extrusion's plan footprint is its authored profile exactly, so it keeps the
 * fast exact-profile path in `Faces2D`/`Edges2D`; a *tilted* one's true plan
 * silhouette is no longer that profile, so it additionally gets an HLR line
 * here. The authored profile stays drawn underneath as the edit/pick surface
 * (the "ghost" — deliberately kept, not hidden: it is the only handle for
 * re-selecting/editing a tilted solid's cross-section) — see the design doc's
 * §13 open question, resolved in favour of showing both.
 *
 * Each solid's visible-edge projection is computed by the vendored
 * hidden-line-removal generator and cached per solid (`useHlrPlanSegments`):
 * rendered once, re-used until that solid's geometry changes, recomputed in
 * rAF slices off the interaction path (dev-note perf contract).
 *
 * The segments are pure display linework — picking stays on the footprint fills
 * (`Revolves2D`) / authored-profile fills (`Faces2D`), so these lines take no
 * pointer events. Grouped members render their def-local segments inside the
 * instance transform. Boolean targets/operators are projected as their uncut
 * bodies, matching the footprint-fill simplification.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import * as THREE from 'three';
import {
  type Id,
  type MeshData,
  type ProjectionRenoLook,
  planProjectionJobs,
  modelDashPattern,
  isHeavyProjectionMesh,
  onProjectionSimplifier,
  projectionSimplifierReady,
  projectionUnderStairs,
  type StairCover,
  type Transform,
} from '@core/index';
import { useStore } from '@state/store';
import { useTileLevelId, useTileReveal, useTileView } from '../tileContext';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useStairCovers } from './stairCover2d';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { useHlrPlanSegments, pruneHlrCache, hlrLiveIds } from '../projection/hlrCache';
import { dashSoup } from '../projection/dashSoup';

const Z = -0.05; // just under the real edge linework (z=0), above fills (-0.5)

/** The renovation override look for one solid's projection linework. */
interface RenoLook {
  color?: string;
  /** Model-mm dash pattern from the override's line type ([] = solid). */
  pattern: number[];
}

/** One solid's cached projection drawn as flat line segments. */
const ProjectionLines = ({
  id,
  meshes,
  dimmed,
  renoLook,
  covers,
  place,
}: {
  id: Id;
  meshes: MeshData[];
  dimmed: boolean;
  /** Renovation override look (the filter's 'override' action); solid black otherwise. */
  renoLook?: RenoLook;
  /** The stairs that hide what lies under them, and where this solid's frame sits. */
  covers: StairCover[];
  place?: Transform & { baseZ?: number };
}) => {
  const all = useHlrPlanSegments(id, meshes);
  const segments = useMemo(() => all && projectionUnderStairs(all, meshes, covers, place), [all, meshes, covers, place]);
  const pattern = renoLook?.pattern;

  const geometry = useMemo(() => {
    if (!segments || segments.length === 0) return null;
    // The HLR cache stays solid; dashing is a cheap display-time pass over the
    // cached segments, re-run only when the override look changes.
    const dashed = pattern && pattern.length >= 2 && pattern.some((n) => n > 0);
    let positions: Float32Array;
    if (dashed) {
      positions = Float32Array.from(dashSoup(segments, pattern));
    } else {
      positions = new Float32Array((segments.length / 4) * 6);
      for (let s = 0; s < segments.length / 4; s++) {
        positions[s * 6] = segments[s * 4];
        positions[s * 6 + 1] = segments[s * 4 + 1];
        positions[s * 6 + 2] = 0;
        positions[s * 6 + 3] = segments[s * 4 + 2];
        positions[s * 6 + 4] = segments[s * 4 + 3];
        positions[s * 6 + 5] = 0;
      }
    }
    if (positions.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }, [segments, pattern]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;

  return (
    <lineSegments geometry={geometry} position={[0, 0, Z]} frustumCulled={false}>
      <lineBasicMaterial
        color={dimmed ? COLORS.gridMajor : renoLook?.color ?? COLORS.plain}
        transparent={dimmed}
        opacity={dimmed ? 0.4 : 1}
      />
    </lineSegments>
  );
};

/**
 * `only="projection"` (v105): just the elements set to draw as a projection,
 * mounted beside the plan cut (which leaves them out).
 */
export const Projections2D = ({ only }: { only?: 'projection' } = {}) => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const revealHidden = useTileReveal();
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const viewCut = useTileView()?.cutHeight;
  // Object Editor member focus (v60): the focused member's own HLR silhouette is
  // suppressed (its flat authored profile is the sole editing surface); every
  // other solid dims, same as modelActive dimming.
  const focusedId = useStore((s) => s.objectMemberFocus?.memberId ?? null);

  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;
  const reno = useRenoContext(!modelActive);
  const planScale = useDisplayPrefs((s) => s.planScale);
  // Stage 17: a heavy imported model waits for the simplifier (it then projects its simplified mesh).
  const simplifierReady = useSyncExternalStore(onProjectionSimplifier, projectionSimplifierReady);

  // Every drawn solid + its meshes, derived once per model change (same cadence
  // as the 3D renderers). The HLR cache underneath only recomputes a solid whose
  // mesh content actually changed.
  const items = useMemo(() => {
    // Which solids project, shared with the sheet emitters (core planProjectionJobs).
    const jobs = planProjectionJobs(model, {
      levelId: modelActive ? activeLevelId : null,
      reno,
      hidden: hiddenLayerIds,
      activeGroupId,
      focusedId,
      only,
      // Per-storey plan display (v108) reads the storey in view, also inside an open context.
      displayLevelId: activeLevelId,
      cutHeight: viewCut,
    });
    // The filter's 'override' action restyles the projection linework too:
    // colour AND the override line type's dash.
    const look = (l?: ProjectionRenoLook): RenoLook | undefined => {
      if (!l) return undefined;
      const lt = l.lineTypeId ? model.lineTypes[l.lineTypeId] : undefined;
      return { color: l.color, pattern: lt ? modelDashPattern(lt, planScale) : [] };
    };
    return {
      top: jobs.top.map((j) => ({ ...j, renoLook: look(j.renoLook) })),
      // Until the simplifier is ready a heavy model draws nothing here (its full-mesh HLR ran for minutes).
      imported: jobs.imported.filter((j) => simplifierReady || !j.meshes.some(isHeavyProjectionMesh)).map((j) => ({ ...j, place: { position: j.position, rotation: j.rotation, baseZ: j.baseZ }, renoLook: look(j.renoLook) })),
      grouped: jobs.grouped.map((g) => ({ ...g, renoLook: look(g.renoLook) })),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, activeGroupId, activeLevelId, hiddenLayerIds, reno, modelActive, revealHidden, planScale, focusedId, simplifierReady, only, viewCut]);

  // What lies under a stair is hidden by it. Beside the plan cut too: its occluders leave these lines alone.
  const covers = useStairCovers(modelActive);

  // Evict cache entries for solids that vanished (deleted / ungrouped away).
  // Untilted extrusions never gain a cache entry, so including every extrusion
  // id here (not just tilted ones) is harmless — simpler than tracking tilt
  // transitions separately. `hlrLiveIds` unions in section-line ids too, so
  // this prune (which runs whenever the plan is mounted) never evicts
  // SectionView2D's own cache entries.
  useEffect(() => {
    pruneHlrCache(hlrLiveIds(model));
  }, [model]);

  return (
    <>
      {items.top.map(({ id, meshes, renoLook }) => (
        <ProjectionLines
          key={id}
          id={id}
          meshes={meshes}
          dimmed={!modelActive || (!!focusedId && id !== focusedId)}
          renoLook={renoLook}
          covers={covers}
        />
      ))}
      {/* Imported models: cached local-frame projection, placed by a transform
          group — the rigid motion costs nothing (see the items memo comment). */}
      {items.imported.map(({ id, meshes, position, rotation, place, renoLook }) => (
        <group key={id} position={[position[0], position[1], 0]} rotation={[0, 0, rotation]}>
          <ProjectionLines id={id} meshes={meshes} dimmed={!modelActive} renoLook={renoLook} covers={covers} place={place} />
        </group>
      ))}
      {items.grouped.map(({ groupId, renoLook, members }) => {
        const g = model.groups[groupId];
        if (!g) return null;
        const dimmed = groupId !== activeGroupId && !modelActive;
        return (
          <TransformedGroup key={groupId} group={g}>
            {members.map(({ id, meshes }) => (
              <ProjectionLines key={id} id={id} meshes={meshes} dimmed={dimmed} renoLook={renoLook} covers={covers} place={g.transform} />
            ))}
          </TransformedGroup>
        );
      })}
    </>
  );
};
