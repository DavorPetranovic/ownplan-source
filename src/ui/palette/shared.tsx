/**
 * Shared helper components used across several `PaletteTarget` kinds' action
 * lists (moved out of `ContextPalette.tsx` unchanged as part of the per-kind
 * split).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { freeformEdgeLockDirections } from '@state/slices/freeformEdge';
import { edgeMoveFreedom } from '@core/freeform';
import { Icon } from '../Icon';
import { AXIS_KEYS, liveFieldText, nextAxisField, useFocusFollowsLock, useLiveFieldSelection } from '../axisFields';
import { PalBtn } from './pills';
import { PalHead } from './PalHead';
import {
  solidOpsForTarget,
  isOperator,
  booleanStatus,
  onBooleanEngineReady,
  type BooleanStatus,
  type SolidOperation,
  type SolidOpExtrude,
  viewOf,
} from '@core/index';

/**
 * A transform tool button (Move / Rotate / Mirror) paired with a compact "+ Copy"
 * sibling to its right. The main button runs the transform on the selection in
 * place; "+ Copy" runs the same transform on a duplicate, leaving the original —
 * so the pair reads "Move  + Copy", making it clear the copy is a move-copy. Move
 * and Rotate also pass `onMulti` for a "+ Multi" button that keeps stamping an
 * incremental array of copies until Esc.
 */
export const CopyableAction = ({
  label,
  copyTitle,
  onRun,
  multiTitle,
  onMulti,
}: {
  label: string;
  copyTitle: string;
  onRun: (copy: boolean) => void;
  multiTitle?: string;
  onMulti?: () => void;
}) => (
  <div className="palette-row">
    <button className="palette-action" onClick={() => onRun(false)}>
      {label}
    </button>
    <button className="palette-action copy" title={copyTitle} onClick={() => onRun(true)}>
      + Copy
    </button>
    {onMulti && (
      <button className="palette-action copy" title={multiTitle} onClick={onMulti}>
        + Multi
      </button>
    )}
  </div>
);

/**
 * "Hide in view" / "Unhide in view" (per-view element hiding). Hidden state is a
 * P4a per-entity override on the ACTIVE view, so the buttons only show while a
 * view is active. With `entityId` the action reflects that entity's state (an
 * edge palette); without it, it hides the whole current selection's edges.
 */
export const HideInViewAction = ({ entityId }: { entityId?: string }) => {
  const activeViewId = useStore((s) => s.activeViewId);
  const hiddenHere = useStore((s) =>
    entityId && s.activeViewId
      ? !!viewOf(s, s.activeViewId)?.overrides?.byEntity?.[entityId]?.hidden
      : false,
  );
  const hideSelectionInView = useStore((s) => s.hideSelectionInView);
  const unhideEntityInView = useStore((s) => s.unhideEntityInView);
  if (!activeViewId) return null;
  return hiddenHere ? (
    <button className="palette-action" onClick={() => unhideEntityInView(entityId!)}>
      Unhide in view
    </button>
  ) : (
    <button
      className="palette-action"
      onClick={hideSelectionInView}
      title="Hide in the active view only — the status bar's Show hidden reveals it again"
    >
      Hide in view
    </button>
  );
};

/**
 * A "assign a plan Fill" dropdown. Top-level fillable elements (solids, walls,
 * terrain, closed polylines) set their fill from the **Properties panel** now;
 * this stays only for a terrain **material region**, a sub-element that has no
 * Properties-panel selection of its own. Lists the model's fills (plus "No fill").
 */
export const FillSelect = ({
  value,
  onChange,
  label = 'Fill',
}: {
  value: string | null | undefined;
  onChange: (fillId: string | null) => void;
  label?: string;
}) => {
  const fills = useStore((s) => s.model.fills);
  return (
    <>
      <div className="palette-label">{label}</div>
      <div className="move-fields">
        <label>
          <span>Fill</span>
          <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
            <option value="">No fill</option>
            {Object.values(fills).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </>
  );
};

/**
 * Push/pull running: the palette holds the verbs. The distance sits in a box
 * on the canvas at the pushed edge or face (render/PushPullBox.tsx); Tab
 * focuses it, Enter applies, Escape steps back (the app key handler), so the
 * keys work with no palette open, as for Add vertex.
 */
export const PushPullControls = ({ label }: { label: string }) => {
  const commitPushPull = useStore((s) => s.commitPushPull);
  const cancelPushPull = useStore((s) => s.cancelPushPull);
  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">Push/pull · {label}</span></PalHead>
      <PalBtn icon="check" label="Apply push/pull" onClick={commitPushPull} />
      <PalBtn icon="close" label="Cancel" onClick={cancelPushPull} />
    </div>
  );
};

