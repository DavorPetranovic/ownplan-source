/**
 * The publish run (S9; UI-85 to UI-90): Review > Render > Check > Record >
 * Download, driven by the Publish dialog. The pure steps are in
 * `core/issue/publish.ts`; this file does what needs the app:
 *
 * - Review (`reviewIssue`): the files the set will write and the blocking
 *   checks, from the stored model only (UI-91: never the working copy).
 * - Render (`renderIssue`): an ordinary save first (the same path as the Save
 *   button, A12), whose version the Issue records; then one sheet at a time,
 *   yielding to the browser between sheets (UI-88), with one progress line
 *   in the dialog and the status bar (UI-87). Cancel stops after the current
 *   sheet and records nothing. Section HLR runs here, per sheet (A11).
 * - Record (`recordIssue`): the one irreversible step. The files and the
 *   frozen snapshot go to the ledger's file store first, then the Issue is
 *   appended; the ledger refuses a duplicate id or a gap in the sequence.
 *
 * Nothing here touches the undo stack: the Issue lives outside the save.
 */
import {
  buildIssueRecord,
  buildIssueSnapshot,
  currentRevision,
  issueChecks,
  issueSetSheetIds,
  makeId,
  planIssueFiles,
  renderIssueSheet,
  sheetIssueContexts,
  sheetNumberOf,
  snapshotBytes,
  writeIssueFiles,
  type Id,
  type Issue,
  type IssueCheck,
  type IssueRunInput,
  type MasterRef,
  type PlannedFile,
  type RenderedIssueSheet,
  type SceneModel,
  type WrittenFile,
} from '@core/index';
import { precomputeSectionBeyond } from '@render/projection/sectionExport';
import { issuePlanPrintOptions } from '@render/projection/planExport';
import { useStore, hostModel, projectItems } from './store';
import { itemsForRenderReady, UNDERLAY_LOADING_NOTICE } from './itemDrawings';
import { canTakeOut, LOOK_ONLY_REASON } from './lookOnly';
import { saveProject } from './saveProject';
import { projectHeaders } from './projects';

const st = () => useStore.getState();

/** Shown wherever Publish is off because the server keeps no issue ledger. */
export const LEDGER_UNAVAILABLE = 'Issues cannot be recorded on this server.';

/** Each listed sheet's current revision and date, from the ledger. */
export const currentRevisions = (m: SceneModel, issues: readonly Issue[]): IssueRunInput['current'] => {
  const out: Record<Id, { revision: string; date: string }> = {};
  for (const id of Object.keys(m.sheets)) {
    const cur = currentRevision(id, issues);
    if (cur) out[id] = cur;
  }
  return out;
};

/** What the Review step shows: the files and the blocking checks. */
export const reviewIssue = (setId: Id, input: IssueRunInput): { files: PlannedFile[]; checks: IssueCheck[] } => {
  const s = st();
  const m = hostModel(s);
  const set = m.issueSets[setId];
  if (!set) return { files: [], checks: [{ key: 'gone', text: 'The issue set no longer exists.' }] };
  const masters = s.mastersForRender();
  return { files: planIssueFiles(m, set, input, masters), checks: issueChecks(m, set, input, masters) };
};

/** `m:ss` for an elapsed time. */
export const elapsedLabel = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

/** The one progress line (UI-87): done of total, percentage, elapsed, the item in hand. */
export const progressLine = (done: number, total: number, ms: number, item: string): string =>
  `Rendering ${done} / ${total} sheets (${total ? Math.round((done / total) * 100) : 100} %), ${elapsedLabel(ms)}${item ? `, ${item}` : ''}`;

/** Everything Render hands to Check and Record. */
export interface RenderedIssue {
  setId: Id;
  input: IssueRunInput;
  /** The model as rendered (the record copies from this, not from a later edit). */
  model: SceneModel;
  masters: Record<Id, MasterRef>;
  sheetIds: Id[];
  rendered: Record<Id, RenderedIssueSheet>;
  written: WrittenFile[];
  saveVersion: number;
  publishedAt: string;
  runLog: Issue['runLog'];
}

export type RenderResult = { ok: true; run: RenderedIssue } | { ok: false; cancelled?: boolean; error: string };

/** Let the browser paint between sheets (UI-88). */
const yieldToBrowser = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** The app build an Issue and its PDFs name (never printed). */
const buildOf = (): { sha: string; buildTime: string } =>
  typeof __BUILD_INFO__ === 'undefined'
    ? { sha: 'unknown', buildTime: '' }
    : { sha: __BUILD_INFO__.sha, buildTime: __BUILD_INFO__.buildTime };

