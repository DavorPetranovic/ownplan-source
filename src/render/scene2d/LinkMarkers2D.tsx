/**
 * Draws a dimension-style marker for each link, in the active editing frame.
 *
 * The marker reads like a CAD linear dimension: a **dimension line along the
 * offset direction** (perpendicular to the reference edge for a parallel link;
 * along the stored offset for a rigid one), bounded by short end ticks, with
 * **extension lines** running from the two link base points (the edge midpoints)
 * out to the dimension line, plus a value/parameter label.
 *
 * The dimension is **moveable**: dragging it slides it laterally along the edges
 * (a display-only `dimOffset` on the link) so it can sit clear of the geometry;
 * a plain click (no drag) selects the link.
 */

import { useState } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import {
  type Link,
  type ParallelOffsetLink,
  type RigidOffsetLink,
  type VertexOffsetLink,
  linkDistance,
  linkVariableDriver,
  linkDimSegment,
  contextEdgeIds,
  edgeIdsOnLevel,
  hiddenTextBoxEdgeIds,
  revolveSectionEdgeIdSet,
} from '@core/index';
import { useStore } from '@state/store';
import { useTextBoxFocus } from './useTextBoxFocus';
import { PlanHtmlSink, SinkLabel } from './PlanHtmlLayer';
import { useTileLevelId } from '../tileContext';
import { COLORS } from '../edgeStyle';
import { ActiveContextGroup } from './context';
import { useOverlayScale } from './useOverlayScale';
import { usePreselectedLink } from './usePreselect';
import { BatchLine, PlanBatch2D, StableLine } from './PlanBatch2D';

type V2 = [number, number];
const Z = 0.2;

const midpoint = (a: V2, b: V2): V2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const len = (a: V2, b: V2) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Shared click-to-select wiring for a link marker. */
const useLinkSelect = (linkId: string) => {
  const openPalette = useStore((s) => s.openPalette);
  const commitPick = useStore((s) => s.commitPick);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const reassign = useStore((s) => s.reassign);
  const preselected = usePreselectedLink(linkId);
  // The link currently being reassigned is highlighted to guide the user.
  const reassigning = reassign != null && reassign.tasks[reassign.index]?.linkId === linkId;
  const selected = selectedLinkId === linkId || reassigning;
  // The dimension line lives on the canvas, so a no-drag press commits the
  // current hover pick (which may resolve to a more specific element nearby).
  const commit = (shiftKey: boolean, clientX: number, clientY: number) =>
    commitPick(shiftKey, clientX, clientY);
  // The HTML label is outside the r3f raycaster (no fresh hover), so it selects
  // the link directly as a robust fallback.
  const select = (clientX: number, clientY: number) =>
    openPalette({ kind: 'link', id: linkId }, clientX, clientY);
  return { selected, preselected, commit, select };
};

const seg = (a: V2, b: V2): [number, number, number][] => [
  [a[0], a[1], Z],
  [b[0], b[1], Z],
];

/**
 * A moveable dimension between two base points `a`,`b` measured along the unit
 * offset direction `n`. The dimension line sits at lateral offset `off` (mm,
 * along t = perpendicular to n) from the base points; extension lines connect
 * the base points to its ends.
 */
