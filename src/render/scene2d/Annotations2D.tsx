/**
 * Renders annotations (associative dimensions, text, area labels, tags) in the
 * plan. Values are **derived live** from the model (`core/annotation/measure`),
 * so a dimension re-reads its length, an area label its m², and a tag its text
 * whenever geometry moves. Shown at top level (model space) only.
 *
 * With `hostViewId` (v86) it draws the dimensions and notes hosted on that
 * section or elevation view instead, in the view's (h, v) frame; a click there
 * selects the annotation directly (the hover pick does not run in a section).
 *
 * Text notes are interactive: click selects (so they can be styled / deleted),
 * double-click edits in place. Text never scales with zoom; a **model** note is a
 * constant on-screen size while a **paper** note is sized by the plan's drawing
 * scale (see `textSize.ts`).
 */
import { memo, useEffect, useMemo, useState } from 'react';
import { Html } from '@react-three/drei';
import { Text } from './SdfText';
import { lazyOnce } from '../lazyOnce';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import {
  dimensionGeometry,
  dimensionText,
  DIMENSION_DEFAULT_OFFSET,
  extrusionAreaMm2,
  extrusionCentroid,
  tagText,
  daScheduleRows,
  siteScheduleTable,
  scheduleAnnoTable,
  draftIssueContexts,
  roomScheduleColumns,
  roomScheduleRows,
  wallTypeScheduleRows,
  WALL_TYPE_SCHEDULE_COLUMNS,
  ROOM_SCHEDULE_COLUMNS,
  resolveAutotext,
  resolveTextStyle,
  resolveDimStyle,
  resolveDimTextStyle,
  modelDashPattern,
  dashSegmentsAlong,
  buildLevelIndex,
  isTextOnLevel,
  isRenoHidden,
  renoStyle,
  statusOf,
  hostOf,
  annoShownInView,
  viewScaleOf,
  isKitAnno,
  kitAnnoOnLevel,
  pushLeaders,
  type AnnoPrintSet,
  isRoofPlanView,
  type DimensionAnno,
  type TextAnno,
} from '@core/index';
import { KitAnnoView, KeynoteLegendView, PrintSetView } from './KitAnnotations2D';
import { useStore, isMultiSelected } from '@state/store';
import { SiteScheduleTable } from './SiteScheduleTable';
import { useTileLevelId, useTileReveal, useTileView } from '../tileContext';
import { useDisplayPrefs } from '@state/displayPrefs';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { textWorldHeight, textPlanScale } from './textSize';
import { useOverlayScale } from './useOverlayScale';
import { usePreselectedDimension, usePreselectedText, useTextInHover } from './usePreselect';
import { setTextNoteBox } from '@state/textNoteBoxes';
import { trueWeightLine } from './BatchedEdges';
import { usePlanZoom } from './usePlanZoom';
import { LevelAnnoView } from './LevelAnnoView';
import { useAnnoModel } from './useAnnoModel';
import { annoViewRenders } from './annoRenderStats';
import { BatchText, TextBatch2D } from './TextBatch2D';
import { BatchFill, BatchLine, PlanBatch2D, StableLine } from './PlanBatch2D';
import { itemPlacement, STACK_SUB, STACK_TEXT_MATERIAL, useAnnoStack, type StackPlacement } from './annoStack';
import { textBackgroundPadding, textBackgroundRing, textBoxBackgroundRings, textHalfExtents, textHasBackground, type StackItem } from '@core/index';
import { screenFontUrl } from '../text/screenFonts';
import type { TextRun } from '@core/index';
import { liveNote, noteLeaderHalf, noteLeaderOrigin, noteRunDrawProps, plainNoteLineHeight } from './richTextSpans';
import { RunText } from './RunText';

const Z = 0.3;
type V2 = [number, number];

const DIM_TEXT_PX = 12; // number height when no text style is set, constant on-screen px
const DIM_OVERSHOOT_PX = 4; // witness-line overshoot past the dimension line (screen px)
const DIM_HIT_PX = 12; // invisible pick/drag line width straddling the dimension line (screen px)
/** Legacy text backgrounds (v106): an opaque plane just under the annotation layer (Z), over the model. */
const Z_TEXT_BG = Z - 0.012;
/** A dimension number's background margin on screen, as a share of its height (print: 0.8 mm round 2.5 mm text). */
const DIM_BG_PAD = 0.32;

/** A background ring as batch-fill triangles (z 0, the fill's z on the look). */
const ringFill = (ring: [number, number][]): { positions: Float32Array; index: Uint32Array } => {
  const positions = new Float32Array(ring.length * 3);
  ring.forEach((p, i) => {
    positions[i * 3] = p[0];
    positions[i * 3 + 1] = p[1];
  });
  const index: number[] = [];
  for (let i = 1; i + 1 < ring.length; i++) index.push(0, i, i + 1);
  return { positions, index: new Uint32Array(index) };
};

/**
 * A text box's background (v112): its ring in the note frame, plus a rectangle
 * under the text that runs past the box's bottom, as print fills it.
 */
/** A filled shape of rings (note frame), rebuilt only when the rings change. */
const useRingsGeometry = (rings: readonly (readonly [number, number])[][]): THREE.ShapeGeometry => {
  const sig = rings.map((r) => r.map((p) => `${p[0]},${p[1]}`).join(';')).join('|');
  const geometry = useMemo(
    () => new THREE.ShapeGeometry(rings.map((r) => new THREE.Shape(r.map((p) => new THREE.Vector2(p[0], p[1]))))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sig],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  return geometry;
};

/** A text box's click target and selection tint: its ring and overflow strip, so the tint follows the outline. */
const TextBoxTint = ({ rings, z, renderOrder, opacity, color, onSelect, onEdit }: {
  rings: readonly (readonly [number, number])[][];
  z: number;
  renderOrder: number;
  opacity: number;
  color: string;
  onSelect: (e: ThreeEvent<MouseEvent>) => void;
  onEdit: (e: ThreeEvent<MouseEvent>) => void;
}) => {
  const geometry = useRingsGeometry(rings);
  return (
    <mesh
      geometry={geometry}
      position={[0, 0, z]}
      renderOrder={renderOrder}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onSelect}
      onDoubleClick={onEdit}
    >
      <meshBasicMaterial transparent opacity={opacity} color={color} depthWrite={false} />
    </mesh>
  );
};

