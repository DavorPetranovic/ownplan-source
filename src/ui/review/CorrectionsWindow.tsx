/**
 * Corrections (G37): the reviewer's panel over the append-only corrections
 * ledger. The top row arms the marker tool (Point, Cloud, Arrow); a marker
 * placed on a plan, cut or sheet opens the new correction form
 * (`NewCorrectionForm`). The list shows this project's corrections as
 * threads, filtered by status, category, where and text; a row jumps to its
 * marker and opens its trail, where replies (a Claude Code session's
 * resolutions among them) read in order and a reviewer comments, resolves or
 * reopens.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  correctionCounts,
  correctionThreads,
  correctionWhere,
  DEFAULT_CORRECTION_FILTER,
  filterCorrectionThreads,
  markCentre,
  type CorrectionFilter,
  type CorrectionThread,
  type ReplyAction,
} from '@core/review/corrections';
import {
  CORRECTION_CATEGORIES,
  CORRECTION_MARK_SHAPES,
  type CorrectionCategory,
  type CorrectionMarkShape,
  type CorrectionRecord,
} from '@core/review/types';
import { sheetNumberOf, type SceneModel, viewOf } from '@core/index';
import { useStore } from '@state/store';
import { reviewProjectId } from '@state/slices/review';
import { requestReviewJump } from '@render/scene2d/ReviewMarks2D';
import { FloatingPalette } from '../FloatingPalette';
import { getCommand } from '../commands/registry';
import './review.css';

const SHAPE_LABEL: Record<CorrectionMarkShape, string> = { point: 'Point', cloud: 'Cloud', arrow: 'Arrow' };
export const CATEGORY_LABEL: Record<CorrectionCategory, string> = {
  design: 'Design',
  drafting: 'Drafting',
  compliance: 'Compliance',
  coordination: 'Coordination',
  query: 'Query',
};
const ACTION_LABEL: Record<ReplyAction, string> = { resolve: 'Resolved', reopen: 'Reopened', comment: 'Reply' };

/** Where a correction sits, as its row names it. */
export const correctionPlace = (model: SceneModel, r: CorrectionRecord): string => {
  const w = correctionWhere(r.anchor);
  if (w.kind === 'sheet') {
    const sh = model.sheets[w.id];
    return sh ? `${sheetNumberOf(model, sh)} ${sh.name}`.trim() : 'Sheet (removed)';
  }
  if (w.kind === 'view') return model.views[w.id]?.name ?? 'View (removed)';
  return r.anchor.mark ? 'Plan' : 'Model';
};

const day = (iso: string): string => iso.slice(0, 10);

/** Arm the marker tool after standing every other pointer command down (what Select does). */
export const armReviewMarker = (shape: CorrectionMarkShape): void => {
  getCommand('select.arrow')?.run(useStore.getState());
  useStore.getState().armReviewTool(shape);
};

/** Open the correction's sheet or view and centre on its marker. */
export const jumpToCorrection = (r: CorrectionRecord): void => {
  const st = useStore.getState();
  st.focusCorrection(r.id);
  const a = r.anchor;
  if (a.sheetId) {
    if (st.model.sheets[a.sheetId]) st.openSheet(a.sheetId);
    return;
  }
  if (a.viewId && viewOf(st, a.viewId)) st.openView(a.viewId);
  else if (!a.viewId && a.spaceId && a.spaceId !== st.activeSpaceId && st.spaces[a.spaceId]) st.switchSpace(a.spaceId);
  if (!a.mark) return;
  const at = markCentre(a.mark);
  const surface = a.viewId ? { viewId: a.viewId } : { spaceId: a.spaceId };
  // After the tile has its view (the canvas mounts or re-reads it).
  window.setTimeout(() => requestReviewJump({ surface, at }), 60);
};

