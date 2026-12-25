// @vitest-environment jsdom
/**
 * The look-only demo: the one rule and everything that reads it (commands,
 * buttons, files, saves, the clipboard). The server's part: tests/lookOnlyDemo.test.ts.
 */
import './indexedDBStub'; // must load before @state/store
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadFile } from '@state/download';
import { renderIssue } from '@state/issuePublish';
import { canTakeOut, LOOK_ONLY_REASON } from '@state/lookOnly';
import { openDemo, type CurrentProject } from '@state/projects';
import { demoStarted, openDemoOrSay, useDemoUnread } from '@state/demoUnread';
import { speciesDrawn } from '@state/publishDemo';
import { resetPartsBase } from '@state/saveParts';
import { saveAsNewProject, saveProject } from '@state/saveProject';
import { useStore } from '@state/store';
import { allCommands, getCommand, isEnabled } from '@ui/commands';
import { DemoUnread } from '../../src/ui/DemoUnread';
import { ErrorBoundary } from '../../src/ui/ErrorBoundary';
import { PublishDemoDialog } from '../../src/ui/PublishDemoDialog';
import { Toolbar } from '../../src/ui/Toolbar';
import { LOOK_ONLY_HEADER } from '../../worker/demoHeaders';

const LOOK: CurrentProject = { kind: 'demo', lookOnly: true };
const visitor = { currentProject: LOOK, loggedIn: false, username: null, role: null, clipboard: null } as const;

beforeEach(() => {
  useStore.setState({ ...visitor });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useStore.setState({ currentProject: null, loggedIn: false, username: null, role: null, clipboard: null, notice: null, accountServer: false });
  resetPartsBase();
});

describe('the rule', () => {
  it('holds for visitors and members in a look-only demo, and for nobody else', () => {
    const may = (currentProject: CurrentProject | null, role: 'owner' | 'member' | null) => canTakeOut({ currentProject, role, loggedIn: role !== null });
    expect(may(LOOK, null)).toBe(false);
    expect(may(LOOK, 'member')).toBe(false);
    expect(may(LOOK, 'owner')).toBe(true);
    expect(may({ kind: 'demo' }, null)).toBe(true);
    expect(may({ kind: 'project', id: 1, name: 'House' }, 'member')).toBe(true);
    expect(may(null, null)).toBe(true);
  });

  it('turns off every command that hands the model out, with the reason, and leaves looking and editing on', () => {
    const s = useStore.getState();
    const out = allCommands().filter((c) => c.takesOut).map((c) => c.id).sort();
    expect(out).toEqual(['file.exportDxfSheet', 'file.exportDxfView', 'file.exportIfc', 'file.exportPdf', 'window.agent']);
    // A new export must be marked: whatever the menu files under Export is.
    expect(allCommands().filter((c) => c.group === 'Export' && !c.takesOut).map((c) => c.id)).toEqual([]);
    for (const id of out) {
      expect(isEnabled(getCommand(id)!, s)).toBe(false);
      expect(getCommand(id)!.disabledReason?.(s)).toBe(LOOK_ONLY_REASON);
    }
    const owner = { ...s, loggedIn: true, role: 'owner' as const };
    expect(isEnabled(getCommand('file.exportIfc')!, owner)).toBe(true);
    for (const id of ['edit.undo', 'edit.copy', 'edit.paste']) expect(getCommand(id)!.takesOut).toBeUndefined();
  });

  it('stops the file, the save, the copy as a project and the issue at their own doors', async () => {
    const made = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() }));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    downloadFile('a.ifc', 'x', 'text/plain');
    expect(made).not.toHaveBeenCalled();
    expect(useStore.getState().notice).toContain(LOOK_ONLY_REASON);
    useStore.setState({ loggedIn: true, role: 'member' });
    expect(await saveProject()).toMatchObject({ ok: false, error: LOOK_ONLY_REASON });
    expect(await saveAsNewProject('Mine')).toMatchObject({ ok: false, error: LOOK_ONLY_REASON });
    expect(await renderIssue('set', {} as never, { onProgress: () => {}, cancelled: () => false })).toMatchObject({ ok: false, error: LOOK_ONLY_REASON });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useStore.getState().currentProject).toEqual(LOOK);
  });

  it('keeps its lock when the answer to a save as a new project comes after the demo opened', async () => {
    useStore.setState({ currentProject: { kind: 'project', id: 3, name: 'House' }, loggedIn: true, role: 'member' });
    let answer = (_: Response): void => {};
    const asked = vi.fn(() => new Promise<Response>((done) => (answer = done)));
    vi.stubGlobal('fetch', asked);
    const saving = saveAsNewProject('Mine');
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    useStore.setState({ currentProject: LOOK });
    answer(Response.json({ id: 9, name: 'Mine' }));
    expect(await saving).toMatchObject({ ok: false, status: 409 });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(useStore.getState().currentProject).toEqual(LOOK);
  });

  it('empties the clipboard on the way to another project, for a visitor only', () => {
    const copied = { levelId: 'l' } as never;
    useStore.setState({ clipboard: copied });
    useStore.getState().setCurrentProject({ kind: 'project', id: 1, name: 'Mine' });
    expect(useStore.getState().clipboard).toBeNull();
    // What was copied in a project of one's own travels as before.
    useStore.setState({ clipboard: copied });
    useStore.getState().setCurrentProject({ kind: 'demo' });
    expect(useStore.getState().clipboard).toBe(copied);
    useStore.setState({ ...visitor, loggedIn: true, role: 'owner', clipboard: copied });
    useStore.getState().setCurrentProject({ kind: 'project', id: 1, name: 'Mine' });
    expect(useStore.getState().clipboard).toBe(copied);
  });

  it('turns off Save, and Save to file on the error page', () => {
    render(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    act(() => useStore.setState({ currentProject: { kind: 'demo' } }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    cleanup();
    act(() => useStore.setState({ ...visitor }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = (): never => {
      throw new Error('broken');
    };
    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save to file' })).toBeNull();
  });

  it("a file of one's own loaded over it saves as any other", async () => {
    const own = useStore.getState().exportJson();
    const { container } = render(<Toolbar />);
    useStore.setState({ clipboard: { levelId: 'l' } as never });
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File([own], 'mine.json')] } });
    await waitFor(() => expect(useStore.getState().currentProject).toEqual({ kind: 'demo' }));
    expect(useStore.getState().clipboard).toBeNull();
  });
});