const TextBoxBackground = ({ rings, z, renderOrder, stacked }: {
  rings: readonly (readonly [number, number])[][];
  z: number;
  renderOrder: number;
  stacked: boolean;
}) => {
  const geometry = useRingsGeometry(rings);
  return (
    <mesh geometry={geometry} position={[0, 0, z]} renderOrder={renderOrder} raycast={() => null}>
      {stacked ? <meshBasicMaterial color={COLORS.background} transparent depthWrite={false} /> : <meshBasicMaterial color={COLORS.background} />}
    </mesh>
  );
};

/** A dimension's pieces in the display order (v106): its number background, then its lines, then the number (print order). */
interface DimPlace {
  lines: StackPlacement;
  area: StackPlacement;
  text: StackPlacement;
}
const dimPlaceOf = (item: StackItem | undefined): DimPlace | null =>
  item
    ? { area: itemPlacement(item, STACK_SUB.area), lines: itemPlacement(item, STACK_SUB.lines), text: itemPlacement(item, STACK_SUB.top) }
    : null;
/** BatchLine props of a stacked dimension's lines: transparent at exactly its renderOrder, no depth write. */
const stackedLineProps = (p: StackPlacement | undefined) =>
  p ? { renderOrder: p.renderOrder, transparent: true, depthWrite: false, exact: true } : {};

/**
 * A dimension number's background (v106): the canvas colour under the
 * number, as a batched fill. Plain: opaque just under the annotation layer,
 * hiding the model under it. Stacked: at its place in the display order.
 */
const DimTextBackground = ({ ring, place }: { ring: [number, number][]; place: StackPlacement | null }) => {
  // Keep the arrays while the ring holds, so a re-render does not re-upload the batch.
  const sig = ring.map((p) => `${p[0]},${p[1]}`).join(';');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { positions, index } = useMemo(() => ringFill(ring), [sig]);
  return place ? (
    <BatchFill positions={positions} index={index} color={COLORS.background} opacity={1} transparent depthWrite={false} renderOrder={place.renderOrder} z={place.z} exact />
  ) : (
    <BatchFill positions={positions} index={index} color={COLORS.background} opacity={1} transparent={false} depthWrite renderOrder={0} z={Z_TEXT_BG} />
  );
};

/**
 * A dimension: witness (extension) lines from the two anchors out to an offset
 * dimension line, 45° end ticks, and the live measured length centred above the
 * line. The number is drawn as in-scene SDF <Text> (not an HTML overlay) so it
 * renders reliably and aligns/rotates with the line; `px()` keeps the text, ticks
 * and hit line a constant on-screen size at any zoom.
 *
 * Interactive like the other plan elements: it is a first-class hover-pick
 * candidate (`pick.ts`), so hovering pre-highlights it (cyan), Tab reaches it, and
 * a plain click commits the pick (selecting it, opening the Move/Rotate palette,
 * enabling Delete); Shift-click extends the multi-selection. **Dragging** the line
 * slides its perpendicular `offset` — a press with no real movement falls through
 * to selection (mirrors the link dimension marker).
 */
const RADIUS_HIT_PX = 12;

/**
 * A radius dimension: a leader line from the arc centre through the arc
 * midpoint to an offset label, with an arrow at the arc end and an "R {value}"
 * prefix. Interactive like the linear dimension — drag the label to re-offset,
 * click to select.
 */
