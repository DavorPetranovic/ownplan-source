/**
 * The stair editor's drawing: ONE SVG fitted to its tile, from the pure
 * `StairEditScene` of the stair's builder (core/stairs/editors.ts). The plan
 * sits on top, the section under it on the same x origin and scale, and the
 * enlarged step detail in the empty corner above the flight
 * (`stairEditorLayout.ts` places them).
 *
 * With the concrete on and a tile tall enough, the foot and the top of the
 * flight are drawn again, enlarged, in a band under the section: the end
 * details "Bottom" and "Top". Each is a window of the same section drawing
 * (parts, floor lines, ghost) at its own scale. The sizes of an end go
 * together: all of its dimensions are drawn in its end detail when that shows
 * them, else in the section, each once. A connection handle is drawn in both:
 * the section keeps its grip, and the end detail has a second one for the same
 * handle, measured at the detail's scale (fewer millimetres per pixel) and
 * caught only by the ghost that detail shows.
 *
 * Dimensions are typed in place: a click on an editable label opens a field on
 * it, and so does Enter or Space on a label that has focus. Enter commits,
 * Escape cancels (focus goes back to the label), Tab commits and moves to the
 * next one. A refused value puts the old one back and flashes the field border.
 * The field stays inside the drawing, also for a label at its edge.
 *
 * Sizes are dragged too: each handle of the scene is a small square on the edge
 * it moves. The drawing only measures the drag (the pointer's travel along the
 * handle's direction, in millimetres) and reports it; its owner turns that into
 * a draft and, on release, into the edit. The fit is frozen while a drag runs
 * (the end details and their windows with it), so the edge stays under the
 * pointer, and so is the view each connection size is drawn in: no dimension
 * and no grip changes place with a handle in hand. A size dragged past the
 * border of its end detail stays there: its grip stops at the border and its
 * dimension line ends on it, the value still reading the size. Escape ends a
 * running drag with nothing
 * changed. A press that stays within 3 px is a click and changes nothing. Where
 * the targets of two handles overlap, a press goes to the nearer mark.
 *
 * The section can show a ghost: the model around the stair, cut along its centre
 * line (`stairSectionGhost`), drawn grey behind the parts. A handle the scene
 * marks `snap` is then caught by the ghost's edges and corners while it is
 * dragged; Ctrl (Cmd on a Mac) held during the drag lets it move freely. The
 * reach is the app's (px), held to the handle's own cap (`snapReach`, mm) so a
 * short-travel handle keeps free values between two edges. The drawing reads
 * no store: the ghost and the snap reach (px) are props. The end details draw
 * a second ghost prop, the same cut over a wider window (`endGhost`), cut to
 * their boxes only: a detail shows more of the model than the section's ghost
 * window holds, and that window's border would be a false edge inside it.
 *
 * The parts are filled in the colours the 3D view gives them.
 */
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Vec2 } from '@core/geometry/vec2';
import {
  snapStairHandle,
  type StairEditDim,
  type StairEditEnd,
  type StairEditHandle,
  type StairEditScene,
  type StairGhost,
  type StairGhostBox,
  type StairGhostSnap,
} from '@core/index';
import { STAIR_PART_COLORS } from '@render/scene3d/stairParts3d';
import {
  DRAG_START_PX,
  boxMeet,
  detailFor,
  dimDraw,
  dimPlace,
  dragTravel,
  endsInDetail,
  fieldBox,
  formatMm,
  frameOf,
  gripCursor,
  heldIn,
  layoutStairEditor,
  parseMm,
  pickGrip,
  toPx,
  type DimDraw,
  type StairEditorLayout,
  type ViewFrame,
} from './stairEditorLayout';

/** The drawing's size before its tile is measured (and where nothing measures: tests). */
const UNMEASURED = { w: 640, h: 480 };

