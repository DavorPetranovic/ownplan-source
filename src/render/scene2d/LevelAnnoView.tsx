/**
 * Level annotations on the canvas (v94, gap G16): level markers, angular and
 * level dimensions in a section or elevation view, spot levels on a plan.
 *
 * The view draws the same primitives the sheet emitters print
 * (`levelPrimitives` in core), at the drawing's scale, so the screen and
 * both prints agree. Labels are live: a spot level re-reads the surface
 * under it and every RL follows the project datum.
 *
 * In a section a click on the annotation selects it (the hover pick does not
 * run there); on a plan a spot level is a hover-pick candidate (`pick.ts`).
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { Line } from '@react-three/drei';
import { Text } from './SdfText';
import type { ThreeEvent } from '@react-three/fiber';
import { levelPrimitives, type LevelAnnotation, type SpotPlan } from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { COLORS } from '../edgeStyle';
import { usePreselectedDimension } from './usePreselect';

const Z = 0.3;
const INK = '#334155';

export const LevelAnnoView = ({
  anno,
  scale,
  renoColor,
  plan,
}: {
  anno: LevelAnnotation;
  scale: number;
  renoColor?: string;
  /** The plan a spot level is read on (storey, cut, roof plan). */
  plan?: SpotPlan;
}) => {
  const model = useStore((s) => s.model);
  const selected = useStore((s) => s.selectedAnnotationId === anno.id || isMultiSelected(s.multiSelection, 'annotation', anno.id));
  const preselected = usePreselectedDimension(anno.id);
  const planLevelId = plan?.levelId;
  const planCut = plan?.viewCutHeight;
  const roofPlan = plan?.roofPlan === true;
  const prim = useMemo(
    () => levelPrimitives(model, anno, scale, { levelId: planLevelId, viewCutHeight: planCut, roofPlan }),
    [model, anno, scale, planLevelId, planCut, roofPlan],
  );
  const hosted = anno.kind !== 'spotLevel';
  const color = selected ? COLORS.selected : preselected ? COLORS.preselect : renoColor ?? INK;

  // The click target: the primitives' bounding box, padded by 1 mm of paper.
  const box = useMemo(() => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const grow = (p: [number, number]) => {
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    };
    for (const l of prim.lines) {
      grow(l.a);
      grow(l.b);
    }
    for (const f of prim.fills) f.ring.forEach(grow);
    for (const t of prim.texts) {
      const hm = t.height * scale;
      const w = t.text.length * hm * 0.55;
      const left = t.anchor === 'middle' ? t.at[0] - w / 2 : t.anchor === 'end' ? t.at[0] - w : t.at[0];
      grow([left, t.at[1]]);
      grow([left + w, t.at[1] + hm]);
    }
    if (!Number.isFinite(x0)) return null;
    const pad = scale;
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  }, [prim, scale]);

  const onSelect = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const s = useStore.getState();
    if (e.shiftKey) s.toggleInSelection({ kind: 'annotation', id: anno.id }, { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY });
    else {
      s.selectAnnotation(anno.id);
      s.openSelectionPalette(e.nativeEvent.clientX, e.nativeEvent.clientY);
    }
  };

  return (
    <group>
      {hosted && box && (
        <mesh position={[box.cx, box.cy, Z - 0.01]} onPointerDown={(e) => e.stopPropagation()} onClick={onSelect}>
          <planeGeometry args={[box.w, box.h]} />
          <meshBasicMaterial transparent opacity={selected ? 0.12 : 0} color={COLORS.selected} depthWrite={false} />
        </mesh>
      )}
      {prim.lines.length > 0 && (
        <Line
          points={prim.lines.flatMap((l) => [[l.a[0], l.a[1], Z], [l.b[0], l.b[1], Z]] as [number, number, number][])}
          segments
          color={color}
          lineWidth={selected ? 1.6 : 1.1}
        />
      )}
      {prim.fills.map((f, i) => (
        <mesh key={i} position={[0, 0, Z]}>
          <shapeGeometry args={[shapeOf(f.ring)]} />
          <meshBasicMaterial color={color} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {prim.texts.map((t, i) => (
        <Text
          key={i}
          position={[t.at[0], t.at[1], Z]}
          rotation={[0, 0, t.rotation ?? 0]}
          fontSize={t.height * scale}
          color={color}
          anchorX={t.anchor === 'start' ? 'left' : t.anchor === 'end' ? 'right' : 'center'}
          anchorY="bottom"
        >
          {t.text}
        </Text>
      ))}
    </group>
  );
};

const shapeOf = (ring: [number, number][]): THREE.Shape => new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)));