const DimensionMarker = ({
  linkId,
  a,
  b,
  n,
  label,
  off,
  onMove,
}: {
  linkId: string;
  a: V2;
  b: V2;
  n: V2;
  label: string;
  off: number;
  onMove: (offset: number) => void;
}) => {
  const { selected, preselected, commit, select } = useLinkSelect(linkId);
  // The last solve couldn't satisfy this link (conflicting constraints) —
  // paint it red so the culprit is findable at a glance.
  const violated = useStore((s) => !!s.linkWarnings?.some((w) => w.linkId === linkId));
  const { px } = useOverlayScale();
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const worldToActive = useStore((s) => s.worldToActive);
  // The palette-driven "Move" command takes over the offset for this link.
  const cmdOffset = useStore((s) => (s.moveDim?.linkId === linkId ? s.moveDim.offset : null));
  const [liveOff, setLiveOff] = useState<number | null>(null);

  // Lateral direction (along the edges) is perpendicular to the offset direction.
  const t: V2 = [-n[1], n[0]];
  const d = (b[0] - a[0]) * n[0] + (b[1] - a[1]) * n[1]; // measured offset (n points → b)
  const o = cmdOffset ?? liveOff ?? off;

  // Dimension line: base points slid by `o` along t, spanning `d` along n.
  const p1: V2 = [a[0] + t[0] * o, a[1] + t[1] * o];
  const p2: V2 = [p1[0] + n[0] * d, p1[1] + n[1] * d];
  const tick = px(7); // end-tick half length (screen-stable)
  const tickEnd = (p: V2): [V2, V2] => [
    [p[0] - t[0] * tick, p[1] - t[1] * tick],
    [p[0] + t[0] * tick, p[1] + t[1] * tick],
  ];

  const color = violated ? '#ef4444' : selected ? COLORS.selected : preselected ? COLORS.preselect : COLORS.dependent;
  const lw = selected || preselected || violated ? 2.5 : 1.5;

  // Screen → active-frame point (ortho unproject; the camera looks down Z).
  const toLocal = (clientX: number, clientY: number): V2 => {
    const rect = gl.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const v = new THREE.Vector3(ndcX, ndcY, 0).unproject(camera);
    return worldToActive([v.x, v.y]);
  };
  const offsetAt = (clientX: number, clientY: number): number => {
    const c = toLocal(clientX, clientY);
    return (c[0] - a[0]) * t[0] + (c[1] - a[1]) * t[1]; // lateral position along t
  };

  // Drag to move (window pointer events so it keeps tracking off the thin line);
  // a press with no real movement falls through to selecting the link.
  const startDrag = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    let moved = false;
    const onMoveEv = (ev: PointerEvent) => {
      const next = offsetAt(ev.clientX, ev.clientY);
      if (Math.abs(next - off) > 1) moved = true;
      setLiveOff(next);
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMoveEv);
      window.removeEventListener('pointerup', onUp);
      setLiveOff(null);
      if (moved) onMove(offsetAt(ev.clientX, ev.clientY));
      else commit(ev.shiftKey, ev.clientX, ev.clientY);
    };
    window.addEventListener('pointermove', onMoveEv);
    window.addEventListener('pointerup', onUp);
  };

  const degenerate = Math.abs(d) < 1e-6;
  const t1 = tickEnd(p1);
  // The dependent end (p2 sits over the DRIVEN edge — `a` is the reference
  // midpoint, `b` the dependent's) gets an arrowhead instead of a tick: the
  // arrow points at the side that moves when the distance changes.
  const dSign = d >= 0 ? 1 : -1;
  const dir: V2 = [n[0] * dSign, n[1] * dSign]; // p1 → p2
  const ah = px(11); // arrowhead length
  const aw = px(4.5); // arrowhead half-width
  const wing = (s: number): V2 => [
    p2[0] - dir[0] * ah + t[0] * aw * s,
    p2[1] - dir[1] * ah + t[1] * aw * s,
  ];

  return (
    <group>
      {/* Invisible wide hit line for drag + select. */}
      {!degenerate && (
        <StableLine points={seg(p1, p2)} lineWidth={12} transparent opacity={0} visible={false} onPointerDown={startDrag} />
      )}

      {/* Extension lines from the base midpoints to the dimension ends. */}
      {len(a, p1) > 1e-6 && (
        <BatchLine points={seg(a, p1)} color={color} lineWidth={1} transparent opacity={0.55} />
      )}
      {len(b, p2) > 1e-6 && (
        <BatchLine points={seg(b, p2)} color={color} lineWidth={1} transparent opacity={0.55} />
      )}

      {/* Dimension line: tick at the reference end, arrowhead at the dependent end. */}
      {!degenerate && (
        <>
          <BatchLine points={seg(p1, p2)} color={color} lineWidth={lw} />
          <BatchLine points={seg(t1[0], t1[1])} color={color} lineWidth={lw} />
          <BatchLine points={seg(p2, wing(1))} color={color} lineWidth={lw} />
          <BatchLine points={seg(p2, wing(-1))} color={color} lineWidth={lw} />
        </>
      )}

      <DimensionLabel at={midpoint(p1, p2)} text={label} onSelect={select} />
    </group>
  );
};

