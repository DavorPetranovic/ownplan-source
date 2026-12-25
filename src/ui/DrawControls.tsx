/**
 * Heads-up controls for the active polygon-draw command. Mirrors the move
 * command's keyboard helper: each new vertex can be entered as an X/Y distance
 * from the previous point — while the mouse still drives the point live.
 *   - Tab focuses the X field (selected); another Tab toggles to Y.
 *   - Typing a value locks that axis to the typed number; the other axis (and
 *     the unlocked one) keep following the cursor. Clearing a field unlocks it.
 *   - Enter adds the point at last + (dx, dy) when a value was typed or the
 *     cursor is a few px away; otherwise (no delta, or double-click jitter) it finishes the
 *     polygon (min 3 sides).
 *   - Backspace (outside the inputs) removes the last vertex; Escape drops the
 *     points placed, then ends the tool.
 */

import { useEffect, useRef, useState } from 'react';
import { useStore, type DrawShape } from '@state/store';
import { isTextEntry } from './commands/useCommandShortcuts';
import { AXIS_KEYS, liveFieldText, nextAxisField, useFocusFollowsLock, useLiveFieldSelection } from './axisFields';
import { drawEnterPlacesPoint, drawHost } from '../render/scene2d/DrawOverlay';

/**
 * Geometry methods offered to the area/linework tools (region / wall / polyline).
 * Point-to-point is the default; Rectangle and Rotated rectangle replace what used
 * to be separate top-menu commands. The same three methods drive every tool — the
 * tool decides what to build from the resulting vertex loop.
 */
const METHODS: { shape: DrawShape; label: string; title: string }[] = [
  { shape: 'polygon', label: 'Point to point', title: 'Click each vertex (default)' },
  { shape: 'rectangle', label: 'Rectangle', title: 'Click two opposite corners (Shift = square)' },
  { shape: 'rotatedRectangle', label: 'Rotated rect', title: 'Click a base edge, then the height' },
];