/** What each dimension is called (its tooltip and its field's name). */
const DIM_NAMES: Record<string, string> = {
  width: 'Width',
  run: 'Run',
  going: 'Going',
  rise: 'Rise',
  waist: 'Waist',
  treadThickness: 'Tread thickness',
  riserThickness: 'Riser thickness',
  nosing: 'Nosing',
  bottomDrop: 'Set-down depth',
  topLength: 'Slab length',
  topThickness: 'Slab thickness',
  topDrop: 'Slab drop',
  firstRiser: 'First riser',
  topTreadDepth: 'Top tread depth',
  stringerGap: 'Stringer gap',
  stringerDepth: 'Stringer depth',
};
const dimName = (id: string): string => DIM_NAMES[id] ?? id;
/** What a handle moves: the two width handles ('width+', 'width-') both move the width. */
const handleName = (id: string): string => dimName(id.replace(/[+-]$/, ''));
/** Half the side of a handle's square, and the radius of the unseen target around it (px). */
const GRIP_HALF = 3.5;
const GRIP_REACH = 9;
const dimText = (d: StairEditDim): string => d.label ?? formatMm(d.value);

/** Held during a drag, these suspend the snap to the ghost: Ctrl, or Cmd on a Mac. */
const SNAP_SUSPEND = {
  keys: ['Control', 'Meta'],
  held: (e: { ctrlKey: boolean; metaKey: boolean }): boolean => e.ctrlKey || e.metaKey,
};
/** The snap mark shows only while the handle stands on its target, this close (mm): a limit never shows a false snap. */
const SNAP_SHOWN_MM = 0.2;
/** Half the side of the square on a snapped corner, and half the arm of the cross on a snapped edge (px). */
const SNAP_HALF = 3.5;
const SNAP_ARM = 7;
/** A storey name set past the end of its floor line: the gap to the line, and the room one letter is given (px). */
const LEVEL_NAME_GAP = 4;
const LEVEL_NAME_CHAR = 6.5;
/** What the end details are called, and where a caption sits in from the corner of its box (px). */
const END_NAMES: Record<StairEditEnd, string> = { bottom: 'Bottom', top: 'Top' };
const CAPTION_AT = { x: 6, y: 5 };

/** One handle on screen: in its own view (`tile` null), or its second grip in an end detail. */
interface Grip {
  handle: StairEditHandle;
  frame: ViewFrame;
  at: Vec2;
  tile: StairEditEnd | null;
}

const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];

const pts = (f: ViewFrame, ring: readonly Vec2[]): string =>
  ring.map((p) => toPx(f, p).map((v) => v.toFixed(2)).join(',')).join(' ');

/** The section's parts and floor lines in one frame (the section itself, and again in the detail). */
const SectionShapes = ({ scene, frame }: { scene: StairEditScene; frame: ViewFrame }) => (
  <>
    {scene.section.shapes.map((sh) =>
      sh.rings.map((ring, i) => (
        <polygon key={`${sh.part}${i}`} className="se-part" data-part={sh.part} points={pts(frame, ring)} fill={STAIR_PART_COLORS[sh.part]} />
      )),
    )}
    {scene.section.floors.map(([a, b], i) => {
      const p = toPx(frame, a);
      const q = toPx(frame, b);
      return <line key={i} className="se-floor" x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} />;
    })}
  </>
);

/**
 * The model around the stair, grey behind the section: one evenodd path per cut
 * solid (so a wall crossing a slab does not cancel it), open cuts as lines. The
 * cut outlines come whole; with a `clipId` the ghost's window clips them here
 * (the section). Without one they are drawn whole: an end detail is cut to its
 * box by its own group, and shows nothing past what was cut.
 */
