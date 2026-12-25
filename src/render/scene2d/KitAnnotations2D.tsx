/**
 * The annotation kit on the canvas (v97, gaps G17 and G18): keynote tags,
 * legends, revision clouds, element tags, the keynote legend and text note
 * leaders. Each draws the neutral primitive set core builds for print
 * (`kitAnnoPrintSet`, `pushKeynoteLegend`, `pushLeaders`), so the screen and
 * both emitters draw the same lines, fills and texts. Text heights are paper
 * mm there; the canvas multiplies them by its drawing scale.
 *
 * A click on a kit annotation selects it (Shift adds it to the selection);
 * the hover pick does not list these kinds.
 */
import { memo, useMemo } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import {
  kitAnnoPrintSet,
  pushKeynoteLegend,
  type AnnoPrintSet,
  type KitAnno,
  type ScheduleAnno,
} from '@core/index';
import { useStore, isMultiSelected } from '@state/store';
import { COLORS } from '../edgeStyle';
import { CapturePlane } from './capturePlane';
import { ActiveContextGroup } from './context';
import { useOverlayScale } from './useOverlayScale';
import { useAnnoModel } from './useAnnoModel';
import { annoViewRenders } from './annoRenderStats';
import { BatchText } from './TextBatch2D';
import { BatchLine, StableLine } from './PlanBatch2D';
import { printTextFont } from '../text/screenFonts';

const Z = 0.31;
const HIT_PX = 12;
type P3 = [number, number, number];

/** Screen px of a paper-mm stroke weight (hairlines stay 1 px). */
const strokePx = (weightMm: number): number => Math.max(1, weightMm * 6);

const FillMesh = ({ ring, color, place }: { ring: [number, number][]; color: string; place?: { z: number; renderOrder: number } }) => {
  const geo = useMemo(() => {
    const shape = new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)));
    return new THREE.ShapeGeometry(shape);
  }, [ring]);
  if (place)
    return (
      <mesh geometry={geo} position={[0, 0, place.z]} renderOrder={place.renderOrder}>
        <meshBasicMaterial color={color} transparent depthWrite={false} />
      </mesh>
    );
  return (
    <mesh geometry={geo} position={[0, 0, Z - 0.005]}>
      <meshBasicMaterial color={color} depthWrite={false} />
    </mesh>
  );
};

/**
 * Draw a print set: lines batched by colour and weight, fills as flat
 * meshes, texts as world-sized SDF text (a styled text in its face). `ink` recolours everything
 * (selection); `onPick` makes the lines a click target.
 */
export const PrintSetView = ({
  set,
  scale,
  ink,
  onPick,
  place,
}: {
  set: AnnoPrintSet;
  scale: number;
  ink?: string;
  onPick?: (e: ThreeEvent<MouseEvent>) => void;
  /** A display-order unit's lines (v106): drawn at this z and renderOrder, writing no depth. */
  place?: { z: number; renderOrder: number };
}) => {
  const batches = new Map<string, { color: string; weight: number; pts: P3[] }>();
  const hit: P3[] = [];
  const z = place ? place.z : Z;
  for (const l of set.lines) {
    const color = ink ?? l.color;
    const key = `${color}|${l.weight}`;
    const b = batches.get(key) ?? { color, weight: l.weight, pts: [] };
    b.pts.push([l.a[0], l.a[1], z], [l.b[0], l.b[1], z]);
    batches.set(key, b);
    hit.push([l.a[0], l.a[1], z], [l.b[0], l.b[1], z]);
  }
  const stacked = place ? { renderOrder: place.renderOrder, transparent: true, depthWrite: false, exact: true } : {};
  return (
    <group>
      {set.fills.map((f, i) => (
        <FillMesh key={`f${i}`} ring={f.ring as [number, number][]} color={ink ?? f.color} place={place} />
      ))}
      {[...batches.values()].map((b, i) => (
        <BatchLine key={`l${i}`} points={b.pts} segments color={b.color} lineWidth={strokePx(b.weight)} {...stacked} />
      ))}
      {set.texts.map((t, i) => (
        <BatchText
          key={`t${i}`}
          position={[t.at[0], t.at[1], Z]}
          rotation={[0, 0, t.rotation ?? 0]}
          fontSize={t.height * scale}
          color={ink ?? t.color}
          anchorX={t.anchor === 'start' ? 'left' : t.anchor === 'end' ? 'right' : 'center'}
          anchorY="bottom-baseline"
          font={printTextFont(t.face)}
        >
          {t.text}
        </BatchText>
      ))}
      {onPick && hit.length > 0 && (
        <StableLine
          points={hit}
          segments
          lineWidth={HIT_PX}
          transparent
          opacity={0}
          visible={false}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onPick}
        />
      )}
    </group>
  );
};

