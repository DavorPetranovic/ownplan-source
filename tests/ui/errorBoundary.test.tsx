// @vitest-environment jsdom
/** The app's error boundary: a throw while rendering leaves Save to file and Reload on screen. */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { createWall, emptyModel } from '@core/index';
import { useStore } from '@state/store';
import { ErrorBoundary } from '@ui/ErrorBoundary';

const INITIAL_STATE = useStore.getState();
const URL_FNS = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  URL.createObjectURL = URL_FNS.create;
  // jsdom has none, and the download releases its address a second later: on a busy machine that is after this.
  URL.revokeObjectURL = URL_FNS.revoke ?? (() => undefined);
  useStore.setState(INITIAL_STATE, true);
});

const Broken = (): JSX.Element => {
  throw new Error('wall build failed');
};

describe('ErrorBoundary', () => {
  it('shows its children while nothing throws', () => {
    render(
      <ErrorBoundary>
        <p>the app</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('the app')).toBeInTheDocument();
  });

  it('saves the project in hand to a file', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 200 });
    useStore.setState({ model: m });
    const blobs: Blob[] = [];
    URL.createObjectURL = ((b: Blob) => {
      blobs.push(b);
      return 'blob:x';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The app stopped');
    expect(screen.getByText('wall build failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save to file' }));
    expect(click).toHaveBeenCalledTimes(1);
    const text = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.readAsText(blobs[0]);
    });
    const models = JSON.parse(text).models as Record<string, { walls: object }>;
    expect(Object.values(models).some((x) => wallId in x.walls)).toBe(true);
    expect(screen.getByText('Saved to your downloads.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });
});
