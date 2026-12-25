import { useEffect, useRef, useState } from 'react';
import { viewOf } from '@core/index';
import type { ReactNode } from 'react';
import { useStore } from '@state/store';
import { Icon } from '../Icon';
import type { IconName } from '../Icon';
import { SOLID_OP_CHOICES } from './shared';
import { hasStackSelection } from '@state/slices/stackSelection';

/**
 * Icon controls shared by every action palette (the wall palette's pill look,
 * picked 2026-11-11, extended to the other palettes from 2026-11-14). A palette
 * is one or two `PalRow`s of `PalBtn` pills; the destructive action is a
 * `PalDelete` pushed to the right end by a `PalFill`. Every button carries its
 * verb as `aria-label` and its explanation as the native tooltip, since the
 * icon replaces the text.
 */
export const PalRow = ({ children }: { children: ReactNode }) => <div className="pal-row">{children}</div>;

export const PalFill = () => <span className="pal-fill" />;

/** A bordered group of buttons that read as one control, e.g. [Move | + | ++]. */
export const PalPill = ({ children }: { children: ReactNode }) => <div className="pal-pill">{children}</div>;

/** One icon button on its own pill. `title` defaults to the label. */
export const PalBtn = ({
  icon,
  label,
  title,
  onClick,
  disabled,
  active,
}: {
  icon: IconName;
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}) => (
  <div className="pal-pill">
    <button
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      className={active ? 'open' : undefined}
      onClick={onClick}
    >
      <Icon name={icon} size={15} />
    </button>
  </div>
);

/** The red bin at the right end of a row. */
export const PalDelete = ({
  label,
  title,
  onClick,
  disabled,
}: {
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
}) => (
  <button className="pal-del" aria-label={label} title={title ?? label} disabled={disabled} onClick={onClick}>
    <Icon name="delete" size={15} />
  </button>
);

/**
 * Move / Rotate / Mirror of the current selection, each with `+` (on a copy) and,
 * for Move and Rotate, `++` (copies until Esc). The wall palette's first row.
 */
export const TransformPills = () => {
  const startSelectionMove = useStore((s) => s.startSelectionMove);
  const startSelectionRotate = useStore((s) => s.startSelectionRotate);
  const startSelectionMirror = useStore((s) => s.startSelectionMirror);
  return (
    <PalRow>
      <PalPill>
        <button aria-label="Move" title="Move (Ctrl+D)" onClick={() => startSelectionMove(undefined, false)}>
          <Icon name="move" size={15} />
        </button>
        <button className="mod" aria-label="Move a copy" title="Move a copy" onClick={() => startSelectionMove(undefined, true)}>
          +
        </button>
        <button
          className="mod"
          aria-label="Move copies"
          title="Move copies until Esc"
          onClick={() => startSelectionMove(undefined, true, true)}
        >
          ++
        </button>
      </PalPill>
      <PalPill>
        <button aria-label="Rotate" title="Rotate (Ctrl+E)" onClick={() => startSelectionRotate(undefined, false)}>
          <Icon name="rotate" size={15} />
        </button>
        <button className="mod" aria-label="Rotate a copy" title="Rotate a copy" onClick={() => startSelectionRotate(undefined, true)}>
          +
        </button>
        <button
          className="mod"
          aria-label="Rotate copies"
          title="Rotate copies until Esc"
          onClick={() => startSelectionRotate(undefined, true, true)}
        >
          ++
        </button>
      </PalPill>
      <PalPill>
        <button aria-label="Mirror" title="Mirror (Ctrl+M)" onClick={() => startSelectionMirror(undefined, false)}>
          <Icon name="mirror" size={15} />
        </button>
        <button className="mod" aria-label="Mirror a copy" title="Mirror a copy" onClick={() => startSelectionMirror(undefined, true)}>
          +
        </button>
      </PalPill>
    </PalRow>
  );
};

/**
 * Hide / unhide in the active view, as a pill. Same rule as `HideInViewAction`
 * (shared.tsx): shown only while a view is active; with `entityId` it reflects
 * that entity, without it it hides the current selection.
 */
export const HideInViewPill = ({ entityId }: { entityId?: string }) => {
  const activeViewId = useStore((s) => s.activeViewId);
  const hiddenHere = useStore((s) =>
    entityId && s.activeViewId ? !!viewOf(s, s.activeViewId)?.overrides?.byEntity?.[entityId]?.hidden : false,
  );
  const hideSelectionInView = useStore((s) => s.hideSelectionInView);
  const unhideEntityInView = useStore((s) => s.unhideEntityInView);
  if (!activeViewId) return null;
  return hiddenHere ? (
    <PalBtn icon="show" label="Unhide in view" onClick={() => unhideEntityInView(entityId!)} />
  ) : (
    <PalBtn
      icon="hide"
      label="Hide in view"
      title="Hide in the active view only (the status bar's Show hidden reveals it again)"
      onClick={hideSelectionInView}
    />
  );
};

/**
 * The "Solid operations" dropdown pill (the wall palette's, shared): pick an
 * operation, then click the cutter in the model.
 */
export const SolidOpsPill = ({ targetId }: { targetId: string }) => {
  const beginSolidOp = useStore((s) => s.beginSolidOp);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close the menu on a click outside it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  return (
    <div className="pal-pill wall-pal-ops" ref={ref}>
      <button
        aria-label="Solid operations"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Solid operations"
        className={open ? 'open' : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="solidOp" size={15} />
        <Icon name="caretDown" size={10} />
      </button>
      {open && (
        <div className="wall-pal-menu" role="menu">
          {SOLID_OP_CHOICES.map((o) => (
            <button
              key={o.key}
              role="menuitem"
              title={o.title}
              onClick={() => {
                setOpen(false);
                beginSolidOp(o.operation, targetId, o.extrude);
              }}
            >
              {o.label}
            </button>
          ))}
          <div className="wall-pal-menu-note">Then click a solid or terrain to cut with.</div>
        </div>
      )}
    </div>
  );
};

const ORDER_BUTTONS = [
  { op: 'front', icon: 'toFront', label: 'Bring to Front', keys: 'Ctrl+Shift+]' },
  { op: 'forward', icon: 'forward', label: 'Bring Forward', keys: 'Ctrl+]' },
  { op: 'backward', icon: 'backward', label: 'Send Backward', keys: 'Ctrl+[' },
  { op: 'back', icon: 'toBack', label: 'Send to Back', keys: 'Ctrl+Shift+[' },
] as const;

/**
 * Display order (v106): Bring to Front, Forward, Backward and Send to Back of
 * the selected polylines, filled regions, text and dimensions, as one pill.
 * Nothing when the selection has none of them (or a group is open).
 */
export const OrderPill = () => {
  const show = useStore(hasStackSelection);
  const reorderSelection = useStore((s) => s.reorderSelection);
  if (!show) return null;
  return (
    <PalPill>
      {ORDER_BUTTONS.map((b) => (
        <button key={b.op} aria-label={b.label} title={`${b.label} (${b.keys})`} onClick={() => reorderSelection(b.op)}>
          <Icon name={b.icon} size={15} />
        </button>
      ))}
    </PalPill>
  );
};
