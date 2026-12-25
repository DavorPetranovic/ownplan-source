/**
 * Review slice (G37): the reviewer's correction markers, the corrections
 * ledger mirror behind the Corrections panel, and the sign-offs shown on the
 * issue register. None of it is in the project save or on the undo stack:
 * corrections live in the append-only `/api/corrections` ledger and sign-offs
 * beside the issue ledger (`/api/issues/signoffs`). There are no in-app model
 * calls; a Claude Code session reads the ledger and answers with resolution
 * records, which show here as replies.
 *
 * The marker tool: `armReviewTool(shape)`, then clicks on a plan, cut or
 * sheet (`reviewToolClick`, each surface passes its own anchor base). The
 * last click opens the draft (comment and category); `submitReviewDraft`
 * posts the record.
 */
import {
  markClicks,
  newCorrection,
  newCorrectionReply,
  type CorrectionAuthor,
  type ReplyAction,
} from '@core/review/corrections';
import {
  normalizeCorrection,
  type CorrectionAnchor,
  type CorrectionCategory,
  type CorrectionMarkShape,
  type CorrectionRecord,
} from '@core/review/types';
import { isSignOff, type SignOffRecord } from '@core/review/signoff';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type Pt = [number, number];

/** Where a marker is being placed: a sheet, or a view (its drawing coordinates). */
export type ReviewSurface = Pick<CorrectionAnchor, 'sheetId' | 'viewId' | 'spaceId'>;

export interface ReviewToolState {
  shape: CorrectionMarkShape;
  /** Clicks placed so far, on `surface`. */
  pts: Pt[];
  surface: ReviewSurface | null;
  cursor: Pt | null;
}

export type LedgerState = 'idle' | 'loading' | 'ready' | 'denied' | 'unavailable';

export interface ReviewSlice {
  corrections: CorrectionRecord[];
  correctionsLedger: LedgerState;
  loadCorrections: () => Promise<void>;
  /** Append records to the ledger; true when it accepted them (a refusal sets the notice). */
  postCorrections: (records: CorrectionRecord[]) => Promise<boolean>;
  /** Reply on a correction: resolve, reopen or comment. */
  replyToCorrection: (id: string, action: ReplyAction, content: string) => Promise<boolean>;

  reviewTool: ReviewToolState | null;
  armReviewTool: (shape: CorrectionMarkShape) => void;
  cancelReviewTool: () => void;
  reviewToolClick: (surface: ReviewSurface, p: Pt) => void;
  reviewToolCursor: (surface: ReviewSurface, p: Pt | null) => void;

  /** The placed marker waiting for its comment. */
  reviewDraft: { anchor: CorrectionAnchor } | null;
  cancelReviewDraft: () => void;
  submitReviewDraft: (category: CorrectionCategory, content: string) => Promise<boolean>;

  /** The correction the panel and the canvases highlight. */
  correctionFocus: string | null;
  focusCorrection: (id: string | null) => void;

  signOffs: SignOffRecord[];
  signOffLedger: LedgerState;
  loadSignOffs: () => Promise<void>;
  addSignOffRecord: (rec: SignOffRecord) => void;
}

/** The project id corrections carry: the open project, the demo, or '' (dev). */
export const reviewProjectId = (s: Pick<AppState, 'currentProject'>): string =>
  s.currentProject?.kind === 'project' ? `project:${s.currentProject.id}` : s.currentProject?.kind === 'demo' ? 'demo' : '';

/** The signed-in reviewer as a correction author. */
export const reviewAuthor = (s: Pick<AppState, 'username'>): CorrectionAuthor => ({
  name: s.username ?? 'anonymous',
  role: 'reviewer',
});

const sameSurface = (a: ReviewSurface | null, b: ReviewSurface): boolean =>
  !!a && a.sheetId === b.sheetId && a.viewId === b.viewId && a.spaceId === b.spaceId;

const projectHeader = (s: Pick<AppState, 'currentProject'>): Record<string, string> =>
  s.currentProject?.kind === 'project' ? { 'X-Ownplan-Project': String(s.currentProject.id) } : {};

