/**
 * Projects (the Projects page): an account's own projects on the server
 * (worker/index.ts), the shared demo, and which one the canvas shows. Save,
 * load and the issue ledger name the open project with the
 * `X-Ownplan-Project` header (projectHeaders); without it the server uses
 * the account's first project, as before projects existed. In dev there is
 * no account server: the Projects page is hidden and the canvas works on the
 * dev saves as before (`accountServer` false).
 */
import { emptyModel, serializeModel } from '@core/index';
import { committedModel, FILE_DEFAULT_LAYOUT, useStore, type AppState } from './store';
import { sheetIdForDrawingNo } from './exampleLink';
import { demoOf } from './lookOnly';
import { showDemoIn3d } from './demoView';
import { beginOpening, covered, shown, tellBytes, tellStage, useOpening } from './opening';
import { askPacks, askPacksAhead, packList, type PackList } from './plantPacks';
import { keyOf, setSaveBase, versionOfResponse } from './saveBase';
import { answerOf, forgetSplitCache, loadAccept, loadReadSave, readSaveResponse, type LoadedSave, type ReadSteps } from './saveParts';
import { useVegetation3d } from './vegetation3d';

export const PROJECT_HEADER = 'X-Ownplan-Project';
const LAST_PROJECT_KEY = 'cadd.lastProject';

export type ProjectSummary = { id: number; name: string; createdAt: string; savedAt: string | null; archived: boolean };
export type CurrentProject = { kind: 'project'; id: number; name: string } | { kind: 'demo'; /** Visitors only look at it (lookOnly.ts). */ lookOnly?: true };

/** The header naming the open project, for save, load and issue requests. */
export const projectHeaders = (): Record<string, string> => {
  const p = useStore.getState().currentProject;
  return p?.kind === 'project' ? { [PROJECT_HEADER]: String(p.id) } : {};
};

// --- unsaved changes -------------------------------------------------------------
// Every edit commits a new model object (and a Space rename or reorder a new
// spaces map); switching Spaces only moves existing objects around. So the
// canvas has unsaved changes when it holds an object that was not there at
// the last open or save. The tool values are saved with the project too; they
// compare by content, so a value set to what it was is no change.

type Snapshot = Set<unknown>;
let clean: Snapshot | null = null;
const objectsOf = (
  s: Pick<AppState, 'model' | 'inactiveSpaceData' | 'spaces' | 'spaceOrder' | 'toolDefaults' | 'workingRenovationStatus'>,
): unknown[] => [
  // A slider or scrub preview is not an unsaved change (stage 11): its gesture's base counts.
  committedModel(s),
  s.spaces,
  s.spaceOrder,
  ...Object.values(s.inactiveSpaceData).map((d) => d?.model),
  JSON.stringify([s.toolDefaults, s.workingRenovationStatus]),
];
/** What the canvas holds now; mark exactly this clean when a save of it succeeds. */
export const snapshotCanvas = (): Snapshot => new Set(objectsOf(useStore.getState()));
export const markClean = (snapshot: Snapshot = snapshotCanvas()): void => {
  clean = snapshot;
};
export const hasUnsavedChanges = (): boolean => {
  if (!clean) return false;
  const c = clean;
  return objectsOf(useStore.getState()).some((o) => o !== undefined && !c.has(o));
};
/** Ask before replacing unsaved work; true when there is none or the user agrees. */
export const confirmLeave = (what: string): boolean =>
  !hasUnsavedChanges() || window.confirm(`${what}? Changes on the canvas that are not saved will be lost.`);

// --- remembered project (per browser, per account) -----------------------------------

export const rememberProject = (username: string | null, p: CurrentProject): void => {
  if (!username) return;
  try {
    localStorage.setItem(`${LAST_PROJECT_KEY}:${username}`, p.kind === 'project' ? String(p.id) : 'demo');
  } catch {
    // storage blocked: the next visit opens the most recent project
  }
};
export const lastProject = (username: string | null): number | 'demo' | null => {
  if (!username) return null;
  try {
    const v = localStorage.getItem(`${LAST_PROJECT_KEY}:${username}`);
    if (v === 'demo') return 'demo';
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};

// --- server calls ------------------------------------------------------------------------

const json = async <T>(res: Response): Promise<T> => {
  let data: unknown = {};
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  const d = data as { ok?: boolean; error?: string };
  if (!res.ok || d.ok === false) throw new Error(d.error ?? `HTTP ${res.status}`);
  return data as T;
};

export const listProjects = async (): Promise<ProjectSummary[]> =>
  (await json<{ projects: ProjectSummary[] }>(await fetch('/api/projects'))).projects;

export const createProject = async (name: string): Promise<ProjectSummary> =>
  (
    await json<{ project: ProjectSummary }>(
      await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }),
    )
  ).project;

export const updateProject = async (id: number, patch: { name?: string; archived?: boolean }): Promise<ProjectSummary> =>
  (
    await json<{ project: ProjectSummary }>(
      await fetch('/api/projects/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...patch }),
      }),
    )
  ).project;

// --- opening --------------------------------------------------------------------------------
// Opens can overlap (startup still loading when you pick a project): each one
// takes a number, and only the newest may change the canvas.

let openGeneration = 0;

/** Tells the cover how far the save of one opening has come (ui/OpeningCover.tsx), while that is the newest. */
const stepsOf = (gen: number): ReadSteps => {
  const newest = (): boolean => gen === openGeneration;
  return {
    bytes: (got, all) => void (newest() && tellBytes(got, all)),
    here: async () => {
      if (!newest()) return;
      tellStage('open');
      await shown();
    },
  };
};