/** Click selects the annotation; Shift toggles it in the selection. */
const usePick = (id: string) => {
  const selectAnnotation = useStore((s) => s.selectAnnotation);
  const toggleInSelection = useStore((s) => s.toggleInSelection);
  return (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.shiftKey) toggleInSelection({ kind: 'annotation', id });
    else selectAnnotation(id);
  };
};

const useSelected = (id: string) =>
  useStore((s) => s.selectedAnnotationId === id || isMultiSelected(s.multiSelection, 'annotation', id));

/** One keynote tag, legend, revision cloud or element tag. */
export const KitAnnoView = memo(function KitAnnoView({ anno, scale, renoColor }: { anno: KitAnno; scale: number; renoColor?: string }) {
  // Stage 15: gated, so a step that changes nothing this annotation draws re-renders nothing here.
  annoViewRenders.n++;
  const model = useAnnoModel(anno.id);
  const selected = useSelected(anno.id);
  const onPick = usePick(anno.id);
  const set = useMemo(() => kitAnnoPrintSet(model, anno, scale, renoColor), [model, anno, scale, renoColor]);
  return <PrintSetView set={set} scale={scale} ink={selected ? COLORS.selected : undefined} onPick={onPick} />;
});

/** The keynote legend table (a schedule annotation, table 'keynotes'). */
export const KeynoteLegendView = ({ anno, scale, renoColor }: { anno: ScheduleAnno; scale: number; renoColor?: string }) => {
  const model = useStore((s) => s.model);
  const selected = useSelected(anno.id);
  const onPick = usePick(anno.id);
  const set = useMemo(() => {
    const out: AnnoPrintSet = { lines: [], texts: [], fills: [] };
    pushKeynoteLegend(model, anno.position, anno.title, scale, out);
    return out;
  }, [model, anno, scale]);
  return <PrintSetView set={set} scale={scale} ink={selected ? COLORS.selected : renoColor} onPick={onPick} />;
};

/**
 * The plan input of the kit tool: the click and the cursor, and a preview of
 * the leader or cloud corners picked so far. Sections use the section overlay.
 */
export const AnnoKitOverlay = () => {
  const annoTool = useStore((s) => s.annoTool);
  const worldToActive = useStore((s) => s.worldToActive);
  if (!annoTool) return null;
  return (
    <>
      <CapturePlane
        z={1}
        onPointerMove={(e: ThreeEvent<PointerEvent>) => useStore.getState().annoToolCursor(worldToActive([e.point.x, e.point.y]))}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          useStore.getState().annoToolClick(worldToActive([e.point.x, e.point.y]));
        }}
        onDoubleClick={(e: ThreeEvent<MouseEvent>) => {
          e.stopPropagation();
          useStore.getState().finishAnnoTool();
        }}
      />
      {!annoTool.hostViewId && (
        <ActiveContextGroup>
          <AnnoToolPreview />
        </ActiveContextGroup>
      )}
    </>
  );
};

/** The leader or cloud corners picked so far, with a rubber band to the cursor. */
export const AnnoToolPreview = () => {
  const annoTool = useStore((s) => s.annoTool);
  const { px } = useOverlayScale();
  if (!annoTool || (annoTool.mode !== 'leader' && annoTool.mode !== 'cloud')) return null;
  const pts = annoTool.points;
  const chain: P3[] = pts.map((p) => [p[0], p[1], Z + 0.02]);
  if (annoTool.cursor) chain.push([annoTool.cursor[0], annoTool.cursor[1], Z + 0.02]);
  if (annoTool.mode === 'cloud' && pts.length >= 2 && annoTool.cursor) chain.push([pts[0][0], pts[0][1], Z + 0.02]);
  return (
    <>
      {chain.length >= 2 && <Line points={chain} color={COLORS.selected} lineWidth={1.5} dashed dashSize={px(6)} gapSize={px(4)} />}
      {pts.map((p, i) => (
        <mesh key={i} position={[p[0], p[1], Z + 0.03]}>
          <planeGeometry args={[px(6), px(6)]} />
          <meshBasicMaterial color={COLORS.selected} />
        </mesh>
      ))}
    </>
  );
};
