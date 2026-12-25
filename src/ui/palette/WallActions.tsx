import { useEffect, useRef, useState } from 'react';
import { useStore } from '@state/store';
import { solidOpsForTarget } from '@core/index';
import type { PaletteState } from '@state/store';
import { Icon } from '../Icon';
import { SOLID_OP_CHOICES } from './shared';
import { OffsetControls, OffsetBtn } from './OffsetControls';
import { PalHead } from './PalHead';

/**
 * Wall palette: verbs only (design options round 3, option 4, picked 2026-11-11).
 * Every value of the wall (thickness and its binding, justification, height,
 * base offset, the existing solid operations) is edited in Properties
 * (panels/WallProperties.tsx). Two rows of pill controls:
 *   [Move | + | ++]  [Rotate | + | ++]  [Mirror | +]
 *   [Link]  [Select connected]  [Solid ops v]   [Delete]
 * `+` runs the transform on a copy, `++` keeps placing copies until Esc.
 * Link is the two-way glue to a segment of another wall (`beginGlueWall`).
 */
export const WallActions = ({ palette }: { palette: PaletteState }) => {
  const wallId = palette.target.kind === 'wall' ? palette.target.id : '';
  const model = useStore((s) => s.model);
  const startSelectionMove = useStore((s) => s.startSelectionMove);
  const startSelectionRotate = useStore((s) => s.startSelectionRotate);
  const startSelectionMirror = useStore((s) => s.startSelectionMirror);
  const deleteWall = useStore((s) => s.deleteWall);
  const beginGlueWall = useStore((s) => s.beginGlueWall);
  const selectConnectedWalls = useStore((s) => s.selectConnectedWalls);
  const beginSolidOp = useStore((s) => s.beginSolidOp);
  const offsetting = useStore((s) => s.offset?.target.kind === 'wall' && s.offset.target.id === wallId);
  const [opsOpen, setOpsOpen] = useState(false);
  const opsRef = useRef<HTMLDivElement>(null);

  // Close the solid-op menu on a click outside it.
  useEffect(() => {
    if (!opsOpen) return;
    const onDown = (e: PointerEvent) => {
      if (opsRef.current && !opsRef.current.contains(e.target as Node)) setOpsOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [opsOpen]);

  const wall = model.walls[wallId];
  if (!wall) return null;
  if (offsetting) return <OffsetControls />;
  const opCount = solidOpsForTarget(model, wallId).length;

  return (
    <div className="palette-body wall-pal">
      <PalHead>
        <span className="palette-title">{wall.name}</span>
        <span
          className="wall-pal-info"
          tabIndex={0}
          title="Click a baseline node to move it (the walls joined there follow; hold Alt on the final click to detach). Click a node or segment for add / delete."
          aria-label="Baseline nodes help"
        >
          <Icon name="info" size={13} />
        </span>
      </PalHead>

      <div className="pal-row">
        <div className="pal-pill">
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
        </div>
        <div className="pal-pill">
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
        </div>
        <div className="pal-pill">
          <button aria-label="Mirror" title="Mirror (Ctrl+M)" onClick={() => startSelectionMirror(undefined, false)}>
            <Icon name="mirror" size={15} />
          </button>
          <button
            className="mod"
            aria-label="Mirror a copy"
            title="Mirror a copy (flips justification to keep the band on the same side)"
            onClick={() => startSelectionMirror(undefined, true)}
          >
            +
          </button>
        </div>
      </div>

      <div className="pal-row">
        <div className="pal-pill">
          <button
            aria-label="Link"
            title="Link to a segment of another wall (two-way: either wall drives the other)"
            onClick={() => beginGlueWall(wallId)}
          >
            <Icon name="link" size={15} />
          </button>
        </div>
        <div className="pal-pill">
          <button
            aria-label="Select connected"
            title="Select connected: every wall joined end to end with this one (also right-click a wall)"
            onClick={() => selectConnectedWalls(wallId)}
          >
            <Icon name="wall" size={15} />
          </button>
        </div>
        <OffsetBtn target={{ kind: 'wall', id: wallId }} />
        <div className="pal-pill wall-pal-ops" ref={opsRef}>
          <button
            aria-label="Solid operations"
            aria-haspopup="menu"
            aria-expanded={opsOpen}
            title="Solid operations"
            className={opsOpen ? 'open' : undefined}
            onClick={() => setOpsOpen((o) => !o)}
          >
            <Icon name="solidOp" size={15} />
            <Icon name="caretDown" size={10} />
          </button>
          {opsOpen && (
            <div className="wall-pal-menu" role="menu">
              {SOLID_OP_CHOICES.map((o) => (
                <button
                  key={o.key}
                  role="menuitem"
                  title={o.title}
                  onClick={() => {
                    setOpsOpen(false);
                    beginSolidOp(o.operation, wallId, o.extrude);
                  }}
                >
                  {o.label}
                </button>
              ))}
              <div className="wall-pal-menu-note">Then click the cutter solid.</div>
            </div>
          )}
        </div>
        <span className="pal-fill" />
        <button className="pal-del" aria-label="Delete wall" title="Delete wall (Del)" onClick={() => deleteWall(wallId)}>
          <Icon name="delete" size={15} />
        </button>
      </div>

      {opCount > 0 && (
        <div className="wall-pal-foot">
          {opCount} solid op{opCount === 1 ? '' : 's'} in Properties
        </div>
      )}
    </div>
  );
};
