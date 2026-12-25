/**
 * Issue ledger slice (S9; D8 B, DM-38, OQ-27 A). The Issue records live in
 * the add-only ledger behind `/api/issues` (vite.config.ts in dev), never in
 * the project save and never on the undo stack: this slice only mirrors the
 * ledger (`loadIssues` at startup, `addIssueRecord` after a recorded publish),
 * so undo can never un-issue a sheet. Revisions, the Issued chip and History
 * are derived from it.
 *
 * It also holds the publish flow's shell: which issue set the Publish dialog
 * is open on, and the one progress line the status bar shows while it renders
 * (UI-87). The run itself is `state/issuePublish.ts`.
 */
import type { Id, Issue } from '@core/index';
import type { StoreSlice } from './types';

export interface IssuesSlice {
  /** The ledger's Issue records, oldest first. */
  issues: Issue[];
  /** Whether the ledger answered: 'unavailable' where the server keeps none (History then says so). */
  issueLedger: 'loading' | 'ready' | 'unavailable';
  /** Read the ledger (startup; again after a publish that was refused). */
  loadIssues: () => Promise<void>;
  /** Mirror a record the ledger just accepted. */
  addIssueRecord: (issue: Issue) => void;
  /** The document an issue set editor shows (a document row opens its set there). */
  issueDocFocus: { setId: Id; docId: Id } | null;
  focusIssueDocument: (setId: Id, docId: Id | null) => void;
  /** The issue set the Publish dialog is open on. */
  publishSetId: Id | null;
  openPublish: (setId: Id) => void;
  closePublish: () => void;
  /** The publish progress line ("Rendering 3 / 7 sheets (43 %), 0:04, DA-201"), null when idle. */
  issueProgress: string | null;
  setIssueProgress: (line: string | null) => void;
}

/** Whether a ledger entry looks like an Issue this build can read. */
const isIssue = (x: unknown): x is Issue => {
  const r = x as Partial<Issue> | null;
  return !!r && typeof r.id === 'string' && typeof r.seq === 'number' && Array.isArray(r.sheets) && Array.isArray(r.files);
};

export const createIssuesSlice: StoreSlice<IssuesSlice> = (set, get) => ({
  issues: [],
  issueLedger: 'loading',
  loadIssues: async () => {
    try {
      // The open project's ledger (state/projects.ts PROJECT_HEADER); none named
      // in dev. The demo is never issued from: its ledger is empty.
      const p = get().currentProject;
      if (p?.kind === 'demo') {
        set({ issues: [], issueLedger: 'ready' });
        return;
      }
      const res = await fetch('/api/issues', { headers: p?.kind === 'project' ? { 'X-Ownplan-Project': String(p.id) } : {} });
      // A reply for a project that is no longer open is dropped (a newer load follows).
      const stale = () => get().currentProject !== p;
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.includes('application/json')) {
        if (!stale()) set({ issueLedger: 'unavailable' });
        return;
      }
      const data = (await res.json()) as unknown;
      if (stale()) return;
      const list = Array.isArray(data) ? data.filter(isIssue).sort((a, b) => a.seq - b.seq) : [];
      set({ issues: list, issueLedger: 'ready' });
    } catch {
      set({ issueLedger: 'unavailable' });
    }
  },
  addIssueRecord: (issue) => {
    if (get().issues.some((i) => i.id === issue.id)) return;
    set({ issues: [...get().issues, issue].sort((a, b) => a.seq - b.seq), issueLedger: 'ready' });
  },
  issueDocFocus: null,
  focusIssueDocument: (setId, docId) => set({ issueDocFocus: docId ? { setId, docId } : null }),
  publishSetId: null,
  openPublish: (setId) => set({ publishSetId: setId }),
  closePublish: () => set({ publishSetId: null, issueProgress: null }),
  issueProgress: null,
  setIssueProgress: (line) => {
    if (get().issueProgress !== line) set({ issueProgress: line });
  },
});
