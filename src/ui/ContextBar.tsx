/**
 * Editing-context breadcrumbs.
 *
 * - `ItemBar` (one-model lens, S3): while a project item (a 2D drawing, a
 *   sheet template or an object definition) is open it fills the work area,
 *   and this strip across its top says where you are ("2D drawings ›
 *   Reference") and leads back to the item it was opened from (M7 A: the
 *   back crumb, or Esc, walking the same trail).
 *   Double-click the item name to rename it.
 * - `ContextBar`: shown while a group or a terrain is open, it indicates the
 *   current context ("Model › Group A" / "Model › Terrain 1") and lets the user
 *   step back out. Mirrors SketchUp's group/component editing indicator.
 */

import { useState } from 'react';
import { ITEM_KIND_LABELS, sheetNumberOf } from '@core/index';
import { useStore, currentItem, itemBackTarget, hostSpaceId, hostModel, type AppState } from '@state/store';

/**
 * The name the back crumb gives its target: the item it returns to, or for the
 * model the sheet its focused tile shows ("DA1 Sheet 1"), since the model
 * returns with its tiles; else "Model".
 */
export const backCrumbName = (s: AppState): string => {
  const backId = itemBackTarget(s);
  const hostId = hostSpaceId(s);
  if (backId !== hostId) return s.spaces[backId]?.name ?? 'Model';
  const tiles = s.workingCopies[hostId]?.tiles;
  const item = tiles?.tiles[tiles.focusedTileId]?.item;
  const m = hostModel(s);
  const sheet = item?.kind === 'sheet' && item.refId ? m.sheets[item.refId] : undefined;
  if (!sheet) return 'Model';
  const no = sheetNumberOf(m, sheet);
  return no ? `${no} ${sheet.name}` : sheet.name;
};

/** Singular item noun for confirms and titles. */
const ITEM_NOUN: Record<string, string> = {
  'drawing-2d': '2D drawing',
  'sheet-template': 'sheet template',
  definition: 'object',
  model: 'model',
  // A definition opened in the profile editor (Space.profile).
  profile: 'profile outline',
};

export const ItemBar = () => {
  // Primitive selectors only: `currentItem` builds a new object per call.
  const kind = useStore((s) => currentItem(s)?.kind ?? null);
  const id = useStore((s) => s.activeSpaceId);
  const item = kind ? { kind, id } : null;
  const name = useStore((s) => s.spaces[s.activeSpaceId]?.name ?? '');
  // A profile editor is a definition listed under its own word (Dev Note 0994667d).
  const isProfile = useStore((s) => !!s.spaces[s.activeSpaceId]?.profile);
  const closeItem = useStore((s) => s.closeItem);
  // Where the back crumb leads: the model, or the item this one was opened from.
  const backName = useStore(backCrumbName);
  const renameSpace = useStore((s) => s.renameSpace);
  const deleteSpace = useStore((s) => s.deleteSpace);
  const [editing, setEditing] = useState(false);
  if (!item) return null;
  const noun = ITEM_NOUN[isProfile ? 'profile' : item.kind];
  // Definitions are deleted from their Navigator row (right-click), not here.
  const deletable = item.kind === 'drawing-2d' || item.kind === 'sheet-template';

  return (
    <div className="item-bar" role="navigation" aria-label="Open item">
      <button className="crumb" onClick={closeItem} title={`Back to ${backName} (Esc)`}>
        {`‹ ${backName}`}
      </button>
      <span className="crumb-sep">{'·'}</span>
      <span className="crumb muted">{isProfile ? 'Profiles' : ITEM_KIND_LABELS[item.kind]}</span>
      <span className="crumb-sep">{'›'}</span>
      {editing ? (
        <input
          className="item-bar-name"
          autoFocus
          defaultValue={name}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') {
              (e.target as HTMLInputElement).value = name;
              (e.target as HTMLInputElement).blur();
            }
            e.stopPropagation();
          }}
          onBlur={(e) => {
            renameSpace(item.id, e.target.value);
            setEditing(false);
          }}
        />
      ) : (
        <span className="crumb current" title="Double-click to rename" onDoubleClick={() => setEditing(true)}>
          {name}
        </span>
      )}
      <span className="item-bar-fill" />
      {deletable && (
        <details className="item-bar-more">
          <summary title="More">{'⋯'}</summary>
          <div className="item-bar-menu">
            <button
              className="danger"
              onClick={() => {
                if (window.confirm(`Delete the ${noun} "${name}"? This cannot be undone.`)) deleteSpace(item.id);
              }}
            >
              Delete {noun}
            </button>
          </div>
        </details>
      )}
    </div>
  );
};

export const ContextBar = () => {
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const groupName = useStore((s) =>
    s.activeGroupId ? s.model.groups[s.activeGroupId]?.name ?? 'Group' : null,
  );
  const terrainName = useStore((s) =>
    s.activeTerrainId ? s.model.terrains[s.activeTerrainId]?.name ?? 'Terrain' : null,
  );
  // Inside an open item the root crumb is the item, not the model.
  const rootName = useStore((s) => (currentItem(s) ? s.spaces[s.activeSpaceId]?.name ?? 'Model' : 'Model'));
  // A free form open for editing (v119): the same crumb, named by the free form.
  const freeformEditId = useStore((s) => s.freeformEditId);
  const freeformName = useStore((s) =>
    s.freeformEditId ? s.model.freeforms?.[s.freeformEditId]?.name || 'Free form' : null,
  );
  const exitGroup = useStore((s) => s.exitGroup);
  const exitTerrain = useStore((s) => s.exitTerrain);
  const exitFreeformEdit = useStore((s) => s.exitFreeformEdit);

  if (!activeGroupId && !activeTerrainId && !freeformEditId) return null;

  const isTerrain = !!activeTerrainId;
  const isFreeform = !isTerrain && !activeGroupId;
  const name = isTerrain ? terrainName : isFreeform ? freeformName : groupName;
  const exit = isTerrain ? exitTerrain : isFreeform ? exitFreeformEdit : exitGroup;
  const closeLabel = isTerrain ? 'Close terrain' : isFreeform ? 'Close free form' : 'Close group';

  return (
    <div className="context-bar">
      <button className="crumb" onClick={exit} title={`Back to ${rootName}`}>
        {rootName}
      </button>
      <span className="crumb-sep">{'›'}</span>
      <span className="crumb current">{name}</span>
      <button className="context-exit" onClick={exit} title={`${closeLabel} (Esc)`}>
        {closeLabel}
      </button>
    </div>
  );
};