const DimensionLabel = ({
  at,
  text,
  onSelect,
}: {
  at: V2;
  text: string;
  onSelect: (x: number, y: number) => void;
}) => {
  const showLinkLabels = useStore((s) => s.showLinkLabels);
  if (!showLinkLabels) return null;
  return (
    <SinkLabel wrapperClass="plan-html" position={[at[0], at[1], 0.3]} center>
      <button
        className="link-marker"
        onClick={(e) => {
          e.stopPropagation();
          onSelect(e.clientX, e.clientY);
        }}
      >
        {text}
      </button>
    </SinkLabel>
  );
};

const ParallelMarker = ({ link }: { link: ParallelOffsetLink | VertexOffsetLink }) => {
  const model = useStore((s) => s.model);
  const setLinkDimOffset = useStore((s) => s.setLinkDimOffset);
  const segment = linkDimSegment(model, link);
  if (!segment) return null;
  const { a, b, n } = segment;

  // Label with the driver's name — variable wins over parameter (same
  // precedence the solver uses), plain "Fixed" otherwise. Binding-checked, so
  // a stale ref never shows a variable name over the fallback number.
  const linkVar = linkVariableDriver(model, link);
  const label =
    (linkVar?.name ??
      (link.distanceParameterId ? model.parameters[link.distanceParameterId]?.name ?? '?' : 'Fixed')) +
    `  ${Math.round(linkDistance(model, link))}`;

  return (
    <DimensionMarker
      linkId={link.id}
      a={a}
      b={b}
      n={n}
      label={`${link.type === 'vertexOffset' ? '∠' : '↔'} ${label}`}
      off={link.dimOffset ?? 0}
      onMove={(o) => setLinkDimOffset(link.id, o)}
    />
  );
};

const RigidMarker = ({ link }: { link: RigidOffsetLink }) => {
  const model = useStore((s) => s.model);
  const setLinkDimOffset = useStore((s) => s.setLinkDimOffset);
  const segment = linkDimSegment(model, link);
  if (!segment) return null;
  const { a, b, n } = segment;

  return (
    <DimensionMarker
      linkId={link.id}
      a={a}
      b={b}
      n={n}
      label={`⤴ ${Math.round(linkDistance(model, link))}`}
      off={link.dimOffset ?? 0}
      onMove={(o) => setLinkDimOffset(link.id, o)}
    />
  );
};

const LinkMarker = ({ link }: { link: Link }) =>
  link.type === 'rigidOffset' ? <RigidMarker link={link} /> : <ParallelMarker link={link} />;

export const LinkMarkers2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const textBoxFocus = useTextBoxFocus();
  // Hidden while a terrain context is open (only the terrain's internals show).
  // Only links whose edges live in the active context are shown, in that frame.
  const ctx = new Set(contextEdgeIds(model, activeGroupId));
  // At top level, also scope to the active storey (P2-T5).
  const levelEdges = activeGroupId === null ? edgeIdsOnLevel(model, activeLevelId) : null;
  if (activeTerrainId) return null;
  // A placed revolve's section links belong to its revolve editor (Dev Note
  // d026177b); the plan pick skips them by the same rule.
  const revolveEdges = revolveSectionEdgeIdSet(model);
  // A link on an unframed text box outline (v112) shows only while the outline does (in hand).
  const offBoxes = hiddenTextBoxEdgeIds(model, textBoxFocus);
  const links = Object.values(model.links).filter(
    (l) =>
      (ctx.has(l.referenceEdgeId) || ctx.has(l.dependentEdgeId)) &&
      (!levelEdges || levelEdges.has(l.referenceEdgeId) || levelEdges.has(l.dependentEdgeId)) &&
      !revolveEdges.has(l.referenceEdgeId) &&
      !revolveEdges.has(l.dependentEdgeId) &&
      !offBoxes.has(l.referenceEdgeId) &&
      !offBoxes.has(l.dependentEdgeId),
  );
  return (
    <ActiveContextGroup>
      {/* Stage 17: the distance labels share one DOM label layer (one drei Html each cost seconds at 10x). */}
      <PlanHtmlSink>
        {/* Stage 15: the markers' lines are members of one set of plan chunks, in the active frame. */}
        <PlanBatch2D name="links">
          {links.map((link) => (
            <LinkMarker key={link.id} link={link} />
          ))}
        </PlanBatch2D>
      </PlanHtmlSink>
    </ActiveContextGroup>
  );
};