/**
 * The palette's second push/pull verb: starts the same push/pull as Push/pull
 * (`start`), as Push/Pull to Distance (a click on a snap point sets the
 * reference, the box then takes the distance from it).
 */
export const PushToDistanceBtn = ({ start }: { start: () => void }) => (
  <PalBtn
    icon="pushPull"
    label="To distance"
    title="Push/pull to a distance from a point: click a snap point, then type the distance"
    onClick={() => {
      start();
      useStore.getState().markPushPullToDistance();
    }}
  />
);

/**
 * Active move UI (shared by edge + vertex moves). Phase 1: prompt for a base
 * point (set by clicking the plan). Phase 2: live X/Y distance from the base.
 * Tab focuses the X field (selected), a further Tab toggles to Y; Enter
 * applies, Escape cancels. Until a number is typed the mouse keeps driving the
 * delta, the arrow keys lock an axis from inside the fields too, and Shift
 * constrains it to the closest axis (handled in `MoveOverlay`/store).
 *
 * An edge of a free form moves in the 3D view and shows {@link MoveControls3d}.
 */
export const MoveControls = ({ label }: { label: string }) => {
  const in3d = useStore((s) => s.move?.target.kind === 'freeformEdge');
  return in3d ? <MoveControls3d label={label} /> : <MoveControlsPlan label={label} />;
};

/**
 * Move UI of an edge of a free form, moved in the 3D view. Phase 1: prompt
 * for a base point there. Phase 2: one field D, the distance from the base
 * along the direction the edge is moving in. Tab focuses it, Enter applies,
 * Escape cancels. The arrow keys lock one of two directions (ui/globalKeys.ts)
 * where the edge may move in a plane or freely.
 */
const MoveControls3d = ({ label }: { label: string }) => {
  const move = useStore((s) => s.move);
  const setMoveDistance3d = useStore((s) => s.setMoveDistance3d);
  const commitMove = useStore((s) => s.commitMove);
  const cancelMove = useStore((s) => s.cancelMove);
  const edge = move?.target.kind === 'freeformEdge' ? move.target : null;
  const freeform = useStore((s) => (edge ? s.model.freeforms?.[edge.id] : undefined));
  const a = edge?.a ?? -1;
  const b = edge?.b ?? -1;
  const canLock = useMemo(() => !!freeform && freeformEdgeLockDirections(edgeMoveFreedom(freeform, a, b)) !== null, [freeform, a, b]);

  const inputRef = useRef<HTMLInputElement>(null);
  const [str, setStr] = useState('0');

  const hasBase = move?.base != null;
  const keyboard = move?.keyboard ?? false;
  const axisLock = move?.axisLock ?? null;
  const distance = Math.hypot(move?.dx ?? 0, move?.dy ?? 0, move?.dz ?? 0);

  // Mirror the live (cursor-driven) distance into the field until the user types.
  useEffect(() => {
    if (!keyboard) setStr((shown) => liveFieldText(inputRef, shown, distance));
  }, [distance, keyboard]);
  useLiveFieldSelection(inputRef, str, keyboard);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelMove();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitMove();
      } else if (e.key === 'Tab' && hasBase) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasBase, commitMove, cancelMove]);

  const handleChange = (value: string) => {
    setStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setMoveDistance3d(n);
  };

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">Move · {label}</span></PalHead>
      {!hasBase ? (
        <div className="palette-note">Click a base point in the 3D view…</div>
      ) : (
        <>
          {canLock && (
            <div className={`palette-note${axisLock ? ' active' : ''}`}>
              {axisLock ? `Direction locked · tap ${axisLock === 'x' ? '←/→' : '↑/↓'} again to free` : 'Arrows lock a direction'}
            </div>
          )}
          <div className="palette-label">Distance from base · Tab to edit</div>
          <div className="move-fields">
            <label>
              <span>D</span>
              <input
                ref={inputRef}
                {...(canLock ? AXIS_KEYS : {})}
                type="text"
                inputMode="decimal"
                aria-label="Move distance"
                value={str}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => handleChange(e.target.value)}
              />
            </label>
          </div>
          <div className="palette-note">mm · click the 3D view or Enter to apply</div>
          <PalBtn icon="check" label="Apply move" onClick={() => commitMove()} />
        </>
      )}
      <PalBtn icon="close" label="Cancel" onClick={cancelMove} />
    </div>
  );
};