describe('publishing and opening in the app', () => {
  it('the dialog publishes look only unless told otherwise, and the demo opens as the server marks it', async () => {
    const own = useStore.getState().exportJson();
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      asked.push(u);
      if (u.startsWith('/api/save')) return Response.json({ ok: true, version: 7 });
      if (u.startsWith('/api/load-latest')) return new Response(own, { headers: { 'Content-Type': 'application/json', [LOOK_ONLY_HEADER]: '1' } });
      return new Response('', { status: 404 });
    });
    useStore.setState({ loggedIn: true, role: 'owner', currentProject: { kind: 'project', id: 1, name: 'House' } });
    render(<PublishDemoDialog />);
    const open = () => act(() => void getCommand('file.publishDemo')!.run(useStore.getState()));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Published (v7).');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    open();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Published (v7).');
    expect(asked).toEqual(['/api/save?target=demo&look=only', '/api/save?target=demo']);
    useStore.setState({ loggedIn: false, role: null });
    await act(() => openDemo());
    expect(useStore.getState().currentProject).toEqual(LOOK);
  });

  it('names the species the model draws, of single plants and of areas', () => {
    const m = { plants: { a: { speciesId: 'fern', form: 'plant' } }, plantingAreas: { b: { mix: [{ speciesId: 'moss', weight: 1 }] } } };
    expect(speciesDrawn([m as never, m as never])).toEqual(['fern|plant', 'moss|plant']);
  });
});

describe('a demo that does not come', () => {
  const LINE = 'The demo cannot be loaded now.';
  const answer = (demo: () => Response | Promise<Response>) =>
    vi.stubGlobal('fetch', async (u: string) => (u.startsWith('/api/load-latest') ? demo() : new Response('', { status: 404 })));
  afterEach(() => useDemoUnread.setState({ on: null, busy: false, tries: 0 }));

  it('is said in one line with Try again, for an error, a limit, a broken answer and no network', async () => {
    const own = useStore.getState().exportJson();
    // Every version number in it, the models' too.
    const newer = own.replace(/"version":\s*\d+/g, '"version":9999');
    render(<DemoUnread />);
    const bad: (() => Response | Promise<Response>)[] = [
      () => new Response('', { status: 500 }),
      () => new Response('Too Many Requests', { status: 429 }),
      () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
      () => new Response('{"half', { headers: { 'Content-Type': 'application/json' } }),
      () => new Response(newer, { headers: { 'Content-Type': 'application/json' } }),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ];
    for (const [i, b] of bad.entries()) {
      answer(b);
      await act(() => openDemoOrSay());
      expect(screen.queryByRole('alert')?.textContent ?? '', `case ${i}`).toContain(LINE);
      act(() => useDemoUnread.setState({ on: null }));
    }
    await act(() => openDemoOrSay());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(useDemoUnread.getState().tries).toBe(1);
    // The loading display takes its place meanwhile (OpeningCover.tsx): there is nothing to press twice.
    expect(screen.queryByRole('button')).toBeNull();
    // The start it asked for brings the demo.
    answer(() => new Response(own, { headers: { 'Content-Type': 'application/json', [LOOK_ONLY_HEADER]: '1' } }));
    await act(async () => {
      await openDemoOrSay();
      demoStarted();
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(useStore.getState().currentProject).toEqual(LOOK);
  });

  it('gives way to a file opened meanwhile, and leaves the empty start where no demo was ever published', async () => {
    const own = useStore.getState().exportJson();
    render(<DemoUnread />);
    answer(() => new Response('', { status: 500 }));
    await act(() => openDemoOrSay());
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => useStore.getState().loadJson(own));
    expect(screen.queryByRole('alert')).toBeNull();
    answer(() => new Response('no online save yet', { status: 404 }));
    await act(() => openDemoOrSay());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(useStore.getState().currentProject).toEqual({ kind: 'demo' });
  });
});
