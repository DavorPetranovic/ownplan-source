// @vitest-environment jsdom
/**
 * G36 save safety, the app side: opening a project records the version it
 * loaded, every Save sends it as X-Base-Version, a 409 comes back as a
 * conflict (nothing marked clean), and the Save button opens the conflict
 * prompt offering Reload or Save as copy.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { hasUnsavedChanges, markClean, openProject, PROJECT_HEADER } from '@state/projects';
import { reloadLatestSave, saveAsNewProject, saveProject } from '@state/saveProject';
import { BASE_VERSION_HEADER, baseHeaders, saveBaseFor, setSaveBase } from '@state/saveBase';
import { Toolbar } from '@ui/Toolbar';
import { emptyModel, serializeModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
beforeEach(() => setSaveBase(null, null));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
});

type Init = RequestInit & { headers?: Record<string, string> };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const MODEL = () => serializeModel(emptyModel());
const P = { kind: 'project' as const, id: 4, name: 'Example St' };

/** A server whose project 4 is at `version`; saves from a stale base are refused. */
const server = (start: number) => {
  let version = start;
  const calls: [string, Init | undefined][] = [];
  const fetchMock = vi.fn(async (url: string, init?: Init) => {
    calls.push([url, init]);
    if (url === '/api/load-latest') return new Response(MODEL(), { headers: { 'Content-Type': 'application/json', 'X-Save-Version': String(version) } });
    if (url === '/api/projects') return json({ ok: true, project: { id: 12, name: 'Example St (copy)', createdAt: 't', savedAt: null, archived: false } });
    if (url === '/api/save') {
      const base = init?.headers?.[BASE_VERSION_HEADER];
      if (init?.headers?.[PROJECT_HEADER] === '12') return json({ ok: true, version: 1, target: 'private' });
      if (base !== undefined && Number(base) !== version) {
        return json({ ok: false, conflict: true, baseVersion: Number(base), currentVersion: version, error: 'stale' }, 409);
      }
      version += 1;
      return json({ ok: true, version, target: 'private' });
    }
    return json({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, bump: () => (version += 1) };
};

describe('the save base', () => {
  it('belongs to one project: another project, or none, sends no header', () => {
    setSaveBase(P, 5);
    expect(baseHeaders(P)).toEqual({ [BASE_VERSION_HEADER]: '5' });
    expect(baseHeaders({ ...P, id: 5 })).toEqual({});
    expect(baseHeaders({ kind: 'demo' })).toEqual({});
    expect(baseHeaders(null)).toEqual({});
    setSaveBase(P, null);
    expect(saveBaseFor(P)).toBeNull();
  });
});

describe('saving against the version the tab opened', () => {
  it('opening records the loaded version, a save sends it and moves it on', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    expect(saveBaseFor(useStore.getState().currentProject)).toBe(7);
    expect(await saveProject()).toMatchObject({ ok: true, version: 8 });
    expect(srv.calls.at(-1)![1]!.headers![BASE_VERSION_HEADER]).toBe('7');
    expect(await saveProject()).toMatchObject({ ok: true, version: 9 });
    expect(srv.calls.at(-1)![1]!.headers![BASE_VERSION_HEADER]).toBe('8');
  });

  it('a project never saved opens at base 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('none', { status: 404, headers: { 'X-Project-Empty': '1' } })));
    await openProject(P);
    expect(saveBaseFor(P)).toBe(0);
  });

  it('a newer save on the server: refused as a conflict, the canvas stays unsaved', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    srv.bump(); // another tab saved v8
    useStore.setState({ model: { ...useStore.getState().model } });
    const r = await saveProject();
    expect(r).toMatchObject({ ok: false, status: 409, conflict: { base: 7, current: 8 } });
    expect(hasUnsavedChanges()).toBe(true);
    expect(saveBaseFor(useStore.getState().currentProject)).toBe(7);
  });

  it('Save as copy makes a new project and saves into it from base 0', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true, username: 'kim' });
    await openProject(P);
    srv.bump();
    const r = await saveAsNewProject('Example St (copy)');
    expect(r).toMatchObject({ ok: true, version: 1 });
    const save = srv.calls.at(-1)![1]!.headers!;
    expect(save[PROJECT_HEADER]).toBe('12');
    expect(save[BASE_VERSION_HEADER]).toBe('0');
    expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 12, name: 'Example St (copy)' });
  });

  it('Reload opens the newest save and takes its version as the base', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    srv.bump();
    await reloadLatestSave();
    expect(saveBaseFor(useStore.getState().currentProject)).toBe(8);
    expect(await saveProject()).toMatchObject({ ok: true, version: 9 });
  });

  it('dev (no project): the base comes from the dev save, and an unchecked save sends none', async () => {
    const srv = server(3);
    markClean();
    await reloadLatestSave();
    expect(saveBaseFor(null)).toBe(3);
    srv.bump();
    expect(await saveProject()).toMatchObject({ ok: false, conflict: { base: 3, current: 4 } });
    expect(await saveProject({ unchecked: true })).toMatchObject({ ok: true, version: 5 });
    expect(srv.calls.at(-1)![1]!.headers![BASE_VERSION_HEADER]).toBeUndefined();
  });
});

