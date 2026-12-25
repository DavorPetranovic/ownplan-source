/**
 * The input boxes of a running Add vertex or Divide, drawn on the canvas over
 * the edge: a drei `Html` each (constant pixel size at any zoom), turned along
 * the edge and kept upright every rendered frame, without a React render.
 * Shared by the plan (SplitOverlay) and the 3D view (FreeformSplitOverlay3D): anchors and directions are in
 * the parent group's frame, so a rotated group context turns the boxes too.
 * Mount it in one tile only, since every box takes keyboard focus.
 * `CanvasBoxes` places any box this way (the push/pull distance box too).
 */
import { useRef, type ReactNode, type RefObject } from 'react';
import { Vector3, type Group } from 'three';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import type { SplitBox } from '@state/slices/split';
import { SplitBoxField } from './SplitBoxField';
import { splitBoxPlacement, SPLIT_BOX_WIDTH_PX, type Px } from './splitBoxLayout';

type P3 = [number, number, number];

/** Where a box sits: the anchor, the direction it reads along, and the part it labels. */
export interface CanvasBoxPlace {
  /** The anchor: the middle of the box's part of the edge. */
  at: P3;
  /** The edge's direction of travel (start to end) at the anchor. */
  dir: P3;
  /** A distance box: the split point and the edge end its part reaches, pushed past when short on screen. */
  part?: { near: P3; far: P3; side: 1 | -1 };
}

/** One box: where it sits on the edge and what it shows. */
export interface SplitBoxSpec extends CanvasBoxPlace {
  box: SplitBox;
  value: number;
}

/** A box of any command: its place and its input. */
export interface CanvasBoxSpec extends CanvasBoxPlace {
  key: string;
  field: ReactNode;
}

const v = new Vector3();

const OneBox = ({ spec, groupRef }: { spec: CanvasBoxSpec; groupRef: RefObject<Group | null> }) => {
  const innerRef = useRef<HTMLDivElement>(null);
  useFrame(({ camera, size }) => {
    const g = groupRef.current;
    const el = innerRef.current;
    if (!g || !el) return;
    const screen = (p: P3): Px => {
      v.set(p[0], p[1], p[2]).applyMatrix4(g.matrixWorld).project(camera);
      return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height];
    };
    const { at, dir, part } = spec;
    // A tip far enough along the edge to read its direction on screen at any zoom.
    const reach = part ? Math.max(1, Math.hypot(part.far[0] - part.near[0], part.far[1] - part.near[1], part.far[2] - part.near[2])) : 1000;
    const tip: P3 = [at[0] + dir[0] * reach, at[1] + dir[1] * reach, at[2] + dir[2] * reach];
    const place = splitBoxPlacement(
      screen(at),
      screen(tip),
      el.offsetWidth || SPLIT_BOX_WIDTH_PX,
      part ? { near: screen(part.near), far: screen(part.far), side: part.side } : undefined,
      [size.width, size.height],
    );
    const t = `translate(${place.offset[0].toFixed(1)}px, ${place.offset[1].toFixed(1)}px) rotate(${place.angleDeg.toFixed(2)}deg)`;
    if (el.style.transform !== t) el.style.transform = t;
  });
  return (
    <Html position={spec.at} center wrapperClass="plan-html">
      <div ref={innerRef} className="split-box-wrap">
        {spec.field}
      </div>
    </Html>
  );
};

export const CanvasBoxes = ({ boxes }: { boxes: CanvasBoxSpec[] }) => {
  const groupRef = useRef<Group>(null);
  return (
    <group ref={groupRef}>
      {boxes.map((spec) => (
        <OneBox key={spec.key} spec={spec} groupRef={groupRef} />
      ))}
    </group>
  );
};

export const SplitBoxes = ({ boxes }: { boxes: SplitBoxSpec[] }) => (
  <CanvasBoxes boxes={boxes.map(({ box, value, ...place }) => ({ ...place, key: box, field: <SplitBoxField box={box} value={value} /> }))} />
);