const MoveControlsPlan = ({ label }: { label: string }) => {
  const move = useStore((s) => s.move);
  const setMoveDelta = useStore((s) => s.setMoveDelta);
  const commitMove = useStore((s) => s.commitMove);
  const cancelMove = useStore((s) => s.cancelMove);

  const xRef = useRef<HTMLInputElement>(null);
  const yRef = useRef<HTMLInputElement>(null);
  const [xStr, setXStr] = useState('0');
  const [yStr, setYStr] = useState('0');

  const hasBase = move?.base != null;
  const typedX = move?.typedX ?? false;
  const typedY = move?.typedY ?? false;
  const axisLock = move?.axisLock ?? null;
  const copy = move?.copy ?? false;
  const multi = move?.multi ?? false;
  const multiCount = move?.multiCount ?? 0;
  const dx = move?.dx ?? 0;
  const dy = move?.dy ?? 0;

  // Each field mirrors the live distance until a number is typed in it.
  useEffect(() => {
    if (!typedX) setXStr((shown) => liveFieldText(xRef, shown, dx));
  }, [dx, typedX]);
  useEffect(() => {
    if (!typedY) setYStr((shown) => liveFieldText(yRef, shown, dy));
  }, [dy, typedY]);
  useLiveFieldSelection(xRef, xStr, typedX);
  useLiveFieldSelection(yRef, yStr, typedY);
  useFocusFollowsLock(xRef, yRef, axisLock);

  // Global key handling for the move command.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelMove();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitMove();
      } else if (e.key === 'Tab' && hasBase) {
        e.preventDefault();
        const next = nextAxisField(xRef, yRef, useStore.getState().move?.axisLock ?? null);
        next?.focus();
        next?.select();
      }
      // The arrow-key axis lock is handled app-wide (ui/globalKeys.ts), so it
      // also works where this HUD is not mounted (an object or revolve editor,
      // whose member picks show another palette while the Move stays armed).
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasBase, commitMove, cancelMove]);

  const handleChange = (axis: 'x' | 'y', value: string) => {
    if (axis === 'x') setXStr(value);
    else setYStr(value);
    const n = parseFloat(value);
    if (Number.isFinite(n)) setMoveDelta(axis, n);
  };

  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">{multi ? 'Move multi' : copy ? 'Move copy' : 'Move'} · {label}</span></PalHead>

      {!hasBase ? (
        <div className="palette-note">Click a base point in the plan…</div>
      ) : (
        <>
          {multi && (
            <div className="palette-note active">
              Click / Enter to drop a copy · Esc to finish
              {multiCount > 0 ? ` · ${multiCount} placed` : ''}
            </div>
          )}
          <div className={`palette-note${axisLock ? ' active' : ''}`}>
            {axisLock
              ? `Locked to ${axisLock.toUpperCase()} axis — tap ${axisLock === 'x' ? '←/→' : '↑/↓'} again to free`
              : 'Arrows lock an axis (↑/↓ = Y, ←/→ = X)'}
          </div>
          <div className="palette-label">Distance from base · Tab to edit</div>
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
          <div className="palette-note">mm · Enter to apply</div>
          <PalBtn icon="check" label={multi ? 'Add copy' : copy ? 'Apply move copy' : 'Apply move'} onClick={() => commitMove()} />
        </>
      )}

      <PalBtn icon="close" label={multi ? 'Finish' : 'Cancel'} onClick={cancelMove} />
    </div>
  );
};

/**
 * Solid Element Operations on a target solid (extrusion or wall): arm a
 * target→operator relate gesture (the next solid pick becomes the cutter, like
 * beginLink), and list / re-operate / remove the ops already cutting this solid.
 * The operands stay parametric; the target's body is derived by the CSG engine.
 */
// Subtraction with upward / downward extrusion (v75) are subtractions with an
// `extrude` flag; one list serves the buttons and each op's dropdown.
const SOLID_OPS: {
  key: string;
  operation: SolidOperation;
  extrude?: SolidOpExtrude;
  label: string;
  /** Button text where the palette row is narrow; the dropdown keeps `label`. */
  short?: string;
  title: string;
}[] = [
  { key: 'subtract', operation: 'subtract', label: 'Subtract', title: 'Cut the cutter out of this solid' },
  {
    key: 'subtract-up',
    operation: 'subtract',
    extrude: 'up',
    label: 'Subtract ↑',
    short: '↑ Up',
    title: 'Cut away everything of this solid above the cutter (e.g. a wall above a roof)',
  },
  {
    key: 'subtract-down',
    operation: 'subtract',
    extrude: 'down',
    label: 'Subtract ↓',
    short: '↓ Down',
    title: 'Cut away everything of this solid below the cutter',
  },
  { key: 'union', operation: 'union', label: 'Union', title: 'Merge the other solid into this one' },
  { key: 'intersect', operation: 'intersect', label: 'Intersect', title: 'Keep only where the two solids overlap' },
];
const opKey = (op: { operation: SolidOperation; extrude?: SolidOpExtrude }): string =>
  SOLID_OPS.find((o) => o.operation === op.operation && o.extrude === op.extrude)?.key ?? op.operation;