const ThreadItem = ({ t, selected, model }: { t: CorrectionThread; selected: boolean; model: SceneModel }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const r = t.root;
  const reply = async (action: ReplyAction) => {
    if (action === 'comment' && !text.trim()) return;
    setBusy(true);
    const ok = await useStore.getState().replyToCorrection(r.id, action, text);
    setBusy(false);
    if (ok) setText('');
  };
  return (
    <div
      className={`cr-item${selected ? ' sel' : ''}`}
      data-testid={`correction-${r.id}`}
      onClick={() => {
        if (!selected) jumpToCorrection(r);
      }}
    >
      <div className="cr-head">
        <span className={`cr-dot${t.status === 'resolved' ? ' resolved' : ''}`} title={t.status === 'open' ? 'Open' : 'Resolved'} />
        <span className="cr-text">{r.content}</span>
        {r.category && <span className="cr-tag">{CATEGORY_LABEL[r.category]}</span>}
      </div>
      <div className="cr-meta">
        <span>{correctionPlace(model, r)}</span>
        <span className="grow" />
        <span>
          {r.author.name}, {day(r.at)}
        </span>
        {t.replies.length > 0 && !selected && <span>{t.replies.length} repl{t.replies.length === 1 ? 'y' : 'ies'}</span>}
      </div>
      {selected && (
        <>
          {t.replies.length > 0 && (
            <div className="cr-trail">
              {t.replies.map(({ record, action }) => (
                <div key={record.id} className={`cr-reply-item ${record.author.role === 'agent' ? 'agent' : ''} ${action}`}>
                  <div className="cr-meta">
                    <b>{ACTION_LABEL[action]}</b>
                    <span>
                      {record.author.name}
                      {record.author.role === 'agent' ? ' (agent)' : ''}
                    </span>
                    <span className="grow" />
                    <span>{day(record.at)}</span>
                  </div>
                  {record.content && <div>{record.content}</div>}
                </div>
              ))}
            </div>
          )}
          <div className="cr-reply" onClick={(e) => e.stopPropagation()}>
            <textarea aria-label="Reply" value={text} onChange={(e) => setText(e.target.value)} rows={2} />
            <div className="cr-row">
              <button type="button" className="cr-link" onClick={() => jumpToCorrection(r)}>
                Show
              </button>
              <span className="grow" />
              <button type="button" className="dn-btn" disabled={busy || !text.trim()} onClick={() => void reply('comment')}>
                Reply
              </button>
              {t.status === 'open' ? (
                <button type="button" className="dn-btn primary" disabled={busy} onClick={() => void reply('resolve')}>
                  Resolve
                </button>
              ) : (
                <button type="button" className="dn-btn" disabled={busy} onClick={() => void reply('reopen')}>
                  Reopen
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

/** The list and its filters, without the window chrome (tested on its own). */
export const CorrectionsPanel = () => {
  const records = useStore((s) => s.corrections);
  const ledger = useStore((s) => s.correctionsLedger);
  const focus = useStore((s) => s.correctionFocus);
  const tool = useStore((s) => s.reviewTool);
  const model = useStore((s) => s.model);
  const projectId = useStore((s) => reviewProjectId(s));
  const [filter, setFilter] = useState<CorrectionFilter>(DEFAULT_CORRECTION_FILTER);

  useEffect(() => {
    if (useStore.getState().correctionsLedger === 'idle') void useStore.getState().loadCorrections();
  }, []);

  const threads = useMemo(() => correctionThreads(records).filter((t) => t.root.projectId === projectId), [records, projectId]);
  const counts = correctionCounts(threads);
  const shown = useMemo(() => filterCorrectionThreads(threads, filter), [threads, filter]);
  const set = (patch: Partial<CorrectionFilter>) => setFilter((f) => ({ ...f, ...patch }));

  return (
    <div className="cr-window">
      <div className="cr-row">
        {CORRECTION_MARK_SHAPES.map((shape) => (
          <button
            key={shape}
            type="button"
            className={`cr-tool${tool?.shape === shape ? ' on' : ''}`}
            aria-pressed={tool?.shape === shape}
            title={`Place a ${shape} marker on a plan, cut or sheet`}
            onClick={() => {
              const st = useStore.getState();
              if (st.reviewTool?.shape === shape) st.cancelReviewTool();
              else armReviewMarker(shape);
            }}
          >
            {SHAPE_LABEL[shape]}
          </button>
        ))}
        <span className="grow" />
        <button type="button" className="dn-btn" title="Read the ledger again" onClick={() => void useStore.getState().loadCorrections()}>
          Refresh
        </button>
      </div>
      <div className="cr-row">
        <select aria-label="Status" value={filter.status} onChange={(e) => set({ status: e.target.value as CorrectionFilter['status'] })}>
          <option value="open">Open ({counts.open})</option>
          <option value="resolved">Resolved ({counts.resolved})</option>
          <option value="all">All ({counts.open + counts.resolved})</option>
        </select>
        <select aria-label="Category" value={filter.category} onChange={(e) => set({ category: e.target.value as CorrectionFilter['category'] })}>
          <option value="all">Any category</option>
          {CORRECTION_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
        <select aria-label="Where" value={filter.where} onChange={(e) => set({ where: e.target.value as CorrectionFilter['where'] })}>
          <option value="all">Sheets and views</option>
          <option value="sheet">Sheets</option>
          <option value="view">Views and plans</option>
        </select>
      </div>
      <div className="cr-row">
        <input type="search" aria-label="Search corrections" placeholder="Search" value={filter.text} onChange={(e) => set({ text: e.target.value })} />
      </div>
      <div className="cr-list">
        {ledger === 'denied' ? (
          <div className="cr-empty">This account cannot read corrections.</div>
        ) : ledger === 'unavailable' ? (
          <div className="cr-empty">Corrections are not available on this server.</div>
        ) : ledger === 'loading' && !records.length ? (
          <div className="cr-empty">Loading…</div>
        ) : shown.length === 0 ? (
          <div className="cr-empty">No corrections.</div>
        ) : (
          shown.map((t) => <ThreadItem key={t.root.id} t={t} selected={t.root.id === focus} model={model} />)
        )}
      </div>
    </div>
  );
};

export const CorrectionsWindow = ({ onClose }: { onClose: () => void }) => (
  <FloatingPalette
    title="Corrections"
    storageKey="cadd.correctionsWindow.rect"
    defaultRect={{ x: 380, y: 120, w: 420, h: 520 }}
    minW={320}
    minH={300}
    onClose={onClose}
  >
    <CorrectionsPanel />
  </FloatingPalette>
);

/** The form a placed marker opens: category and comment, then the record goes to the ledger. */
export const NewCorrectionForm = () => {
  const draft = useStore((s) => s.reviewDraft);
  const [category, setCategory] = useState<CorrectionCategory>('design');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!draft) setText('');
  }, [draft]);
  if (!draft) return null;
  const submit = async () => {
    setBusy(true);
    await useStore.getState().submitReviewDraft(category, text);
    setBusy(false);
  };
  return (
    <FloatingPalette
      title="New correction"
      storageKey="cadd.newCorrection.rect"
      defaultRect={{ x: 420, y: 180, w: 320, h: 220 }}
      minW={280}
      minH={200}
      onClose={() => useStore.getState().cancelReviewDraft()}
    >
      <div className="cr-form">
        <div className="cr-row">
          <span>Category</span>
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value as CorrectionCategory)}>
            {CORRECTION_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </div>
        <textarea aria-label="Comment" autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="cr-row">
          <span className="grow" />
          <button type="button" className="dn-btn" onClick={() => useStore.getState().cancelReviewDraft()}>
            Cancel
          </button>
          <button type="button" className="dn-btn primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
            Record
          </button>
        </div>
      </div>
    </FloatingPalette>
  );
};

/** Escape stands the marker tool down. */
export const ReviewToolKeys = () => {
  const armed = useStore((s) => !!s.reviewTool);
  useEffect(() => {
    if (!armed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useStore.getState().cancelReviewTool();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [armed]);
  return null;
};
