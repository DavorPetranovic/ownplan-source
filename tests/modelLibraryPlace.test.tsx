// @vitest-environment jsdom
/**
 * Model Library Place follows Import 3D Model's rule (canPlaceModel): the
 * window may stay open while the user enters a revolve or object editor or a
 * terrain edit, but Place is disabled there, and a download that finishes
 * after such a switch is dropped instead of committed into the editor's space.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { canPlaceModel } from '@state/slices/importedModels';
import { getCommand } from '@ui/commands';
import { ModelLibraryWindow } from '@ui/panels/ModelLibraryWindow';

const ITEM = { id: 'sample-car-000000', name: 'Sample Car', category: 'Vehicles', bytes: 100, addedAt: '2026-11-25T00:00:00.000Z' };

const base = { spaces: { a: {}, r: { revolve: {} }, o: { object: {} } }, activeSpaceId: 'a', activeTerrainId: null } as never;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useStore.setState({ activeTerrainId: null });
});

describe('canPlaceModel', () => {
  it('allows the active model space only', () => {
    const s = base as { spaces: Record<string, unknown>; activeSpaceId: string; activeTerrainId: string | null };
    expect(canPlaceModel(s as never)).toBe(true);
    expect(canPlaceModel({ ...s, activeSpaceId: 'r' } as never)).toBe(false);
    expect(canPlaceModel({ ...s, activeSpaceId: 'o' } as never)).toBe(false);
    expect(canPlaceModel({ ...s, activeTerrainId: 't1' } as never)).toBe(false);
  });

  it('is the rule of both File menu commands', () => {
    expect(getCommand('file.import3d')?.enabled).toBe(canPlaceModel);
    expect(getCommand('file.modelLibrary')?.enabled).toBe(canPlaceModel);
  });
});

describe('Model Library window', () => {
  it('disables Place while a terrain is being edited', async () => {
    const fetchMock = vi.fn(async () => Response.json({ items: [ITEM] }));
    vi.stubGlobal('fetch', fetchMock);
    const importSpy = vi.spyOn(useStore.getState(), 'importModelFromFiles');
    render(<ModelLibraryWindow onClose={() => {}} />);
    const place = await screen.findByRole('button', { name: 'Place' });
    expect(place).toBeEnabled();

    act(() => useStore.setState({ activeTerrainId: 't1' }));
    expect(place).toBeDisabled();
    fireEvent.click(place);
    expect(fetchMock).toHaveBeenCalledTimes(1); // the list only, no download
    expect(importSpy).not.toHaveBeenCalled();

    act(() => useStore.setState({ activeTerrainId: null }));
    expect(place).toBeEnabled();
  });

  it('drops a download that lands after the user entered a terrain edit', async () => {
    let release: (r: Response) => void = () => {};
    const fetchMock = vi.fn(async (url: string) =>
      url === '/api/library' ? Response.json({ items: [ITEM] }) : new Promise<Response>((r) => (release = r)),
    );
    vi.stubGlobal('fetch', fetchMock);
    const importModelFromFiles = vi.fn(async () => null);
    useStore.setState({ importModelFromFiles });
    render(<ModelLibraryWindow onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Place' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    act(() => useStore.setState({ activeTerrainId: 't1' }));
    await act(async () => release(new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Place' })).toBeInTheDocument());
    expect(importModelFromFiles).not.toHaveBeenCalled();
  });
});
