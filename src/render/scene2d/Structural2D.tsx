/**
 * Plan beams and columns (v82). A column draws its placed profile (the rings
 * `structuralPlan` gives: outer, then holes) filled with a light tint of its
 * material colour and stroked; a beam draws its outline seen from above,
 * stroked, plus its reference line dash-dotted. The outline is a hover-pick
 * candidate (`pick.ts` kind 'structural'): it pre-highlights, shows in the Tab
 * list, and a click opens the member's palette.
 *
 * Follows Stairs2D: dimmed + inert inside open group / terrain contexts, hidden
 * with its layer, the Navigator eye and the renovation filter, drawn on its
 * home storey only, and at the live offset of a running Move. With the plan
 * cut on, the cut draws the real body, so a member at rest draws nothing here;
 * it still picks (picking is the core hit test, not this layer) and shows its
 * outline while selected or pre-highlighted. A selected beam shows a square
 * handle on each end of its reference line, as a selected wall does on its nodes.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import {
  beamUnderStairs,
  dashSegmentsAlong,
  isLayerHidden,
  isRenoHidden,
  renoStyle,
  statusOf,
  structuralOnStorey,
  structuralPlan,
  type Id,
  type RenoContext,
  type SceneModel,
  type StairCover,
  type StructuralMember,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore, isMultiSelected } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { useTileLevelId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { usePlanCutOn } from './PlanCut2D';
import { clickBeamHandle } from '@state/slices/hover';
import { useStairCovers } from './stairCover2d';
import { useOverlayScale } from './useOverlayScale';
import { usePreselectedBeamEnd } from './usePreselect';

const Z_FILL = 0.025; // under the outline
const Z = 0.03; // just above the wall linework, with stairs
const Z_HANDLE = 0.06; // beam end handles: with the wall nodes
const NODE_PX = 9; // the wall node's size (screen px)

/** Reference line pattern in paper mm (long dash, gap, dot, gap); scaled by the plan scale to model mm. */
const AXIS_PATTERN_PAPER = [6, 1.5, 0.5, 1.5];

type P3 = [number, number, number];

/** The member shifted by a running Move's offset (the stored record when there is none). */
export const shiftedStructural = (x: StructuralMember, dx: number, dy: number): StructuralMember => {
  if (dx === 0 && dy === 0) return x;
  if (x.kind === 'column') return { ...x, position: [x.position[0] + dx, x.position[1] + dy] };
  return { ...x, start: [x.start[0] + dx, x.start[1] + dy], end: [x.end[0] + dx, x.end[1] + dy] };
};

/**
 * Whether the plan of `levelId` draws a member. On the open model it is drawn
 * on its home storey only; inside an open group or terrain the members are a
 * dimmed backdrop and stay drawn, as stairs and walls do. No plan level: all.
 */
export const structuralShownOnPlan = (
  m: Pick<SceneModel, 'levels'>,
  x: StructuralMember,
  levelId: Id | null | undefined,
  topLevel: boolean,
): boolean => !levelId || !topLevel || structuralOnStorey(m, x, levelId);

/** Flat fill geometry for plan rings (outer first, then holes). Null when degenerate. */
const fillGeometry = (rings: Vec2[][]): THREE.BufferGeometry | null => {
  const [outer, ...holes] = rings;
  if (!outer || outer.length < 3) return null;
  const flat: number[] = [];
  for (const p of outer) flat.push(p[0], p[1]);
  const holeStarts: number[] = [];
  let at = outer.length;
  for (const h of holes) {
    if (h.length < 3) continue;
    holeStarts.push(at);
    for (const p of h) flat.push(p[0], p[1]);
    at += h.length;
  }
  const tris = triangulateFlat(flat, holeStarts);
  if (tris.length === 0) return null;
  const count = flat.length / 2;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = flat[i * 2];
    positions[i * 3 + 1] = flat[i * 2 + 1];
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(new Uint32Array(tris), 1));
  return geom;
};

const Fill = ({ rings, color, opacity }: { rings: Vec2[][]; color: string; opacity: number }) => {
  const geom = useMemo(() => fillGeometry(rings), [rings]);
  useEffect(() => () => geom?.dispose(), [geom]);
  if (!geom) return null;
  return (
    <mesh geometry={geom} position={[0, 0, Z_FILL]} renderOrder={-1} frustumCulled={false}>
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
};

/** A handle on one end of a selected beam: a click opens the end's palette (Move). */
const BeamHandle = ({ id, end, p }: { id: Id; end: 'start' | 'end'; p: Vec2 }) => {
  const { px } = useOverlayScale();
  const active = useStore((s) => s.palette?.target.kind === 'beamEnd' && s.palette.target.id === id && s.palette.target.end === end);
  const node = px(NODE_PX);
  return (
    <mesh
      position={[p[0], p[1], Z_HANDLE]}
      onPointerDown={(e: ThreeEvent<PointerEvent>) => e.stopPropagation()}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        clickBeamHandle(useStore.getState(), id, end, e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
      }}
    >
      <planeGeometry args={[node, node]} />
      <meshBasicMaterial color={active ? COLORS.selected : COLORS.hovered} />
    </mesh>
  );
};

