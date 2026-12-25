/** Right-hand inspector: the documentation Navigator (Project / Views /
 *  Sheets / Issues, S4) fills the column. The References panel that sat under
 *  it is retired (Dev Note 29b1670f): a 2D drawing's row in the Navigator
 *  places PDF pages, images and DXF drawings, its underlays list under it, and
 *  a selected underlay shows its values in Properties and its verbs on its
 *  palette. The trace is a view setting (v72), edited in the View settings
 *  card. The Selection summary is shown only in a revolve editor Space.
 *  Pens / Materials / Parameters / Links / Layers moved to the Options menu's
 *  floating windows; Sheets moved into the Navigator (+ a floating Sheets window
 *  via the section cog); the Extrusions and Terrain list views were dropped
 *  (those elements are reached via the Navigator + canvas selection + Properties);
 *  Dev Notes moved to its own floating window (Window ▸ Dev Notes…).
 *
 *  Inside a revolve editor Space the project panels swap for the dedicated
 *  revolve skin (sections + angle/target + place) — only Selection stays, since
 *  that's how a picked section's material/fillets are edited. */

import { useStore } from '@state/store';
import { DocNavigator } from './navigator/DocNavigator';
import { RevolveNavigatorPanel } from './panels/RevolveNavigatorPanel';
import { ObjectEditorPanel } from './panels/ObjectEditorPanel';
import { SelectionPanel } from './panels/SelectionPanel';

export const SidePanel = () => {
  const isRevolveSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);
  const isObjectSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.object);

  if (isRevolveSpace) {
    return (
      <aside className="side-panel">
        <RevolveNavigatorPanel />
        <SelectionPanel />
      </aside>
    );
  }
  return (
    <aside className="side-panel side-panel-split">
      {/* An object editor is a full modelling space: keep the project Navigator
          and add the object-composition controls above it. */}
      {isObjectSpace && <ObjectEditorPanel />}
      <div className="side-nav-pane">
        <DocNavigator />
      </div>
    </aside>
  );
};
