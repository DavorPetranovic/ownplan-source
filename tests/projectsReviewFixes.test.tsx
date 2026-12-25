// @vitest-environment jsdom
/**
 * Projects page, review fixes (2026-11-08): a refused project never opens as
 * an empty one; the newest of two opens wins; every project archived falls
 * back to the demo; a live save never goes out without a project; log out
 * and Reset Demo ask before dropping unsaved work; the page owns the keyboard
 * and stays hidden without an account server; a late issue list for another
 * project is dropped.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { ProjectsPage } from '@ui/ProjectsPage';
import { LoginWindow } from '@ui/panels/LoginWindow';
import { hasUnsavedChanges, markClean, openDemo, openFile, openProject, openStartProject, snapshotCanvas } from '@state/projects';
import { useOpening } from '@state/opening';
import { saveProject } from '@state/saveProject';
import { getCommand } from '@ui/commands';
import { handleGlobalKey } from '@ui/globalKeys';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const MODEL_A = () => useStore.getState().exportJson();

describe('opening projects', () => {
  it('a refused project (archived elsewhere, another account) is an error, not an empty project', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ok: false, error: 'no such project' }, 404)));
    useStore.setState({ accountServer: true, loggedIn: true, currentProject: { kind: 'project', id: 1, name: 'Mine' } });
    await expect(openProject({ id: 9, name: 'Gone' })).rejects.toThrow(/no such project/);
    expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 1, name: 'Mine' });
  });

  it('when two opens overlap, the newer one wins', async () => {
    const saved = MODEL_A();
    let releaseSlow: () => void = () => {};
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const id = (init?.headers as Record<string, string> | undefined)?.['X-Ownplan-Project'];
      if (url === '/api/load-latest' && id === '1') {
        return new Promise<Response>((r) => {
          releaseSlow = () => r(new Response(saved, { headers: { 'Content-Type': 'application/json' } }));
        });
      }
      if (url === '/api/load-latest') return Promise.resolve(new Response(saved, { headers: { 'Content-Type': 'application/json' } }));
      return Promise.resolve(json([]));
    }));
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex' });
    const slow = openProject({ id: 1, name: 'Slow' });
    await openProject({ id: 2, name: 'Fast' });
    releaseSlow();
    await slow;
    expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 2, name: 'Fast' });
  });

  it('a file loaded while the demo is on its way stays, and is seen at once', async () => {
    const saved = MODEL_A();
    let release: () => void = () => {};
    vi.stubGlobal('fetch', vi.fn((url: string) =>
      url.startsWith('/api/load-latest')
        ? new Promise<Response>((r) => {
            release = () => r(new Response(saved, { headers: { 'Content-Type': 'application/json' } }));
          })
        : Promise.resolve(json([])),
    ));
    useStore.setState({ accountServer: true, currentProject: null });
    const demo = openDemo();
    const before = useStore.getState().model;
    // One that cannot be read changes nothing.
    expect(() => openFile('{')).toThrow();
    expect([useStore.getState().model, useOpening.getState().what]).toEqual([before, 'demo']);
    openFile(saved);
    const own = useStore.getState().model;
    expect(own).not.toBe(before);
    await vi.waitFor(() => expect(useOpening.getState().what).toBeNull());
    release();
    await demo;
    expect(useStore.getState().model).toBe(own);
    expect(useStore.getState().currentProject).toEqual({ kind: 'demo' });
  });

  it('with every project archived, startup opens the demo', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/projects') return json({ ok: true, projects: [{ id: 1, name: 'Old', createdAt: 't', savedAt: null, archived: true }] });
      if (url.startsWith('/api/load-latest')) return new Response(MODEL_A(), { headers: { 'Content-Type': 'application/json' } });
      return json([]);
    }));
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex', currentProject: null });
    await openStartProject();
    expect(useStore.getState().currentProject).toEqual({ kind: 'demo' });
  });

  it('switching projects empties the issue list at once, and a late list for the old project is dropped', async () => {
    let releaseOld: () => void = () => {};
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const id = (init?.headers as Record<string, string> | undefined)?.['X-Ownplan-Project'];
      if (url === '/api/issues' && id === '1') {
        return new Promise<Response>((r) => {
          releaseOld = () => r(json([{ id: 'old', seq: 1, sheets: [], files: [] }]));
        });
      }
      if (url === '/api/issues') return Promise.resolve(json([]));
      return Promise.resolve(new Response(MODEL_A(), { headers: { 'Content-Type': 'application/json' } }));
    }));
    useStore.setState({ accountServer: true, loggedIn: true, currentProject: { kind: 'project', id: 1, name: 'One' } });
    const oldLoad = useStore.getState().loadIssues();
    await openProject({ id: 2, name: 'Two' });
    releaseOld();
    await oldLoad;
    expect(useStore.getState().issues).toEqual([]);
  });
});

describe('saving', () => {
  it('a live, signed-in save never goes out without a project (still opening)', async () => {
    const fetchMock = vi.fn(async () => json({ ok: true, version: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ accountServer: true, loggedIn: true, currentProject: null });
    expect(await saveProject()).toMatchObject({ ok: false, status: 409 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('dev (no account server) saves as before', async () => {
    const fetchMock = vi.fn(async () => json({ ok: true, version: 5 }));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ accountServer: false, loggedIn: false, currentProject: null });
    expect(await saveProject()).toMatchObject({ ok: true, version: 5 });
  });

  it('an edit made while the save travels stays unsaved', async () => {
    let finish: () => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((r) => {
      finish = () => r(json({ ok: true, version: 2 }));
    }));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ accountServer: true, loggedIn: true, currentProject: { kind: 'project', id: 3, name: 'P' } });
    markClean();
    useStore.setState({ model: { ...useStore.getState().model } });
    const saving = saveProject();
    useStore.setState({ model: { ...useStore.getState().model } }); // edited during the save
    // A parts save (stage 14) reaches fetch after its split and compression.
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    finish();
    await saving;
    expect(hasUnsavedChanges()).toBe(true);
  });

  it('a Space rename counts as unsaved', () => {
    markClean(snapshotCanvas());
    useStore.setState({ spaces: { ...useStore.getState().spaces } });
    expect(hasUnsavedChanges()).toBe(true);
  });
});

describe('asking before dropping work', () => {
  it('log out with unsaved changes asks, and Cancel keeps you signed in', async () => {
    const fetchMock = vi.fn(async () => json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex', role: 'owner', currentProject: { kind: 'project', id: 1, name: 'P' } });
    markClean();
    useStore.setState({ model: { ...useStore.getState().model } });
    render(<LoginWindow onClose={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    });
    expect(useStore.getState().loggedIn).toBe(true);
    expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/logout', expect.anything());
  });

  it('Reset Demo live opens the demo after asking; Cancel changes nothing', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    vi.stubGlobal('fetch', vi.fn(async () => json({})));
    useStore.setState({ accountServer: true, loggedIn: true, currentProject: { kind: 'project', id: 1, name: 'P' } });
    markClean();
    useStore.setState({ model: { ...useStore.getState().model } });
    getCommand('file.reset')!.run(useStore.getState());
    expect(confirm).toHaveBeenCalled();
    expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 1, name: 'P' });
  });
});

describe('the page', () => {
  it('stays hidden, and File > Projects is disabled, without an account server', () => {
    useStore.setState({ accountServer: false, showProjects: true });
    const { container } = render(<ProjectsPage />);
    expect(container.querySelector('.projects-sheet')).toBeNull();
    expect(getCommand('file.projects')!.enabled?.(useStore.getState())).toBe(false);
    expect(getCommand('file.projects')!.enabled?.({ ...useStore.getState(), accountServer: true })).toBe(true);
  });

  it('owns the keyboard while open: global keys do nothing', () => {
    useStore.setState({ showProjects: true });
    const ev = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handleGlobalKey(useStore.getState(), ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('Escape in the name field cancels the name and keeps the page open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ok: true, projects: [] })));
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex', showProjects: true });
    render(<ProjectsPage />);
    await act(async () => {});
    fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
    const input = screen.getByLabelText('Project name');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(useStore.getState().showProjects).toBe(true);
    expect(screen.queryByLabelText('Project name')).toBeNull();
  });

  it('opening the demo makes it current', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.startsWith('/api/load-latest') ? new Response(MODEL_A(), { headers: { 'Content-Type': 'application/json' } }) : json([]),
    ));
    useStore.setState({ accountServer: true, loggedIn: false });
    await openDemo();
    expect(useStore.getState().currentProject).toEqual({ kind: 'demo' });
  });
});
