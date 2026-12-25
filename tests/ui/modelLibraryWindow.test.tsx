// @vitest-environment jsdom
import './indexedDBStub'; // must load before @state/store
/**
 * File > Model Library…: the window lists the library grouped by category,
 * Place hands the entry's zip to the same import path as File > Import 3D
 * Model, and the add and delete controls are the owner's only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useStore } from '@state/store';
import { commandsInMenu } from '@ui/commands';
import { ModelLibraryWindow } from '@ui/panels/ModelLibraryWindow';
import { formatSize, groupByCategory, suggestedName, zipForLibrary, type LibraryItem } from '@ui/panels/modelLibrary';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
});

const ITEMS: LibraryItem[] = [
  { id: 'sample-chair-aaaaaa', name: 'Sample Chair', category: 'Furniture', bytes: 52_000, addedAt: '2026-11-25T00:00:00Z' },
  { id: 'sample-car-bbbbbb', name: 'Sample Car', category: 'Vehicles', bytes: 3_400_000, addedAt: '2026-11-25T00:00:00Z' },
  { id: 'sample-van-cccccc', name: 'Sample Van', category: 'Vehicles', bytes: 900, addedAt: '2026-11-25T00:00:00Z' },
];
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

/** A fetch answering the list and each download; records every call. */
const stubFetch = (items: LibraryItem[] = ITEMS) => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/library') return Response.json({ items });
    if (url.startsWith('/api/library/')) return new Response(ZIP, { headers: { 'Content-Type': 'application/zip' } });
    return new Response('no', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('Model Library window', () => {
  it('sits in the File menu right after Import 3D Model and toggles its window', () => {
    const ids = commandsInMenu('file').map((c) => c.id);
    expect(ids[ids.indexOf('file.import3d') + 1]).toBe('file.modelLibrary');
    const cmd = commandsInMenu('file').find((c) => c.id === 'file.modelLibrary')!;
    cmd.run(useStore.getState());
    expect(useStore.getState().resourceWindows.modelLibrary).toBe(true);
  });

  it('lists the models grouped by category, with sizes', async () => {
    stubFetch();
    render(<ModelLibraryWindow onClose={() => {}} />);
    await screen.findByText('Sample Car');
    const text = document.querySelector('.model-library')!.textContent!;
    expect(text.indexOf('Furniture')).toBeLessThan(text.indexOf('Sample Chair'));
    expect(text.indexOf('Sample Chair')).toBeLessThan(text.indexOf('Vehicles'));
    expect(text.indexOf('Vehicles')).toBeLessThan(text.indexOf('Sample Car'));
    expect(screen.getByText('3.4 MB')).toBeTruthy();
    expect(screen.getByText('1 KB')).toBeTruthy();
  });

  it('Place hands a zip File named after the model to the import path', async () => {
    const fetchMock = stubFetch();
    const importModelFromFiles = vi.fn(async (_files: File[]) => 'imodel_1');
    useStore.setState({ importModelFromFiles });
    render(<ModelLibraryWindow onClose={() => {}} />);
    const row = await screen.findByTestId('library-row-sample-car-bbbbbb');
    fireEvent.click(row.querySelector('button')!);
    await waitFor(() => expect(importModelFromFiles).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith('/api/library/sample-car-bbbbbb');
    const [files] = importModelFromFiles.mock.calls[0];
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('Sample Car.zip');
    expect(new Uint8Array(await files[0].arrayBuffer())).toEqual(ZIP);
  });

  it('a failed download shows a notice and imports nothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url === '/api/library' ? Response.json({ items: ITEMS }) : Response.json({ ok: false, error: 'no such model' }, { status: 404 }))),
    );
    const importModelFromFiles = vi.fn(async () => null);
    useStore.setState({ importModelFromFiles });
    render(<ModelLibraryWindow onClose={() => {}} />);
    fireEvent.click((await screen.findByTestId('library-row-sample-car-bbbbbb')).querySelector('button')!);
    await waitFor(() => expect(useStore.getState().notice).toMatch(/no such model/));
    expect(importModelFromFiles).not.toHaveBeenCalled();
  });

  it('shows add and delete to the owner only', async () => {
    stubFetch();
    useStore.setState({ loggedIn: true, role: 'owner', username: 'owner' });
    render(<ModelLibraryWindow onClose={() => {}} />);
    await screen.findByText('Sample Car');
    expect(screen.getByText('Add model…')).toBeTruthy();
    expect(screen.getByLabelText('Delete Sample Car')).toBeTruthy();
    cleanup();

    for (const auth of [{ loggedIn: true, role: 'member' as const, username: 'member' }, { loggedIn: false, role: null, username: null }]) {
      useStore.setState(auth);
      render(<ModelLibraryWindow onClose={() => {}} />);
      await screen.findByText('Sample Car');
      expect(screen.queryByText('Add model…')).toBeNull();
      expect(screen.queryByLabelText('Delete Sample Car')).toBeNull();
      cleanup();
    }
  });

  it('an empty library says so in one line', async () => {
    stubFetch([]);
    render(<ModelLibraryWindow onClose={() => {}} />);
    expect(await screen.findByText('No models yet.')).toBeTruthy();
  });
});

describe('model library helpers', () => {
  it('groups in listing order and formats sizes', () => {
    expect(groupByCategory(ITEMS).map(([c, l]) => [c, l.length])).toEqual([
      ['Furniture', 1],
      ['Vehicles', 2],
    ]);
    expect(formatSize(52_000)).toBe('52 KB');
    expect(formatSize(12_345_678)).toBe('12.3 MB');
  });

  it('zips a model and its textures flat; passes a zip through', async () => {
    const model = new File([new Uint8Array([1, 2])], 'Sample Car.fbx');
    const tex = new File([new Uint8Array([3])], 'paint.png');
    const zipped = await zipForLibrary([model, tex]);
    const entries = unzipSync(new Uint8Array(await zipped.arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual(['Sample Car.fbx', 'paint.png']);
    const zip = new File([ZIP], 'bundle.zip');
    expect(await zipForLibrary([zip])).toBe(zip);
    expect(suggestedName([tex, model])).toBe('Sample Car');
  });
});
