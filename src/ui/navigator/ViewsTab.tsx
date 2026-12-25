/**
 * Views tab action row (S4, UI-21 / UI-25): `+ New ▾` (Folder, Copy of the
 * open view, View preset, and with plan and 3D tiles both showing a 3D view
 * from the 3D tile), the Placed chip, Settings (expand every visible view's settings), and
 * the primary button, Save view (the focused tile's view: its plan, or its 3D
 * view when a 3D tile has focus). The rows (folders,
 * views under kind headings, options blocks, inheritance marks, the View
 * presets box) come from
 * `viewsNodes` (navModel.ts).
 */
import { captureCamera, captureCamera3d } from '@render/cameraBridge';
import { useStore, isHostActive } from '@state/store';
import { itemKindOfSpace, viewOf } from '@core/index';
import { primaryTile } from '@state/tileLayout';
import { duplicateTarget, freshName, openViewId } from './navActions';
import type { NavShell } from './DocNavigator';
import type { ReactNode } from 'react';
import { NavIcon } from './navIcons';
import { ChipButtons } from './SheetsTab';
import { viewPresetItem } from './ProjectTab';

const st = () => useStore.getState();

export const ViewsActions = ({ shell, search }: { shell: NavShell; search: ReactNode }) => {
  const onModel = useStore(isHostActive);
  // A 2D drawing saves its own plan views (OM-03 A); it has no 3D (itemHas3D).
  const inDrawing = useStore((s) => itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'drawing-2d');
  const sheetOpen = useStore((s) => !!s.activeSheetId);
  const host = shell.host;
  const open = useStore(() => openViewId());
  const openName = open ? host.views[open]?.name : undefined;
  // Plan and 3D tiles both on screen: + New offers the 3D tile's view too.
  const split = useStore((s) => !!primaryTile(s.tiles, '2d') && !!primaryTile(s.tiles, '3d'));
  const focused3d = useStore((s) => s.tiles.tiles[s.tiles.focusedTileId]?.item.kind === '3d');
  const newItems: { label: string; onClick: () => void; disabled?: boolean; title?: string }[] = [
    {
      label: 'Folder',
      onClick: () => {
        st().ensureHostActive();
        const id = st().addViewFolder(freshName('Folder', Object.values(host.viewFolders).map((f) => f.name)));
        if (id) shell.afterCreate(`folder:${id}`, []);
      },
    },
    {
      label: openName ? `Copy of ${openName}` : 'Copy of the open view',
      disabled: !open,
      title: open ? undefined : 'Open a view first',
      onClick: () => {
        if (!open) return;
        const key = duplicateTarget({ t: 'view', id: open });
        if (key) shell.afterCreate(key, []);
      },
    },
    viewPresetItem(shell, 'views'),
  ];
  const canSave = onModel && !sheetOpen;
  const canSavePlan = (onModel || inDrawing) && !sheetOpen;
  const save = (pane: 'plan' | '3d') => {
    const s = st();
    // A 2D drawing saves a plan view of itself, into the one view list (v115).
    const id = pane === '3d' && isHostActive(s) ? s.saveCurrentView3d(captureCamera3d()) : s.saveCurrentView(captureCamera());
    const v = viewOf(st(), id);
    shell.afterCreate(`view:${id}`, v?.kind === '3d' ? ['vk:3d'] : ['vk:plans']);
  };
  // Save view takes the focused tile; + New also offers the 3D tile's view.
  if (split) {
    newItems.push({
      label: '3D view from the 3D tile',
      disabled: !canSave,
      title: canSave ? undefined : 'Views save from the model: focus a plan or 3D tile, or close the open item',
      onClick: () => {
        if (canSave) save('3d');
      },
    });
  }
  return (
    <>
      {/* Top row: the filter, and the tab's New on its right (Dev Note 2026-11-10). */}
      <div className="dn-act dn-top">
        {search}
        <button
          type="button"
          className={`dn-btn${shell.newOpen ? ' on' : ''}`}
          aria-haspopup="menu"
          onClick={(e) => shell.openNew(e.currentTarget, newItems)}
        >
          <NavIcon name="plus" size={14} />
          New
          <NavIcon name="chevd" size={10} />
        </button>
      </div>
      {/* Second row: filters on the left, the main action on the right. */}
      <div className="dn-act">
        <ChipButtons shell={shell} which={['placed']} what="view" />
        <span className="dn-grow" />
        <button
          type="button"
          className={`dn-btn${shell.viewSettings.on ? ' on' : ''}`}
          disabled={!shell.viewSettings.any}
          aria-pressed={shell.viewSettings.on}
          title="Expand the settings of every visible view"
          onClick={shell.viewSettings.toggle}
        >
          <NavIcon name="expand" size={14} />
          Settings
        </button>
        <button
          type="button"
          className="dn-btn primary"
          disabled={!canSavePlan}
          title={
            inDrawing && !sheetOpen
              ? 'Save the drawing as shown as a new view of it'
              : canSave
                ? 'Save the focused tile as a new view'
                : 'Views save from the model or a 2D drawing: focus a plan or 3D tile, or close the open item'
          }
          onClick={() => save(focused3d && onModel ? '3d' : 'plan')}
        >
          Save view
        </button>
      </div>
    </>
  );
};