const RadiusDimensionView = ({ dim, planScale, renoColor, item }: { dim: DimensionAnno; planScale: number; renoColor?: string; item?: StackItem }) => {
  annoViewRenders.n++;
  const model = useAnnoModel(dim.id); // stage 15: gated per annotation
  const selected = useStore(
    (s) => s.selectedAnnotationId === dim.id || isMultiSelected(s.multiSelection, 'annotation', dim.id),
  );
  const preselected = usePreselectedDimension(dim.id);
  const commitPick = useStore((s) => s.commitPick);
  const setDimensionOffset = useStore((s) => s.setDimensionOffset);
  const worldToActive = useStore((s) => s.worldToActive);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const { px } = useOverlayScale();
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const zoom = usePlanZoom((s) => s.zoom);
  const [liveOff, setLiveOff] = useState<number | null>(null);

  const geo = dimensionGeometry(model, dim, liveOff ?? undefined);
  if (!geo) return null;
  const { a: center, b: arcMid } = geo;
  const [ux, uy] = geo.u;
  const [nx, ny] = geo.n;
  const baseOff = liveOff ?? dim.offset ?? DIMENSION_DEFAULT_OFFSET;

  const st = resolveDimStyle(model, dim);
  const color = selected ? COLORS.selected : preselected ? COLORS.preselect : renoColor ?? COLORS.reference;
  const emph = selected || preselected;
  const widthFor = (penId: string | undefined, fixedPx: number): number => {
    const pen = penId ? model.pens[penId] : undefined;
    if (!pen) return fixedPx;
    return lineWeightMode === 'thin' ? 1 : trueWeightLine(pen.weight, planScale, zoom).lineWidth;
  };
  const lineW = widthFor(st.linePenId, st.lineWidth);
  const tickW = widthFor(st.tickPenId, st.tickWidth);

  // Label position: arc midpoint + perpendicular offset.
  const labelPos: V2 = [arcMid[0] + nx * baseOff, arcMid[1] + ny * baseOff];
  // A display order (v106) places the pieces in the stack; else the annotation layer.
  const place = dimPlaceOf(item);
  const zl = place ? place.lines.z : Z;
  // Leader: center → label position (passes through arc midpoint).
  const leader: [number, number, number][] = [
    [center[0], center[1], Z],
    [labelPos[0], labelPos[1], Z],
  ];
  const leaderShown: [number, number, number][] = [
    [center[0], center[1], zl],
    [labelPos[0], labelPos[1], zl],
  ];

  // Center mark: small cross at the arc centre.
  const cross = px(4);
  const crossLines: [number, number, number][][] = [
    [[center[0] - cross, center[1], zl], [center[0] + cross, center[1], zl]],
    [[center[0], center[1] - cross, zl], [center[0], center[1] + cross, zl]],
  ];

  // Arrow at the arc midpoint (where the leader crosses the arc).
  const ah = px(9);
  const aw = px(3.5);
  const dir: V2 = [ux, uy];
  const arrowBase: V2 = [arcMid[0] - dir[0] * ah, arcMid[1] - dir[1] * ah];
  const perp: V2 = [-dir[1], dir[0]];
  const wing = (s: number): [number, number, number][] => [
    [arcMid[0], arcMid[1], zl],
    [arrowBase[0] + perp[0] * aw * s, arrowBase[1] + perp[1] * aw * s, zl],
  ];

  // Text: "R {value}" at the label position, kept upright.
  const ts = resolveDimTextStyle(model, dim);
  const textH = ts ? textWorldHeight(ts.height, 'model', planScale) : px(DIM_TEXT_PX);
  const textColor = emph ? color : renoColor ?? (ts ? ts.color : color);
  let angle = Math.atan2(uy, ux);
  if (angle > Math.PI / 2) angle -= Math.PI;
  else if (angle < -Math.PI / 2) angle += Math.PI;

  const toLocal = (clientX: number, clientY: number): V2 => {
    const rect = gl.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const v = new THREE.Vector3(ndcX, ndcY, 0).unproject(camera);
    return worldToActive([v.x, v.y]);
  };
  const offsetAt = (clientX: number, clientY: number): number => {
    const c = toLocal(clientX, clientY);
    return (c[0] - arcMid[0]) * nx + (c[1] - arcMid[1]) * ny;
  };

  const startDrag = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    let moved = false;
    const onMoveEv = (ev: PointerEvent) => {
      const next = offsetAt(ev.clientX, ev.clientY);
      if (Math.abs(next - baseOff) > 1) moved = true;
      setLiveOff(next);
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMoveEv);
      window.removeEventListener('pointerup', onUp);
      setLiveOff(null);
      if (moved) setDimensionOffset(dim.id, offsetAt(ev.clientX, ev.clientY));
      else commitPick(ev.shiftKey, ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', onMoveEv);
    window.addEventListener('pointerup', onUp);
  };

  const label = `R ${dimensionText(model, dim)}`;
  // The number's background (v106) replaces the white halo.
  const bg = dim.textBackground === true;
  const ln = stackedLineProps(place?.lines);

  return (
    <group>
      {/* Center cross mark */}
      {crossLines.map((pts, i) => (
        <BatchLine key={`cross-${i}`} points={pts} color={color} lineWidth={tickW} {...ln} />
      ))}
      {/* Leader line: center → label */}
      <BatchLine points={leaderShown} color={color} lineWidth={emph ? Math.max(lineW + 0.8, 2) : lineW} {...ln} />
      {/* Arrow at arc midpoint */}
      <BatchLine points={wing(1)} color={color} lineWidth={lineW} {...ln} />
      <BatchLine points={wing(-1)} color={color} lineWidth={lineW} {...ln} />
      {bg && (
        <DimTextBackground
          ring={textBackgroundRing(labelPos, angle, textHalfExtents(label, textH, ts ?? undefined), DIM_BG_PAD * textH, 1) as [number, number][]}
          place={place?.area ?? null}
        />
      )}
      {/* "R {value}" text */}
      <BatchText
        position={[labelPos[0], labelPos[1], place ? place.text.z : Z]}
        rotation={[0, 0, angle]}
        fontSize={textH}
        color={textColor}
        anchorX="center"
        anchorY="middle"
        outlineWidth={bg ? 0 : textH * 0.14}
        outlineColor="#ffffff"
        font={screenFontUrl(ts ?? undefined)}
      >
        {label}
      </BatchText>
      {/* Invisible hit line for pick + drag */}
      <StableLine points={leader} lineWidth={RADIUS_HIT_PX} transparent opacity={0} visible={false} onPointerDown={startDrag} />
    </group>
  );
};

const DimensionView = memo(function DimensionView({ dim, planScale, renoColor, item }: { dim: DimensionAnno; planScale: number; renoColor?: string; item?: StackItem }) {
  if (dim.dimType === 'radius') return <RadiusDimensionView dim={dim} planScale={planScale} renoColor={renoColor} item={item} />;
  return <LinearDimensionView dim={dim} planScale={planScale} renoColor={renoColor} item={item} />;
});

