/**
 * Vector poché (P6-T2): fills each solid whose material carries a `hatchId` with
 * scale-aware hatch lines, **clipped to the face** (outer profile minus holes)
 * via the shared earcut/clip machinery (`core/appearance/hatch.ts` →
 * `clipSegmentToRegion`). Plan poché stays vector (prints crisp), per the spec.
 * Drawn at top level on the active storey; batched into one LineSegments2.
 *
 * Which solids hatch, and their segments, come from core
 * (`materialHatches` / `groupMaterialHatches`), which the sheet emitters print
 * from too. A group's member solids hatch in the group's transform.
 */
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import {
  materialHatches,
  groupMaterialHatches,
  MATERIAL_HATCH_OPACITY,
  isGroupHidden,
  isRenoHidden,
  isShownOnLevel,
  buildLevelIndex,
  planHatchesShown,
  type Group,
  type MaterialHatch,
  hatchesUnderStairs,
} from '@core/index';
import { useStairCovers } from './stairCover2d';
import { useStore } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { usePlanCutOn } from './PlanCut2D';
import { useRoofPlanOn } from './Roofs2D';

const Z = -0.45; // just above the face fill (z=-0.5), below edges

const toPoints = (h: MaterialHatch): [number, number, number][] => {
  const points: [number, number, number][] = [];
  for (const [a, b] of h.segments) points.push([a[0], a[1], Z], [b[0], b[1], Z]);
  return points;
};

export const Hatch2D = () => {
  const model = useStore((s) => s.model);
  const activeLevelId = useTileLevelId();
  const reveal = useTileReveal();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // A solid's footprint hatch contradicts the plan cut, so it stands down there;
  // a roof plan has no cut and always hatches (planHatchesShown, shared with print).
  const shown = planHatchesShown({ planCut: usePlanCutOn(), roofPlan: useRoofPlanOn() });
  const modelActive = useStore((s) => s.activeGroupId === null && s.activeTerrainId === null) && !reveal && shown;
  // Renovation filter: top-level context only (this pass already only runs there).
  const reno = useRenoContext(!modelActive);

  // A stair hides the hatch of the floor under it (as in print).
  const covers = useStairCovers(modelActive);
  const batches = useMemo(() => {
    if (!modelActive) return { top: [], grouped: [] };
    const top = hatchesUnderStairs(model, materialHatches(model, activeLevelId, reno, hiddenLayerIds), covers).map((h) => ({ ...h, points: toPoints(h) }));
    const grouped: { group: Group; hatches: (MaterialHatch & { points: [number, number, number][] })[] }[] = [];
    const levelIndex = buildLevelIndex(model);
    for (const g of Object.values(model.groups)) {
      if (isGroupHidden(g, hiddenLayerIds) || isRenoHidden(g, reno)) continue;
      if (!isShownOnLevel(g, activeLevelId, levelIndex)) continue; // Fills2D's rule
      const hatches = hatchesUnderStairs(model, groupMaterialHatches(model, g, reno, hiddenLayerIds), covers, g.transform).map((h) => ({ ...h, points: toPoints(h) }));
      if (hatches.length) grouped.push({ group: g, hatches });
    }
    return { top, grouped };
  }, [model, activeLevelId, modelActive, reno, hiddenLayerIds, covers]);

  if (!modelActive) return null;
  return (
    <>
      {batches.top.map((b) => (
        <Line key={b.id} points={b.points} segments color={b.color} lineWidth={0.8} transparent opacity={MATERIAL_HATCH_OPACITY} />
      ))}
      {batches.grouped.map(({ group, hatches }) => (
        <TransformedGroup key={group.id} group={group}>
          {hatches.map((b) => (
            <Line key={b.id} points={b.points} segments color={b.color} lineWidth={0.8} transparent opacity={MATERIAL_HATCH_OPACITY} />
          ))}
        </TransformedGroup>
      ))}
    </>
  );
};
