/**
 * Reviewer correction markers on a plan or cut canvas (G37). Draws the
 * markers of the corrections placed on this tile's view (open in red,
 * resolved in grey, the focused one heavier), and while the marker tool is
 * armed takes the clicks that place a new one: a point in one click, an arrow
 * (tail, head) or a cloud (two corners) in two. Coordinates are this
 * canvas's drawing coordinates (plan mm, or a section's h / v).
 *
 * A jump from the Corrections panel (`requestReviewJump`) centres the canvas
 * on the marker when this tile shows its view.
 */
import { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import type * as THREE from 'three';
import { correctionThreads, markPolylines, threadsOnSurface, type CorrectionSurface } from '@core/review/corrections';
import type { CorrectionMark } from '@core/review/types';
import { useStore } from '@state/store';
import { tileViewpoint } from '@state/slices/tiles';
import { useTileId } from '../tileContext';
import { useOverlayScale } from './useOverlayScale';
import { CapturePlane } from './capturePlane';

const Z = 0.9;
const ZP = 1.2;
export const MARK_OPEN = '#dc2626';
export const MARK_RESOLVED = '#94a3b8';

type Pt = [number, number];

const JUMP_EVENT = 'cadd:review-jump';

export interface ReviewJump {
  surface: CorrectionSurface;
  at: Pt;
}

/** Ask the canvases showing `surface` to centre on `at`. */
export const requestReviewJump = (j: ReviewJump): void => {
  window.dispatchEvent(new CustomEvent<ReviewJump>(JUMP_EVENT, { detail: j }));
};

interface ControlsLike {
  target: THREE.Vector3;
  update: () => void;
}

/** The surface a 2D tile shows: its view, else the viewless plan of the Space. */
export const useTileReviewSurface = (): CorrectionSurface => {
  const tileId = useTileId();
  const viewId = useStore((s) => tileViewpoint(s, tileId).viewId);
  const spaceId = useStore((s) => s.activeSpaceId);
  return useMemo(() => (viewId ? { viewId, spaceId } : { spaceId }), [viewId, spaceId]);
};

const MarkLines = ({ mark, size, color, width }: { mark: CorrectionMark; size: number; color: string; width: number }) => (
  <>
    {markPolylines(mark, size).map((pl, i) => (
      <Line key={i} points={pl.map((p) => [p[0], p[1], Z] as [number, number, number])} color={color} lineWidth={width} />
    ))}
  </>
);

export const ReviewMarks2D = () => {
  const surface = useTileReviewSurface();
  const records = useStore((s) => s.corrections);
  const focus = useStore((s) => s.correctionFocus);
  const tool = useStore((s) => s.reviewTool);
  const { px } = useOverlayScale();
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as ControlsLike | null;
  const invalidate = useThree((s) => s.invalidate);

  const threads = useMemo(() => threadsOnSurface(correctionThreads(records), surface), [records, surface]);

  useEffect(() => {
    const onJump = (e: Event) => {
      const j = (e as CustomEvent<ReviewJump>).detail;
      if (!j) return;
      const mine = j.surface.viewId ? j.surface.viewId === surface.viewId : !surface.viewId && j.surface.spaceId === surface.spaceId;
      if (!mine || !camera) return;
      camera.position.x = j.at[0];
      camera.position.y = j.at[1];
      if (controls?.target) {
        controls.target.set(j.at[0], j.at[1], 0);
        controls.update();
      }
      invalidate();
    };
    window.addEventListener(JUMP_EVENT, onJump);
    return () => window.removeEventListener(JUMP_EVENT, onJump);
  }, [surface, camera, controls, invalidate]);

  const size = px(14);
  const preview: CorrectionMark | null = (() => {
    if (!tool || !tool.cursor) return null;
    if (tool.pts.length && tool.surface && (tool.surface.viewId ?? null) !== (surface.viewId ?? null)) return null;
    if (tool.shape === 'point') return { shape: 'point', pts: [tool.cursor] };
    if (!tool.pts.length) return { shape: 'point', pts: [tool.cursor] };
    return { shape: tool.shape, pts: [tool.pts[0], tool.cursor] };
  })();

  const at = (e: ThreeEvent<MouseEvent> | ThreeEvent<PointerEvent>): Pt => [e.point.x, e.point.y];

  return (
    <>
      {threads.map((t) => (
        <MarkLines
          key={t.root.id}
          mark={t.root.anchor.mark!}
          size={size}
          color={t.status === 'open' ? MARK_OPEN : MARK_RESOLVED}
          width={t.root.id === focus ? 3 : 1.6}
        />
      ))}
      {preview && <MarkLines mark={preview} size={size} color={MARK_OPEN} width={1.6} />}
      {tool && (
        <CapturePlane
          z={ZP}
          onClick={(e) => {
            e.stopPropagation();
            useStore.getState().reviewToolClick(surface, at(e));
          }}
          onPointerMove={(e) => useStore.getState().reviewToolCursor(surface, at(e))}
        />
      )}
    </>
  );
};