const SectionGhost = memo(({ ghost, frame, clipId }: { ghost: StairGhost; frame: ViewFrame; clipId?: string }) => {
  const win = ghost.window;
  const a = toPx(frame, [win.xMin, win.zMax]);
  const b = toPx(frame, [win.xMax, win.zMin]);
  return (
    <g data-ghost="" aria-hidden="true">
      {clipId && (
        <clipPath id={clipId}>
          <rect x={a[0]} y={a[1]} width={b[0] - a[0]} height={b[1] - a[1]} />
        </clipPath>
      )}
      <g clipPath={clipId ? `url(#${clipId})` : undefined}>
        {ghost.solids.map((solid, i) => (
          <g key={`${solid.id}:${i}`}>
            {solid.loops.length > 0 && (
              <path
                className="se-ghost"
                fillRule="evenodd"
                d={solid.loops.map((loop) => `M${pts(frame, loop).split(' ').join('L')}Z`).join('')}
              />
            )}
            {solid.chains.map((chain, j) => (
              <polyline key={j} className="se-ghost-line" points={pts(frame, chain)} />
            ))}
          </g>
        ))}
      </g>
    </g>
  );
});
SectionGhost.displayName = 'SectionGhost';

/** A dimension's line, extension lines and end ticks. */
const DimLines = ({ g }: { g: DimDraw }) => {
  const [nx, ny] = g.normal;
  // An architectural tick: a short slash across each end of the dimension line.
  const tx = (g.axis[0] + nx) * 3;
  const ty = (g.axis[1] + ny) * 3;
  const offset = g.la[0] !== g.a[0] || g.la[1] !== g.a[1];
  return (
    <g className="se-dim">
      {offset && (
        <>
          <line x1={g.a[0] + nx * 3} y1={g.a[1] + ny * 3} x2={g.la[0] + nx * 3} y2={g.la[1] + ny * 3} />
          <line x1={g.b[0] + nx * 3} y1={g.b[1] + ny * 3} x2={g.lb[0] + nx * 3} y2={g.lb[1] + ny * 3} />
        </>
      )}
      <line x1={g.la[0]} y1={g.la[1]} x2={g.lb[0]} y2={g.lb[1]} />
      <line x1={g.la[0] - tx} y1={g.la[1] - ty} x2={g.la[0] + tx} y2={g.la[1] + ty} />
      <line x1={g.lb[0] - tx} y1={g.lb[1] - ty} x2={g.lb[0] + tx} y2={g.lb[1] + ty} />
    </g>
  );
};

