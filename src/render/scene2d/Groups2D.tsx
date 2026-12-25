/**
 * Draws a bounding-box outline around each group in its **local** frame,
 * wrapped in the group transform so it tracks the group as it moves.
 *
 * The frame is the ONLY carrier of a group's unit state — member linework never
 * repaints (a polyline-heavy group flashing all-green/cyan drowned out what was
 * being picked; the members' soft fill wash in Faces2D stays):
 *   - open group    → dashed green "you are here" frame
 *   - selected      → solid green frame
 *   - preselected   → solid preselect highlight (hover / Tab)
 *   - at rest       → no outline
 */

import { Line } from '@react-three/drei';
import { type Group, groupEdgeIds, groupEdgeIdsOnLevel, isGroupHidden, isRenoHidden } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { useTileLevelId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { usePreselectedGroup } from './usePreselect';

const Z = 0.15;
const PAD = 150; // outline padding around the geometry (mm)

/** Closed-loop rectangle from a local bounding box. */
const boxLoop = (
  min: [number, number],
  max: [number, number],
): [number, number, number][] => [
  [min[0], min[1], Z],
  [max[0], min[1], Z],
  [max[0], max[1], Z],
  [min[0], max[1], Z],
  [min[0], min[1], Z],
];

const GroupOutline = ({ group }: { group: Group }) => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const preselected = usePreselectedGroup(group.id);
  const selected = useStore(
    (s) => s.selectedGroupId === group.id || isMultiSelected(s.multiSelection, 'group', group.id),
  );
  // Renovation filter (top-level context only): a reno-hidden group draws no frame.
  const reno = useRenoContext(activeGroupId !== null || activeTerrainId !== null);

  const isActive = activeGroupId === group.id;

  // A hidden-layer group draws no outline (its contents are hidden too).
  if (isGroupHidden(group, hiddenLayerIds)) return null;
  if (isRenoHidden(group, reno)) return null;
  if (!isActive && !selected && !preselected) return null;

  // Outline only what's shown: the open group bounds all its members; a closed
  // (hovered) group bounds just the members visible on the active storey, so a
  // group spanning storeys via a multi-storey member hugs that member there.
  const edgeIds = isActive ? groupEdgeIds(model, group.id) : groupEdgeIdsOnLevel(model, group.id, activeLevelId);
  const edges = edgeIds.map((id) => model.edges[id]).filter(Boolean);
  if (edges.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of edges) {
    for (const p of [e.start, e.end]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  const points = boxLoop([minX - PAD, minY - PAD], [maxX + PAD, maxY + PAD]);

  const color = isActive || selected ? COLORS.selected : COLORS.preselect;

  return (
    <group
      position={[group.transform.position[0], group.transform.position[1], 0]}
      rotation={[0, 0, group.transform.rotation]}
    >
      <Line
        points={points}
        color={color}
        lineWidth={1.6}
        dashed={isActive}
        dashSize={200}
        gapSize={120}
      />
    </group>
  );
};

export const Groups2D = () => {
  const groups = useStore((s) => s.model.groups);
  return (
    <>
      {Object.values(groups).map((g) => (
        <GroupOutline key={g.id} group={g} />
      ))}
    </>
  );
};
