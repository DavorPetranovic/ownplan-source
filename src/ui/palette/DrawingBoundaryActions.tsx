/**
 * Per-edge / per-vertex palettes for a drawing's boundary polygon — the same
 * command grammar as the model's polyline edges and vertices:
 *
 *  - Edge → **Push/pull…** arms a cursor-driven perpendicular offset. The
 *    palette becomes the live HUD (the `PushPullControls` pattern): the D
 *    field mirrors the cursor (+ = outward), Tab focuses it to type an exact
 *    distance, Enter or a click commits, Esc cancels. Plus **Add vertex**.
 *  - Vertex → **Move** arms a cursor-driven corner move (the `MoveControls`
 *    pattern): live ΔX/ΔY fields, Tab to type, Enter / click commits, Esc
 *    cancels. Plus **Delete vertex** (a boundary keeps ≥ 3 corners).
 *
 * Dragging the edge/corner directly (without arming) stays the quick path;
 * these commands are the precise one. Commits go through `setViewportClip`
 * (undoable), materializing an uncropped frame on first touch.
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';
import {
  frameEditOf,
  insertBoundaryVertex,
  removeBoundaryVertex,
  drawingNumber,
  modelMmToPaperMm,
} from '@core/index';

/** Resolve the palette target down to the live sheet/vp/view/ring, or null. */
const useBoundaryTarget = (palette: PaletteState) => {
  const t = palette.target;
  const ok = t.kind === 'drawingEdge' || t.kind === 'drawingVertex';
  const sheet = useStore((s) => (ok ? s.model.sheets[t.sheetId] : undefined));
  const model = useStore((s) => s.model);
  if (!ok || !sheet) return null;
  const vp = sheet.viewports[t.id];
  const view = vp ? model.views[vp.viewId] : undefined;
  if (!vp || !view) return null;
  const e = frameEditOf(model, view, vp);
  if (!e || t.index >= e.ring.length) return null;
  return { sheetId: t.sheetId, sheet, vp, view, ring: e.ring, index: t.index, scale: e.scale, picture: e.picture };
};

/**
 * The armed-command HUD (shared by push/pull and vertex move): live fields
 * mirroring the cursor until the user types, Tab → keyboard, Enter commits,
 * Esc cancels — the `PushPullControls` / `MoveControls` key handling.
 */
const BoundaryOpControls = ({ title, picture }: { title: string; picture: boolean }) => {
  const op = useStore((s) => s.sheetBoundaryOp);
  const setValue = useStore((s) => s.setSheetBoundaryOpValue);
  const beginKeyboard = useStore((s) => s.beginSheetBoundaryOpKeyboard);
  const commit = useStore((s) => s.commitSheetBoundaryOp);
  const cancel = useStore((s) => s.cancelSheetBoundaryOp);

  const aRef = useRef<HTMLInputElement>(null);
  const bRef = useRef<HTMLInputElement>(null);
  const [aStr, setAStr] = useState('0');
  const [bStr, setBStr] = useState('0');

  const isMove = op?.kind === 'vertexMove';
  const keyboard = op?.keyboard ?? false;

  // Mirror the live (cursor-driven) values into the fields until the user types.
  useEffect(() => {
    if (!op || keyboard) return;
    if (isMove) {
      setAStr(String(Math.round(op.dx)));
      setBStr(String(Math.round(op.dy)));
    } else {
      setAStr(String(Math.round(op.distance)));
    }
  }, [op, isMove, keyboard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        beginKeyboard();
        const next = isMove && document.activeElement === aRef.current ? bRef.current : aRef.current;
        next?.focus();
        next?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [beginKeyboard, commit, cancel, isMove]);

  if (!op) return null;

  const handle = (which: 'a' | 'b') => (value: string) => {
    if (which === 'a') setAStr(value);
    else setBStr(value);
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return;
    if (isMove) setValue(which === 'a' ? { dx: n } : { dy: n }, true);
    else setValue({ distance: n }, true);
  };

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">{title}</span></PalHead>
      <div className="palette-label">
        {isMove
          ? `Offset (${picture ? 'paper' : 'model'} mm) · Tab to type`
          : `${picture ? 'Distance on paper' : 'Perpendicular distance'} · + outward · Tab to type`}
      </div>
      <div className="move-fields">
        <label>
          <span>{isMove ? 'X' : 'D'}</span>
          <input
            ref={aRef}
            type="text"
            inputMode="decimal"
            value={aStr}
            onFocus={(e) => {
              beginKeyboard();
              e.currentTarget.select();
            }}
            onChange={(e) => handle('a')(e.target.value)}
          />
        </label>
        {isMove && (
          <label>
            <span>Y</span>
            <input
              ref={bRef}
              type="text"
              inputMode="decimal"
              value={bStr}
              onFocus={(e) => {
                beginKeyboard();
                e.currentTarget.select();
              }}
              onChange={(e) => handle('b')(e.target.value)}
            />
          </label>
        )}
      </div>
      <div className="palette-note">Click or Enter commits · Esc cancels</div>
      <PalBtn icon="check" label="Commit" onClick={commit} />
      <PalBtn icon="close" label="Cancel" onClick={cancel} />
    </div>
  );
};

