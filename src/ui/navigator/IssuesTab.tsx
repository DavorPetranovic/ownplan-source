/**
 * Issues tab (S4, wired by S9): issue sets with their documents, then
 * History, newest first (`issuesNodes`). The action row has `+ New issue set`
 * and the primary button, Publish, which opens the Publish dialog on the
 * selected or open set (the only set when there is one). A set row opens its
 * editor in a tile; a History row opens the Issue exactly as issued.
 *
 * History, the Issued chip and the sheets' revisions read the issue ledger
 * (`state/slices/issues.ts`), never the save.
 */
import { useMemo } from 'react';
import { issuedSheetIdsOf, revisionsBySheet, type Id, type Issue } from '@core/index';
import { useStore } from '@state/store';
import { LEDGER_UNAVAILABLE } from '@state/issuePublish';
import { canTakeOut, LOOK_ONLY_REASON } from '@state/lookOnly';
import type { NavInput } from './navModel';
import type { NavShell } from './DocNavigator';
import type { ReactNode } from 'react';
import { freshName } from './navActions';
import { NavIcon } from './navIcons';

const st = () => useStore.getState();

/** What the Navigator lists from the ledger: History rows, issued sheets, revisions. */
export const useIssueNavData = (): Pick<NavInput, 'issues' | 'issuedSheetIds' | 'revisions'> => {
  const issues = useStore((s) => s.issues);
  return useMemo(() => issueNavData(issues), [issues]);
};

export const issueNavData = (issues: readonly Issue[]): Pick<NavInput, 'issues' | 'issuedSheetIds' | 'revisions'> => ({
  issues: [...issues]
    .sort((a, b) => b.seq - a.seq)
    .map((i) => ({
      id: i.id,
      seq: i.seq,
      rev: i.revision,
      purpose: i.purpose,
      date: i.date,
      ...(i.publishedAt ? { publishedAt: i.publishedAt } : {}),
      ...(i.issueSet?.name ? { setName: i.issueSet.name } : {}),
    })),
  issuedSheetIds: issuedSheetIdsOf(issues),
  revisions: revisionsBySheet(issues),
});

/** The set Publish acts on: the selected row's, else the open editor's, else the only one. */
const publishTarget = (shell: NavShell, openSetId: Id | null): Id | null => {
  const sel = shell.selKey;
  const fromSel = sel?.startsWith('iset:') ? sel.slice(5) : sel?.startsWith('idoc:') ? sel.split(':')[1] : null;
  if (fromSel && shell.host.issueSets[fromSel]) return fromSel;
  if (openSetId && shell.host.issueSets[openSetId]) return openSetId;
  const ids = Object.keys(shell.host.issueSets);
  return ids.length === 1 ? ids[0] : null;
};

export const IssuesActions = ({ shell, search }: { shell: NavShell; search: ReactNode }) => {
  const openSetId = useStore((s) => {
    const f = s.tiles.tiles[s.tiles.focusedTileId];
    return f?.item.kind === 'issueSet' ? f.item.refId : null;
  });
  const busy = useStore((s) => s.publishSetId !== null);
  const ledger = useStore((s) => s.issueLedger);
  const target = publishTarget(shell, openSetId);
  const takeOut = useStore(canTakeOut);
  return (
    <>
      {/* Top row: the filter, and the tab's New on its right (Dev Note 2026-11-10). */}
      <div className="dn-act dn-top">
        {search}
        <button
          type="button"
          className="dn-btn"
          title="New issue set"
          onClick={() => {
            st().ensureHostActive();
            const id = st().addIssueSet(freshName('Issue set', Object.values(shell.host.issueSets).map((x) => x.name)));
            if (!id) return;
            st().routeOpen({ kind: 'issueSet', refId: id });
            shell.afterCreate(`iset:${id}`, ['i:sets']);
          }}
        >
          <NavIcon name="plus" size={14} />
          Issue set
        </button>
      </div>
      {/* Second row: filters on the left, the main action on the right. */}
      <div className="dn-act">
        <span className="dn-grow" />
        <button
          type="button"
          className="dn-btn primary"
          disabled={!target || busy || ledger !== 'ready' || !takeOut}
          title={
            !takeOut
              ? LOOK_ONLY_REASON
              : ledger === 'unavailable'
              ? LEDGER_UNAVAILABLE
              : target
                ? `Publish ${shell.host.issueSets[target]?.name}`
                : 'Select an issue set to publish'
          }
          onClick={() => target && st().openPublish(target)}
        >
          Publish…
        </button>
      </div>
    </>
  );
};
