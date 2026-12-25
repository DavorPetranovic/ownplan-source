/**
 * Project tab action row (S4, UI-21): `+ New ▾` with the sources and presets
 * this build can make (Storey, Section, 2D drawing, View preset, Layer
 * preset). Storey settings open from the Storeys box's or any storey's
 * right-click menu. The rows themselves come from `projectNodes` (navModel.ts).
 */
import { SCHEDULE_PRESETS, schedulePresetCounts } from '@core/index';
import { useStore } from '@state/store';
import '@state/slices/openingCatalog'; // registers the door and window catalog with the store
import { useDisplayPrefs } from '@state/displayPrefs';
import { freshName, newViewPresetFromScreen, notePresetCreated, openTarget } from './navActions';
import type { MenuLine, NavShell } from './DocNavigator';
import type { ReactNode } from 'react';
import { VIEWS_PRESETS_KEY } from './navModel';
import { NavIcon } from './navIcons';

const st = () => useStore.getState();

/**
 * + New > View preset, shared by the Project and Views tabs. Both list the
 * presets: the new row shows in the tab the user is in (the Views tab's View
 * presets box, else the Project tab's Presets), and the preset dialog opens on
 * it, where the name is typed.
 */
export const viewPresetItem = (shell: NavShell, where: 'project' | 'views' = 'project') => ({
  label: 'View preset',
  title: 'From what the canvas shows now',
  onClick: () => {
    const id = newViewPresetFromScreen();
    if (!id) return;
    notePresetCreated(id);
    const prefs = useDisplayPrefs.getState();
    if (where === 'project' && prefs.navTab !== 'project') prefs.setNavTab('project');
    const expand = where === 'views' ? [VIEWS_PRESETS_KEY] : ['p:presets', 'pk:vpresets'];
    shell.afterCreate(`vpreset:${id}`, expand, { rename: false });
    st().openPresetEditor(id);
  },
});

/**
 * + New > Schedule ›: the schedule types, grouped, each with how many rows it
 * would list now. A pick creates the schedule under the type's name, opens
 * it and starts its rename (create and rename are one undo step).
 */
const scheduleTypeItems = (shell: NavShell): MenuLine[] => {
  const counts = schedulePresetCounts(shell.host);
  const lines: MenuLine[] = [];
  SCHEDULE_PRESETS.forEach((p, i) => {
    if (i > 0 && SCHEDULE_PRESETS[i - 1].group !== p.group) lines.push({ sep: true });
    const n = counts[p.id];
    lines.push({
      label: p.label,
      title: p.title,
      datum: n !== undefined ? String(n) : undefined,
      onClick: () => {
        st().ensureHostActive();
        const id = st().addProjectSchedule(p.start(), p.name);
        if (!id) return;
        openTarget({ t: 'schedule', id });
        shell.afterCreate(`sched:${id}`, ['p:src', 'pk:schedules']);
      },
    });
  });
  return lines;
};

export const ProjectActions = ({ shell, search }: { shell: NavShell; search: ReactNode }) => {
  const host = shell.host;
  const newItems = (anchor: Element): MenuLine[] => [
    {
      label: 'Storey',
      onClick: () => {
        st().ensureHostActive();
        const id = st().addLevel();
        openTarget({ t: 'storey', id });
        shell.afterCreate(`storey:${id}`, ['p:src', 'pk:storeys']);
      },
    },
    {
      label: 'Section',
      title: 'Place a section line: two clicks in the plan',
      onClick: () => {
        openTarget({ t: 'storey', id: st().activeLevelId });
        st().startSectionLine();
      },
    },
    {
      label: 'Elevations',
      title: 'North, East, South and West elevations around the building',
      onClick: () => {
        st().ensureHostActive();
        const ids = st().createElevations();
        if (ids.length) shell.afterCreate(`section:${ids[0]}`, ['p:src', 'pk:elevations'], { rename: false });
      },
    },
    {
      label: 'Interior elevation',
      title: 'Click inside the room, then toward the wall to look at',
      onClick: () => {
        openTarget({ t: 'storey', id: st().activeLevelId });
        st().startInteriorElevation();
      },
    },
    {
      label: '2D drawing',
      onClick: () => {
        const id = st().addItem('drawing-2d');
        shell.afterCreate(`drawing:${id}`, ['p:src', 'pk:drawings']);
      },
    },
    {
      label: 'Schedule ›',
      title: 'Start a schedule from a type',
      onClick: () => shell.openNew(anchor, scheduleTypeItems(shell), 'New schedule'),
    },
    {
      label: 'Object',
      title: 'A new object definition: compose primitives into one placeable object',
      onClick: () => {
        st().ensureHostActive();
        const id = st().addObjectSpace();
        shell.afterCreate(`def:${id}`, ['p:contents', 'pk:objects'], { rename: false });
      },
    },
    {
      label: 'Revolve object',
      title: 'A new object definition whose regions revolve around the vertical axis',
      onClick: () => {
        st().ensureHostActive();
        const id = st().addRevolveSpace();
        shell.afterCreate(`def:${id}`, ['p:contents', 'pk:objects'], { rename: false });
      },
    },
    {
      label: 'Starter doors and windows',
      title: 'A hinged door, a fixed window and a casement window as editable objects; the Door and Window tools use them',
      onClick: () => {
        st().addStarterOpeningLibrary();
      },
    },
    {
      label: 'Door and window demo',
      title: 'A 6 x 4 m room with one door and three windows of the starter types',
      onClick: () => {
        st().insertOpeningDemo();
      },
    },
    {
      label: 'Door and window catalog demo',
      title: 'Every catalog door and window as an editable object, placed on four demo walls',
      onClick: () => {
        st().insertCatalogDemo();
      },
    },
    { sep: true as const },
    viewPresetItem(shell),
    {
      label: 'Layer preset',
      title: 'From the layers shown now',
      onClick: () => {
        const name = freshName('Layer preset', Object.values(host.layerPresets).map((p) => p.name));
        st().ensureHostActive();
        const s = st();
        const id = s.addLayerPreset(name, Object.keys(s.hiddenLayerIds).filter((k) => s.hiddenLayerIds[k]));
        if (id) shell.afterCreate(`lpreset:${id}`, ['p:presets', 'pk:lpresets']);
      },
    },
  ];
  return (
    <>
      {/* Top row: the filter, and the tab's New on its right (Dev Note 2026-11-10). */}
      <div className="dn-act dn-top">
        {search}
        <button
          type="button"
          className={`dn-btn${shell.newOpen ? ' on' : ''}`}
          aria-haspopup="menu"
          onClick={(e) => shell.openNew(e.currentTarget, newItems(e.currentTarget))}
        >
          <NavIcon name="plus" size={14} />
          New
          <NavIcon name="chevd" size={10} />
        </button>
      </div>
    </>
  );
};
