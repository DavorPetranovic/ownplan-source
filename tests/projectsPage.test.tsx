// @vitest-environment jsdom
/**
 * Projects page (2026-11-08): the demo and your own projects; save names the
 * open project with X-Ownplan-Project; the demo is never saved over (Save
 * on it makes a new project); opening over unsaved work asks first.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { ProjectsPage } from '@ui/ProjectsPage';
import { hasUnsavedChanges, markClean, PROJECT_HEADER, projectHeaders } from '@state/projects';
import { DEMO_NOT_SAVED, saveDemoAsProject, saveProject } from '@state/saveProject';
import { cleanProjectName, parseProjectHeader, projectStoreName, MAX_PROJECT_NAME } from '../worker/logic';
import { emptyModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
});

const reply = (body: unknown, status = 200, type = 'application/json') =>
  Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': type } }));

describe('server helpers', () => {
  it('reads the project header strictly and names project stores apart from other stores', () => {
    expect(parseProjectHeader(null)).toBeNull();
    expect(parseProjectHeader(' 12 ')).toBe(12);
    for (const bad of ['0', '-1', '1.5', 'abc', '12x', '01']) expect(parseProjectHeader(bad), bad).toBe('bad');
    expect(projectStoreName(7)).toBe('p:7');
  });

  it('cleans project names and refuses empty or long ones', () => {
    expect(cleanProjectName('  Example   St  ')).toBe('Example St');
    expect(cleanProjectName('')).toBeNull();
    expect(cleanProjectName('   ')).toBeNull();
    expect(cleanProjectName(42)).toBeNull();
    expect(cleanProjectName('x'.repeat(MAX_PROJECT_NAME + 1))).toBeNull();
  });
});

describe('the open project', () => {
  it('is named on save, load and issue requests, and nothing is named for the demo', () => {
    useStore.getState().setCurrentProject({ kind: 'project', id: 9, name: 'Example St' });
    expect(projectHeaders()).toEqual({ [PROJECT_HEADER]: '9' });
    useStore.getState().setCurrentProject({ kind: 'demo' });
    expect(projectHeaders()).toEqual({});
  });

  it('counts an edit as unsaved and a Space switch as not', () => {
    markClean();
    expect(hasUnsavedChanges()).toBe(false);
    const before = useStore.getState().model;
    // A Space switch moves model objects around without making new ones.
    useStore.setState({ inactiveSpaceData: { other: { model: before, history: { past: [], future: [] } } } as never });
    expect(hasUnsavedChanges()).toBe(false);
    useStore.setState({ model: { ...before } });
    expect(hasUnsavedChanges()).toBe(true);
    markClean();
    expect(hasUnsavedChanges()).toBe(false);
  });
});

describe('saving', () => {
  it('sends the open project with the save and marks the canvas clean', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => reply({ ok: true, version: 3, target: 'private' }));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ loggedIn: true, currentProject: { kind: 'project', id: 4, name: 'A' } });
    useStore.setState({ model: { ...useStore.getState().model } });
    expect(await saveProject()).toEqual({ ok: true, version: 3, target: 'private' });
    expect((fetchMock.mock.calls[0][1]!.headers as Record<string, string>)[PROJECT_HEADER]).toBe('4');
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('never saves over the demo when signed in', async () => {
    const fetchMock = vi.fn(() => reply({ ok: true, version: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    useStore.setState({ loggedIn: true, currentProject: { kind: 'demo' } });
    expect(await saveProject()).toEqual({ ok: false, status: 409, error: DEMO_NOT_SAVED });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('saves the demo as a new project: creates it, makes it current, then saves into it', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (url === '/api/projects') return reply({ ok: true, project: { id: 11, name: 'From demo', createdAt: 't', savedAt: null, archived: false } });
      return reply({ ok: true, version: 1, target: 'private' });
    }));
    useStore.setState({ loggedIn: true, username: 'kim', currentProject: { kind: 'demo' } });
    const r = await saveDemoAsProject('From demo');
    expect(r).toMatchObject({ ok: true, version: 1, projectName: 'From demo' });
    expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 11, name: 'From demo' });
    expect(calls.map(([u]) => u)).toEqual(['/api/projects', '/api/save']);
    expect((calls[1][1]!.headers as Record<string, string>)[PROJECT_HEADER]).toBe('11');
  });
});

describe('the Projects page', () => {
  const projects = [
    { id: 2, name: 'Example St', createdAt: '2026-11-01T00:00:00Z', savedAt: '2026-11-07T00:00:00Z', archived: false },
    { id: 1, name: 'My project', createdAt: '2026-10-01T00:00:00Z', savedAt: null, archived: false },
    { id: 3, name: 'Old test', createdAt: '2026-10-02T00:00:00Z', savedAt: null, archived: true },
  ];

  it('lists the demo and your projects, with archived ones folded away', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/projects' ? reply({ ok: true, projects }) : reply({}, 404))));
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex', showProjects: true, currentProject: { kind: 'project', id: 2, name: 'Example St' } });
    render(<ProjectsPage />);
    await waitFor(() => expect(screen.getByText('My project')).toBeInTheDocument());
    expect(screen.getByText('Demo')).toBeInTheDocument();
    expect(screen.getByText('Example St').closest('li')).toHaveClass('on');
    expect(screen.getByText('Archived (1)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New project' })).toBeInTheDocument();
  });

  it('opens a project and closes the page', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      urls.push(url);
      if (url === '/api/projects') return reply({ ok: true, projects });
      if (url === '/api/load-latest') return Promise.resolve(new Response('not saved', { status: 404, headers: { 'X-Project-Empty': '1' } }));
      return reply([]);
    }));
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex', showProjects: true, currentProject: { kind: 'project', id: 2, name: 'Example St' } });
    markClean();
    render(<ProjectsPage />);
    await waitFor(() => expect(screen.getByText('My project')).toBeInTheDocument());
    const row = screen.getByText('My project').closest('li')!;
    await act(async () => {
      fireEvent.click(row.querySelector('button:last-child')!);
    });
    await waitFor(() => expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 1, name: 'My project' }));
    expect(useStore.getState().showProjects).toBe(false);
    // A project never saved opens empty.
    expect(Object.keys(useStore.getState().model.walls ?? {})).toHaveLength(Object.keys(emptyModel().walls ?? {}).length);
  });

  it('asks before replacing unsaved work, and stays when told no', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/projects' ? reply({ ok: true, projects }) : reply({}, 404))));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    useStore.setState({ accountServer: true, loggedIn: true, username: 'alex', showProjects: true, currentProject: { kind: 'project', id: 2, name: 'Example St' } });
    markClean();
    useStore.setState({ model: { ...useStore.getState().model } });
    render(<ProjectsPage />);
    await waitFor(() => expect(screen.getByText('My project')).toBeInTheDocument());
    fireEvent.click(screen.getByText('My project').closest('li')!.querySelector('button:last-child')!);
    expect(confirm).toHaveBeenCalled();
    expect(useStore.getState().currentProject).toEqual({ kind: 'project', id: 2, name: 'Example St' });
    expect(useStore.getState().showProjects).toBe(true);
  });

  it('signed out, lists only the demo and offers to log in', () => {
    vi.stubGlobal('fetch', vi.fn(() => reply({}, 401)));
    useStore.setState({ accountServer: true, loggedIn: false, showProjects: true });
    render(<ProjectsPage />);
    expect(screen.getByText('Demo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
  });
});
