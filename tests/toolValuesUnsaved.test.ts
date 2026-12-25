// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * The tool values and the renovation status are saved with the project, so a
 * change of one is an unsaved change (weekly review 2026-11-21): before this,
 * opening another project dropped them without asking. A project just opened
 * or saved, or a value set to what it was, is not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyModel, serializeModel, serializeProject, type SessionSnapshot } from '@core/index';
import { useStore } from '@state/store';
import { hasUnsavedChanges, markClean, openDemo, openProject } from '@state/projects';
import { saveProject } from '@state/saveProject';
import { setSaveBase } from '@state/saveBase';
import { initialToolDefaults } from '@state/slices/toolDefaults';

const INITIAL_STATE = useStore.getState();
beforeEach(() => setSaveBase(null, null));
afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const P = { id: 4, name: 'P' };

const saveText = (session?: SessionSnapshot): string =>
  serializeProject({
    activeSpaceId: 'space_model',
    spaceOrder: ['space_model'],
    spaces: { space_model: { id: 'space_model', name: 'Model', kind: '2d3d' } },
    models: { space_model: emptyModel() },
    ...(session ? { session } : {}),
  });
const TOOLS: SessionSnapshot = {
  toolValues: { defaults: { ...initialToolDefaults(), wall: { ...initialToolDefaults().wall, thickness: 110 } }, renovationStatus: 'proposed' },
};
/** A server whose newest save is `text`. */
const serve = (text: string) =>
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    String(url).startsWith('/api/load-latest')
      ? new Response(text, { headers: { 'Content-Type': 'application/json', 'X-Save-Version': '1' } })
      : new Response('{"ok":true,"version":2}', { headers: { 'Content-Type': 'application/json' } }),
  ));
const changes: [string, () => void][] = [
  ['a tool value', () => s().setToolDefaults('wall', { thickness: 333 })],
  ['the stair seed', () => s().setToolDefaults('stair', { params: { width: 1234 } })],
  ['the renovation status', () => s().setWorkingRenovationStatus('demolition')],
];

describe('not unsaved', () => {
  it('a project just opened, with and without saved tool values, over any earlier ones', async () => {
    useStore.setState({ loggedIn: true, accountServer: true });
    for (const session of [undefined, TOOLS]) {
      s().setToolDefaults('wall', { thickness: 77 });
      s().setWorkingRenovationStatus('demolition');
      serve(saveText(session));
      await openProject(P);
      expect(hasUnsavedChanges()).toBe(false);
    }
    expect(s().toolDefaults.wall.thickness).toBe(110);
    expect(s().workingRenovationStatus).toBe('proposed');
  });

  it('the demo just opened, a project never saved, and an old single-model save', async () => {
    serve(saveText(TOOLS));
    await openDemo();
    expect(hasUnsavedChanges()).toBe(false);
    serve(serializeModel(emptyModel()));
    await openProject(P);
    expect(hasUnsavedChanges()).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('none', { status: 404, headers: { 'X-Project-Empty': '1' } })));
    await openProject(P);
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('a value set to what it already is, or changed and put back', () => {
    markClean();
    const { thickness } = s().toolDefaults.wall;
    s().setToolDefaults('wall', { thickness });
    s().setWorkingRenovationStatus(s().workingRenovationStatus);
    expect(hasUnsavedChanges()).toBe(false);
    s().setToolDefaults('wall', { thickness: 333 });
    s().setToolDefaults('wall', { thickness });
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('a running door tool, or the storey picked again', () => {
    markClean();
    s().setActiveLevel(s().activeLevelId);
    s().startOpeningTool('door');
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe('unsaved', () => {
  it.each(changes)('%s, until it is saved', async (_name, change) => {
    serve(saveText());
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    change();
    expect(hasUnsavedChanges()).toBe(true);
    expect(await saveProject()).toMatchObject({ ok: true });
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('a value changed while the save travels', async () => {
    serve(saveText());
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    s().setToolDefaults('wall', { thickness: 111 });
    const saving = saveProject();
    s().setToolDefaults('wall', { thickness: 222 });
    await saving;
    expect(hasUnsavedChanges()).toBe(true);
  });
});
