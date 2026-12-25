// @vitest-environment jsdom
/**
 * A 3D view printed as a picture (v129) in Properties and in its palette:
 * Print as, the picture's size, the quiet word when it is out of date, and
 * Update picture in place of the crop tools. The taking itself is stubbed: it
 * needs a graphics card.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

const update = vi.hoisted(() => vi.fn(async () => 1));
vi.mock('@render/picture/pictureJob', async (original) => ({ ...(await original<typeof import('@render/picture/pictureJob')>()), updatePictures: update }));

import { emptyModel, pictureStamp, serializeModel, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { usePictureJob } from '@render/picture/pictureJob';
import { PictureLine, PrintAs, UpdateAllPictures } from '@ui/panels/PictureFields';
import { PictureNote } from '@ui/PictureNote';
import { DrawingActions } from '@ui/palette/DrawingActions';

const INITIAL = useStore.getState();
const s = () => useStore.getState();
const vp = (id = 'a') => s().model.sheets.s1.viewports[id];

beforeEach(() => {
  const m: SceneModel = emptyModel();
  m.views.v3 = { id: 'v3', name: 'Garden side', kind: '3d', scale: 100, camera3d: { position: [-9000, -12_000, 5000], target: [0, 0, 1500] } };
  const at = (id: string, x: number) => ({ id, viewId: 'v3', sheetRect: { x, y: 60, w: 150, h: 100 }, number: id });
  m.sheets.s1 = { id: 's1', name: 'Views', size: 'A3', viewports: { a: at('a', 20), b: at('b', 200) } };
  m.sheetOrder = ['s1'];
  s().loadJson(serializeModel(m));
});
afterEach(() => {
  cleanup();
  update.mockClear();
  usePictureJob.setState({ job: null });
  useStore.setState(INITIAL, true);
});

const take = (id = 'a', of = pictureStamp(s().model, s().model.views.v3, vp(id).sheetRect)) =>
  s().setDrawingPictures([
    { sheetId: 's1', viewportId: id, viewId: 'v3', picture: { id: `pic_${id}`, image: { mime: 'image/jpeg', data: 'A'.repeat(4000), width: 1181, height: 787 }, of } },
  ]);

const palette = () =>
  render(<DrawingActions palette={{ target: { kind: 'drawing', sheetId: 's1', id: 'a' }, x: 0, y: 0 } as unknown as Parameters<typeof DrawingActions>[0]['palette']} />);

describe('Print as', () => {
  it('takes the first picture when Picture is chosen, and goes back to lines in one undo step', () => {
    const { rerender } = render(<PrintAs sheetId="s1" vp={vp()} />);
    const select = screen.getByLabelText('Print as');
    expect(select).toHaveValue('lines');
    fireEvent.change(select, { target: { value: 'picture' } });
    expect(update).toHaveBeenCalledWith([{ sheetId: 's1', viewportId: 'a' }]);
    take();
    rerender(<PrintAs sheetId="s1" vp={vp()} />);
    expect(select).toHaveValue('picture');
    fireEvent.change(select, { target: { value: 'lines' } });
    expect(vp().picture).toBeUndefined();
    s().undo();
    expect(vp().picture).toEqual({ id: 'pic_a' });
  });
});

describe('the picture in Properties', () => {
  it('says its size, and only when it is old that it has changed', () => {
    take();
    const { rerender } = render(<PictureLine model={s().model} vp={vp()} />);
    expect(screen.getByText(/1181 x 787 px, 3 KB/)).toBeInTheDocument();
    expect(screen.queryByText(/Changed since/)).not.toBeInTheDocument();
    take('a', 'earlier');
    rerender(<PictureLine model={s().model} vp={vp()} />);
    expect(screen.getByText(/Changed since it was taken/)).toBeInTheDocument();
  });

  it('offers to update all of them when several are old', () => {
    take('a', 'earlier');
    const { rerender } = render(<UpdateAllPictures model={s().model} sheetId="s1" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    take('b', 'earlier');
    rerender(<UpdateAllPictures model={s().model} sheetId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Update 2 pictures' }));
    expect(update).toHaveBeenCalledWith([{ sheetId: 's1', viewportId: 'a' }, { sheetId: 's1', viewportId: 'b' }]);
  });
});

describe('the drawing palette', () => {
  it('has the crop tools for lines and Update picture for a picture', () => {
    const { unmount } = palette();
    expect(screen.getByRole('button', { name: 'Crop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update picture' })).not.toBeInTheDocument();
    unmount();
    take();
    palette();
    expect(screen.queryByRole('button', { name: 'Crop' })).not.toBeInTheDocument();
    expect(screen.queryByText(/1:100/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update picture' }));
    expect(update).toHaveBeenCalledWith([{ sheetId: 's1', viewportId: 'a' }]);
  });
});

describe('over the frame on the sheet', () => {
  const note = (id: string) => render(<svg><PictureNote model={s().model} sheetId="s1" vp={vp(id)} pageH={297} /></svg>).container.textContent;
  it('shows the progress of the picture being taken and the place of the next', () => {
    const drawings = [{ sheetId: 's1', viewportId: 'a' }, { sheetId: 's1', viewportId: 'b' }];
    usePictureJob.setState({ job: { done: 0, drawings, startedAt: Date.now() - 4000 } });
    expect(note('a')).toBe('Taking picture 1 of 2, 4 s');
    expect(note('b')).toBe('Waiting: picture 2 of 2');
    usePictureJob.setState({ job: { done: 1, drawings, startedAt: Date.now() - 4000 } });
    expect(note('a')).toBe('Taken, shown when all 2 are done');
    expect(note('b')).toBe('Taking picture 2 of 2, 4 s');
  });
  it('is empty for lines and for a picture that is there', () => {
    expect(note('b')).toBe('');
    take();
    expect(note('a')).toBe('');
  });
});
