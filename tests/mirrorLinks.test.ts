// @vitest-environment jsdom
/**
 * Mirroring a solid with edge links (dev-note, 2026-07-17): a reflection flips
 * handedness, so a parallel/vertex link's stored `side` names the geometrically
 * opposite side after the mirror — without flipping it, the very next solve
 * snapped the dependent edge THROUGH its reference (the mirrored solid
 * inverted, and each re-solve read as the offset "flipping direction").
 * `transformSelection` now flips `side` (and reflects a rigid link's offset
 * vector) for links whose both endpoints reflected — covering plain Mirror and
 * Mirror + Copy (which routes through the same function via cloneAndTransform).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { signedOffset, linkViolations } from '../src/core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** Fresh editor space with a 1000×2000 rectangle whose left edge drives its right. */
const linkedRect = () => {
  s().addRevolveSpace(); // empty model
  const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
  const m = s().model;
  const edges = m.profiles[m.extrusions[ex].outerProfileId].edgeIds.map((id) => m.edges[id]);
  const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
  const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;
  s().createParallelLink(left.id, right.id);
  const linkId = Object.values(s().model.links)[0].id;
  return { ex, linkId };
};

const refs = (extrusionIds: string[]) => ({
  edgeIds: [], extrusionIds, revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
});

/** Signed offset of a link's dependent midpoint from its reference line. */
const depOffset = (linkId: string): number => {
  const m = s().model;
  const l = m.links[linkId];
  const ref = m.edges[l.referenceEdgeId];
  const dep = m.edges[l.dependentEdgeId];
  const mid: [number, number] = [(dep.start[0] + dep.end[0]) / 2, (dep.start[1] + dep.end[1]) / 2];
  return signedOffset({ start: ref.start, end: ref.end }, mid);
};

describe('mirror flips a contained link\'s side so the solve keeps the mirrored shape', () => {
  it('mirror + copy: the copy stays truly mirrored and a variable tracks without inverting', () => {
    const { ex, linkId } = linkedRect();
    const varId = s().addVariable({ kind: 'model' }, { target: 'linkDistance', linkId }, 'W')!;

    // Mirror-copy across the vertical axis x = 2000: the copy must span
    // [2500, 3500] (dependent at 2500, on the OTHER side of its reference).
    s().startSelectionMirror(refs([ex]), true);
    s().addMirrorPoint([2000, 0]);
    s().addMirrorPoint([2000, 1000]);

    const copyLink = Object.values(s().model.links).find((l) => l.id !== linkId)!;
    expect(copyLink.type === 'parallelOffset' && copyLink.side).toBe('right'); // original seeded 'left'
    expect(depOffset(copyLink.id)).toBeCloseTo(-1000, 3); // mirrored side, NOT snapped through the ref
    expect(depOffset(linkId)).toBeCloseTo(1000, 3); // original untouched

    // Driving the shared variable keeps each copy on its own side — before the
    // fix the copy's rectangle inverted through its reference on every solve.
    s().setVariableValue({ kind: 'model' }, varId, 800);
    expect(depOffset(copyLink.id)).toBeCloseTo(-800, 3);
    expect(depOffset(linkId)).toBeCloseTo(800, 3);
    s().setVariableValue({ kind: 'model' }, varId, 900);
    expect(depOffset(copyLink.id)).toBeCloseTo(-900, 3);
    expect(linkViolations(s().model)).toEqual([]);
  });

  it('plain mirror (no copy): the original link\'s side flips with its geometry', () => {
    const { ex, linkId } = linkedRect();
    s().startSelectionMirror(refs([ex]), false);
    s().addMirrorPoint([2000, 0]);
    s().addMirrorPoint([2000, 1000]);

    const l = s().model.links[linkId];
    expect(l.type === 'parallelOffset' && l.side).toBe('right');
    expect(depOffset(linkId)).toBeCloseTo(-1000, 3); // reflected relation preserved
    // The mirrored rectangle spans [2500, 3500] — dependent at its mirrored spot.
    const dep = s().model.edges[l.dependentEdgeId];
    expect(dep.start[0]).toBeCloseTo(2500, 3);
  });

  it('rigid link: the stored offset vector reflects with the geometry', () => {
    s().addRevolveSpace();
    const exA = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const exB = drawRegion([[2000, 500], [2600, 500], [2600, 900], [2000, 900]]);
    const mA = s().model;
    const eOf = (ex: string, x: number) =>
      mA.profiles[mA.extrusions[ex].outerProfileId].edgeIds
        .map((id) => mA.edges[id])
        .find((e) => e.start[0] === x && e.end[0] === x)!;
    s().createRigidLink(eOf(exA, 500).id, eOf(exB, 2000).id);
    const linkId = Object.values(s().model.links)[0].id;
    const before = s().model.links[linkId];
    const [ox, oy] = before.type === 'rigidOffset' ? before.offset : [0, 0];

    s().startSelectionMirror(refs([exA, exB]), false);
    s().addMirrorPoint([3000, 0]);
    s().addMirrorPoint([3000, 1000]);

    const after = s().model.links[linkId];
    const [nx, ny] = after.type === 'rigidOffset' ? after.offset : [0, 0];
    // Reflection across a vertical line: x-component negates, y stays.
    expect(nx).toBeCloseTo(-ox, 6);
    expect(ny).toBeCloseTo(oy, 6);
    expect(linkViolations(s().model)).toEqual([]);
  });

  it('a link with only ONE endpoint in the mirrored set keeps its stored side', () => {
    s().addRevolveSpace();
    const exA = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const exB = drawRegion([[2000, 0], [2600, 0], [2600, 800], [2000, 800]]);
    const mA = s().model;
    const eOf = (ex: string, x: number) =>
      mA.profiles[mA.extrusions[ex].outerProfileId].edgeIds
        .map((id) => mA.edges[id])
        .find((e) => e.start[0] === x && e.end[0] === x)!;
    s().createParallelLink(eOf(exA, 1500).id, eOf(exB, 2000).id); // A's right drives B's left
    const linkId = Object.values(s().model.links)[0].id;
    const sideBefore = (s().model.links[linkId] as { side?: string }).side;

    // Mirror ONLY solid B: the relation genuinely changes side spatially, so
    // the stored side must NOT flip (the solver re-places B's edge from it).
    s().startSelectionMirror(refs([exB]), false);
    s().addMirrorPoint([2300, 0]);
    s().addMirrorPoint([2300, 1000]);
    expect((s().model.links[linkId] as { side?: string }).side).toBe(sideBefore);
  });
});
