/**
 * Floating **Window layouts** window (Window ▸ Window layouts…). A saved layout
 * (stored as a viewspace) is a named snapshot of the window arrangement: the
 * view tiles, the Properties
 * panel on/off, and which Resources windows are open. This palette lists the
 * saved ones (apply / rename / delete) and saves the current arrangement. Saved
 * viewspaces persist in localStorage. Drag/resize/persist chrome comes from
 * FloatingPalette.
 */
import { useStore } from '@state/store';
import { FloatingPalette } from '../FloatingPalette';
import { defaultLayoutName } from '../commands/appCommands';
import { layoutDisplayName } from '@state/slices/viewspaces';

const LAYOUT_LABEL: Record<string, string> = {
  '2d': '2D',
  '3d': '3D',
  'split-h': 'Split ⬍',
  'split-v': 'Split ⬌',
};

export const ViewspacesPanel = ({ onClose }: { onClose: () => void }) => {
  const viewspaces = useStore((s) => s.viewspaces);
  const viewspaceOrder = useStore((s) => s.viewspaceOrder);
  const saveViewspace = useStore((s) => s.saveViewspace);
  const applyViewspace = useStore((s) => s.applyViewspace);
  const renameViewspace = useStore((s) => s.renameViewspace);
  const deleteViewspace = useStore((s) => s.deleteViewspace);

  return (
    <FloatingPalette
      title="Window layouts"
      storageKey="cadd.viewspaces.rect"
      defaultRect={{ x: 340, y: 130, w: 300, h: 300 }}
      onClose={onClose}
    >
      {viewspaceOrder.length === 0 && (
        <p className="muted small">
          No saved layouts yet. Arrange the window (tiles, panels, windows) and save it.
        </p>
      )}
      {viewspaceOrder.map((id) => {
        const vs = viewspaces[id];
        if (!vs) return null;
        const name = layoutDisplayName(vs.name);
        return (
          <div className="space-row" key={id}>
            <input
              key={name}
              className="space-name"
              defaultValue={name}
              title="Rename layout"
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== name) renameViewspace(id, v);
                else e.target.value = name;
              }}
            />
            <span className="muted small vs-count" title="Captured tile arrangement">
              {vs.tiles && Object.keys(vs.tiles.tiles).length > 2
                ? `${Object.keys(vs.tiles.tiles).length} tiles`
                : LAYOUT_LABEL[vs.layout] ?? vs.layout}
            </span>
            <button
              className="param-add-btn"
              title="Apply this window arrangement"
              onClick={() => applyViewspace(id)}
            >
              Apply
            </button>
            <button className="param-del danger" title="Delete layout" onClick={() => deleteViewspace(id)}>
              {'×'}
            </button>
          </div>
        );
      })}
      <div className="space-row space-add">
        <button className="param-add-btn" onClick={() => saveViewspace(defaultLayoutName(viewspaceOrder.length))} title="Save the current window arrangement">
          + Save current arrangement
        </button>
      </div>
    </FloatingPalette>
  );
};
