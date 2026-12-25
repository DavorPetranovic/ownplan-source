/**
 * Navigator skin for a **revolve editor** Space. When the active Space has
 * `Space.revolve`, the side panel swaps the whole project Navigator for this
 * dedicated view: the editor's name, its Sections (one per drawn Region — click
 * to select, then edit material/fillets in the Selection panel as usual), the
 * sweep angle + target settings, and the Place / delete actions (the way back
 * is the item bar's back crumb, M7 A).
 * Revolve editors are hidden from the normal Spaces list (they're tools, not
 * project pages) and are re-entered via the Navigator's "Editors" group.
 */
import { useStore } from '@state/store';
import { CommandButton } from '@ui/commands';
import { CollapsibleSection } from '../CollapsibleSection';
import { NavRow } from './NavRow';
import { NumberInput } from '../NumberInput';
import { EditorVariablesSection } from './VariablesSection';

export const RevolveNavigatorPanel = () => {
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const extrusions = useStore((s) => s.model.extrusions);
  const materials = useStore((s) => s.model.materials);
  const selectedExtrusionId = useStore((s) => s.selectedExtrusionId);
  const multiSelection = useStore((s) => s.multiSelection);
  const toggleInSelection = useStore((s) => s.toggleInSelection);
  const renameSpace = useStore((s) => s.renameSpace);
  const setSpaceRevolveAngle = useStore((s) => s.setSpaceRevolveAngle);
  const setSpaceRevolveTarget = useStore((s) => s.setSpaceRevolveTarget);
  const deleteSpace = useStore((s) => s.deleteSpace);

  const space = spaces[activeSpaceId];
  if (!space?.revolve) return null; // SidePanel gates on this; belt and braces

  const sections = Object.values(extrusions); // creation order = section order
  const targets = spaceOrder.filter(
    (sid) => sid !== activeSpaceId && spaces[sid] && !spaces[sid].revolve && !spaces[sid].profile && !spaces[sid].master,
  );
  const targetId =
    space.revolve.targetSpaceId && spaces[space.revolve.targetSpaceId] ? space.revolve.targetSpaceId : '';
  const isSelected = (id: string) =>
    selectedExtrusionId === id || multiSelection.some((r) => r.kind === 'extrusion' && r.id === id);

  return (
    <CollapsibleSection title="Revolve Editor">
      <div className="revolve-nav-name">
        <span className="nav-icon">◑</span>
        <input
          key={space.name}
          className="space-name"
          type="text"
          defaultValue={space.name}
          title="Rename this revolve editor"
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== space.name) renameSpace(activeSpaceId, v);
            else e.target.value = space.name;
          }}
        />
      </div>
      <div className="nav-section" style={{ paddingLeft: 8 }}>Sections</div>
      {sections.length === 0 && (
        <p className="muted small revolve-nav-hint">
          Draw a Region beside the axis (x = 0): x is the radius, y the height. It revolves live in 3D.
        </p>
      )}
      {sections.map((ex) => {
        const matName = ex.materialId ? materials[ex.materialId]?.name : undefined;
        return (
          <NavRow
            key={ex.id}
            label={matName ? `${ex.name} · ${matName}` : ex.name}
            depth={1}
            icon="▰"
            active={isSelected(ex.id)}
            onClick={() => toggleInSelection({ kind: 'extrusion', id: ex.id })}
          />
        );
      })}
      {/* Model-scoped variables (v48): local to the whole revolve, always
          visible while the editor is open — one variable can drive several
          regions/links, wired up from each item's properties. */}
      <div className="nav-section" style={{ paddingLeft: 8 }}>Variables</div>
      <div className="revolve-nav-variables">
        <EditorVariablesSection />
      </div>
      <div className="nav-section" style={{ paddingLeft: 8 }}>Settings</div>
      <div className="revolve-nav-controls">
        <label title="Sweep angle for the revolve preview and the placed solid">
          ↻
          <NumberInput
            min={1}
            max={360}
            value={Math.round(space.revolve.sweepAngleDeg)}
            exact={space.revolve.sweepAngleDeg}
            onCommit={(v) => setSpaceRevolveAngle(activeSpaceId, v)}
          />
          °
        </label>
        <select
          className="space-kind"
          value={targetId}
          title="Model that Place Revolve commits into"
          onChange={(e) => setSpaceRevolveTarget(activeSpaceId, e.target.value)}
        >
          <option value="" disabled>
            place into…
          </option>
          {targets.map((sid) => (
            <option key={sid} value={sid}>
              → {spaces[sid].name}
            </option>
          ))}
        </select>
      </div>
      <div className="revolve-nav-actions">
        <CommandButton commandId="solid.placeRevolve" />
        <button
          className="tool-btn revolve-nav-delete"
          disabled={spaceOrder.length <= 1}
          title="Delete this revolve editor and its sections"
          onClick={() => deleteSpace(activeSpaceId)}
        >
          Delete editor
        </button>
      </div>
    </CollapsibleSection>
  );
};
