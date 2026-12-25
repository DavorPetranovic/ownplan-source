/**
 * Taking pictures of 3D views (v129) with the page they are taken in stood in
 * for: one undo step for all, a failed one left out and named, the camera each
 * is taken with.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const page = vi.hoisted(() => ({ opened: 0, closed: 0, opens: true, sound: true, fails: new Set<string>(), takes: [] as { viewId: string; camera: unknown }[] }));
vi.mock('@render/picture/pictureFrame', () => ({
  openPictureFrame: async () => {
    if (!page.opens) throw new Error('The picture could not be started');
    page.opened++;
    return {
      stage: {
        open: () => undefined,
        take: async (viewId: string, size: { width: number; height: number }, camera: unknown) => {
          page.takes.push({ viewId, camera });
          // An error of another page is no Error of this one.
          if (page.fails.has(viewId)) throw { message: 'The 3D view did not finish loading' };
          return { mime: 'image/jpeg', data: 'AAAA', ...size };
        },
        sound: () => page.sound,
        close: () => undefined,
      },
      close: () => void page.closed++,
    };
  },
}));

import { emptyModel, serializeModel, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { updatePictures, usePictureJob } from '@render/picture/pictureJob';

const INITIAL = useStore.getState();
const s = () => useStore.getState();
const pictureOf = (id: string) => s().model.sheets.s1.viewports[id].picture;

beforeEach(() => {
  Object.assign(page, { opened: 0, closed: 0, opens: true, sound: true, fails: new Set(), takes: [] });
  const m: SceneModel = emptyModel();
  m.sheets.s1 = { id: 's1', name: 'Views', size: 'A1', viewports: {} };
  m.sheetOrder = ['s1'];
  ['Garden', 'Dusk', 'Kitchen'].forEach((name, i) => {
    const id = name.toLowerCase();
    m.views[id] = { id, name, kind: '3d', scale: 100, camera3d: { position: [-9000, -12_000, 5000], target: [0, 0, 1500] } };
    m.sheets.s1.viewports[id] = { id, viewId: id, sheetRect: { x: 20 + i * 200, y: 60, w: 150, h: 100 }, number: `${i + 1}`, picture: {} };
  });
  s().loadJson(serializeModel(m));
});
afterEach(() => useStore.setState(INITIAL, true));

describe('updating several pictures', () => {
  it('is one undo step', async () => {
    const n = s().history.past.length;
    expect(await updatePictures()).toBe(3);
    expect(s().history.past.length).toBe(n + 1);
    for (const id of ['garden', 'dusk', 'kitchen']) expect(pictureOf(id)!.id).toBeTruthy();
    s().undo();
    for (const id of ['garden', 'dusk', 'kitchen']) expect(pictureOf(id)).toEqual({});
    expect(page.opened).toBe(1);
    expect(page.closed).toBe(1);
  });

  it('leaves out one that fails, names it, and takes the rest in the same page', async () => {
    page.fails.add('dusk');
    expect(await updatePictures()).toBe(2);
    expect(pictureOf('garden')!.id).toBeTruthy();
    expect(pictureOf('dusk')).toEqual({});
    expect(pictureOf('kitchen')!.id).toBeTruthy();
    expect(s().notice).toBe('Picture not taken: Dusk (The 3D view did not finish loading)');
    expect(page.opened).toBe(1);
    expect(page.closed).toBe(1);
    expect(usePictureJob.getState().job).toBeNull();
  });

  it('goes on in a fresh page when the one a picture failed in is at fault, or two in a row fail in it', async () => {
    page.fails.add('garden');
    page.sound = false;
    expect(await updatePictures()).toBe(2);
    expect(page.opened).toBe(2);
    Object.assign(page, { opened: 0, closed: 0, sound: true });
    page.fails.add('dusk');
    s().updateView('kitchen', { projection3d: 'parallel' });
    expect(await updatePictures(['garden', 'dusk', 'kitchen'].map((viewportId) => ({ sheetId: 's1', viewportId })))).toBe(1);
    expect(page.opened).toBe(2);
    expect(page.closed).toBe(2);
  });

  it('does not wait for each when no page opens', async () => {
    page.opens = false;
    const n = s().history.past.length;
    expect(await updatePictures()).toBe(0);
    expect(s().notice).toBe('Pictures not taken: Garden (The picture could not be started), Dusk, Kitchen');
    expect(s().history.past.length).toBe(n);
  });
});

describe('the camera', () => {
  it('is the view\'s own in perspective and a long lens from far off for a parallel view', async () => {
    s().updateView('dusk', { projection3d: 'parallel' });
    await updatePictures();
    const of = (id: string) => page.takes.find((t) => t.viewId === id)!.camera as { position: number[]; fov?: number };
    expect(of('garden')).toEqual(s().model.views.garden.camera3d);
    expect(of('dusk').fov).toBeLessThan(0.5);
    expect(Math.hypot(...of('dusk').position)).toBeGreaterThan(1e6);
  });
});
