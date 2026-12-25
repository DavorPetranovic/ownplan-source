/**
 * The distance box of a running push/pull, on the canvas (the split's box,
 * CanvasBoxInput, in look and keys), and the measure it labels: a dimension
 * line along the push direction. Without a reference it runs from the target's
 * anchor (an edge's middle, a face's centroid) to where the push puts it, and
 * the box holds the signed distance. With a reference (push to distance) it
 * runs from the reference point to the pushed edge or face, square to it, and
 * the box holds D, the distance from the reference. Shared by the plan
 * (PushPullOverlay) and the 3D view (FreeformToolOverlay3D); mount the box in
 * one tile only, since it takes keyboard focus.
 */
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import type { Vec3 } from '@core/geometry/vec3';
import { useStore } from '@state/store';
import { pushPullBoxValue, type PushPullState } from '@state/slices/pushpull';
import { COLORS } from './edgeStyle';
import { CanvasBoxInput, typedSplitValue } from './SplitBoxField';
import { CanvasBoxes, type CanvasBoxPlace } from './SplitBoxes';

type P3 = [number, number, number];

/** The accessible names of the box: plain push/pull, and push to distance. */
export const PUSHPULL_BOX_LABEL = 'Push/pull distance';
export const PUSHPULL_REF_BOX_LABEL = 'Distance from reference';

/**
 * The measure the box labels, from `from` to `to` (world, or the plan's active
 * frame): the anchor to its pushed place, or the reference to its foot on the
 * pushed edge or face. `lift` raises both off the plan (z).
 */
export const pushPullMeasure = (
  axis: { anchor: Vec3; normal: Vec3 },
  pp: Pick<PushPullState, 'distance' | 'ref'>,
  lift = 0,
): { from: P3; to: P3 } => {
  const n = axis.normal;
  const start = pp.ref ? pp.ref.point : axis.anchor;
  const d = Number.isFinite(pp.distance) ? pp.distance - (pp.ref?.along ?? 0) : 0;
  return {
    from: [start[0], start[1], start[2] + lift],
    to: [start[0] + n[0] * d, start[1] + n[1] * d, start[2] + n[2] * d + lift],
  };
};

/** Where the box sits: the middle of the measure, read along the push direction, pushed past its end when short on screen. */
export const pushPullBoxPlace = (m: { from: P3; to: P3 }, normal: Vec3): CanvasBoxPlace => ({
  at: [(m.from[0] + m.to[0]) / 2, (m.from[1] + m.to[1]) / 2, (m.from[2] + m.to[2]) / 2],
  dir: [normal[0], normal[1], normal[2]],
  part: { near: m.from, far: m.to, side: 1 },
});

/** The box's text for a value: whole mm, empty while it holds no number. */
export const pushPullBoxText = (value: number): string => (Number.isFinite(value) ? String(Math.round(value)) : '');

/** The distance box: the signed distance, or D from the reference (it takes focus when the reference is set). */
export const PushPullBoxField = () => {
  const value = useStore((s) => (s.pushpull ? pushPullBoxValue(s.pushpull) : 0));
  const focused = useStore((s) => !!s.pushpull?.focus);
  const fromRef = useStore((s) => !!s.pushpull?.ref);
  const setPushPullBox = useStore((s) => s.setPushPullBox);
  const focusPushPullBox = useStore((s) => s.focusPushPullBox);
  return (
    <CanvasBoxInput
      // A new mode starts a new box: the typed text goes, the focus follows the store.
      key={fromRef ? 'ref' : 'plain'}
      label={fromRef ? PUSHPULL_REF_BOX_LABEL : PUSHPULL_BOX_LABEL}
      text={pushPullBoxText(value)}
      focused={focused}
      reset={!focused}
      inputMode="decimal"
      keepSelected
      onText={(text) => setPushPullBox(typedSplitValue(text))}
      onFocusChange={(on) => focusPushPullBox(on)}
    />
  );
};

const noRaycast = () => null;

/** Screen-size dots at the ends of the measure. */
const EndDots = ({ points, color }: { points: P3[]; color: string }) => {
  // The dots move with the pull: their coordinates stand for them.
  const coords = points.flat().join(',');
  const geom = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(coords.split(',').map(Number), 3));
    return g;
  }, [coords]);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <points geometry={geom} raycast={noRaycast} renderOrder={11} userData={{ freeformOverlay: true }}>
      <pointsMaterial color={color} size={6} sizeAttenuation={false} depthTest={false} />
    </points>
  );
};

/**
 * The measure line (with a dot at each end while a reference is set) and the
 * box at its middle. `showBox` is false in every tile but the one that holds
 * the keyboard.
 */
export const PushPullMeasure = ({ m, normal, fromRef, showBox }: { m: { from: P3; to: P3 }; normal: Vec3; fromRef: boolean; showBox: boolean }) => {
  const long = Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1], m.to[2] - m.from[2]) > 1e-6;
  return (
    <>
      {fromRef && long && <Line points={[m.from, m.to]} color={COLORS.selected} lineWidth={1} depthTest={false} renderOrder={11} />}
      {fromRef && <EndDots points={[m.from, m.to]} color={COLORS.selected} />}
      {showBox && <CanvasBoxes boxes={[{ key: 'pushpull', ...pushPullBoxPlace(m, normal), field: <PushPullBoxField /> }]} />}
    </>
  );
};