const LinearDimensionView = ({ dim, planScale, renoColor, item }: { dim: DimensionAnno; planScale: number; renoColor?: string; item?: StackItem }) => {
  const selectAnnotation = useStore((s) => s.selectAnnotation);
  const toggleInSelection = useStore((s) => s.toggleInSelection);
  annoViewRenders.n++;
  const model = useAnnoModel(dim.id); // stage 15: gated per annotation
  const selected = useStore(
    (s) => s.selectedAnnotationId === dim.id || isMultiSelected(s.multiSelection, 'annotation', dim.id),
  );
  const preselected = usePreselectedDimension(dim.id);
  const commitPick = useStore((s) => s.commitPick);
  const setDimensionOffset = useStore((s) => s.setDimensionOffset);
  const worldToActive = useStore((s) => s.worldToActive);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const { px } = useOverlayScale();
  // Pen-driven stroke widths render like edges: true plotted weight (scaled by
  // plan scale + zoom) or a 1px hairline in "Thin" display mode.
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const zoom = usePlanZoom((s) => s.zoom);
  // Live offset while dragging (display-only until released, so it is one undo step).
  const [liveOff, setLiveOff] = useState<number | null>(null);

  // Shared geometry (aligned or rotated, per `dim.direction`) — the same math
  // the picker uses, with the live drag offset substituted while dragging.
  const geo = dimensionGeometry(model, dim, liveOff ?? undefined);
  if (!geo) return null;
  const { a, b, a2, b2 } = geo;
  const [ux, uy] = geo.u; // unit vector along the dimension line
  const [nx, ny] = geo.n; // unit normal (offset / witness direction)
  const baseOff = dim.offset ?? DIMENSION_DEFAULT_OFFSET;
  const mid: V2 = [(a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2];

  // The dimension style drives the graphics (widths/dashes/tick geometry); the
  // seeded default reproduces the built-in look. Selection stays a colour (+ a
  // slight main-line emphasis) on top of the styled graphics. A part with a pen
  // assigned takes that pen's plotted weight (per the display mode) and colour;
  // without one it keeps the style's fixed px width and the reference colour.
  const st = resolveDimStyle(model, dim);
  // A renovation override recolours the whole dimension's graphics at rest;
  // selection / hover emphasis still wins on top of it.
  const color = selected ? COLORS.selected : preselected ? COLORS.preselect : renoColor ?? COLORS.reference;
  const emph = selected || preselected;
  const widthFor = (penId: string | undefined, fixedPx: number): number => {
    const pen = penId ? model.pens[penId] : undefined;
    if (!pen) return fixedPx;
    return lineWeightMode === 'thin' ? 1 : trueWeightLine(pen.weight, planScale, zoom).lineWidth;
  };
  const colorFor = (penId: string | undefined): string =>
    emph ? color : renoColor ?? ((penId && model.pens[penId]?.color) || color);
  const lineW = widthFor(st.linePenId, st.lineWidth);
  const witnessW = widthFor(st.witnessPenId, st.witnessWidth);
  const tickW = widthFor(st.tickPenId, st.tickWidth);
  const line: [number, number, number][] = [[a2[0], a2[1], Z], [b2[0], b2[1], Z]];
  // A display order (v106) places the pieces in the stack; else the annotation layer.
  const place = dimPlaceOf(item);
  const zl = place ? place.lines.z : Z;
  // Witness lines from the geometry out to (and just past) the dimension line.
  const over = px(DIM_OVERSHOOT_PX);
  const wAEnd: V2 = [a2[0] + nx * over, a2[1] + ny * over];
  const wBEnd: V2 = [b2[0] + nx * over, b2[1] + ny * over];
  // The style's line types tessellate into real dash sub-segments (like edges).
  const patternFor = (ltId: string | undefined): number[] => {
    const lt = ltId ? model.lineTypes[ltId] : undefined;
    return lt ? modelDashPattern(lt, planScale) : [];
  };
  const dashPoints = (p: V2, q: V2, pattern: number[]): [number, number, number][] =>
    pattern.length >= 2
      ? dashSegmentsAlong(p, q, pattern).flatMap(
          ([f, t]): [number, number, number][] => [[f[0], f[1], zl], [t[0], t[1], zl]],
        )
      : [[p[0], p[1], zl], [q[0], q[1], zl]];
  const mainPattern = patternFor(st.lineTypeId);
  const witnessPattern = patternFor(st.witnessTypeId);
  const mainPoints = dashPoints([a2[0], a2[1]], [b2[0], b2[1]], mainPattern);
  const wA = dashPoints([a[0], a[1]], wAEnd, witnessPattern);
  const wB = dashPoints([b[0], b[1]], wBEnd, witnessPattern);
  // End ticks: a slash at the style's angle from the line direction (45° default),
  // spanning ± its half-length. dir = u·cosθ + n·sinθ stays unit length (u ⊥ n).
  const tick = px(st.tickLength);
  const th = (st.tickAngle * Math.PI) / 180;
  const tx = (ux * Math.cos(th) + nx * Math.sin(th)) * tick;
  const ty = (uy * Math.cos(th) + ny * Math.sin(th)) * tick;
  const tickA: [number, number, number][] = [[a2[0] - tx, a2[1] - ty, zl], [a2[0] + tx, a2[1] + ty, zl]];
  const tickB: [number, number, number][] = [[b2[0] - tx, b2[1] - ty, zl], [b2[0] + tx, b2[1] + ty, zl]];

  // Number: centred on the line, lifted to the offset side, kept upright. With a
  // text style (per-dimension or from the dim style) the number is world-sized by
  // the style's height (model mm) and colour; without one it keeps the built-in
  // constant on-screen size.
  let angle = Math.atan2(uy, ux);
  if (angle > Math.PI / 2) angle -= Math.PI;
  else if (angle < -Math.PI / 2) angle += Math.PI;
  const ts = resolveDimTextStyle(model, dim);
  const textH = ts ? textWorldHeight(ts.height, 'model', planScale) : px(DIM_TEXT_PX);
  const textColor = emph ? color : renoColor ?? (ts ? ts.color : color);
  // A style text gap (v110, paper mm) sets the gap below the number; else today's lift.
  const lift = st.textGap !== undefined ? st.textGap * planScale + textH / 2 : textH * 0.8;
  const tpos: V2 = [mid[0] + nx * lift, mid[1] + ny * lift];

  // Screen → active-frame point (ortho unproject; the camera looks down Z).
  const toLocal = (clientX: number, clientY: number): V2 => {
    const rect = gl.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const v = new THREE.Vector3(ndcX, ndcY, 0).unproject(camera);
    return worldToActive([v.x, v.y]);
  };
  // Perpendicular distance of the cursor from the a→b baseline = the new offset.
  const offsetAt = (clientX: number, clientY: number): number => {
    const c = toLocal(clientX, clientY);
    return (c[0] - a[0]) * nx + (c[1] - a[1]) * ny;
  };

  // Drag the line to re-offset it (window pointer events so it keeps tracking off
  // the thin line); a press with no real movement falls through to a hover-pick.
  const startDrag = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    let moved = false;
    const onMoveEv = (ev: PointerEvent) => {
      const next = offsetAt(ev.clientX, ev.clientY);
      if (Math.abs(next - baseOff) > 1) moved = true;
      setLiveOff(next);
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMoveEv);
      window.removeEventListener('pointerup', onUp);
      setLiveOff(null);
      if (moved) setDimensionOffset(dim.id, offsetAt(ev.clientX, ev.clientY));
      // A dimension in a section view (v86) selects itself: no hover pick runs there.
      else if (dim.hostViewId) {
        if (ev.shiftKey) toggleInSelection({ kind: 'annotation', id: dim.id });
        else selectAnnotation(dim.id);
      } else commitPick(ev.shiftKey, ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', onMoveEv);
    window.addEventListener('pointerup', onUp);
  };

  const value = dimensionText(model, dim);
  // The number's background (v106) replaces the white halo.
  const bg = dim.textBackground === true;
  const ln = stackedLineProps(place?.lines);

  return (
    <group>
      <BatchLine
        points={mainPoints}
        segments={mainPattern.length >= 2}
        color={colorFor(st.linePenId)}
        lineWidth={emph ? Math.max(lineW + 0.8, 2) : lineW}
        {...ln}
      />
      <BatchLine points={wA} segments={witnessPattern.length >= 2} color={colorFor(st.witnessPenId)} lineWidth={witnessW} {...ln} />
      <BatchLine points={wB} segments={witnessPattern.length >= 2} color={colorFor(st.witnessPenId)} lineWidth={witnessW} {...ln} />
      <BatchLine points={tickA} color={colorFor(st.tickPenId)} lineWidth={tickW} {...ln} />
      <BatchLine points={tickB} color={colorFor(st.tickPenId)} lineWidth={tickW} {...ln} />
      {bg && (
        <DimTextBackground
          ring={textBackgroundRing(tpos, angle, textHalfExtents(value, textH, ts ?? undefined), DIM_BG_PAD * textH, 1) as [number, number][]}
          place={place?.area ?? null}
        />
      )}
      <BatchText
        position={[tpos[0], tpos[1], place ? place.text.z : Z]}
        rotation={[0, 0, angle]}
        fontSize={textH}
        color={textColor}
        anchorX="center"
        anchorY="middle"
        outlineWidth={bg ? 0 : textH * 0.14}
        outlineColor="#ffffff"
        font={screenFontUrl(ts ?? undefined)}
      >
        {value}
      </BatchText>
      {/* Invisible wide hit line along the dimension for pick + drag-to-offset.
          drei <Line> lineWidth is in screen px, so this is a constant hit width. */}
      <StableLine points={line} lineWidth={DIM_HIT_PX} transparent opacity={0} visible={false} onPointerDown={startDrag} />
    </group>
  );
};

/**
 * A free text note, rendered as **world-space** SDF text (`drei <Text>`), so it
 * scales with zoom and stays put when panning. `space` sets its world height (see
 * `textSize.ts`): `model` is a real mm height; `paper` tracks the drawing scale.
 *
 * An invisible plane sized to the glyph bounds (measured via troika's `onSync`)
 * backs the text so the whole word is an easy click target and tints when
 * selected. Click selects (for styling / delete); double-click opens the same
 * text HUD used for placing — pre-filled — to edit the text / style / space.
 */
const TextAnnoView = memo(function TextAnnoView({ anno, planScale, renoColor, item }: { anno: TextAnno; planScale: number; renoColor?: string; item?: StackItem }) {
  // Stage 15: gated per annotation; a live edit in the text HUD reads the current model.
  annoViewRenders.n++;
  const model = useAnnoModel(anno.id, (s) => s.textTool?.editingId === anno.id);
  const selected = useStore(
    (s) => s.selectedAnnotationId === anno.id || isMultiSelected(s.multiSelection, 'annotation', anno.id),
  );
  const selectAnnotation = useStore((s) => s.selectAnnotation);
  const toggleInSelection = useStore((s) => s.toggleInSelection);
  const commitPick = useStore((s) => s.commitPick);
  const preselected = usePreselectedText(anno.id);
  const inHover = useTextInHover(anno.id);
  const openSelectionPalette = useStore((s) => s.openSelectionPalette);
  // Editing reuses the placement HUD (same controls), opened pre-filled.
  const startEditText = useStore((s) => s.startEditText);
  // While this note is being edited in the HUD, preview the in-progress text /
  // style / space live (display-only — the model commits once on Apply, so undo
  // stays a single step and this needs no debounce). Null when not editing this
  // note, so every other note ignores the text tool entirely.
  const liveText = useStore((s) => (s.textTool?.editingId === anno.id ? s.textTool.text : null));
  const liveStyleId = useStore((s) => (s.textTool?.editingId === anno.id ? s.textTool.styleId : null));
  const liveSpace = useStore((s) => (s.textTool?.editingId === anno.id ? s.textTool.space : null));
  // Styled words (Dev Note c99c9f83): the editor's runs while this note is edited.
  const liveRuns = useStore((s) =>
    s.textTool?.editingId === anno.id ? (s.textTool as { runs?: readonly TextRun[] }).runs : undefined,
  );
  // Glyph bounds (world mm) from troika, for the click target + selection tint.
  const [measured, setBox] = useState<[number, number]>([0, 0]);

  const effSpace = liveSpace ?? anno.space;
  const st = resolveTextStyle(model, liveStyleId ? { ...anno, styleId: liveStyleId } : anno);
  const worldH = textWorldHeight(st.height, effSpace, planScale);
  // `?? anno.text` keeps a live empty string (mid-edit) instead of falling back.
  const resolved = resolveAutotext(model, liveText ?? anno.text);
  // A note with runs draws span by span from core's layout; its box is the layout's
  // (with the same margin troika's bounds get), so the click target, background and
  // leaders sit where print puts them. A one-style note keeps the single text.
  const runDraw = noteRunDrawProps(
    model,
    liveNote(anno, { text: liveText, styleId: liveStyleId, space: liveSpace, runs: liveRuns }),
    (h) => textWorldHeight(h, effSpace, planScale),
    renoColor,
  );
  // A text box (v112): its block (ring and text) is the box, with no margin, centred off the position.
  const boxRing = runDraw?.boundary;
  const box: [number, number] = runDraw
    ? boxRing
      ? [2 * runDraw.half[0], 2 * runDraw.half[1]]
      : [2 * runDraw.half[0] + worldH * 0.4, 2 * runDraw.half[1] + worldH * 0.3]
    : measured;
  const [cx, cy] = runDraw ? runDraw.centre : [0, 0];
  const runW = runDraw ? box[0] : 0;
  const runH = runDraw ? box[1] : 0;
  useEffect(() => {
    // The hover-pick reads the same box, so the note joins the Tab list (dd63ce3b).
    if (runW > 0) setTextNoteBox(anno.id, [runW, runH, cx, cy]);
  }, [anno.id, runW, runH, cx, cy]);

  // troika reports its geometry bounds once laid out — size the click/select box.
  const onSync = (mesh: THREE.Mesh) => {
    const bb = mesh.geometry.boundingBox;
    if (!bb) return;
    const w = bb.max.x - bb.min.x;
    const h = bb.max.y - bb.min.y;
    if (Number.isFinite(w) && Number.isFinite(h)) {
      const next: [number, number] = [w + worldH * 0.4, h + worldH * 0.3];
      setBox(next);
      // The hover-pick reads the same box, so the note joins the Tab list (dd63ce3b).
      setTextNoteBox(anno.id, next[0], next[1]);
    }
  };

  const onSelect = (e: { stopPropagation: () => void; shiftKey?: boolean; nativeEvent?: MouseEvent }) => {
    e.stopPropagation();
    // The note is a hover-pick candidate: commit the pick, so a Tab onto the
    // wall or solid beneath it is what the click selects.
    if (inHover && e.nativeEvent) {
      commitPick(!!e.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
      return;
    }
    // Shift extends the multi-kind selection; a plain click selects just this note
    // and opens the Move / Rotate action palette at the cursor.
    if (e.shiftKey)
      toggleInSelection(
        { kind: 'annotation', id: anno.id },
        e.nativeEvent ? { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY } : undefined,
      );
    else {
      selectAnnotation(anno.id);
      if (e.nativeEvent) openSelectionPalette(e.nativeEvent.clientX, e.nativeEvent.clientY);
    }
  };
  const onEdit = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    startEditText(anno.id);
  };

  // Leaders (v97) start at the side of the glyph box, as in print: a note with runs
  // or a box at its layout's block (print's `layout.half`, no margin), else the measured box.
  let leaderSet: AnnoPrintSet | null = null;
  if (anno.leaders?.length) {
    leaderSet = { lines: [], texts: [], fills: [] };
    const half = noteLeaderHalf(runDraw, box, () => textHalfExtents(resolved, worldH, st));
    pushLeaders(anno.leaders, noteLeaderOrigin(anno, runDraw), half, planScale, renoColor ?? st.color, leaderSet);
  }

  // A display order (v106): background, leaders, then glyphs, each at its place in the stack.
  const glyph = item ? itemPlacement(item, STACK_SUB.top) : null;
  const area = item ? itemPlacement(item, STACK_SUB.area) : null;
  const lines = item ? itemPlacement(item, STACK_SUB.lines) : null;
  const groupZ = glyph ? glyph.z : Z;
  // The background (v106) round the measured glyph box (else the estimate), the note's margin clear.
  const bgOn = textHasBackground(anno);
  const half: [number, number] = box[0] > 0 ? [box[0] / 2 - worldH * 0.2, box[1] / 2 - worldH * 0.15] : textHalfExtents(resolved, worldH, st);
  const pad = textBackgroundPadding(anno) * planScale;
  // A box's background is its ring, plus a strip under the text that runs past its bottom (print's rings).
  const boxBg = boxRing && runDraw?.boxLayout ? textBoxBackgroundRings(boxRing, runDraw.boxLayout, pad) : null;
  const boxTint = boxRing && runDraw?.boxLayout ? textBoxBackgroundRings(boxRing, runDraw.boxLayout, 0) : null;
  const bgZ = area ? area.z - groupZ : Z_TEXT_BG - Z;

  return (
    <>
    {leaderSet && (
      <PrintSetView
        set={leaderSet}
        scale={planScale}
        ink={selected ? COLORS.selected : undefined}
        {...(item ? { place: itemPlacement(item, STACK_SUB.lines) } : {})}
      />
    )}
    <group position={[anno.position[0], anno.position[1], groupZ]} rotation={[0, 0, anno.rotation ?? 0]}>
      {bgOn && boxBg && <TextBoxBackground rings={boxBg} z={bgZ} renderOrder={area ? area.renderOrder : 0} stacked={!!area} />}
      {bgOn && !boxRing && (
        <mesh position={[0, 0, bgZ]} renderOrder={area ? area.renderOrder : 0} raycast={() => null}>
          <planeGeometry args={[2 * (half[0] + pad), 2 * (half[1] + pad)]} />
          {area ? (
            <meshBasicMaterial color={COLORS.background} transparent depthWrite={false} />
          ) : (
            <meshBasicMaterial color={COLORS.background} />
          )}
        </mesh>
      )}
      {/* A text box: click target + tint follow its outline and overflow strip. */}
      {boxTint && (
        <TextBoxTint
          rings={boxTint}
          z={lines ? lines.z - groupZ : -0.01}
          renderOrder={lines ? lines.renderOrder : 0}
          opacity={selected || preselected ? 0.18 : 0}
          color={selected ? COLORS.selected : COLORS.preselect}
          onSelect={onSelect}
          onEdit={onEdit}
        />
      )}
      {/* Click target + selection highlight, sized to the measured glyph bounds. */}
      {!boxTint && box[0] > 0 && (
        <mesh
          // A stacked note (v106): the tint draws over its own background, under its glyphs.
          position={[cx, cy, lines ? lines.z - groupZ : -0.01]}
          renderOrder={lines ? lines.renderOrder : 0}
          // Claim the press (like walls / faces): otherwise the marquee's back
          // plane takes it and commits the hover pick on release, then this
          // click acts again (a Shift-click toggled the note in and back out).
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onSelect}
          onDoubleClick={onEdit}
        >
          <planeGeometry args={[box[0], box[1]]} />
          <meshBasicMaterial
            transparent
            opacity={selected || preselected ? 0.18 : 0}
            color={selected ? COLORS.selected : COLORS.preselect}
            depthWrite={false}
          />
        </mesh>
      )}
      {runDraw ? (
        <RunText
          draw={runDraw}
          outlineColor={selected ? COLORS.selected : undefined}
          {...(glyph ? { material: STACK_TEXT_MATERIAL, renderOrder: glyph.renderOrder } : {})}
          onClick={onSelect}
          onDoubleClick={onEdit}
        />
      ) : (
      <Text
        fontSize={worldH}
        color={renoColor ?? st.color}
        anchorX="center"
        anchorY="middle"
        // Lines of a multi-line note step by print's pitch (left-aligned, troika's default).
        {...(plainNoteLineHeight(resolved) !== undefined ? { lineHeight: plainNoteLineHeight(resolved) } : {})}
        outlineWidth={selected ? worldH * 0.04 : 0}
        outlineColor={COLORS.selected}
        {...(glyph ? { material: STACK_TEXT_MATERIAL, renderOrder: glyph.renderOrder } : {})}
        // The style's face file carries its weight and slant (Dev Note 951f72fb).
        font={screenFontUrl(st)}
        onSync={onSync}
        onClick={onSelect}
        onDoubleClick={onEdit}
      >
        {resolved}
      </Text>
      )}
    </group>
    </>
  );
});

