// @vitest-environment jsdom
/** The demo opens on a 3D view, alone, whatever it was published with. */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyModel } from '@core/index';
import { hasUnsavedChanges, openDemo } from '@state/projects';
import { useStore } from '@state/store';
import { tileOrder } from '@state/tileLayout';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const kinds = () => tileOrder(s().tiles.tree).map((id) => s().tiles.tiles[id].item.kind);
const EXAMPLE = readFileSync(join(__dirname, '..', 'examples', 'demo.json'), 'utf8');
const camera = (x: number) => ({ position: [x, 0, 1600] as [number, number, number], target: [0, 0, 0] as [number, number, number] });
const views = Object.fromEntries(['one', 'two'].map((id, i) => [id, { id, name: id, kind: '3d', camera3d: camera(i + 1) }]));

/** What is published: the example as `arrange` leaves it. */
const published = (arrange: () => void): string => {
  s().loadJson(EXAMPLE);
  useStore.setState((was) => ({ model: { ...was.model, views: { ...was.model.views, ...views } as never } }));
  arrange();
  const text = s().exportJson();
  useStore.setState(INITIAL_STATE, true);
  return text;
};
const open = async (text: string): Promise<void> => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url.startsWith('/api/load-latest') ? text : '[]', { headers: { 'Content-Type': 'application/json' } })));
  useStore.setState({ accountServer: true });
  await openDemo();
};

describe('the demo opens', () => {
  it('on the 3D view that was showing, with its camera', async () => {
    await open(published(() => {
      s().setViewportLayout('3d');
      s().setActiveView3d('two');
    }));
    expect([kinds(), s().viewportLayout, s().activeView3dId]).toEqual([['3d'], '3d', 'two']);
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('on the 3D view alone when it was published split', async () => {
    await open(published(() => {
      s().setViewportLayout('split-v');
      s().setActiveView3d('two');
    }));
    expect([kinds(), s().activeView3dId]).toEqual([['3d'], 'two']);
  });

  it('on the first saved 3D view when only the plan was showing', async () => {
    await open(published(() => s().setViewportLayout('2d')));
    expect([kinds(), s().activeView3dId]).toEqual([['3d'], 'one']);
    expect(s().notice).toBeNull();
  });

  it('on a 3D view without any saved one', async () => {
    await open(EXAMPLE);
    expect([kinds(), s().activeView3dId ?? null]).toEqual([['3d'], null]);
  });

  it('on the plan when it holds nothing in 3D', async () => {
    useStore.setState({ model: emptyModel() });
    s().setViewportLayout('3d');
    const empty = s().exportJson();
    useStore.setState(INITIAL_STATE, true);
    await open(empty);
    expect(kinds()).toEqual(['plan']);
  });

  it('and goes to the plan and back as anywhere', async () => {
    await open(published(() => s().setViewportLayout('2d')));
    s().setViewportLayout('2d');
    expect(kinds()).toEqual(['plan']);
    s().setViewportLayout('3d');
    expect(kinds()).toEqual(['3d']);
  });
});