/** One line for a failed boolean chain: what went wrong, and that the body shows uncut. */
const booleanFailureLine = (
  status: Extract<BooleanStatus, { state: 'failed' }>,
  operandName: (id: string) => string,
): string => {
  const who = status.operandId ? ` (${operandName(status.operandId)})` : '';
  const why: Record<typeof status.reason, string> = {
    'pinched-rim': 'a terrain hole touches its edge or another hole',
    'not-closed': 'a terrain surface could not be closed into a solid',
    'far-from-origin': 'the terrain lies too far from the origin',
    'engine-error': 'the cut could not be computed',
    'operand-error': 'an operand could not be built',
  };
  return `Cut failed${who}: ${why[status.reason]}. Showing the uncut body.`;
};

/**
 * The solid operations already on a target: change each one's operation or
 * remove it, plus the failed-cut line and the "also cuts another solid" note.
 * Shared by the palette's {@link SolidOpActions} and the wall's Solid
 * operations card in Properties (the wall palette holds verbs only).
 * `card` (that card): operand name first, then the operation, then an
 * icon-only remove, so the row fits 220px.
 */
export const SolidOpList = ({ targetId, card = false }: { targetId: string; card?: boolean }) => {
  const model = useStore((s) => s.model);
  const changeSolidOpOperation = useStore((s) => s.changeSolidOpOperation);
  const removeSolidOp = useStore((s) => s.removeSolidOp);

  const ops = solidOpsForTarget(model, targetId);
  const actsAsOperator = isOperator(model, targetId);
  const operandName = (id: string) =>
    model.extrusions[id]?.name ??
    model.walls[id]?.name ??
    model.terrains[id]?.name ??
    model.revolves[id]?.name ??
    model.sweeps[id]?.name ??
    model.lofts[id]?.name ??
    model.structuralMembers?.[id]?.name ??
    id;
  // Re-read the status once the CSG engine finishes loading (it starts 'pending').
  const [, setEngineTick] = useState(0);
  useEffect(() => onBooleanEngineReady(() => setEngineTick((n) => n + 1)), []);
  const status = ops.length > 0 ? booleanStatus(model, targetId) : null;

  return (
    <>
      {ops.map((op) => (
        <div key={op.id} className={card ? 'solid-op-row solid-op-card' : 'palette-row solid-op-row'}>
          {card && (
            <span className="solid-op-name" title={op.operatorIds.map(operandName).join(', ')}>
              {op.operatorIds.map(operandName).join(', ')}
            </span>
          )}
          <select
            value={opKey(op)}
            aria-label={`Operation with ${op.operatorIds.map(operandName).join(', ')}`}
            onChange={(e) => {
              const o = SOLID_OPS.find((x) => x.key === e.target.value);
              if (o) changeSolidOpOperation(op.id, o.operation, o.extrude);
            }}
          >
            {SOLID_OPS.map((o) => (
              <option
                key={o.key}
                value={o.key}
                // A terrain operator cannot be added with Union (a site-sized block of earth).
                disabled={o.operation === 'union' && op.operatorIds.some((id) => id in model.terrains)}
              >
                {o.label}
              </option>
            ))}
          </select>
          {card ? (
            <button
              type="button"
              className="solid-op-remove"
              aria-label="Remove"
              title="Remove this operation"
              onClick={() => removeSolidOp(op.id)}
            >
              <Icon name="close" size={13} />
            </button>
          ) : (
            <>
              <span className="palette-note">{op.operatorIds.map(operandName).join(', ')}</span>
              <button className="palette-action danger" onClick={() => removeSolidOp(op.id)}>
                Remove
              </button>
            </>
          )}
        </div>
      ))}
      {status?.state === 'failed' && (
        <div className="palette-note warn">{booleanFailureLine(status, operandName)}</div>
      )}
      {actsAsOperator && <div className="palette-note">Also cuts another solid.</div>}
    </>
  );
};

/** The five solid operations a palette can start (each arms "then click the cutter"). */
export const SOLID_OP_CHOICES = SOLID_OPS;

export const SolidOpActions = ({ targetId }: { targetId: string }) => {
  const beginSolidOp = useStore((s) => s.beginSolidOp);
  return (
    <>
      <div className="palette-label">Solid operations</div>
      {/* Subtractions on one row (plain, extended up, extended down), the rest below. */}
      {[SOLID_OPS.filter((o) => o.operation === 'subtract'), SOLID_OPS.filter((o) => o.operation !== 'subtract')].map(
        (row, i) => (
          <div key={i} className="palette-row">
            {row.map((o) => (
              <button
                key={o.key}
                className="palette-action"
                title={o.title}
                onClick={() => beginSolidOp(o.operation, targetId, o.extrude)}
              >
                {o.short ?? o.label}
              </button>
            ))}
          </div>
        ),
      )}
      <div className="palette-note">Then click a solid or terrain to cut with.</div>
      <SolidOpList targetId={targetId} />
    </>
  );
};