export const createReviewSlice: StoreSlice<ReviewSlice> = (set, get) => ({
  corrections: [],
  correctionsLedger: 'idle',
  loadCorrections: async () => {
    set({ correctionsLedger: 'loading' });
    try {
      const res = await fetch('/api/corrections', { headers: { Accept: 'application/json' } });
      if (res.status === 401 || res.status === 403) return set({ correctionsLedger: 'denied' });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.includes('application/json')) return set({ correctionsLedger: 'unavailable' });
      const data = (await res.json()) as unknown;
      const list = Array.isArray(data) ? data.map(normalizeCorrection).filter((r): r is CorrectionRecord => !!r) : [];
      set({ corrections: list, correctionsLedger: 'ready' });
    } catch {
      set({ correctionsLedger: 'unavailable' });
    }
  },
  postCorrections: async (records) => {
    try {
      const res = await fetch('/api/corrections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(records),
      });
      if (!res.ok) {
        let why = `HTTP ${res.status}`;
        try {
          why = ((await res.json()) as { error?: string }).error ?? why;
        } catch {
          // not JSON
        }
        get().setNotice(`The correction was not recorded: ${why}.`);
        return false;
      }
      const have = new Set(get().corrections.map((r) => r.id));
      set({ corrections: [...records.filter((r) => !have.has(r.id)), ...get().corrections] });
      return true;
    } catch {
      get().setNotice('The correction was not recorded: the server did not answer.');
      return false;
    }
  },
  replyToCorrection: (id, action, content) =>
    get().postCorrections([
      newCorrectionReply({ author: reviewAuthor(get()), projectId: reviewProjectId(get()), to: id, action, content }),
    ]),

  reviewTool: null,
  armReviewTool: (shape) => set({ reviewTool: { shape, pts: [], surface: null, cursor: null }, reviewDraft: null }),
  cancelReviewTool: () => set({ reviewTool: null }),
  reviewToolClick: (surface, p) => {
    const t = get().reviewTool;
    if (!t) return;
    // A click on another surface starts the marker over there.
    const pts = sameSurface(t.surface, surface) ? [...t.pts, p] : [p];
    if (pts.length >= markClicks(t.shape)) {
      set({ reviewTool: null, reviewDraft: { anchor: { ...surface, mark: { shape: t.shape, pts } } } });
      return;
    }
    set({ reviewTool: { ...t, pts, surface, cursor: p } });
  },
  reviewToolCursor: (surface, p) => {
    const t = get().reviewTool;
    if (!t) return;
    if (t.pts.length && !sameSurface(t.surface, surface)) return;
    set({ reviewTool: { ...t, cursor: p, surface: t.pts.length ? t.surface : surface } });
  },

  reviewDraft: null,
  cancelReviewDraft: () => set({ reviewDraft: null }),
  submitReviewDraft: async (category, content) => {
    const d = get().reviewDraft;
    if (!d || !content.trim()) return false;
    const rec = newCorrection({
      author: reviewAuthor(get()),
      projectId: reviewProjectId(get()),
      anchor: d.anchor,
      category,
      content,
    });
    const ok = await get().postCorrections([rec]);
    if (ok) set({ reviewDraft: null, correctionFocus: rec.id });
    return ok;
  },

  correctionFocus: null,
  focusCorrection: (id) => set({ correctionFocus: id }),

  signOffs: [],
  signOffLedger: 'idle',
  loadSignOffs: async () => {
    const p = get().currentProject;
    set({ signOffLedger: 'loading' });
    try {
      const res = await fetch('/api/issues/signoffs', { headers: projectHeader(get()) });
      if (get().currentProject !== p) return;
      const type = res.headers.get('content-type') ?? '';
      if (res.status === 401 || res.status === 403) return set({ signOffLedger: 'denied' });
      if (!res.ok || !type.includes('application/json')) return set({ signOffLedger: 'unavailable' });
      const data = (await res.json()) as unknown;
      set({ signOffs: Array.isArray(data) ? data.filter(isSignOff) : [], signOffLedger: 'ready' });
    } catch {
      set({ signOffLedger: 'unavailable' });
    }
  },
  addSignOffRecord: (rec) => {
    if (get().signOffs.some((r) => r.id === rec.id)) return;
    set({ signOffs: [...get().signOffs, rec] });
  },
});
