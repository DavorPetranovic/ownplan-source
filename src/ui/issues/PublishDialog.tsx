/**
 * The Publish dialog (S9; UI-85 to UI-90): Review > Render > Check > Record >
 * Download for one issue set.
 *
 * - Review: purpose (from a list, any text), date (today), the suggested
 *   revision, the sheets with a Revised tick each (a sheet never issued is
 *   always revised), the files it will write, and the blocking checks.
 *   Publish stays off while one fails, and while the server keeps no issue
 *   ledger (nothing is saved or rendered then). No automatic planning checks.
 * - Render: an ordinary save, then one progress line per sheet (also in the
 *   status bar). Stop ends the run after the current sheet; nothing is recorded.
 * - Check: the real file sizes.
 * - Record: the one irreversible step ("Record issue A: cannot be edited
 *   after"); then the files download and stay offered.
 *
 * Mounted by App while `publishSetId` is set; Esc closes it except while it
 * renders or records.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ISSUE_PURPOSES,
  MAX_FILE_NAME,
  issueSetSheetIds,
  sheetNumberOf,
  suggestedRevision,
  type Id,
  type Issue,
  type IssueRunInput,
  type SceneModel,
} from '@core/index';
import { useStore, hostModel } from '@state/store';
import {
  currentRevisions,
  downloadFile,
  LEDGER_UNAVAILABLE,
  recordIssue,
  renderIssue,
  reviewIssue,
  sizeLabel,
  type RenderedIssue,
} from '@state/issuePublish';
import { todayIso } from './IssueSetEditor';
import './issues.css';

type Step = 'review' | 'render' | 'check' | 'record' | 'done';

const STEPS: [Step, string][] = [
  ['review', 'Review'],
  ['render', 'Render'],
  ['check', 'Check'],
  ['record', 'Record'],
  ['done', 'Download'],
];

const st = () => useStore.getState();

/**
 * The Review inputs the user edited for one issue set. Sheets are kept as
 * the ones unticked, so a sheet added to the set later starts ticked.
 */
type ReviewDraft = { purpose?: string; date?: string; revision?: string; unticked?: Id[] };

/**
 * Review inputs per issue set for this session: the dialog unmounts on
 * Cancel, so its state alone would fall back to the set defaults on reopen.
 * Only inputs the user edited are kept; a recorded issue clears its set's
 * draft so the next issue starts from fresh suggestions.
 */
const reviewDrafts = new Map<Id, ReviewDraft>();

/** Test hook: forget every kept Review draft. */
export const resetPublishDrafts = () => reviewDrafts.clear();

/** The inline note under the sheet list when every Revised tick is locked on. */
export const firstIssueNote = (revision: string) =>
  `First issue: every sheet is issued${revision ? ` at revision ${revision}` : ''}.`;

