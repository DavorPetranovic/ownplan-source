import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { planInputBlocked } from '@state/slices/tiles';
import { hasBox, rotationDegrees } from '@core/index';
import { MoveControls, SolidOpList } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills, HideInViewPill, OrderPill, SolidOpsPill } from './pills';
import { PalHead } from './PalHead';

/**
 * Actions for a selected **dimension**: the generic Move / Rotate / Mirror make
 * no sense for an associative annotation (its position derives from its anchors
 * + offset), so instead it offers the alignment actions — "Align parallel /
 * perpendicular to…" arm a pick and the next edge click sets the dimension's
 * rotated direction (for when the wanted length is not the shortest a→b
 * distance) — plus "Reset to aligned", Copy / Cut and Delete. Drag the line
 * itself (or the Offset field in Properties) to move it.
 */
const DimensionActions = ({ dimId }: { dimId: string }) => {
  const dim = useStore((s) => {
    const a = s.model.annotations[dimId];
    return a?.kind === 'dimension' ? a : null;
  });
  const startAlignDimension = useStore((s) => s.startAlignDimension);
  const setDimensionDirection = useStore((s) => s.setDimensionDirection);
  const copySelection = useStore((s) => s.copySelection);
  const cutSelection = useStore((s) => s.cutSelection);
  const deleteSelection = useStore((s) => s.deleteSelection);
  if (!dim) return null;

  const clipboardRow = (
    <PalRow>
      <PalBtn icon="copy" label="Copy" title="Copy (Ctrl+C)" onClick={() => copySelection()} />
      <PalBtn icon="cut" label="Cut" title="Cut (Ctrl+X)" onClick={() => cutSelection()} />
      <OrderPill />
      <PalFill />
      <PalDelete label="Delete dimension" onClick={() => deleteSelection()} />
    </PalRow>
  );

  if (dim.dimType === 'radius') {
    return (
      <div className="palette-body pal-body">
        <PalHead>
          <span className="palette-title" title="Drag the leader to re-offset">
            Radius dimension
          </span>
        </PalHead>
        {clipboardRow}
      </div>
    );
  }

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title" title="Drag the line to re-offset">
          Dimension
        </span>
        <span className="palette-note">{dim.direction !== undefined ? 'Rotated' : 'Aligned'}</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="dimH" label="Horizontal" title="Measure the horizontal (X) span" onClick={() => setDimensionDirection(dimId, 0)} />
        <PalBtn icon="dimV" label="Vertical" title="Measure the vertical (Y) span" onClick={() => setDimensionDirection(dimId, Math.PI / 2)} />
        <PalBtn
          icon="alignParallel"
          label="Align parallel to"
          title="Align parallel to an edge (pick it next)"
          onClick={() => startAlignDimension(dimId, 'parallel')}
        />
        <PalBtn
          icon="alignPerp"
          label="Align perpendicular to"
          title="Align perpendicular to an edge (pick it next)"
          onClick={() => startAlignDimension(dimId, 'perpendicular')}
        />
        <PalBtn
          icon="dimAligned"
          label="Reset to aligned"
          title="Back to the straight distance between the two points"
          disabled={dim.direction === undefined}
          onClick={() => setDimensionDirection(dimId, null)}
        />
      </PalRow>
      {clipboardRow}
    </div>
  );
};

/**
 * Selection palette: Move / Rotate / Delete on the whole current selection (a
 * single element or a marquee multi-selection) as one rigid body. While a move or
 * rotate runs it swaps to the shared HUD (mirrors how GroupActions swaps to
 * MoveControls). Opened by a marquee box-select (or a text click) and reused by the
 * per-kind palettes' Move / Rotate buttons.
 */