export const Annotations2D = ({ hostViewId }: { hostViewId?: string } = {}) => {
  const annotations = useStore((s) => s.model.annotations);
  // A section or elevation view draws at its own scale (v86).
  const hostScale = useStore((s) => {
    const hv = hostViewId ? s.model.views[hostViewId] : undefined;
    return hv ? viewScaleOf(hv, s.model) : undefined;
  });
  const model = useStore((s) => s.model);
  const issues = useStore((s) => s.issues);
  const issueBySheet = useMemo(() => draftIssueContexts(issues), [issues]);
  // The area schedule's rows, computed on first use and kept for this model: a
  // render for anything else (selection, zoom, a layer) reuses them, and two
  // schedules on one plan share one computation (seconds on a large model).
  const daRows = useMemo(() => lazyOnce(() => daScheduleRows(model)), [model]);
  const reveal = useTileReveal();
  const modelActive = useStore((s) => s.activeGroupId === null && s.activeTerrainId === null) && !reveal;
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  // The plan's drawing scale sizes paper-space text (hook before any return).
  const prefScale = useDisplayPrefs((s) => s.planScale);
  const planScale = hostScale ?? prefScale;
  // A sheet template is the page at 1:1: its paper-space notes size at scale 1.
  const onPaperPage = useStore((s) => !!(s.activeSpaceId && s.spaces[s.activeSpaceId]?.master));
  const textScale = hostViewId ? planScale : textPlanScale(planScale, onPaperPage);
  // Renovation filter: annotations carry a status like placeables, so a demo
  // wall's dimensions hide / recolour with it (hooks before any return).
  const reno = useRenoContext(!modelActive);
  // A spot level reads under this plan's cut, or the roof on a roof plan.
  const tileView = useTileView();
  // A display order (v106): plan notes and dimensions draw at their place in the stack.
  const stack = useAnnoStack();
  if (!modelActive) return null;
  const itemOf = (id: string, kind: 'text' | 'dimension'): StackItem | undefined => (hostViewId ? undefined : stack?.get(`${kind}:${id}`));
  // Stacked dimensions batch their numbers per slot, at the slot's renderOrder.
  const dimSlots = new Map<string, { item: StackItem; dims: { dim: DimensionAnno; renoColor?: string }[] }>();
  const spotPlan = { levelId: activeLevelId, viewCutHeight: tileView?.cutHeight, roofPlan: isRoofPlanView(tileView) };
  // Text notes are storey-scoped like other placeables (legacy notes without
  // storey fields show everywhere — see isTextOnLevel).
  const levelIndex = buildLevelIndex(model);

  return (
    // Stage 15: the dimension numbers and kit annotation texts of this layer can draw as one batched
    // text (on by default, `?textBatch=0` turns it off; TextBatch2D.tsx).
    <TextBatch2D>
      {/* Stage 15: the dimension and kit annotation lines are members of one set of plan chunks. */}
      <PlanBatch2D name="annotations">
      {Object.values(annotations).map((anno) => {
        // A plan shows plan annotations; a section view only its own (v86).
        if ((hostOf(anno) ?? null) !== (hostViewId ?? null)) return null;
        // One bound to a plan view shows in that view only, as it prints.
        if (!hostViewId && !annoShownInView(anno, tileView?.id)) return null;
        if (isRenoHidden(anno, reno)) return null;
        // Status override recolour (selection emphasis still wins inside the views).
        const renoColor = renoStyle(statusOf(anno), reno)?.color;
        if (anno.kind === 'dimension') {
          // A dimension on a hidden layer is not drawn (layer assignment, like
          // groups / terrains).
          if (anno.layerId && hiddenLayerIds[anno.layerId]) return null;
          const item = itemOf(anno.id, 'dimension');
          if (item) {
            const key = `${item.tier}:${item.slot}`;
            const slot = dimSlots.get(key) ?? { item, dims: [] };
            slot.dims.push({ dim: anno, renoColor });
            dimSlots.set(key, slot);
            return null;
          }
          return <DimensionView key={anno.id} dim={anno} planScale={planScale} renoColor={renoColor} />;
        }
        if (anno.kind === 'text') {
          if (!hostViewId && !isTextOnLevel(anno, activeLevelId, levelIndex)) return null;
          if (anno.layerId && hiddenLayerIds[anno.layerId]) return null;
          return <TextAnnoView key={anno.id} anno={anno} planScale={textScale} renoColor={renoColor} item={itemOf(anno.id, 'text')} />;
        }
        // Level annotations (v94): markers and level/angular dimensions in a
        // section, spot levels on their storey's plan.
        if (anno.kind === 'levelMarker' || anno.kind === 'angleDim' || anno.kind === 'levelDim' || anno.kind === 'spotLevel') {
          if (anno.layerId && hiddenLayerIds[anno.layerId]) return null;
          if (anno.kind === 'spotLevel' && anno.levelId && anno.levelId !== activeLevelId) return null;
          return <LevelAnnoView key={anno.id} anno={anno} scale={planScale} renoColor={renoColor} plan={hostViewId ? undefined : spotPlan} />;
        }
        if (anno.kind === 'area') {
          const pos = anno.position ?? extrusionCentroid(model, anno.extrusionId);
          if (!pos) return null;
          const m2 = (extrusionAreaMm2(model, anno.extrusionId) / 1e6).toFixed(1);
          return (
            <Html wrapperClass="plan-html" key={anno.id} position={[pos[0], pos[1], Z]} center style={{ pointerEvents: 'none' }}>
              <div className="anno-label anno-area" style={renoColor ? { color: renoColor } : undefined}>
                {anno.name ? <div>{anno.name}</div> : null}
                <div>{m2} m²</div>
              </div>
            </Html>
          );
        }
        if (isKitAnno(anno)) {
          if (!hostViewId && !kitAnnoOnLevel(anno, activeLevelId)) return null;
          if (anno.layerId && hiddenLayerIds[anno.layerId]) return null;
          return <KitAnnoView key={anno.id} anno={anno} scale={textScale} renoColor={renoColor} />;
        }
        if (anno.kind === 'schedule' && anno.table === 'keynotes')
          return <KeynoteLegendView key={anno.id} anno={anno} scale={textScale} renoColor={renoColor} />;
        if (anno.kind === 'schedule') {
          // v96: the wall type schedule (mark, name, total thickness, skins).
          if (anno.table === 'wallTypes') {
            const rows = wallTypeScheduleRows(model);
            return (
              <Html wrapperClass="plan-html" key={anno.id} position={[anno.position[0], anno.position[1], Z]} style={{ pointerEvents: 'none' }}>
                <table className="anno-schedule anno-schedule-walltypes" style={renoColor ? { color: renoColor } : undefined}>
                  <caption>{anno.title ?? 'Wall type schedule'}</caption>
                  <tbody>
                    <tr>
                      {WALL_TYPE_SCHEDULE_COLUMNS.map((c) => (
                        <th key={c.label}>{c.label}</th>
                      ))}
                    </tr>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td>{r.mark}</td>
                        <td>{r.name}</td>
                        <td>{Math.round(r.thickness * 10) / 10}</td>
                        <td>{r.skins}</td>
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={WALL_TYPE_SCHEDULE_COLUMNS.length}>no wall types yet</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </Html>
            );
          }
          // v88: the site tables (roof catchment, cut and fill) and v103 the
          // openings, finishes, drawings, planting and materials tables draw
          // core's neutral cells, the same ones the sheet emitters print.
          const cells =
            anno.table === 'roofCatchment' || anno.table === 'cutFill' ? siteScheduleTable(model, anno.table) : scheduleAnnoTable(model, anno, issueBySheet);
          if (cells) {
            return (
              <Html key={anno.id} position={[anno.position[0], anno.position[1], Z]} wrapperClass="plan-html" style={{ pointerEvents: 'none' }}>
                <SiteScheduleTable
                  data={cells}
                  title={anno.title}
                  style={renoColor ? { color: renoColor } : undefined}
                />
              </Html>
            );
          }
          // v85: the room schedule (number, name, level, area, finishes).
          if (anno.table === 'rooms') {
            const rows = roomScheduleRows(model);
            const cols = roomScheduleColumns(rows);
            return (
              <Html wrapperClass="plan-html" key={anno.id} position={[anno.position[0], anno.position[1], Z]} style={{ pointerEvents: 'none' }}>
                <table className="anno-schedule anno-schedule-rooms" style={renoColor ? { color: renoColor } : undefined}>
                  <caption>{anno.title ?? 'Room schedule'}</caption>
                  <tbody>
                    <tr>
                      {cols.map((c) => (
                        <th key={c.label}>{c.label}</th>
                      ))}
                    </tr>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td>{r.number}</td>
                        <td>{r.name}</td>
                        <td>{r.level}</td>
                        <td>{r.area.replace('m2', 'm²')}</td>
                        <td>{r.floor}</td>
                        <td>{r.walls}</td>
                        <td>{r.ceiling}</td>
                        {cols.length > ROOM_SCHEDULE_COLUMNS.length && <td>{r.note}</td>}
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={cols.length}>no rooms yet</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </Html>
            );
          }
          const rows = daRows();
          return (
            <Html wrapperClass="plan-html" key={anno.id} position={[anno.position[0], anno.position[1], Z]} style={{ pointerEvents: 'none' }}>
              <table className="anno-schedule" style={renoColor ? { color: renoColor } : undefined}>
                <caption>{anno.title ?? 'Area schedule'}</caption>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.label}>
                      <td>{r.label}</td>
                      <td>{r.label.includes('%') ? r.areaM2.toFixed(1) : `${r.areaM2.toFixed(1)} m²`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Html>
          );
        }
        // Site marks (v104) draw in SiteMarks2D; kit kinds draw elsewhere too.
        if (anno.kind !== 'tag') return null;
        return (
          <Html wrapperClass="plan-html" key={anno.id} position={[anno.position[0], anno.position[1], Z]} center style={{ pointerEvents: 'none' }}>
            <div className="anno-label anno-tag" style={renoColor ? { color: renoColor } : undefined}>
              {tagText(model, anno.extrusionId, anno.field)}
            </div>
          </Html>
        );
      })}
      {[...dimSlots.entries()].map(([key, slot]) => (
        <TextBatch2D key={`stack-${key}`} stacked={itemPlacement(slot.item, STACK_SUB.top)}>
          {slot.dims.map(({ dim, renoColor }) => (
            <DimensionView key={dim.id} dim={dim} planScale={planScale} renoColor={renoColor} item={slot.item} />
          ))}
        </TextBatch2D>
      ))}
      </PlanBatch2D>
    </TextBatch2D>
  );
};
