/**
 * The prompt a refused stale save opens (G36): someone saved the project after
 * this tab opened it, so nothing was written. Reload replaces the canvas with
 * the newest save; Save as copy keeps this tab's work as a new project (in dev,
 * a new dev save file); Cancel leaves the canvas as it is, unsaved.
 */
import type { SaveConflict } from '@state/saveProject';

export const SaveConflictDialog = ({
  conflict,
  busy,
  onReload,
  onCopy,
  onCancel,
}: {
  conflict: SaveConflict;
  busy: boolean;
  onReload: () => void;
  onCopy: () => void;
  onCancel: () => void;
}) => (
  <div className="cmd-palette-backdrop" onPointerDown={busy ? undefined : onCancel}>
    <div
      className="shortcuts-sheet save-conflict"
      role="alertdialog"
      aria-label="Newer save on the server"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="shortcuts-head">Newer save on the server</div>
      <div className="save-conflict-text">
        v{conflict.current} was saved after this tab opened v{conflict.base}. Nothing was saved. Reload drops this tab's
        edits; Save as copy keeps them separately.
      </div>
      <div className="save-conflict-actions">
        <button className="tool-btn" disabled={busy} onClick={onReload}>
          Reload v{conflict.current}
        </button>
        <button className="tool-btn" disabled={busy} onClick={onCopy}>
          Save as copy
        </button>
        <button className="tool-btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  </div>
);