/** A bundled demo scene (demo.json), for when the server has no demo save. None ships: an empty project opens instead. */
const bundledDemo = async (): Promise<string | null> => {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}demo.json`);
    return res.ok && res.headers.get('content-type')?.includes('application/json') ? await res.text() : null;
  } catch {
    return null;
  }
};

/**
 * Put a project's model on the canvas (an empty one for a project never saved)
 * and make it current. `version` is the save it came from (0: never saved),
 * the base a later Save checks against (saveBase.ts); null leaves Save unchecked.
 */
const show = (gen: number, save: string | LoadedSave | null, p: CurrentProject, remember = true, version: number | null = null): void => {
  if (gen !== openGeneration) return; // a newer open won
  const s = useStore.getState();
  if (save && typeof save === 'object') loadReadSave(save);
  else {
    forgetSplitCache();
    s.loadJson(save ?? serializeModel(emptyModel()));
  }
  s.setCurrentProject(p);
  setSaveBase(p, version);
  if (remember) rememberProject(s.username, p);
  markClean();
  // The previous project's issues never show under this one, even for a moment.
  useStore.setState({ issues: [], issueLedger: 'loading' });
  void s.loadIssues();
};

/**
 * Load a file of the visitor's own. Where the demo is still on its way the
 * file is the newer opening and takes its place: the canvas is uncovered, and
 * the demo does not replace it when it arrives. A file that cannot be read
 * changes nothing.
 */
export const openFile = (text: string): void => {
  if (useOpening.getState().what !== 'demo') return useStore.getState().loadJson(text);
  show(openGeneration, text, { kind: 'demo' }, false);
  openGeneration++;
  beginOpening('project')();
};

/** Open one of the account's projects. A project never saved opens empty. */
export const openProject = covered('project', async (p: Pick<ProjectSummary, 'id' | 'name'>): Promise<void> => {
  const gen = ++openGeneration;
  const res = await answerOf('/api/load-latest', { [PROJECT_HEADER]: String(p.id), Accept: loadAccept() });
  // Only the server's "no save yet" reply means empty; any other refusal is an error.
  if (res.status === 404 && res.headers.get('X-Project-Empty') === '1') {
    show(gen, null, { kind: 'project', id: p.id, name: p.name }, true, 0);
    return;
  }
  if (!res.ok) {
    let why = `HTTP ${res.status}`;
    try {
      why = ((await res.json()) as { error?: string }).error ?? why;
    } catch {
      // keep the status
    }
    throw new Error(`“${p.name}” could not be opened: ${why}`);
  }
  const version = versionOfResponse(res);
  const current = { kind: 'project' as const, id: p.id, name: p.name };
  const save = await readSaveResponse(res, keyOf(current), stepsOf(gen));
  if (!save) throw new Error(`“${p.name}” could not be opened: the server sent no save`);
  show(gen, save, current, true, version);
});

export const DEMO_UNREAD = 'The demo cannot be loaded now.';

/**
 * Open the shared demo: the online demo save, else the bundled scene, else an
 * empty start where no demo was ever published (404). Anything else that keeps
 * it from opening is thrown.
 */
export const openDemo = covered('demo', async (): Promise<void> => {
  const gen = ++openGeneration;
  let save: LoadedSave | null = null;
  let res: Response | null = null;
  // Its plants are asked for the moment the model is here: the list of them is fetched meanwhile.
  let packs: PackList | null = null;
  if (useVegetation3d.getState().detailed) void packList().then((list) => (packs = list));
  try {
    res = await answerOf('/api/load-latest?source=demo', { Accept: loadAccept() });
    if (res.ok) save = await readSaveResponse(res, keyOf({ kind: 'demo' }), stepsOf(gen));
  } catch {
    // offline or cut off: the bundled scene
  }
  const own = save ?? (await bundledDemo());
  if (gen !== openGeneration) return;
  if (!own && res?.status !== 404) throw new Error(DEMO_UNREAD);
  show(gen, own, save ? demoOf(res) : { kind: 'demo' });
  showDemoIn3d();
  // What the 3D view brings along is no change of the visitor's.
  if (gen === openGeneration) markClean();
  // At once where the list is here: building the 3D view holds the page next.
  if (save) packs ? askPacks(packs) : void askPacksAhead();
});

// --- example projects (project workspace pages, /project/<slug>/) -------------------------
// A link `?project=<slug>&sheet=<drawing no>` opens the example model published
// at /project/<slug>/model.json, on that sheet. It opens as the demo does: Save
// makes a project of your own, and the link never becomes "the last project".

export { exampleFromUrl } from './exampleLink';

/** Open an example project, on a sheet when one is named. False when there is no such example. */
export const openExample = covered('project', async (slug: string, sheet: string | null): Promise<boolean> => {
  const gen = ++openGeneration;
  let text: string | null = null;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}project/${slug}/model.json`);
    if (res.ok && res.headers.get('content-type')?.includes('application/json')) text = await res.text();
  } catch {
    // offline or missing: not an example
  }
  if (text === null || gen !== openGeneration) return false;
  show(gen, text, { kind: 'demo' }, false);
  const s = useStore.getState();
  s.setViewportLayout(FILE_DEFAULT_LAYOUT);
  const sheetId = sheet ? sheetIdForDrawingNo(s.model.sheets, sheet) : null;
  if (sheetId) s.setActiveSheet(sheetId);
  return true;
});

/**
 * After sign-in (or at startup when signed in): reopen the project this
 * browser last had open for the account, else the most recently saved one,
 * else the demo (every project archived).
 */
export const openStartProject = async (): Promise<void> => {
  const s = useStore.getState();
  const projects = (await listProjects()).filter((p) => !p.archived);
  const last = lastProject(s.username);
  if (last === 'demo') return openDemo();
  // The server lists the most recently saved first.
  const pick = projects.find((p) => p.id === last) ?? projects[0];
  return pick ? openProject(pick) : openDemo();
};