describe('saves from one tab (review of PR 64)', () => {
  /** Hold every /api/save response until `release()`, so saves overlap. */
  const holdSaves = () => {
    const inner = globalThis.fetch as unknown as (url: string, init?: Init) => Promise<Response>;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = 0;
    vi.stubGlobal('fetch', async (url: string, init?: Init) => {
      if (url === '/api/save') {
        started += 1;
        await gate;
      }
      return inner(url, init);
    });
    return { release, started: () => started };
  };

  it('two overlapping saves both succeed: the second waits and sends the base the first moved', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    const hold = holdSaves();
    const a = saveProject();
    const b = saveProject();
    // A parts save (stage 14) reaches fetch after its split and compression.
    await vi.waitFor(() => expect(hold.started()).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(hold.started()).toBe(1); // the second has not been sent yet
    hold.release();
    expect(await a).toMatchObject({ ok: true, version: 8 });
    expect(await b).toMatchObject({ ok: true, version: 9 });
    const bases = srv.calls.filter(([u]) => u === '/api/save').map(([, i]) => i!.headers![BASE_VERSION_HEADER]);
    expect(bases).toEqual(['7', '8']);
    expect(saveBaseFor(useStore.getState().currentProject)).toBe(9);
  });

  it('a failed save does not block the next one', async () => {
    server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    const inner = globalThis.fetch;
    let first = true;
    vi.stubGlobal('fetch', async (url: string, init?: Init) => {
      if (url === '/api/save' && first) {
        first = false;
        throw new Error('offline');
      }
      return (inner as unknown as (u: string, i?: Init) => Promise<Response>)(url, init);
    });
    const [a, b] = await Promise.all([saveProject(), saveProject()]);
    expect(a).toMatchObject({ ok: false, status: 0, error: 'offline' });
    expect(b).toMatchObject({ ok: true, version: 8 });
  });

  it('renaming the open project during a save still moves the base', async () => {
    server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    const hold = holdSaves();
    const a = saveProject();
    await vi.waitFor(() => expect(hold.started()).toBe(1));
    useStore.getState().setCurrentProject({ kind: 'project', id: 4, name: 'Example St renamed' });
    hold.release();
    expect(await a).toMatchObject({ ok: true, version: 8 });
    expect(saveBaseFor(useStore.getState().currentProject)).toBe(8);
    expect(await saveProject()).toMatchObject({ ok: true, version: 9 });
  });

  it('switching to another project during a save leaves that project without a base', async () => {
    server(7);
    useStore.setState({ loggedIn: true, accountServer: true });
    await openProject(P);
    const hold = holdSaves();
    const a = saveProject();
    await vi.waitFor(() => expect(hold.started()).toBe(1));
    useStore.getState().setCurrentProject({ kind: 'project', id: 5, name: 'Other' });
    hold.release();
    expect(await a).toMatchObject({ ok: true, version: 8 });
    expect(saveBaseFor({ kind: 'project', id: 5, name: 'Other' })).toBeNull();
  });
});

describe('the conflict prompt', () => {
  it('opens on a stale save and reloads the newest save', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true, username: 'kim' });
    await openProject(P);
    srv.bump();
    render(<Toolbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('v8 was saved after this tab opened v7');
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload v8' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(saveBaseFor(useStore.getState().currentProject)).toBe(8);
  });

  it('Save as copy asks for a name and saves a new project', async () => {
    const srv = server(7);
    useStore.setState({ loggedIn: true, accountServer: true, username: 'kim' });
    await openProject(P);
    srv.bump();
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('Example St (copy)');
    render(<Toolbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Save as copy' }));
    await waitFor(() => expect(screen.getByText('Saved v1')).toBeInTheDocument());
    expect(prompt).toHaveBeenCalledWith(expect.any(String), 'Example St (copy)');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(useStore.getState().currentProject).toMatchObject({ id: 12 });
  });
});