export const SelectionActions = () => {
  const move = useStore((s) => s.move);
  const rotate = useStore((s) => s.rotate);
  const mirror = useStore((s) => s.mirror);
  // Move / Rotate / Mirror work in plan XY: an object editor's elevation tile
  // does not offer them (the Top tile does).
  const planTransforms = useStore((s) => !planInputBlocked(s));
  const copySelection = useStore((s) => s.copySelection);
  const cutSelection = useStore((s) => s.cutSelection);
  const deleteSelection = useStore((s) => s.deleteSelection);
  // When the selection is a single text note, offer editing in the text HUD (the
  // palette backdrop blocks a canvas double-click, so this is the reliable way in).
  const editTextId = useStore((s) =>
    s.selectedAnnotationId &&
    s.multiSelection.length === 0 &&
    s.model.annotations[s.selectedAnnotationId]?.kind === 'text'
      ? s.selectedAnnotationId
      : null,
  );
  const startEditText = useStore((s) => s.startEditText);
  // Text box (v112) of that note: 'box' has a closed outline, 'open' one an edge
  // delete left open, 'none' can take one (a plan note; a section's or one plan
  // view's note has no plan-wide box).
  const textBox = useStore((s) => {
    const a = editTextId ? s.model.annotations[editTextId] : undefined;
    if (a?.kind !== 'text') return null;
    if (a.boxProfileId) return hasBox(s.model, a) ? 'box' : 'open';
    return a.hostViewId || a.viewId ? null : 'none';
  });
  const startDrawTextBox = useStore((s) => s.startDrawTextBox);
  const setTextBox = useStore((s) => s.setTextBox);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  // A sole placed revolve that still has its revolve-editor Space (v49 source)
  // offers a jump straight into that editor (Dev Note): the Navigator was the only way in.
  const revolveSourceSpaceId = useStore((s) => {
    if (!s.selectedRevolveId || s.multiSelection.length > 0 || s.selectedEdgeIds.length > 0) return null;
    const sid = s.model.revolves[s.selectedRevolveId]?.source?.spaceId;
    return sid && sid !== s.activeSpaceId && s.spaces[sid] ? sid : null;
  });
  const switchSpace = useStore((s) => s.switchSpace);
  // A sole selected revolve takes Solid operations like a slab does (the shared
  // pill and op list, FaceActions); member focus makes the cutter unreachable.
  const soleRevolveId = useStore((s) =>
    s.selectedRevolveId &&
    s.multiSelection.length === 0 &&
    s.selectedEdgeIds.length === 0 &&
    s.objectMemberFocus === null &&
    s.model.revolves[s.selectedRevolveId]
      ? s.selectedRevolveId
      : null,
  );
  // A sole selected dimension gets its own action set (align / copy / delete):
  // Move / Rotate / Mirror don't apply to an anchor-derived annotation.
  const soleDimensionId = useStore((s) =>
    s.selectedAnnotationId &&
    s.multiSelection.length === 0 &&
    s.selectedEdgeIds.length === 0 &&
    !s.selectedGroupId &&
    !s.selectedExtrusionId &&
    !s.selectedTerrainId &&
    !s.selectedWallId &&
    s.model.annotations[s.selectedAnnotationId]?.kind === 'dimension'
      ? s.selectedAnnotationId
      : null,
  );
  // A primitive count (safe in a selector — never returns a fresh object).
  const count = useStore(
    (s) =>
      s.selectedEdgeIds.length +
      s.multiSelection.length +
      (s.selectedGroupId ? 1 : 0) +
      (s.selectedExtrusionId ? 1 : 0) +
      (s.selectedTerrainId ? 1 : 0) +
      (s.selectedWallId ? 1 : 0) +
      (s.selectedRevolveId ? 1 : 0) +
      (s.selectedAnnotationId ? 1 : 0),
  );

  // An active move / rotate / mirror takes over the palette with the shared HUD.
  if (move && move.target.kind === 'selection') return <MoveControls label="selection" />;
  if (rotate) return <RotateControls />;
  if (mirror) return <MirrorControls />;
  if (soleDimensionId) return <DimensionActions dimId={soleDimensionId} />;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Selection</span>
        <span className="palette-note">
          {count} object{count === 1 ? '' : 's'} selected
        </span>
      </PalHead>
      {planTransforms && <TransformPills />}
      <PalRow>
        {editTextId && <PalBtn icon="editText" label="Edit text" onClick={() => startEditText(editTextId)} />}
        {editTextId && textBox === 'none' && (
          <PalBtn icon="rectangle" label="Text box" title="Draw a box for the words to wrap inside" onClick={() => startDrawTextBox(editTextId)} />
        )}
        {editTextId && textBox === 'box' && (
          <>
            <PalBtn icon="areaAdd" label="Add area" title="Add area: draw a shape overlapping the box to merge it in" onClick={() => startRegionAdd({ kind: 'textBox', id: editTextId })} />
            <PalBtn icon="areaSubtract" label="Subtract area" title="Subtract area: draw a shape overlapping the box to carve it out" onClick={() => startRegionSubtract({ kind: 'textBox', id: editTextId })} />
          </>
        )}
        {editTextId && (textBox === 'box' || textBox === 'open') && (
          <PalBtn icon="close" label="Remove box" title="Back to a plain note (one line per row)" onClick={() => setTextBox(editTextId, null)} />
        )}
        {revolveSourceSpaceId && (
          <PalBtn
            icon="open"
            label="Edit source"
            title="Open the revolve editor this revolve was placed from; placed copies re-sync when you come back"
            onClick={() => switchSpace(revolveSourceSpaceId)}
          />
        )}
        {soleRevolveId && count === 1 && <SolidOpsPill targetId={soleRevolveId} />}
        <PalBtn icon="copy" label="Copy" title="Copy (Ctrl+C); paste lands on the active storey" onClick={() => copySelection()} />
        <PalBtn icon="cut" label="Cut" title="Cut (Ctrl+X)" onClick={() => cutSelection()} />
        <HideInViewPill />
        <OrderPill />
        <PalFill />
        <PalDelete label="Delete" title="Delete (Del)" onClick={() => deleteSelection()} />
      </PalRow>
      {soleRevolveId && count === 1 && <SolidOpList targetId={soleRevolveId} />}
    </div>
  );
};

