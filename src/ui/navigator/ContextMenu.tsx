/**
 * The Navigator row context menu (UI-23) and the delete confirm (UI-22). The
 * items come from the pure `menuFor`; "Move to folder" and "Add to issue set"
 * swap the menu for the folder or issue set list in place. An item that does
 * not apply right now shows disabled with its reason. A delete that cascades or cannot be undone confirms
 * first and says what goes with it.
 */
import { useState } from 'react';
import { childFolders, type Id, type SceneModel } from '@core/index';
import { useStore, isHostActive } from '@state/store';
import { issueDocChoices, issueEntryOf, menuFor, type NavMenuId, type NavNode } from './navModel';
import { addToIssueDocument, placeTargetId } from './navActions';
import { MenuItem, MenuSep, Popover, type PopAnchor } from './Popover';

export const ContextMenu = ({
  node,
  anchor,
  host,
  sheetOpen,
  onClose,
  onRun,
  onMoveTo,
}: {
  node: NavNode;
  anchor: PopAnchor;
  host: SceneModel;
  sheetOpen: boolean;
  onClose: () => void;
  onRun: (id: NavMenuId) => void;
  onMoveTo: (folderId: Id | null) => void;
}) => {
  const [moving, setMoving] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const onModel = useStore(isHostActive);
  const openSheetId = useStore((s) => s.activeSheetId);
  const placeInto = useStore((s) => s.spaces[placeTargetId(s)]?.name);
  const items = menuFor(node, { sheetOpen, host, onModel, openSheetId, placeInto });
  const entry = issueEntryOf(node.target);
  if (issuing && entry) {
    // Add to issue set swaps the menu for the issue set documents in place;
    // a document that already holds the row shows checked and disabled.
    return (
      <Popover anchor={anchor} onClose={onClose} label="Add to issue set">
        <div className="dn-pop-h">Add to issue set</div>
        {issueDocChoices(host, entry).map((c) => (
          <MenuItem
            key={`${c.setId}:${c.docId}`}
            label={c.label}
            checked={c.has}
            disabled={c.has}
            title={c.has ? 'Already in this issue set' : undefined}
            onClick={() => {
              addToIssueDocument(node.target, c.setId, c.docId);
              onClose();
            }}
          />
        ))}
      </Popover>
    );
  }
  if (moving) {
    const current = node.target.t === 'view' ? Object.values(host.viewFolders).find((f) => f.items.includes((node.target as { id: Id }).id)) : undefined;
    const rows: { id: Id; name: string; depth: number }[] = [];
    const walk = (parent: Id | undefined, depth: number) => {
      for (const f of childFolders(host, parent)) {
        rows.push({ id: f.id, name: f.name, depth });
        walk(f.id, depth + 1);
      }
    };
    walk(undefined, 0);
    return (
      <Popover anchor={anchor} onClose={onClose} label="Move to folder">
        <div className="dn-pop-h">Move to folder</div>
        {rows.map((r) => (
          <MenuItem
            key={r.id}
            label={`${' '.repeat(r.depth)}${r.name}`}
            checked={current?.id === r.id}
            onClick={() => onMoveTo(r.id)}
          />
        ))}
        {current && (
          <>
            <MenuSep />
            <MenuItem label="No folder" onClick={() => onMoveTo(null)} />
          </>
        )}
      </Popover>
    );
  }
  return (
    <Popover anchor={anchor} onClose={onClose} label={`${node.label} actions`}>
      {items.map((it, i) => (
        <span key={it.id} style={{ display: 'contents' }}>
          {(it.danger || it.id === 'placeInto') && i > 0 && <MenuSep />}
          <MenuItem
            label={it.id === 'moveToFolder' || (it.id === 'addToIssueSet' && !it.disabled) ? `${it.label}…` : it.label}
            danger={it.danger}
            disabled={it.disabled}
            datum={it.reason}
            title={it.reasonTitle}
            onClick={() => {
              if (it.disabled) return;
              if (it.id === 'moveToFolder') setMoving(true);
              else if (it.id === 'addToIssueSet') setIssuing(true);
              else onRun(it.id);
            }}
          />
        </span>
      ))}
    </Popover>
  );
};

/** The delete confirm: names the item and what the delete takes with it. */
export const DeleteConfirm = ({
  anchor,
  label,
  consequence,
  blocked,
  onCancel,
  onConfirm,
}: {
  anchor: PopAnchor;
  label: string;
  consequence: string;
  /** The delete cannot happen (the last storey): only Close shows. */
  blocked?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) => (
  <Popover anchor={anchor} onClose={onCancel} label="Confirm delete">
    <div className="dn-confirm" role="alertdialog">
      {blocked ? (
        consequence
      ) : (
        <>
          Delete <b>{label}</b>? {consequence}
        </>
      )}
      <div className="pa">
        <button type="button" className="dn-btn xs" onClick={onCancel}>
          {blocked ? 'Close' : 'Cancel'}
        </button>
        {!blocked && (
          <button type="button" className="dn-btn xs primary" autoFocus onClick={onConfirm}>
            Delete
          </button>
        )}
      </div>
    </div>
  </Popover>
);
