/**
 * The Dimension and Text tools inside a section or elevation tile (v86, gap
 * G15). Mounted in place of the plan overlays when the tile shows a section
 * view: the cursor snaps to what the view draws (corners and points on the
 * cut outlines and the hidden-line linework, the ground line, the storey
 * datums; `snapSectionPoint` over the geometry `SectionView2D` publishes),
 * and the clicks place annotations hosted on the tile's view in its (h, v)
 * frame. A dimension runs level or plumb, whichever the two points are
 * closer to. Escape cancels via the HUD, as on the plan.
 */
import { useRef } from 'react';
import { Line, Html } from '@react-three/drei';
import { Text } from './SdfText';
import { screenFontUrl } from '../text/screenFonts';
import type { ThreeEvent } from '@react-three/fiber';
import {
  formatLength,
  isHostedLevelKind,
  levelAnnotationFromClicks,
  levelPrimitives,
  resolveAutotext,
  sectionDimDirection,
  snapSectionPoint,
  viewScaleOf,
  type SectionSnapKind,
} from '@core/index';
import { useStore } from '@state/store';
import { tileViewpoint } from '@state/slices/tiles';
import { COLORS } from '../edgeStyle';
import { useTileId } from '../tileContext';
import { CapturePlane } from './capturePlane';
import { AnnoToolPreview } from './KitAnnotations2D';
import { SnapMarker } from './planSnap';
import { usePlanZoom } from './usePlanZoom';
import { useOverlayScale } from './useOverlayScale';
import { sectionSnapGeometry } from './sectionSnapGeometry';
import { textWorldHeight } from './textSize';
import { toolRunDrawProps } from './richTextSpans';
import { RunText } from './RunText';

const ZP = 1;
const ZL = 0.32;
const SNAP_PX = 10; // snap radius, screen px
const ANCHOR_PX = 10;

type Pt = [number, number];

export const SectionAnnoToolOverlay = () => {
  const tileId = useTileId();
  const viewId = useStore((s) => tileViewpoint(s, tileId).viewId);
  const viewScale = useStore((s) => {
    const tv = viewId ? s.model.views[viewId] : undefined;
    return tv ? viewScaleOf(tv, s.model) : 100;
  });
  const annoDim = useStore((s) => s.annoDim);
  const textTool = useStore((s) => s.textTool);
  const annoTool = useStore((s) => s.annoTool);
  // The hosted level tools (v94): marker, angular and level dimension.
  const levelTool = useStore((s) => (s.levelTool && isHostedLevelKind(s.levelTool.kind) ? s.levelTool : null));
  const model = useStore((s) => s.model);
  const zoom = usePlanZoom((s) => s.zoom);
  const { px } = useOverlayScale();
  const snapKind = useRef<SectionSnapKind | null>(null);

  if (!viewId || (!annoDim && !textTool && !annoTool && !levelTool)) return null;

  const snap = (e: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>): Pt => {
    const r = snapSectionPoint([e.point.x, e.point.y], sectionSnapGeometry(tileId), SNAP_PX / Math.max(zoom, 1e-9));
    snapKind.current = r.kind;
    return r.point;
  };

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const s = useStore.getState();
    const p = snap(e);
    if (s.levelTool) s.levelToolCursor(p);
    else if (s.annoDim) s.dimensionCursor(p);
    else if (s.textTool) s.textToolCursor(p);
    else if (s.annoTool) s.annoToolCursor(p);
  };
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const s = useStore.getState();
    const p = snap(e);
    if (s.levelTool) s.placeLevelToolPoint(p, viewId);
    else if (s.annoDim) s.placeDimensionPoint(p, viewId);
    else if (s.textTool) {
      if (s.textTool.editingId) s.commitTextEdit();
      else if (!s.textTool.boundary) s.placeText(p, viewId); // a text box is drawn and placed in plan
    } else if (s.annoTool) s.annoToolClick(p, viewId);
  };
  // The kit tool's Done: a double-click adds the leader or closes the cloud.
  const onDoubleClick = (e: ThreeEvent<MouseEvent>) => {
    if (!useStore.getState().annoTool) return;
    e.stopPropagation();
    useStore.getState().finishAnnoTool();
  };

  if (levelTool) return <LevelToolPreview viewId={viewId} snapKind={snapKind.current} onMove={onMove} onClick={onClick} />;

  const first = annoDim?.hostViewId === viewId ? annoDim.aRef?.point ?? null : null;
  // A pending text box (v112) is in plan mm: nothing of it draws in a section or elevation.
  const planBox = !!textTool?.boundary;
  const cursor = annoDim?.cursor ?? (planBox ? null : textTool?.cursor) ?? annoTool?.cursor ?? null;
  // The dimension preview: level or plumb, as it will be placed.
  let preview: [Pt, Pt] | null = null;
  if (first && cursor) {
    preview = sectionDimDirection(first, cursor) === 0 ? [first, [cursor[0], first[1]]] : [first, [first[0], cursor[1]]];
  }
  const marker = snapKind.current && snapKind.current !== 'datum' ? snapKind.current : snapKind.current === 'datum' ? 'line' : null;
  const style = textTool?.styleId ? model.textStyles[textTool.styleId] : undefined;
  // Styled words (Dev Note c99c9f83): the ghost draws span by span, as the note will.
  const ghostRuns = textTool && !planBox ? toolRunDrawProps(model, textTool, (h) => textWorldHeight(h, textTool.space, viewScale)) : null;

  return (
    <>
      <CapturePlane z={ZP} onPointerMove={onMove} onClick={onClick} onDoubleClick={onDoubleClick} />
      {cursor && marker && <SnapMarker p={cursor} kind={marker} zoom={zoom} />}
      {annoTool?.hostViewId === viewId && <AnnoToolPreview />}
      {first && (
        <mesh position={[first[0], first[1], ZL]}>
          <planeGeometry args={[px(ANCHOR_PX), px(ANCHOR_PX)]} />
          <meshBasicMaterial color={COLORS.selected} />
        </mesh>
      )}
      {preview && (
        <>
          <Line
            points={[
              [preview[0][0], preview[0][1], ZL],
              [preview[1][0], preview[1][1], ZL],
            ]}
            color={COLORS.selected}
            lineWidth={1.5}
            dashed
            dashSize={150}
            gapSize={100}
          />
          <Html position={[cursor![0] + 16 / zoom, cursor![1] + 16 / zoom, ZL]} center wrapperClass="plan-html" style={{ pointerEvents: 'none' }}>
            <div className="measure-label">{formatLength(Math.hypot(preview[1][0] - preview[0][0], preview[1][1] - preview[0][1]))}</div>
          </Html>
        </>
      )}
      {textTool && !textTool.editingId && cursor && ghostRuns && (
        <group position={[cursor[0], cursor[1], ZL]}>
          <RunText draw={ghostRuns} fillOpacity={0.55} />
        </group>
      )}
      {textTool && !textTool.editingId && cursor && !ghostRuns && (
        <Text
          position={[cursor[0], cursor[1], ZL]}
          fontSize={textWorldHeight(style?.height ?? 250, textTool.space, viewScale)}
          color={style?.color ?? '#1e293b'}
          anchorX="center"
          anchorY="middle"
          fillOpacity={0.55}
          font={screenFontUrl(style)}
        >
          {textTool.text ? resolveAutotext(model, textTool.text) : 'Text'}
        </Text>
      )}
    </>
  );
};