export const PublishDialog = ({ setId }: { setId: Id }) => {
  const m = useStore(hostModel);
  const issues = useStore((s) => s.issues);
  const ledger = useStore((s) => s.issueLedger);
  const set = m.issueSets[setId];
  const sheetIds = useMemo(() => (set ? issueSetSheetIds(m, set) : []), [m, set]);
  const current = useMemo(() => currentRevisions(m, issues), [m, issues]);
  // An action palette left open (a drawing picked on a sheet) closes: it
  // belongs to the canvas, never to this dialog.
  useEffect(() => {
    if (useStore.getState().palette) useStore.getState().closePalette();
  }, []);

  const [step, setStep] = useState<Step>('review');
  const [draft0] = useState(() => reviewDrafts.get(setId));
  const [purpose, setPurposeState] = useState(draft0?.purpose ?? set?.purposeDefault ?? ISSUE_PURPOSES[0]);
  const [date, setDateState] = useState(draft0?.date ?? todayIso());
  const [revision, setRevisionState] = useState(
    () => draft0?.revision ?? suggestedRevision(sheetIds, issues, m.docSettings.revisionScheme),
  );
  const [revised, setRevisedState] = useState<Set<Id>>(
    () => new Set(sheetIds.filter((id) => !draft0?.unticked?.includes(id))),
  );
  const keep = (patch: ReviewDraft) => reviewDrafts.set(setId, { ...reviewDrafts.get(setId), ...patch });
  const setPurpose = (v: string) => {
    setPurposeState(v);
    keep({ purpose: v });
  };
  const setDate = (v: string) => {
    setDateState(v);
    keep({ date: v });
  };
  const setRevision = (v: string) => {
    setRevisionState(v);
    keep({ revision: v });
  };
  const setRevised = (v: Set<Id>) => {
    setRevisedState(v);
    keep({ unticked: sheetIds.filter((id) => !v.has(id)) });
  };
  const [progress, setProgress] = useState<{ line: string; frac: number }>({ line: '', frac: 0 });
  const [run, setRun] = useState<RenderedIssue | null>(null);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);

  const input: IssueRunInput = useMemo(
    () => ({ purpose: purpose.trim(), date, revision: revision.trim(), revised, current }),
    [purpose, date, revision, revised, current],
  );
  // Review reads the stored model only (UI-91), live while the dialog is open.
  const review = useMemo(() => (step === 'review' ? reviewIssue(setId, input) : null), [step, setId, input, m]);
  // A run's error describes the model and input it ran on: once either moves,
  // the live Review above is the answer, so the old message goes.
  const ranOn = useRef<{ m: SceneModel; input: IssueRunInput } | null>(null);
  useEffect(() => {
    if (!ranOn.current || (ranOn.current.m === m && ranOn.current.input === input)) return;
    ranOn.current = null;
    setError(null);
  }, [m, input]);

  const close = () => {
    if (step === 'render' || step === 'record') return;
    st().closePublish();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (!set) return null;

  const publish = async () => {
    setError(null);
    cancelled.current = false;
    setStep('render');
    const r = await renderIssue(setId, input, {
      cancelled: () => cancelled.current,
      onProgress: (line) => {
        const m2 = /^Rendering (\d+) \/ (\d+)/.exec(line);
        setProgress({ line, frac: m2 ? Number(m2[1]) / Math.max(1, Number(m2[2])) : 0 });
      },
    });
    if (!r.ok) {
      ranOn.current = { m: hostModel(st()), input };
      setError(r.error);
      setStep('review');
      return;
    }
    setRun(r.run);
    setStep('check');
  };

  const record = async () => {
    if (!run) return;
    setStep('record');
    const r = await recordIssue(run);
    if (!r.ok) {
      setError(r.error);
      setStep('check');
      return;
    }
    reviewDrafts.delete(setId);
    setIssue(r.issue);
    // The done step offers each file with its own Download button (UI-90);
    // nothing downloads by itself.
    setStep('done');
  };

  const stepIndex = STEPS.findIndex(([s]) => s === step);
  const blocking = review?.checks ?? [];
  const totalBytes = run ? run.written.reduce((n, w) => n + w.bytes.length, 0) : 0;

  return (
    <div className="cmd-palette-backdrop" onPointerDown={close}>
      <div className="pub-sheet" role="dialog" aria-label={`Publish ${set.name}`} onPointerDown={(e) => e.stopPropagation()}>
        <div className="pub-head">
          <b>Publish {set.name}</b>
          <div className="pub-steps">
            {STEPS.map(([s, label], i) => (
              <span key={s} className={`pub-step${i === stepIndex ? ' on' : i < stepIndex ? ' done' : ''}`}>
                {label}
              </span>
            ))}
          </div>
        </div>

        {step === 'review' && review && (
          <>
            <label className="is-field">
              <span>Purpose</span>
              <input
                type="text"
                list="publish-purposes"
                value={purpose}
                aria-label="Purpose"
                // The pre-filled purpose is a suggestion: typing replaces it,
                // and the cleared field lists every purpose again.
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setPurpose(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </label>
            <datalist id="publish-purposes">
              {ISSUE_PURPOSES.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <label className="is-field">
              <span>Date</span>
              <input type="date" value={date} aria-label="Issue date" onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="is-field">
              <span>Revision</span>
              <input
                type="text"
                value={revision}
                aria-label="Revision"
                style={{ width: 70 }}
                onChange={(e) => setRevision(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
              />
            </label>

            <div className="pub-sec">
              <div className="is-h">Sheets</div>
              <div className="pub-list">
                {sheetIds.map((id) => {
                  const sh = m.sheets[id];
                  const cur = current[id];
                  const on = revised.has(id) || !cur;
                  return (
                    <label key={id} className="is-row click">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!cur}
                        title={cur ? 'Revised in this issue' : 'First issue of this sheet'}
                        onChange={() => {
                          const next = new Set(revised);
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                          setRevised(next);
                        }}
                      />
                      <span className="is-no">{sheetNumberOf(m, sh)}</span>
                      <span className="is-name">{sh.name}</span>
                      <span className="is-muted">{cur ? (on ? `Rev ${cur.revision} > ${revision}` : `Rev ${cur.revision}`) : `Rev ${revision}`}</span>
                    </label>
                  );
                })}
                {!sheetIds.length && <div className="is-empty">No sheets listed</div>}
              </div>
              {sheetIds.length > 0 && sheetIds.every((id) => !current[id]) && (
                <div className="is-muted pub-note" style={{ marginTop: 4 }}>{firstIssueNote(revision.trim())}</div>
              )}
            </div>

            <div className="pub-sec">
              <div className="is-h">Files</div>
              <div className="pub-list">
                {review.files.map((f) => (
                  <div key={`${f.documentId}:${f.part}`} className="is-row">
                    <span className="is-fn">{f.name}</span>
                    <span className={`is-len${f.name.length > MAX_FILE_NAME ? ' is-bad' : ' is-muted'}`}>
                      {f.name.length} / {MAX_FILE_NAME}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {blocking.length > 0 && (
              <div className="pub-sec">
                <div className="is-h">Fix before publishing</div>
                {blocking.map((c) => (
                  <div
                    key={c.key}
                    className={`is-check${c.sheetId ? ' click' : ''}`}
                    onClick={() => {
                      if (!c.sheetId) return;
                      st().closePublish();
                      st().openSheet(c.sheetId);
                    }}
                  >
                    {c.text}
                  </div>
                ))}
              </div>
            )}
            {ledger === 'unavailable' && <div className="pub-err">{LEDGER_UNAVAILABLE}</div>}
            {error && <div className="pub-err">{error}</div>}
            <div className="pub-foot">
              <span className="grow" />
              <button type="button" className="dn-btn" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="dn-btn primary"
                disabled={blocking.length > 0 || ledger !== 'ready'}
                onClick={() => void publish()}
              >
                Publish
              </button>
            </div>
          </>
        )}

        {step === 'render' && (
          <>
            <div className="pub-progress" role="status">
              {progress.line || 'Starting'}
            </div>
            <div className="pub-bar">
              <i style={{ width: `${Math.round(progress.frac * 100)}%` }} />
            </div>
            <div className="pub-foot">
              <span className="grow" />
              <button
                type="button"
                className="dn-btn"
                title="Stop after the current sheet; nothing is recorded"
                onClick={() => {
                  cancelled.current = true;
                }}
              >
                Stop
              </button>
            </div>
          </>
        )}

        {(step === 'check' || step === 'record') && run && (
          <>
            <div className="pub-sec">
              <div className="is-h">
                Files<span className="grow" />
                {/* One file shows its size on its row only; the total is for several. */}
                {run.written.length > 1 && (
                  <span className="is-muted" style={{ textTransform: 'none', letterSpacing: 0 }}>
                    {sizeLabel(totalBytes)}
                  </span>
                )}
              </div>
              <div className="pub-list">
                {run.written.map((w) => (
                  <div key={`${w.file.documentId}:${w.file.part}`} className="is-row">
                    <span className="is-fn">{w.file.name}</span>
                    <span className="is-len is-muted">{sizeLabel(w.bytes.length)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="is-muted pub-sec">
              {sheetIds.length} sheet{sheetIds.length === 1 ? '' : 's'}, {input.purpose}, {input.date}
            </div>
            {error && <div className="pub-err">{error}</div>}
            <div className="pub-foot">
              <span className="grow" />
              <button type="button" className="dn-btn" disabled={step === 'record'} onClick={close}>
                Cancel
              </button>
              <button type="button" className="dn-btn primary" disabled={step === 'record'} onClick={() => void record()}>
                {step === 'record' ? 'Recording…' : `Record issue ${input.revision}: cannot be edited after`}
              </button>
            </div>
          </>
        )}

        {step === 'done' && run && issue && (
          <>
            <div className="pub-sec">
              <div className="iv-head">
                <span className="is-rev">{issue.revision}</span>
                <b>{issue.purpose}</b>
                <span className="is-muted">{issue.date}</span>
              </div>
            </div>
            <div className="pub-sec">
              <div className="pub-list">
                {run.written.map((w) => (
                  <div key={`${w.file.documentId}:${w.file.part}`} className="is-row">
                    <span className="is-fn">{w.file.name}</span>
                    <span className="is-len is-muted">{sizeLabel(w.bytes.length)}</span>
                    <button type="button" className="dn-btn xs" onClick={() => downloadFile(w.file.name, w.bytes, w.mime)}>
                      Download
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="pub-foot">
              <span className="grow" />
              <button
                type="button"
                className="dn-btn"
                onClick={() => {
                  st().closePublish();
                  st().ensureHostActive();
                  st().routeOpen({ kind: 'issue', refId: issue.id });
                }}
              >
                Open issue
              </button>
              <button type="button" className="dn-btn primary" onClick={() => st().closePublish()}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