/** Save, then render sheet by sheet and write the files. */
export const renderIssue = async (
  setId: Id,
  input: IssueRunInput,
  opts: { onProgress: (line: string) => void; cancelled: () => boolean },
): Promise<RenderResult> => {
  if (!canTakeOut(st())) return { ok: false, error: LOOK_ONLY_REASON };
  st().ensureHostActive();
  const started = Date.now();
  const runLog: Issue['runLog'] = [];
  const say = (line: string) => {
    opts.onProgress(line);
    st().setIssueProgress(line);
  };
  try {
    say('Saving the project');
    // Snapshot the model and the templates in the same synchronous step that
    // serializes the save (`saveProject` builds its body before its first
    // await), so the version the Issue records is exactly what is checked and
    // printed. An edit landing while the save is in flight is not in either.
    const s = st();
    const m = hostModel(s);
    const masters = s.mastersForRender();
    const saved = await saveProject();
    if (!saved.ok)
      return {
        ok: false,
        error: saved.status === 401 ? 'Log in first: the issue records the save it was made from.' : `The project could not be saved: ${saved.error}`,
      };
    runLog.push({ stage: 'save', item: `v${saved.version}`, ms: Date.now() - started });

    const set = m.issueSets[setId];
    if (!set) return { ok: false, error: 'The issue set no longer exists.' };
    // The model may have changed since Review (undo stays live under the
    // dialog): check the saved snapshot again; Review lists what fails.
    const failing = issueChecks(m, set, input, masters);
    if (failing.length) return { ok: false, error: `Changed since Review: ${failing[0].text}` };
    const sheetIds = issueSetSheetIds(m, set);
    const files = planIssueFiles(m, set, input, masters);
    const items = await itemsForRenderReady(useStore.getState, m, sheetIds);
    if (!items) return { ok: false, error: UNDERLAY_LOADING_NOTICE };
    const contexts = sheetIssueContexts(m, set, input);

    const rendered: Record<Id, RenderedIssueSheet> = {};
    for (let i = 0; i < sheetIds.length; i++) {
      const id = sheetIds[i];
      const sh = m.sheets[id];
      say(progressLine(i, sheetIds.length, Date.now() - started, `${sheetNumberOf(m, sh)} ${sh.name}`.trim()));
      await yieldToBrowser();
      if (opts.cancelled()) return { ok: false, cancelled: true, error: 'Stopped: nothing was recorded.' };
      const t0 = Date.now();
      rendered[id] = renderIssueSheet(m, id, masters, precomputeSectionBeyond(m, [id]), {
        items,
        issueBySheet: contexts,
        ...issuePlanPrintOptions(m, [id]),
      });
      runLog.push({ stage: 'render', item: sheetNumberOf(m, sh), ms: Date.now() - t0 });
    }
    say(progressLine(sheetIds.length, sheetIds.length, Date.now() - started, ''));
    await yieldToBrowser();
    const publishedAt = new Date().toISOString();
    const t1 = Date.now();
    const written = writeIssueFiles(files, rendered, { producer: `Ownplan ${buildOf().sha}`, createdAt: publishedAt });
    for (const w of written) runLog.push({ stage: 'write', item: w.file.name, ms: Date.now() - t1, bytes: w.bytes.length });
    return {
      ok: true,
      run: { setId, input, model: m, masters, sheetIds, rendered, written, saveVersion: saved.version, publishedAt, runLog },
    };
  } catch (err) {
    return { ok: false, error: `Rendering failed: ${(err as Error).message}` };
  } finally {
    st().setIssueProgress(null);
  }
};

/** Store bytes in the ledger's file store under their hash. */
const putBlob = async (sha: string, bytes: Uint8Array, mime: string): Promise<void> => {
  const res = await fetch(`/api/issues/files/${sha}`, {
    method: 'PUT',
    headers: { 'Content-Type': mime, ...projectHeaders() },
    body: bytes as unknown as BodyInit,
  });
  if (!res.ok) {
    let why = `HTTP ${res.status}`;
    try {
      why = ((await res.json()) as { error?: string }).error ?? why;
    } catch {
      // keep the status
    }
    throw new Error(`a file could not be stored (${why})`);
  }
};

export type RecordResult = { ok: true; issue: Issue } | { ok: false; error: string };

/** Record the issue (UI-90): store the files and the snapshot, then append the Issue. */
export const recordIssue = async (run: RenderedIssue): Promise<RecordResult> => {
  try {
    // The sequence follows the ledger as it is now, not as it was at startup.
    await st().loadIssues();
    const s = st();
    if (s.issueLedger !== 'ready') return { ok: false, error: LEDGER_UNAVAILABLE };
    const seq = s.issues.reduce((n, i) => Math.max(n, i.seq), 0) + 1;
    const set = run.model.issueSets[run.setId];
    if (!set) return { ok: false, error: 'The issue set no longer exists.' };
    const id = makeId('issue');
    const t0 = Date.now();
    const contexts = sheetIssueContexts(run.model, set, run.input);
    const templateNames = Object.fromEntries(projectItems(s).sheetTemplates.map((t) => [t.id, t.name]));
    const snap = snapshotBytes(
      buildIssueSnapshot(id, run.model, run.sheetIds, run.rendered, contexts, run.masters, templateNames),
    );
    for (const w of run.written) await putBlob(w.sha256, w.bytes, w.mime);
    await putBlob(snap.sha256, snap.bytes, 'application/json');
    const issue = buildIssueRecord(run.model, {
      id,
      seq,
      set,
      input: run.input,
      publishedAt: run.publishedAt,
      publishedBy: s.loggedIn && s.username ? s.username : 'local',
      saveVersion: run.saveVersion,
      build: buildOf(),
      snapshot: { blobId: snap.sha256, bytes: snap.bytes.length, sha256: snap.sha256 },
      written: run.written,
      rendered: run.rendered,
      runLog: [...run.runLog, { stage: 'record', item: `issue ${seq}`, ms: Date.now() - t0, bytes: snap.bytes.length }],
    });
    const res = await fetch('/api/issues', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...projectHeaders() },
      body: JSON.stringify(issue),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        msg = ((await res.json()) as { error?: string }).error ?? msg;
      } catch {
        // keep the status
      }
      return { ok: false, error: `The issue was not recorded: ${msg}` };
    }
    st().addIssueRecord(issue);
    return { ok: true, issue };
  } catch (err) {
    return { ok: false, error: `The issue was not recorded: ${(err as Error).message}` };
  }
};

export { downloadFile } from './download';

/** Fetch stored bytes back from the ledger (History: download again, the snapshot). */
export const fetchIssueBlob = async (blobId: string): Promise<Uint8Array | null> => {
  try {
    const res = await fetch(`/api/issues/files/${blobId}`, { headers: projectHeaders() });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
};

/** Human file size: "84 KB", "2.4 MB". */
export const sizeLabel = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