/**
 * Active rotate UI (shared by the selection rotate + the per-kind Rotate buttons).
 * 3-click flow: pivot → start line → end; in the final stage Tab focuses the angle
 * field to type an exact value. The cursor keeps driving the angle and Shift locks
 * the live line to an axis (handled in `RotateOverlay`/store). Enter applies,
 * Escape cancels.
 */
const ROTATE_HINT: Record<'base' | 'start' | 'rotate', string> = {
  base: 'Click the pivot point',
  start: 'Click to set the start line',
  rotate: 'Click to set the angle · Shift locks to an axis',
};

const RotateControls = () => {
  const rotate = useStore((s) => s.rotate);
  const setRotateAngle = useStore((s) => s.setRotateAngle);
  const beginRotateKeyboard = useStore((s) => s.beginRotateKeyboard);
  const commitRotate = useStore((s) => s.commitRotate);
  const cancelRotate = useStore((s) => s.cancelRotate);

  const inputRef = useRef<HTMLInputElement>(null);
  const [str, setStr] = useState('0');

  const stage = rotate?.stage ?? 'base';
  const keyboard = rotate?.keyboard ?? false;
  const copy = rotate?.copy ?? false;
  const multi = rotate?.multi ?? false;
  const multiCount = rotate?.multiCount ?? 0;
  const base = rotate?.base ?? null;
  const start = rotate?.start ?? null;
  const cursor = rotate?.cursor ?? null;
  const liveAngle = keyboard
    ? (rotate?.angle ?? 0)
    : stage === 'rotate' && base && start && cursor
      ? rotationDegrees(base, start, cursor)
      : 0;

  // Mirror the live (cursor-driven) angle into the field until the user types.
  useEffect(() => {
    if (!keyboard) setStr(String(Math.round(liveAngle)));
  }, [liveAngle, keyboard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelRotate();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitRotate();
      } else if (e.key === 'Tab' && stage === 'rotate') {
        e.preventDefault();
        beginRotateKeyboard();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage, beginRotateKeyboard, commitRotate, cancelRotate]);

  const handleChange = (value: string) => {
    setStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setRotateAngle(n);
  };

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">
        {multi ? 'Rotate multi' : copy ? 'Rotate copy' : 'Rotate'} · selection
      </span></PalHead>
      <div className="palette-note">{ROTATE_HINT[stage]}</div>

      {stage === 'rotate' && multi && (
        <div className="palette-note active">
          Click / Enter to drop a copy · Esc to finish
          {multiCount > 0 ? ` · ${multiCount} placed` : ''}
        </div>
      )}

      {stage === 'rotate' && (
        <>
          <div className="palette-label">Angle · Tab to edit</div>
          <div className="move-fields">
            <label>
              <span>°</span>
              <input
                ref={inputRef}
                type="text"
                inputMode="decimal"
                value={str}
                onFocus={(e) => {
                  beginRotateKeyboard();
                  e.currentTarget.select();
                }}
                onChange={(e) => handleChange(e.target.value)}
              />
            </label>
          </div>
          <div className="palette-note">degrees · Enter to apply</div>
          <PalBtn icon="check" label={multi ? 'Add copy' : copy ? 'Apply rotate copy' : 'Apply rotate'} onClick={commitRotate} />
        </>
      )}

      <PalBtn icon="close" label={multi ? 'Finish' : 'Cancel'} onClick={cancelRotate} />
    </div>
  );
};

/**
 * Active mirror UI (shared by the selection Mirror + the per-kind Mirror buttons).
 * 2-click flow: click two points to define the mirror axis; the selection reflects
 * across that line. Enter applies (using the live cursor as the 2nd point once the
 * 1st is set), Escape cancels. The cursor drives the axis live in `MirrorOverlay`.
 */
const MIRROR_HINT: Record<'start' | 'end', string> = {
  start: 'Click the first point of the mirror axis',
  end: 'Click the second point · Shift locks to horizontal / vertical',
};

const MirrorControls = () => {
  const mirror = useStore((s) => s.mirror);
  const commitMirror = useStore((s) => s.commitMirror);
  const cancelMirror = useStore((s) => s.cancelMirror);

  const stage = mirror?.stage ?? 'start';
  const copy = mirror?.copy ?? false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelMirror();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitMirror();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commitMirror, cancelMirror]);

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">{copy ? 'Mirror copy' : 'Mirror'} · selection</span></PalHead>
      <div className="palette-note">{MIRROR_HINT[stage]}</div>
      {stage === 'end' && (
        <>
          <div className="palette-note">Enter applies across the current axis.</div>
          <PalBtn icon="check" label={copy ? 'Apply mirror copy' : 'Apply mirror'} onClick={commitMirror} />
        </>
      )}
      <PalBtn icon="close" label="Cancel" onClick={cancelMirror} />
    </div>
  );
};