/**
 * A level tool in a section (v94): the picked points, a rubber line from the
 * last one, and the annotation the next click would place, drawn faint.
 */
const LevelToolPreview = ({
  viewId,
  snapKind,
  onMove,
  onClick,
}: {
  viewId: string;
  snapKind: SectionSnapKind | null;
  onMove: (e: ThreeEvent<PointerEvent>) => void;
  onClick: (e: ThreeEvent<MouseEvent>) => void;
}) => {
  const tool = useStore((s) => s.levelTool);
  const model = useStore((s) => s.model);
  const scale = useStore((s) => {
    const v = s.model.views[viewId];
    return v ? viewScaleOf(v, s.model) : 100;
  });
  const zoom = usePlanZoom((s) => s.zoom);
  const { px } = useOverlayScale();
  if (!tool) return null;
  const clicks = tool.hostViewId === viewId ? tool.clicks : [];
  const cursor = tool.cursor;
  const ghost = cursor ? levelAnnotationFromClicks(model, tool.kind, 'preview', [...clicks, cursor], { hostViewId: viewId }) : null;
  const prim = ghost ? levelPrimitives(model, ghost, scale) : null;
  const last = clicks[clicks.length - 1];
  const marker = snapKind && snapKind !== 'datum' ? snapKind : snapKind === 'datum' ? 'line' : null;
  return (
    <>
      <CapturePlane z={ZP} onPointerMove={onMove} onClick={onClick} />
      {cursor && marker && <SnapMarker p={cursor} kind={marker} zoom={zoom} />}
      {clicks.map((p, i) => (
        <mesh key={i} position={[p[0], p[1], ZL]}>
          <planeGeometry args={[px(ANCHOR_PX), px(ANCHOR_PX)]} />
          <meshBasicMaterial color={COLORS.selected} />
        </mesh>
      ))}
      {last && cursor && !prim && (
        <Line points={[[last[0], last[1], ZL], [cursor[0], cursor[1], ZL]]} color={COLORS.selected} lineWidth={1.5} dashed dashSize={150} gapSize={100} />
      )}
      {prim && prim.lines.length > 0 && (
        <Line
          points={prim.lines.flatMap((l) => [[l.a[0], l.a[1], ZL], [l.b[0], l.b[1], ZL]] as [number, number, number][])}
          segments
          color={COLORS.selected}
          lineWidth={1.2}
          transparent
          opacity={0.6}
        />
      )}
      {prim?.texts.map((t, i) => (
        <Text
          key={i}
          position={[t.at[0], t.at[1], ZL]}
          fontSize={t.height * scale}
          color={COLORS.selected}
          anchorX={t.anchor === 'start' ? 'left' : t.anchor === 'end' ? 'right' : 'center'}
          anchorY="bottom"
          fillOpacity={0.7}
        >
          {t.text}
        </Text>
      ))}
    </>
  );
};