export const DrawControls = ({ host = 'plan' }: { host?: 'plan' | 'sheet' } = {}) => {
  const draw = useStore((s) => s.draw);
  // The Slab tool draws a lathe section inside a revolve editor: named Region there.
  const inRevolve = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);
  const setDrawShape = useStore((s) => s.setDrawShape);
  const toggleDrawArc = useStore((s) => s.toggleDrawArc);
  const setDrawDelta = useStore((s) => s.setDrawDelta);
  const commitDrawPoint = useStore((s) => s.commitDrawPoint);
  const commitDrawShape = useStore((s) => s.commitDrawShape);
  const closeDraw = useStore((s) => s.closeDraw);
  const cancelDraw = useStore((s) => s.cancelDraw);
  const removeLastDrawPoint = useStore((s) => s.removeLastDrawPoint);

  const xRef = useRef<HTMLInputElement>(null);
  const yRef = useRef<HTMLInputElement>(null);
  const [xStr, setXStr] = useState('0');
  const [yStr, setYStr] = useState('0');

  const count = draw?.points.length ?? 0;
  const hasStart = count >= 1;
  const dx = draw?.dx ?? 0;
  const dy = draw?.dy ?? 0;
  const lockX = draw?.lockX ?? false;
  const lockY = draw?.lockY ?? false;

  // Unlocked axes mirror the live cursor distance; locked axes keep typed text.
  useEffect(() => {
    if (!lockX) setXStr((shown) => liveFieldText(xRef, shown, dx));
  }, [dx, lockX]);
  useEffect(() => {
    if (!lockY) setYStr((shown) => liveFieldText(yRef, shown, dy));
  }, [dy, lockY]);

  const axisLock = useStore((s) => s.axisLock);
  useLiveFieldSelection(xRef, xStr, lockX);
  useLiveFieldSelection(yRef, yStr, lockY);
  useFocusFollowsLock(xRef, yRef, axisLock);

  // Keyboard handling for the draw command (single source of truth).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const d = useStore.getState().draw;
      if (!d || drawHost(d) !== host) return;
      // The field the key was pressed in: one that commits on Enter has lost focus by now.
      const el = e.target instanceof Element && e.target !== document.body ? e.target : document.activeElement;
      const inInput = !!el && (el === xRef.current || el === yRef.current);

      if (e.key === 'Escape') {
        e.preventDefault();
        cancelDraw(true);
        return;
      }
      // Typing in another field (a name, a Properties value, a search box) is that field's.
      if (!inInput && (isTextEntry(el) || el instanceof HTMLSelectElement)) return;
      // Nothing placed yet: Enter and Backspace have nothing to finish or take back.
      if (d.points.length === 0 && (e.key === 'Enter' || e.key === 'Backspace')) return;
      if (e.key === 'Tab' && d.points.length >= 1) {
        e.preventDefault();
        const next = nextAxisField(xRef, yRef, useStore.getState().axisLock);
        next?.focus();
        next?.select();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (d.shape === 'rectangle') {
          if (d.points.length >= 1) commitDrawShape();
        } else if (d.shape === 'rotatedRectangle') {
          if (d.points.length >= 2) commitDrawShape();
          else if (drawEnterPlacesPoint(d)) commitDrawPoint();
        } else if (drawEnterPlacesPoint(d)) {
          commitDrawPoint();
          const field = useStore.getState().axisLock === 'y' ? yRef.current : xRef.current;
          field?.focus();
          field?.select();
        } else {
          closeDraw();
        }
      } else if (e.key === 'Backspace' && !inInput) {
        e.preventDefault();
        removeLastDrawPoint();
      } else if (
        (e.key === 'a' || e.key === 'A') &&
        !inInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        d.shape === 'polygon'
      ) {
        // Toggle flowing-arc mode (only meaningful for point-by-point drawing).
        e.preventDefault();
        toggleDrawArc();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [host, commitDrawPoint, commitDrawShape, closeDraw, cancelDraw, removeLastDrawPoint, toggleDrawArc]);

  if (!draw || drawHost(draw) !== host) return null;
  const where = host === 'sheet' ? 'on the sheet' : 'in the plan';

  const shape = draw.shape;
  // Open paths (polyline / wall) finish open via Enter, never auto-close.
  const isOpenPath = draw.mode === 'polyline' || draw.mode === 'wall' || draw.mode === 'railing';
  // The geometry method is now chosen in the HUD's method switch, so the title is
  // the active *tool* (not the shape). Only the area/linework tools show the switch.
  const isRegionBool = draw.mode === 'regionAdd' || draw.mode === 'regionSubtract';
  const showMethods =
    draw.mode === 'region' ||
    draw.mode === 'wall' ||
    draw.mode === 'railing' ||
    draw.mode === 'polyline' ||
    draw.mode === 'filledRegion' ||
    draw.mode === 'planRegion' ||
    draw.mode === 'room' ||
    draw.mode === 'plantingArea' ||
    draw.mode === 'textBox' ||
    isRegionBool;
  const title =
    draw.mode === 'hole'
      ? 'Draw hole'
      : draw.mode === 'regionAdd'
        ? 'Add area'
        : draw.mode === 'regionSubtract'
          ? 'Subtract area'
          : draw.mode === 'filledRegion'
            ? 'Fill'
            : draw.mode === 'planRegion'
              ? 'Plan region'
            : draw.mode === 'room'
              ? 'Room'
            : draw.mode === 'plantingArea'
              ? 'Planting area'
            : draw.mode === 'textBox'
              ? 'Text box'
            : draw.mode === 'railing'
              ? 'Railing'
            : draw.mode === 'wall'
              ? 'Wall'
              : draw.mode === 'polyline'
                ? 'Polyline'
                : draw.mode === 'terrain'
                  ? 'Draw terrain'
                  : inRevolve
                    ? 'Region'
                    : 'Slab';

  const hint =
    shape === 'rectangle'
      ? hasStart
        ? 'Click the opposite corner · Shift = square · Enter applies'
        : `Click the first corner ${where}…`
      : shape === 'rotatedRectangle'
        ? count === 0
          ? `Click the base start ${where}…`
          : count === 1
            ? 'Click the base end (Shift locks to axis)'
            : 'Click the height · Enter applies'
        : // Point by point: the status bar says what to click and how it ends;
          // the HUD names only the keys of its X / Y fields, once they show.
          hasStart
          ? 'Tab: type X / Y · Enter: add point'
          : null;

  const handleChange = (axis: 'x' | 'y', value: string) => {
    if (axis === 'x') setXStr(value);
    else setYStr(value);
    const n = parseFloat(value);
    setDrawDelta(axis, Number.isFinite(n) ? n : null);
  };

  // The rotated-rectangle height stage takes a free perpendicular pick (no X/Y).
  const showFields = hasStart && !(shape === 'rotatedRectangle' && count >= 2);
  const arcMode = draw.arcMode ?? false;

  return (
    <div className="draw-hud">
      <div className="draw-hud-row">
        <strong>{title}</strong>
        <span className="muted small">
          {count} point{count === 1 ? '' : 's'}
        </span>
      </div>

      {/* Geometry-method switch (replaces the old Rectangle / Rotated-rect menu
          commands). Point-to-point is preselected; switching resets the points. */}
      {showMethods && (
        <div className="draw-hud-methods" role="group" aria-label="Drawing method">
          {METHODS.map((m) => (
            <button
              key={m.shape}
              type="button"
              className={shape === m.shape ? 'active' : ''}
              title={m.title}
              onClick={() => setDrawShape(m.shape)}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}

      {showFields ? (
        <div className="move-fields">
          <label>
            <span>X</span>
            <input
              ref={xRef}
              {...AXIS_KEYS}
              type="text"
              inputMode="decimal"
              value={xStr}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => handleChange('x', e.target.value)}
            />
          </label>
          <label>
            <span>Y</span>
            <input
              ref={yRef}
              {...AXIS_KEYS}
              type="text"
              inputMode="decimal"
              value={yStr}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => handleChange('y', e.target.value)}
            />
          </label>
        </div>
      ) : null}
      {hint && <div className="muted small">{hint}</div>}
      {shape === 'polygon' && arcMode && (
        <div className="muted small">Arc mode: each new segment curves tangent to the last (A to toggle).</div>
      )}

      <div className="draw-hud-actions">
        {shape === 'polygon' ? (
          <>
            {count >= 1 && (
              <button onClick={commitDrawPoint} disabled={dx === 0 && dy === 0}>
                Add point
              </button>
            )}
            <button
              type="button"
              className={arcMode ? 'active' : 'subtle'}
              title="Draw the next segments as arcs tangent to the previous one (shortcut: A)"
              onClick={toggleDrawArc}
            >
              Arc {arcMode ? 'on' : 'off'}
            </button>
            {count >= (isOpenPath ? 2 : 3) && <button onClick={() => closeDraw()}>Finish</button>}
          </>
        ) : (
          <button
            onClick={commitDrawShape}
            disabled={shape === 'rectangle' ? count < 1 : count < 2}
          >
            Finish
          </button>
        )}
        {count >= 1 && (
          <button className="subtle" onClick={removeLastDrawPoint}>
            Undo point
          </button>
        )}
        <button className="subtle" onClick={() => cancelDraw()}>
          Cancel
        </button>
      </div>
    </div>
  );
};
