/**
 * The ordinary project save: POST the project to `/api/save`. In dev the
 * middleware writes `dev-saves/save-NNNN.json`; live, a signed-in user's save
 * goes to the project open on the canvas (the Projects page, state/projects.ts),
 * named by the `X-Ownplan-Project` header. The Save button and the issue
 * publisher share this one path (A12), so the version an Issue records
 * (`Issue.saveVersion`) is the file that save wrote.
 *
 * The demo is never saved over: signed in, Save on the demo first creates a
 * project of its own (saveAsNewProject), as decided on 2026-11-08.
 *
 * Save safety (G36): each save carries the version the canvas is based on
 * (saveBase.ts). When someone saved the project since (another tab, another
 * device), the server answers 409 and nothing is written; the result then
 * carries `conflict` and the Save button offers Reload or Save as copy.
 */
import { useStore } from './store';
import { createProject, markClean, openProject, projectHeaders, rememberProject, snapshotCanvas } from './projects';
import { canTakeOut, demoOf, LOOK_ONLY_REASON } from './lookOnly';
import { baseHeaders, keyOf, sameSaveTarget, saveBaseFor, setSaveBase, versionOfResponse } from './saveBase';
import { loadAccept, loadReadSave, partsSupported, postPartsSave, readSaveResponse } from './saveParts';

export type SaveConflict = { base: number; current: number };

export type SaveResult =
  | { ok: true; version: number; target?: string }
  | { ok: false; status: number; error: string; conflict?: SaveConflict };

/** The message when something tries to save while the demo is open. */
export const DEMO_NOT_SAVED = 'The demo is not saved over. Save it as a new project first.';

/** The save in flight, if any: saves from one tab run one after another. */
let inFlight: Promise<void> | null = null;

/**
 * Save the canvas. `unchecked` sends no base version: dev's "Save as copy"
 * after a conflict, where every save is kept as its own numbered file.
 *
 * Saves are queued: a second Save (a double click, or Save during an Issue)
 * starts when the first has answered, so it sends the base the first one
 * moved and never conflicts with this tab's own write.
 */
export const saveProject = (opts: { unchecked?: boolean } = {}): Promise<SaveResult> => {
  // With nothing in flight the save starts now, so what it saves is the
  // canvas at the moment of the click.
  const run = inFlight ? inFlight.then(() => saveNow(opts)) : saveNow(opts);
  const tail: Promise<void> = run.then(
    () => {
      if (inFlight === tail) inFlight = null;
    },
    () => {
      if (inFlight === tail) inFlight = null;
    },
  );
  inFlight = tail;
  return run;
};

const saveNow = async (opts: { unchecked?: boolean }): Promise<SaveResult> => {
  const s = useStore.getState();
  if (!canTakeOut(s)) return { ok: false, status: 403, error: LOOK_ONLY_REASON };
  if (s.loggedIn && s.currentProject?.kind === 'demo') return { ok: false, status: 409, error: DEMO_NOT_SAVED };
  // Live and signed in, a save always names its project: none open yet means
  // it is still opening (a save now would land in the account's first project).
  if (s.loggedIn && s.accountServer && !s.currentProject) {
    return { ok: false, status: 409, error: 'Your project is still opening. Try again in a moment.' };
  }
  // Settle before save (stage 13): the idle verify runs now if it has not
  // run on this model, so a save never persists a result the full passes
  // would not give.
  s.settleLinks();
  // What is saved is what is on the canvas now; edits made while the save
  // travels stay unsaved.
  const snapshot = snapshotCanvas();
  const project = s.currentProject;
  try {
    const headers = { ...projectHeaders(), ...(opts.unchecked ? {} : baseHeaders(project)) };
    // A parts save (stage 14): chunked, compressed, only what the store lacks.
    // The workspace is read synchronously at the start of postPartsSave, so
    // what is saved is still the canvas at the click.
    const res = partsSupported()
      ? await postPartsSave('/api/save', headers, keyOf(project))
      : await fetch('/api/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: s.exportJson(),
        });
    let data: {
      ok?: boolean;
      version?: number;
      error?: string;
      target?: string;
      conflict?: boolean;
      baseVersion?: number;
      currentVersion?: number;
    } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      // Not JSON: no save endpoint here.
    }
    if (res.status === 409 && data.conflict) {
      const current = data.currentVersion ?? versionOfResponse(res) ?? 0;
      const base = data.baseVersion ?? saveBaseFor(project) ?? 0;
      return {
        ok: false,
        status: 409,
        error: `A newer save (v${current}) exists. This tab opened v${base}.`,
        conflict: { base, current },
      };
    }
    if (!res.ok || !data.ok || typeof data.version !== 'number')
      return { ok: false, status: res.status, error: data.error ?? `HTTP ${res.status}` };
    markClean(snapshot);
    // The base moves only while the saved project is still the one open (by
    // id: a rename replaces the currentProject object, not the project).
    const open = useStore.getState().currentProject;
    if (sameSaveTarget(open, project)) setSaveBase(open, data.version);
    return { ok: true, version: data.version, target: data.target };
  } catch (err) {
    return { ok: false, status: 0, error: (err as Error).message };
  }
};

/**
 * Save the canvas as a new project of the signed-in account: create it under
 * `name`, make it current, then save into it. The demo saves this way, and a
 * save refused as stale saves its copy this way.
 */
export const saveAsNewProject = async (name: string): Promise<SaveResult & { projectName?: string }> => {
  const was = useStore.getState();
  if (!canTakeOut(was)) return { ok: false, status: 403, error: LOOK_ONLY_REASON };
  try {
    const p = await createProject(name);
    const s = useStore.getState();
    // Another project came onto the canvas while the server answered: it is not the one to save under this name.
    if (s.currentProject !== was.currentProject) return { ok: false, status: 409, error: 'Another project was opened meanwhile. Nothing was saved.' };
    const current = { kind: 'project' as const, id: p.id, name: p.name };
    s.setCurrentProject(current);
    rememberProject(s.username, current);
    setSaveBase(current, 0); // a new project has no save yet
    const r = await saveProject();
    return r.ok ? { ...r, projectName: p.name } : r;
  } catch (err) {
    return { ok: false, status: 0, error: (err as Error).message };
  }
};

/** The demo's Save: a new project (name kept for callers). */
export const saveDemoAsProject = saveAsNewProject;

/**
 * Replace the canvas with the newest save of what is open: the project live,
 * the newest dev save in dev. Unsaved edits on the canvas are dropped.
 */
export const reloadLatestSave = async (): Promise<void> => {
  const s = useStore.getState();
  const p = s.currentProject;
  if (p?.kind === 'project') return openProject(p);
  const res = await fetch('/api/load-latest', { headers: { Accept: loadAccept() } });
  const save = res.ok ? await readSaveResponse(res, keyOf(p)) : null;
  if (!save) throw new Error(`the newest save could not be loaded (HTTP ${res.status})`);
  const version = versionOfResponse(res);
  loadReadSave(save);
  if (p?.kind === 'demo') s.setCurrentProject(demoOf(res));
  setSaveBase(p, version);
  markClean();
};
