/**
 * Lies over the picture of a phone and takes every touch, so that none reaches
 * what is drawn: nothing can be picked, moved or drawn. It moves the cameras
 * through the bridge (render/cameraBridge.ts). One finger orbits or looks around in 3D
 * and moves a plan or a sheet, two zoom and move, two taps go back to the start.
 */
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { ViewCamera3D } from '@core/index';
import { captureCamera, captureCamera3d, goHome, movePaper, takeCamera, takeCamera3d } from '@render/cameraBridge';
import { hoverBy, lookBy, movePlan, orbitBy, stands, walkBy } from '@render/phoneCamera';

type SwipeMode = 'Orbit' | 'Look around';
export type Picture = '2d' | '3d' | 'sheet';
type P2 = readonly [number, number];

/** What fingers did to the one picture there is. `moved` by hand since it opened: then it stays where it is when the phone is turned. */
export const byHand = { moved: false };

/** Back to what the picture opened on. */
export const toStart = (tileId: string): void => {
  byHand.moved = false;
  goHome(tileId);
};

/** Where a 3D view stood before the fingers, and where they left it. */
export interface Held {
  start: ViewCamera3D;
  now: ViewCamera3D;
}
/** Two cameras this near are one, mm. */
const SAME = 5;
const same = (a: ViewCamera3D, b: ViewCamera3D): boolean =>
  [0, 1, 2].every((i) => Math.abs(a.position[i] - b.position[i]) < SAME && Math.abs(a.target[i] - b.target[i]) < SAME);

const TAP_MS = 300;
/** A finger that went less than this has only tapped, px. */
const TAP_PX = 10;
const TWICE_PX = 40;

/** Fingers that went from `from` to `to`, one or two of them, points of the window. `held` is kept from one to the next. */
export const moveBy = (picture: Picture, tileId: string, box: DOMRect, from: readonly P2[], to: readonly P2[], held: { current: Held | null }, mode: SwipeMode): void => {
  const two = from.length > 1;
  const middle = (p: readonly P2[]): P2 => (two ? [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2] : p[0]);
  const apart = (p: readonly P2[]): number => Math.max(1, Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]));
  const grow = two ? apart(to) / apart(from) : 1;
  const a = middle(from);
  const b = middle(to);
  if (picture === 'sheet') return movePaper(tileId, a, b, grow);
  const off = (p: P2): P2 => [p[0] - box.left - box.width / 2, p[1] - box.top - box.height / 2];
  if (picture === '2d') {
    const cam = captureCamera(tileId);
    if (cam) takeCamera(movePlan(cam, off(a), off(b), grow), tileId);
    return;
  }
  const cam = captureCamera3d(tileId);
  if (!cam) return;
  // A camera that is not where the fingers left it is a new start: another view, or the way back.
  const start = held.current && same(held.current.now, cam) ? held.current.start : cam;

  const now = two
    ? (stands(start) ? walkBy : hoverBy)(cam, off(a), off(b), grow, box.height, start)
    : mode === 'Orbit'
      ? orbitBy(cam, b[0] - a[0], b[1] - a[1], box.height, start)
      : lookBy(cam, b[0] - a[0], b[1] - a[1], box.height);
  held.current = { start, now };
  takeCamera3d(now, tileId);
};

export const TouchPlane = ({ tileId, picture }: { tileId: string; picture: Picture }) => {
  const [mode, setMode] = useState<SwipeMode>('Orbit');
  const held = useRef<Held | null>(null);
  const fingers = useRef(new Map<number, P2>());
  /** Where the fingers were at the last picture. */
  const was = useRef(new Map<number, P2>());
  const frame = useRef(0);
  const tap = useRef<{ id: number; at: P2; t: number } | null>(null);
  const tapped = useRef<{ at: P2; t: number } | null>(null);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const move = (el: HTMLElement): void => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    // A third finger changes nothing.
    const ids = [...fingers.current.keys()].slice(0, 2);
    const from = ids.map((id) => was.current.get(id)!);
    const to = ids.map((id) => fingers.current.get(id)!);
    was.current = new Map(fingers.current);
    if (!ids.length || to.every((p, i) => p[0] === from[i][0] && p[1] === from[i][1])) return;
    byHand.moved = true;
    moveBy(picture, tileId, el.getBoundingClientRect(), from, to, held, mode);
  };
  const at = (e: PointerEvent): P2 => [e.clientX, e.clientY];
  const far = (a: P2, b: P2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

  const lift = (e: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    if (!fingers.current.has(e.pointerId)) return;
    move(e.currentTarget);
    fingers.current.delete(e.pointerId);
    was.current.delete(e.pointerId);
    const t = tap.current;
    tap.current = null;
    if (cancelled || t?.id !== e.pointerId || e.timeStamp - t.t > TAP_MS) return;
    const before = tapped.current;
    tapped.current = { at: t.at, t: e.timeStamp };
    if (!before || e.timeStamp - before.t > TAP_MS || far(before.at, t.at) > TWICE_PX) return;
    tapped.current = null;
    toStart(tileId);
  };

  return (
    <>
      <div
        className="ph-touch"
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          move(e.currentTarget);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Lifted already.
          }
          fingers.current.set(e.pointerId, at(e));
          was.current.set(e.pointerId, at(e));
          tap.current = fingers.current.size === 1 ? { id: e.pointerId, at: at(e), t: e.timeStamp } : null;
        }}
        onPointerMove={(e) => {
          if (!fingers.current.has(e.pointerId)) return;
          if (tap.current) {
            // A finger is never quite still: the picture waits until it means to go.
            if (far(tap.current.at, at(e)) < TAP_PX) return;
            tap.current = null;
            was.current.set(e.pointerId, at(e));
          }
          fingers.current.set(e.pointerId, at(e));
          const el = e.currentTarget;
          frame.current ||= requestAnimationFrame(() => move(el));
        }}
        onPointerUp={(e) => lift(e, false)}
        onPointerCancel={(e) => lift(e, true)}
      />
      {picture === '3d' && (
        <div className="ph-mode" role="group" aria-label="One-finger swipe">
          {(['Orbit', 'Look around'] as const).map((choice) => (
            <button key={choice} type="button" aria-pressed={mode === choice} onClick={() => setMode(choice)}>
              {choice}
            </button>
          ))}
        </div>
      )}
    </>
  );
};