export const DrawingEdgeActions = ({ palette }: { palette: PaletteState }) => {
  const target = useBoundaryTarget(palette);
  const op = useStore((s) => s.sheetBoundaryOp);
  const startOp = useStore((s) => s.startSheetBoundaryOp);
  const setViewportClip = useStore((s) => s.setViewportClip);
  const openPalette = useStore((s) => s.openPalette);
  const closePalette = useStore((s) => s.closePalette);

  if (!target) return null;
  const { sheetId, sheet, vp, ring, index, scale, picture } = target;

  // An armed push/pull for this edge takes over the whole palette.
  if (op && op.kind === 'pushpull' && op.viewportId === vp.id && op.index === index)
    return <BoundaryOpControls title={`Push/pull · edge ${index + 1}`} picture={picture} />;

  const a = ring[index];
  const b = ring[(index + 1) % ring.length];
  const lenModel = Math.hypot(b[0] - a[0], b[1] - a[1]);

  return (
    <div className="palette-body">
      <PalHead><span className="palette-title">Boundary edge {index + 1}</span></PalHead>
      <div className="palette-note">
        {picture ? '' : `${Math.round(lenModel)} mm · `}
        {modelMmToPaperMm(lenModel, scale).toFixed(1)} mm on paper · or drag the edge directly
      </div>
      <PalRow>
        <PalBtn icon="pushPull" label="Push/pull" onClick={() => startOp('pushpull', sheetId, vp.id, index)} />
        {!picture && (
          <PalBtn
            icon="nodeAdd"
            label="Add vertex"
            title="Add a vertex at this edge's midpoint, then drag it to shape the boundary"
            onClick={() => {
              setViewportClip(sheetId, vp.id, {
                outer: insertBoundaryVertex(ring, index) as [number, number][],
                holes: vp.clip?.holes ?? [],
              });
              closePalette();
            }}
          />
        )}
        <PalBtn
          icon="parent"
          label={`Drawing ${drawingNumber(sheet.viewports, vp.id)} actions`}
          onClick={() => openPalette({ kind: 'drawing', sheetId, id: vp.id }, palette.x, palette.y)}
        />
      </PalRow>
    </div>
  );
};

export const DrawingVertexActions = ({ palette }: { palette: PaletteState }) => {
  const target = useBoundaryTarget(palette);
  const op = useStore((s) => s.sheetBoundaryOp);
  const startOp = useStore((s) => s.startSheetBoundaryOp);
  const setViewportClip = useStore((s) => s.setViewportClip);
  const openPalette = useStore((s) => s.openPalette);
  const closePalette = useStore((s) => s.closePalette);

  if (!target) return null;
  const { sheetId, sheet, vp, ring, index, picture } = target;

  // An armed move for this corner takes over the whole palette.
  if (op && op.kind === 'vertexMove' && op.viewportId === vp.id && op.index === index)
    return <BoundaryOpControls title={`Move · vertex ${index + 1}`} picture={picture} />;

  const p = ring[index];
  const removed = removeBoundaryVertex(ring, index);

  return (
    <div className="palette-body">
      <PalHead><span className="palette-title">Boundary vertex {index + 1}</span></PalHead>
      <div className="palette-note">
        ({Math.round(p[0])}, {Math.round(p[1])}) {picture ? 'paper' : 'model'} mm · or drag the corner directly
      </div>
      <PalRow>
        <PalBtn icon="move" label="Move" onClick={() => startOp('vertexMove', sheetId, vp.id, index)} />
        <PalBtn
          icon="parent"
          label={`Drawing ${drawingNumber(sheet.viewports, vp.id)} actions`}
          onClick={() => openPalette({ kind: 'drawing', sheetId, id: vp.id }, palette.x, palette.y)}
        />
        {!picture && (
          <>
            <PalFill />
            <PalDelete
              label="Delete vertex"
              title={removed ? 'Delete this corner (its edges merge)' : 'A boundary keeps at least 3 corners'}
              disabled={!removed}
              onClick={() => {
                if (!removed) return;
                setViewportClip(sheetId, vp.id, {
                  outer: removed as [number, number][],
                  holes: vp.clip?.holes ?? [],
                });
                closePalette();
              }}
            />
          </>
        )}
      </PalRow>
    </div>
  );
};