export const StairEditorCanvas = ({
  scene,
  floorNames,
  onTyped,
  onDrag,
  onDragEnd,
  ghost = null,
  endGhost,
  snapTolerance = 0,
}: {
  scene: StairEditScene;
  /** The storeys of `scene.section.floors`, in that order; null = no name to show. */
  floorNames: readonly (string | null)[];
  /** A typed dimension value (mm): true = taken, false = refused. */
  onTyped: (dim: string, value: number) => boolean;
  /**
   * A handle under drag: the pointer's travel along the handle's direction since
   * it went down (mm). `exact` = the travel is a snap to the ghost: it is to be
   * taken as it is, off the handle's grid.
   */
  onDrag: (handle: string, delta: number, exact?: boolean) => void;
  /** The drag is over: true = released (take it), false = cancelled (drop it). */
  onDragEnd: (commit: boolean) => void;
  /** The model around the stair in the section; it is fitted with the stair. null = none. */
  ghost?: StairGhost | null;
  /**
   * The model around the stair for the end details: the same cut over a window
   * that holds everything a detail may show (`ghostReachOf`). It is not fitted.
   * null = none; absent = `ghost`.
   */
  endGhost?: StairGhost | null;
  /** How near (px) a snap handle is caught by the ghost; 0 = no snap. */
  snapTolerance?: number;
}) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((cur) => (cur.w === r.width && cur.h === r.height ? cur : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { w, h } = size.w > 0 && size.h > 0 ? size : UNMEASURED;
  // A running handle drag: which handle (and which of its grips: the one in an
  // end detail, or null for its own view), the fit as it was when the pointer
  // went down, the ends whose sizes stood in their end detail then, and where
  // the handle stood. The drawing keeps that fit, end details included, and
  // those places until the drag ends.
  const [drag, setDrag] = useState<{
    id: string;
    tile: StairEditEnd | null;
    layout: StairEditorLayout;
    inDetail: StairEditEnd[];
    cursor: string;
    at: Vec2;
    dir: Vec2;
  } | null>(null);
  // The pointer of that drag: where it went down, the handle's place and
  // direction, the scale of the view its grip is in, and where the pointer was
  // last seen.
  const pointer = useRef<{
    id: string;
    tile: StairEditEnd | null;
    /** The window of the end detail the grip is in (mm), as it was at pointer-down; null = its own view. */
    within: StairGhostBox | null;
    pointerId: number;
    x: number;
    y: number;
    at: Vec2;
    dir: Vec2;
    k: number;
    snap: boolean;
    /** The handle's own cap on the snap reach (mm); Infinity = none. */
    snapReach: number;
    /** The pointer has left the dead zone around where it went down: the press is a drag. */
    moving: boolean;
    last: { x: number; y: number } | null;
  } | null>(null);
  // The ghost target the running drag is caught by.
  const [snap, setSnap] = useState<StairGhostSnap | null>(null);
  const layout = drag?.layout ?? layoutStairEditor(scene, w, h, ghost?.window);
  // The ends whose sizes are drawn in their end detail: as the fit has them, or as they stood when the drag began.
  const inDetail = drag?.inDetail ?? (layout ? endsInDetail(layout, scene) : []);
  // What the end details show of the model.
  const tileGhost = endGhost === undefined ? ghost : endGhost;
  const clipId = useId();
  const ghostClipId = useId();

  // The dimension being typed: its id, the field's text, and whether the last value was refused.
  const [edit, setEdit] = useState<{ id: string; text: string; refused: boolean } | null>(null);
  // The dimension Tab moves to, opened once the commit before it has redrawn the scene.
  const [tabTo, setTabTo] = useState<string | null>(null);
  // Set when the field ends by a key, so the blur that follows does not commit again.
  const ended = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  // The dimension whose label takes focus once its field has closed by Enter or
  // Escape, so the keyboard stays on the drawing.
  const [focusTo, setFocusTo] = useState<string | null>(null);

  // Every dimension once: a connection size in its end detail when that draws its end, else in its own view.
  const shown = layout
    ? scene.dims.flatMap((d) => {
        const at = dimPlace(layout, d, inDetail);
        return at ? [{ dim: d, g: dimDraw(at.frame, at.dim), tile: at.tile }] : [];
      })
    : [];
  const editable = shown.filter((s) => s.dim.editable);
  const editing = edit ? editable.find((s) => s.dim.id === edit.id) ?? null : null;
  const begin = (d: StairEditDim) => {
    ended.current = false;
    setEdit({ id: d.id, text: formatMm(d.value), refused: false });
  };
  // The dimension left the drawing (its part was switched off): the field goes with it.
  useEffect(() => {
    if (edit && !editing) setEdit(null);
  }, [edit, editing]);
  useEffect(() => {
    if (!tabTo) return;
    setTabTo(null);
    const next = editable.find((s) => s.dim.id === tabTo);
    if (next) begin(next.dim);
    // `editable` is rebuilt every render; the effect runs for a new `tabTo` only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabTo]);
  useEffect(() => {
    if (!focusTo) return;
    setFocusTo(null);
    svgRef.current?.querySelector<SVGElement>(`text[data-dim="${focusTo}"]`)?.focus();
  }, [focusTo]);
  // A refused value is put back selected, ready to be typed over.
  const refused = !!edit?.refused;
  useEffect(() => {
    if (refused) fieldRef.current?.select();
  }, [refused]);

  /**
   * One move of the running drag: the pointer at (x, y) on screen. A snap handle
   * near a ghost edge or corner goes onto it, unless `free` (the suspend key is
   * held). A press is not a drag: until the pointer has left the dead zone
   * around where it went down, nothing moves and nothing snaps, so a click on a
   * handle (with the jitter of a hand) changes no size.
   */
  const track = (x: number, y: number, free: boolean) => {
    const p = pointer.current;
    if (!p) return;
    p.last = { x, y };
    if (!p.moving) {
      if (Math.hypot(x - p.x, y - p.y) < DRAG_START_PX) return;
      p.moving = true;
    }
    const raw = dragTravel(p.dir, p.k, x - p.x, y - p.y);
    // The app's reach in pixels, held to the handle's own cap in millimetres.
    const reach = p.k > 0 ? Math.min(snapTolerance / p.k, p.snapReach) : 0;
    // A grip in an end detail is caught only by the ghost that detail shows, so the mark of every catch is in it.
    const within = p.within;
    const seen: StairGhost | null = within
      ? (() => {
          const win = tileGhost ? boxMeet(tileGhost.window, within) : null;
          return tileGhost && win ? { solids: tileGhost.solids, window: win } : null;
        })()
      : ghost;
    const hit = p.snap && seen && !free && reach > 0 ? snapStairHandle(p.at, p.dir, raw, seen, reach) : null;
    setSnap(hit);
    onDrag(p.id, hit ? hit.travel : raw, hit !== null);
  };
  const trackRef = useRef(track);
  trackRef.current = track;

  const endDrag = (commit: boolean) => {
    const p = pointer.current;
    if (!p) return;
    pointer.current = null;
    setDrag(null);
    setSnap(null);
    try {
      svgRef.current?.releasePointerCapture(p.pointerId);
    } catch {
      // already released
    }
    onDragEnd(commit);
  };
  // Escape ends a running drag with nothing changed. It is taken before any
  // other key handler, so it neither closes the editor nor clears the selection.
  // The suspend key going down or up moves the handle at once, with the pointer at rest.
  const endDragRef = useRef(endDrag);
  endDragRef.current = endDrag;
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (SNAP_SUSPEND.keys.includes(e.key)) {
        const last = pointer.current?.last;
        if (last && !e.repeat) trackRef.current(last.x, last.y, e.type === 'keydown' || SNAP_SUSPEND.held(e));
        return;
      }
      if (e.key !== 'Escape' || e.type !== 'keydown') return;
      e.preventDefault();
      e.stopPropagation();
      endDragRef.current(false);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
    };
  }, [dragging]);

  if (!layout) return <div className="se-canvas" ref={boxRef} />;

  // Every handle in its own view, then the second grip of a connection handle
  // in its end detail, while that detail draws its end. A drag can take a
  // handle past the detail's border (the windows stand still): its second grip
  // then stops on the border, inside the box and the drawing.
  const grips: Grip[] = scene.handles.flatMap((hd) => {
    const f = frameOf(layout, hd.view);
    return f ? [{ handle: hd, frame: f, at: toPx(f, hd.at), tile: null }] : [];
  });
  for (const hd of scene.handles) {
    const t = detailFor(layout, hd.end, inDetail);
    if (t) grips.push({ handle: hd, frame: t.frame, at: toPx(t.frame, heldIn(t.window, hd.at)), tile: t.id });
  }
  /** A press on the target of handle `own`: where targets overlap, the handle whose mark is nearest takes it. */
  const beginDrag = (e: React.PointerEvent, own: number) => {
    if (e.button !== 0 || pointer.current) return;
    const box = svgRef.current?.getBoundingClientRect();
    const picked = pickGrip(own, grips.map((g) => g.at), e.clientX - (box?.left ?? 0), e.clientY - (box?.top ?? 0), GRIP_REACH);
    const hd: StairEditHandle = grips[picked].handle;
    const f: ViewFrame = grips[picked].frame;
    const tile = grips[picked].tile;
    // An open field ends first, as if left: a good value is taken, and the drag starts from it.
    fieldRef.current?.blur();
    pointer.current = {
      id: hd.id,
      tile,
      within: tile ? layout.ends.find((t) => t.id === tile)?.window ?? null : null,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      at: hd.at,
      dir: hd.dir,
      k: f.k,
      snap: hd.snap === true,
      snapReach: hd.snapReach !== undefined && hd.snapReach > 0 ? hd.snapReach : Infinity,
      moving: false,
      last: null,
    };
    setDrag({ id: hd.id, tile, layout, inDetail, cursor: gripCursor(hd.dir), at: hd.at, dir: hd.dir });
    setSnap(null);
    try {
      // The drawing holds the pointer: a handle can leave the scene mid-drag.
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events have no active pointer
    }
  };
  const moveDrag = (e: React.PointerEvent) => {
    const p = pointer.current;
    if (!p || e.pointerId !== p.pointerId) return;
    track(e.clientX, e.clientY, SNAP_SUSPEND.held(e));
  };
  // The snap mark: only while the dragged handle stands on its target. A limit
  // that stops the handle short of it shows nothing. It is drawn on the grip in
  // hand, in that grip's view.
  const held = drag && snap ? grips.find((g) => g.handle.id === drag.id && g.tile === drag.tile) ?? null : null;
  const caught =
    drag && snap && held && Math.abs(dot(held.handle.at, drag.dir) - (dot(drag.at, drag.dir) + snap.travel)) <= SNAP_SHOWN_MM
      ? { kind: snap.kind, at: held.at, to: toPx(held.frame, snap.point) }
      : null;

  /** Try the field's text: 'same' = nothing typed, 'taken', or 'refused'. */
  const commit = (d: StairEditDim, text: string): 'same' | 'taken' | 'refused' => {
    if (text.trim() === formatMm(d.value)) return 'same';
    const v = parseMm(text);
    return v !== null && onTyped(d.id, v) ? 'taken' : 'refused';
  };
  const refuse = (d: StairEditDim) => setEdit({ id: d.id, text: formatMm(d.value), refused: true });

  const { plan, section, detail } = layout;
  const marker = scene.detail && detail
    ? { a: toPx(section, [scene.detail.xMin, scene.detail.zMax]), b: toPx(section, [scene.detail.xMax, scene.detail.zMin]) }
    : null;

  return (
    <div className="se-canvas" ref={boxRef}>
      <svg
        ref={svgRef}
        className={`se-svg${drag ? ' dragging' : ''}`}
        width={w}
        height={h}
        // A group, so the dimension buttons inside it are exposed (an image hides its children).
        role="group"
        aria-label="Stair plan, section and step detail"
        // The drawing holds the pointer during a drag, so it shows the handle's cursor.
        style={drag ? { cursor: drag.cursor } : undefined}
        onPointerMove={moveDrag}
        onPointerUp={(e) => {
          if (pointer.current?.pointerId === e.pointerId) endDrag(true);
        }}
        onPointerCancel={() => endDrag(false)}
        onLostPointerCapture={() => endDrag(false)}
      >
        <g data-view="plan" aria-hidden="true">
          <polygon className="se-outline" points={pts(plan, scene.plan.outline)} />
          {scene.plan.treads.map(([a, b], i) => {
            const p = toPx(plan, a);
            const q = toPx(plan, b);
            return <line key={i} className="se-line" x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} />;
          })}
          {scene.plan.arrow.map(([a, b], i) => {
            const p = toPx(plan, a);
            const q = toPx(plan, b);
            return <line key={i} className="se-arrow" x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} />;
          })}
        </g>

        {/* Not hidden like the plan and the detail: the storey names are read here. */}
        <g data-view="section">
          {ghost && <SectionGhost ghost={ghost} frame={section} clipId={ghostClipId} />}
          <SectionShapes scene={scene} frame={section} />
          {scene.section.floors.map(([a, b], i) => {
            const name = floorNames[i];
            if (!name) return null;
            // The home storey reads under its line at the foot; the arrival storey over its line at the far end.
            const home = i === 0;
            const p = toPx(section, home ? a : b);
            // A dimension standing on the arrival floor line (the slab length) has the place over
            // it: the name then reads on from the line's end, where the drawing has the room.
            // Drawn in the Top detail, that dimension leaves the place over the line to the name.
            const on =
              !home &&
              shown.some(({ dim: d, tile }) => tile === null && d.view === 'section' && d.side > 0 && d.a[1] === a[1] && d.b[1] === a[1]);
            const past = on && p[0] + LEVEL_NAME_GAP + name.length * LEVEL_NAME_CHAR <= w;
            return (
              <text
                key={i}
                className="se-level"
                x={past ? p[0] + LEVEL_NAME_GAP : p[0]}
                y={p[1] + (home ? 5 : -5)}
                textAnchor={home || past ? 'start' : 'end'}
                dominantBaseline={home ? 'hanging' : 'auto'}
              >
                {name}
              </text>
            );
          })}
          {marker && <rect className="se-marker" x={marker.a[0]} y={marker.a[1]} width={marker.b[0] - marker.a[0]} height={marker.b[1] - marker.a[1]} />}
        </g>

        {detail && (
          <g data-view="detail" aria-hidden="true">
            <clipPath id={clipId}>
              <rect x={detail.box.x} y={detail.box.y} width={detail.box.w} height={detail.box.h} />
            </clipPath>
            <rect className="se-detail" x={detail.box.x} y={detail.box.y} width={detail.box.w} height={detail.box.h} />
            <g clipPath={`url(#${clipId})`}>
              <SectionShapes scene={scene} frame={detail.frame} />
            </g>
            {detail.caption && (
              <text className="se-cap" x={detail.box.x + CAPTION_AT.x} y={detail.box.y + CAPTION_AT.y} dominantBaseline="hanging">
                Step
              </text>
            )}
          </g>
        )}

        {/* The end details: the section again in each window, the ghost with it (the wider cut), cut to the box. */}
        {layout.ends.map((t) => (
          <g key={t.id} data-view={t.id} aria-hidden="true">
            <clipPath id={`${clipId}-${t.id}`}>
              <rect x={t.box.x} y={t.box.y} width={t.box.w} height={t.box.h} />
            </clipPath>
            <rect className="se-detail" x={t.box.x} y={t.box.y} width={t.box.w} height={t.box.h} />
            <g clipPath={`url(#${clipId}-${t.id})`}>
              {tileGhost && <SectionGhost ghost={tileGhost} frame={t.frame} />}
              <SectionShapes scene={scene} frame={t.frame} />
            </g>
            <text className="se-cap" x={t.box.x + CAPTION_AT.x} y={t.box.y + CAPTION_AT.y} dominantBaseline="hanging">
              {END_NAMES[t.id]}
            </text>
          </g>
        ))}

        {shown.map(({ dim, g }) => (
          <DimLines key={dim.id} g={g} />
        ))}
        {/* Under the values: where the two meet, the click on a value is the one that counts. */}
        {grips.map(({ handle, at, tile }, i) => (
          <g
            key={tile ? `${handle.id}@${tile}` : handle.id}
            // Both grips of the handle in hand are lit; the one in its own view comes first.
            className={`se-grip${drag?.id === handle.id ? ' on' : ''}`}
            // A second grip is told apart, so each handle still has one `data-handle`.
            {...(tile ? { 'data-handle-copy': handle.id, 'data-tile': tile } : { 'data-handle': handle.id })}
            transform={`translate(${at[0].toFixed(2)} ${at[1].toFixed(2)})`}
            style={{ cursor: gripCursor(handle.dir) }}
            onPointerDown={(e) => beginDrag(e, i)}
          >
            <title>{handleName(handle.id)}</title>
            <circle className="se-grip-hit" r={GRIP_REACH} />
            <rect className="se-grip-mark" x={-GRIP_HALF} y={-GRIP_HALF} width={2 * GRIP_HALF} height={2 * GRIP_HALF} />
          </g>
        ))}
        {caught && (
          <g className="se-snap" data-snap={caught.kind} aria-hidden="true">
            {caught.kind === 'edge' ? (
              // On an edge: a cross on the handle.
              <path
                d={
                  `M${(caught.at[0] - SNAP_ARM).toFixed(2)},${(caught.at[1] - SNAP_ARM).toFixed(2)}l${2 * SNAP_ARM},${2 * SNAP_ARM}` +
                  `m0,${-2 * SNAP_ARM}l${-2 * SNAP_ARM},${2 * SNAP_ARM}`
                }
              />
            ) : (
              // On a corner beside the handle: a square on the corner, and a guide to it.
              <>
                <line className="se-snap-guide" x1={caught.at[0]} y1={caught.at[1]} x2={caught.to[0]} y2={caught.to[1]} />
                <rect x={caught.to[0] - SNAP_HALF} y={caught.to[1] - SNAP_HALF} width={2 * SNAP_HALF} height={2 * SNAP_HALF} />
              </>
            )}
          </g>
        )}
        {shown.map(({ dim, g }) => {
          if (edit?.id === dim.id) return null;
          const text = dimText(dim);
          const at = { x: g.label[0], y: g.label[1], textAnchor: g.anchor, dominantBaseline: g.baseline };
          if (!dim.editable) {
            return (
              <text key={dim.id} className="se-val" data-dim={dim.id} {...at}>
                <title>{dimName(dim.id)}</title>
                {text}
              </text>
            );
          }
          return (
            <text
              key={dim.id}
              className="se-val edit"
              data-dim={dim.id}
              role="button"
              tabIndex={0}
              aria-label={`${dimName(dim.id)} ${text}`}
              onClick={() => begin(dim)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                e.stopPropagation();
                begin(dim);
              }}
              {...at}
            >
              <title>{dimName(dim.id)}</title>
              {text}
            </text>
          );
        })}
      </svg>

      {edit && editing && (
        <input
          key={edit.id}
          ref={fieldRef}
          className={`se-in${edit.refused ? ' refused' : ''}`}
          aria-label={dimName(edit.id)}
          inputMode="decimal"
          autoFocus
          value={edit.text}
          style={fieldBox(editing.g, w, h)}
          onFocus={(e) => e.currentTarget.select()}
          onAnimationEnd={() => setEdit((cur) => (cur && cur.refused ? { ...cur, refused: false } : cur))}
          onChange={(e) => setEdit({ id: edit.id, text: e.target.value, refused: false })}
          onBlur={() => {
            if (ended.current) return;
            // Leaving the field takes a good value; a refused one is dropped with the field.
            commit(editing.dim, edit.text);
            setEdit(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape' && e.key !== 'Tab') return;
            // The field owns these keys: the app's Escape and Tab handlers stay out.
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') {
              ended.current = true;
              setEdit(null);
              setFocusTo(edit.id);
              return;
            }
            if (commit(editing.dim, edit.text) === 'refused') {
              refuse(editing.dim);
              return;
            }
            ended.current = true;
            if (e.key === 'Enter' || editable.length < 2) {
              setEdit(null);
              setFocusTo(edit.id);
              return;
            }
            // Tab: on to the next dimension (Shift+Tab: the one before), by its id,
            // since the commit redraws the scene.
            const i = editable.findIndex((s) => s.dim.id === edit.id);
            const next = editable[(i + (e.shiftKey ? editable.length - 1 : 1)) % editable.length].dim.id;
            setTabTo(next);
            setEdit(null);
          }}
        />
      )}
    </div>
  );
};