/** The beam end under the cursor, marked whether or not its beam is selected (the click goes through the hover pick). */
const HoveredBeamEnd = () => {
  const at = usePreselectedBeamEnd();
  const { px } = useOverlayScale();
  if (!at) return null;
  const [x, y] = at.split(',').map(Number);
  const node = px(NODE_PX) * 1.4;
  return (
    <mesh position={[x, y, Z_HANDLE + 0.01]} raycast={() => null}>
      <planeGeometry args={[node, node]} />
      <meshBasicMaterial color={COLORS.preselect} />
    </mesh>
  );
};

const StructuralView = ({
  member,
  model,
  reno,
  dimmed,
  covers,
}: {
  member: StructuralMember;
  model: SceneModel;
  reno: RenoContext | null;
  dimmed: boolean;
  covers: StairCover[];
}) => {
  const active = useStore((s) => s.selectedStructuralId === member.id || isMultiSelected(s.multiSelection, 'structural', member.id));
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'structural' && c.id === member.id;
  });
  // A running Move of this member previews it at the live offset.
  const moveDx = useStore((s) => (s.move?.target.kind === 'structural' && s.move.target.id === member.id ? s.move.dx : 0));
  const moveDy = useStore((s) => (s.move?.target.kind === 'structural' && s.move.target.id === member.id ? s.move.dy : 0));
  const levels = model.levels;
  const sectionProfiles = model.sectionProfiles;
  const plan = useMemo(
    () => structuralPlan({ levels, sectionProfiles }, shiftedStructural(member, moveDx, moveDy)),
    [levels, sectionProfiles, member, moveDx, moveDy],
  );
  const planScale = useDisplayPrefs((s) => s.planScale);
  const planCut = usePlanCutOn();

  // A running Move counts as in hand: the cut still shows the member at rest,
  // so the live outline is the only preview of where it goes.
  const inHand = active || pre || moveDx !== 0 || moveDy !== 0;
  // At rest, a beam stops where a stair stands over it (as in print).
  const cut = useMemo(
    () => (plan && member.kind === 'beam' && !inHand ? beamUnderStairs({ levels, sectionProfiles }, member, plan, covers) : null),
    [levels, sectionProfiles, member, plan, covers, inHand],
  );

  const axis = useMemo((): P3[] => {
    if (!plan || member.kind !== 'beam') return [];
    const pattern = AXIS_PATTERN_PAPER.map((v) => v * planScale);
    return (cut?.axis ?? [plan.axis]).flatMap(([p, q]) => dashSegmentsAlong(p, q, pattern)).flatMap(([a, b]) => [
      [a[0], a[1], Z] as P3,
      [b[0], b[1], Z] as P3,
    ]);
  }, [plan, member.kind, planScale, cut]);

  if (!plan) return null;
  // Plan cut: the cut and the projection draw the body; only a member in hand
  // shows its outline here (stairSymbolShown's rule, without a symbol to keep).
  if (planCut && !inHand) return null;

  const material = (member.materialId && model.materials[member.materialId]) || model.materials['mat-default'];
  const reStyle = renoStyle(statusOf(member), reno);
  const ink = dimmed
    ? COLORS.gridMajor
    : active
      ? COLORS.selected
      : pre
        ? COLORS.preselect
        : reStyle?.color ?? COLORS.plain;
  const fillColor = dimmed ? COLORS.gridMajor : reStyle?.fillColor ?? material?.color ?? COLORS.plain;
  const lit = !dimmed && inHand;
  const width = lit ? 2 : 1;
  const outlines: P3[][] = plan.rings
    .filter((r) => r.length >= 2)
    .map((r) => [...r, r[0]].map((p): P3 => [p[0], p[1], Z]));

  return (
    <>
      {member.kind === 'column' && !planCut && <Fill rings={plan.rings} color={fillColor} opacity={dimmed ? 0.12 : 0.35} />}
      {cut
        ? cut.outline.length > 0 && <Line points={cut.outline.flat().map((p): P3 => [p[0], p[1], Z])} segments color={ink} lineWidth={width} />
        : outlines.map((ring, i) => <Line key={i} points={ring} color={ink} lineWidth={width} />)}
      {axis.length >= 2 && <Line points={axis} segments color={ink} lineWidth={1} />}
      {active && !dimmed && member.kind === 'beam' && (
        <>
          <BeamHandle id={member.id} end="start" p={plan.axis[0]} />
          <BeamHandle id={member.id} end="end" p={plan.axis[1]} />
        </>
      )}
    </>
  );
};

export const Structural2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // The Navigator eye's element hides (UI-97).
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const topLevel = activeGroupId === null && activeTerrainId === null;
  const reno = useRenoContext(!topLevel);
  const covers = useStairCovers(topLevel);
  const members = Object.values(model.structuralMembers ?? {});
  if (members.length === 0) return null;
  return (
    <>
      {members.map((x) => {
        if (isLayerHidden(x.layerId, hiddenLayerIds)) return null;
        if (topLevel && hiddenElementIds[x.id]) return null;
        if (!structuralShownOnPlan(model, x, activeLevelId, topLevel)) return null;
        // Renovation filter: a member hides and recolours with its status, like a stair.
        if (isRenoHidden(x, reno)) return null;
        return <StructuralView key={x.id} member={x} model={model} reno={reno} dimmed={!topLevel} covers={covers} />;
      })}
      {topLevel && <HoveredBeamEnd />}
    </>
  );
};
