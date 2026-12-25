// @vitest-environment jsdom
/**
 * Image reference underlays (v63): an image embeds its pixels in the model
 * (travels with the save, unlike DXF bytes in IndexedDB) and its crop boundary
 * is edited by its parts like a fill's outline (tests/underlayBoundary.test.ts).
 * These tests cover the store/persistence side; texture decode + canvas encode
 * are browser-only (verified in-app).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { deserializeModel, serializeModel, emptyModel, type Reference } from '@core/index';
import { seedClipRings } from '@state/slices/underlayEdit';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const IMAGE = { mime: 'image/jpeg', data: 'aGVsbG8=', width: 400, height: 300 };

/** Add an image reference to the active model; returns its id. */
const addImage = (placement?: Reference['placement']): string =>
  s().addReference({ name: 'aerial.png', kind: 'image', image: { ...IMAGE }, placement });

describe('seedClipRings: what a boundary edit starts from', () => {
  it('an un-cropped image seeds its full pixel rectangle', () => {
    const ref: Reference = { id: 'r', name: 'x', kind: 'image', image: { ...IMAGE } };
    expect(seedClipRings(ref)).toEqual([
      [
        [0, 0],
        [400, 0],
        [400, 300],
        [0, 300],
      ],
    ]);
  });

  it('an existing clip wins over the rectangle, holes included', () => {
    const clip = {
      outer: [
        [10, 10],
        [90, 10],
        [50, 80],
      ] as [number, number][],
      holes: [
        [
          [30, 20],
          [40, 20],
          [35, 30],
        ] as [number, number][],
      ],
    };
    const ref: Reference = { id: 'r', name: 'x', kind: 'image', image: { ...IMAGE }, clip };
    expect(seedClipRings(ref)).toEqual([clip.outer, ...clip.holes]);
  });

  it('a DXF seeds from its drawn bounds; one not read yet has no extent', () => {
    const dxf: Reference = { id: 'r', name: 'x', kind: 'dxf' };
    expect(seedClipRings(dxf)).toBeNull();
    expect(seedClipRings(dxf, { bounds: { min: [-5, 10], max: [95, 60] } })).toEqual([
      [
        [-5, 10],
        [95, 10],
        [95, 60],
        [-5, 60],
      ],
    ]);
  });

  it('a vector PDF page seeds from its paper size', () => {
    const pdf: Reference = { id: 'r', name: 'x', kind: 'pdf', page: 1, pageSize: [420, 297] };
    expect(seedClipRings(pdf)?.[0][2]).toEqual([420, 297]);
  });
});

describe('the crop refuses a ring that crosses itself', () => {
  it('a crossing outer is refused with the notice; a clean one lands', () => {
    const id = addImage();
    const before = s().model;
    s().setReferenceClip(id, { outer: [[0, 0], [400, 300], [400, 0], [0, 300]], holes: [] });
    expect(s().model).toBe(before);
    expect(s().notice).toBe('Shape crosses itself.');
    s().setReferenceClip(id, { outer: [[0, 0], [400, 0], [400, 300], [0, 300]], holes: [] });
    expect(s().model.references[id].clip?.outer).toHaveLength(4);
  });

  it('a crossing hole drawn with the crop command is refused and stays to fix', () => {
    const id = addImage();
    s().setReferenceClip(id, { outer: [[0, 0], [400, 0], [400, 300], [0, 300]], holes: [] });
    s().startCropHole(id);
    for (const p of [[10, 10], [100, 100], [100, 10], [10, 100]] as [number, number][]) s().addCropPoint(p);
    s().finishCropRing();
    expect(s().model.references[id].clip?.holes).toEqual([]);
    expect(s().crop?.points).toHaveLength(4);
  });
});

describe('image reference persistence + opacity', () => {
  it('the embedded payload, clip and opacity round-trip through the save JSON', () => {
    const m = emptyModel();
    m.references['ref-1'] = {
      id: 'ref-1',
      name: 'aerial.png',
      kind: 'image',
      image: { ...IMAGE },
      opacity: 0.55,
      placement: { x: 10, y: 20, scale: 25, rotation: 15 },
      clip: {
        outer: [
          [0, 0],
          [400, 0],
          [200, 300],
        ],
        holes: [],
      },
    };
    const back = deserializeModel(serializeModel(m));
    expect(back.references['ref-1']).toEqual(m.references['ref-1']);
  });

  it('setReferenceOpacity clamps to 0.05..1', () => {
    const id = addImage();
    s().setReferenceOpacity(id, 0.4);
    expect(s().model.references[id].opacity).toBe(0.4);
    s().setReferenceOpacity(id, 4);
    expect(s().model.references[id].opacity).toBe(1);
    s().setReferenceOpacity(id, -1);
    expect(s().model.references[id].opacity).toBe(0.05);
  });
});
