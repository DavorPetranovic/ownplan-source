/**
 * Floating **Pens** editor (Options ▸ Pens). Defines + edits the pen table —
 * colour + plotted weight (mm) — and assigns a pen to the current selection.
 * Line type is no longer part of a pen: it's a separate element attribute set
 * from the selection properties panel. The authored pen drives the WYSIWYG
 * screen weight + the vector export.
 */
import { useStore } from '@state/store';
import { FloatingPalette } from '../FloatingPalette';
import { NumberInput } from '../NumberInput';
import { GestureColor } from '../GestureInput';

export const PensWindow = ({ onClose }: { onClose: () => void }) => {
  const pens = useStore((s) => s.model.pens);
  const addPen = useStore((s) => s.addPen);
  const updatePen = useStore((s) => s.updatePen);
  const deletePen = useStore((s) => s.deletePen);
  const assignPenToSelection = useStore((s) => s.assignPenToSelection);
  const hasSelection = useStore((s) => s.selectedEdgeIds.length > 0 || s.selectedExtrusionId !== null);

  return (
    <FloatingPalette
      title="Pens"
      storageKey="cadd.pensWindow.rect"
      defaultRect={{ x: 360, y: 140, w: 320, h: 320 }}
      onClose={onClose}
    >
      {Object.values(pens).map((pen) => (
        <div className="pen-row" key={pen.id}>
          <GestureColor
            gestureKey={`pen-color:${pen.id}`}
            className="pen-swatch"
            value={pen.color}
            title="Pen colour"
            onValue={(v) => updatePen(pen.id, { color: v })}
          />
          <input
            key={pen.name}
            className="space-name"
            defaultValue={pen.name}
            title="Pen name"
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== pen.name) updatePen(pen.id, { name: v });
              else e.target.value = pen.name;
            }}
          />
          <NumberInput
            className="pen-weight"
            step={0.05}
            min={0}
            value={pen.weight}
            title="Plotted weight (mm)"
            onCommit={(v) => updatePen(pen.id, { weight: Math.max(0, v) })}
          />
          <button
            className="param-add-btn"
            disabled={!hasSelection}
            title="Assign this pen to the current selection"
            onClick={() => assignPenToSelection(pen.id)}
          >
            ←sel
          </button>
          <button className="param-del danger" title="Delete pen" onClick={() => deletePen(pen.id)}>
            {'×'}
          </button>
        </div>
      ))}
      <div className="pen-row pen-add">
        <button
          className="param-add-btn"
          disabled={!hasSelection}
          title="Clear the pen on the selection (back to ByLayer)"
          onClick={() => assignPenToSelection(null)}
        >
          ByLayer ←sel
        </button>
        <button className="param-add-btn" onClick={() => addPen()} title="Add a pen">
          + Pen
        </button>
      </div>
    </FloatingPalette>
  );
};
