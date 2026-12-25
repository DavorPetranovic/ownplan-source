import './ui/indexedDBStub'; // must load before @state/store
/**
 * Tags meet the wider multi-selection (merge of fx-rooms-tags with
 * fx-selection): a box over a tagged house holds walls, doors, stairs, beams,
 * columns, rooms and roofs beside their tags. Move and Rotate take each tag
 * once, whether the box picked it or not; Copy + Paste to another storey and
 * Move + Copy name the copied elements in the copied tags.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  cloneAndTransform,
  createOpening,
  createRoof,
  createRoom,
  createStair,
  createStructuralMember,
  createWall,
  emptyModel,
  entitiesInRect,
  type ElementTagAnno,
  type Id,
  type Level,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';

type Vec2 = [number, number];
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

type Kind = ElementTagAnno['target']['kind'];

/** A small house with one tag inside the box per element, and a stair tag far outside it. */
const taggedHouse = () => {
  const m = emptyModel();
  m.levels.L1 = { id: 'L1', name: 'Level 1', elevation: 3000 } as Level;
  m.sectionProfiles.ang = { id: 'ang', name: 'L 150x90', shape: 'angle', dims: { d: 150, b: 90, t: 10 } };
  const wall = createWall(m, [[0, 0], [6000, 0]], 'South', { levelId: LEVEL_0_ID });
  const opening = createOpening(m, { wallId: wall, segIndex: 0, distance: 1000, width: 900, kind: 'door' })!;
  const stair = createStair(m, { position: [1000, 1000], rotation: 0.3, levelId: LEVEL_0_ID });
  const column = createStructuralMember(m, { kind: 'column', position: [5000, 3000], sectionProfileId: 'ang', levelId: LEVEL_0_ID });
  const beam = createStructuralMember(m, {
    kind: 'beam', start: [4000, 4000], end: [5500, 4500], sectionProfileId: 'ang', levelId: LEVEL_0_ID,
  });
  const room = createRoom(m, { boundary: [[100, 100], [3000, 100], [3000, 2500], [100, 2500]], levelId: LEVEL_0_ID });
  const roof = createRoof(m, { footprint: [[0, 0], [6000, 0], [6000, 5000], [0, 5000]], levelId: LEVEL_0_ID });
  const targets: Record<string, { kind: Kind; id: Id; at: Vec2 }> = {
    tWall: { kind: 'wall', id: wall, at: [3000, -400] },
    tDoor: { kind: 'opening', id: opening, at: [1450, -700] },
    tStair: { kind: 'stair', id: stair, at: [1500, 1800] },
    tColumn: { kind: 'structural', id: column, at: [5300, 3300] },
    tBeam: { kind: 'structural', id: beam, at: [4700, 4600] },
    tRoom: { kind: 'room', id: room, at: [1500, 1300] },
    tRoof: { kind: 'roof', id: roof, at: [3000, 4800] },
    // Outside the box below: not selected, it still goes with its stair.
    tStairFar: { kind: 'stair', id: stair, at: [40_000, 40_000] },
  };
  for (const [id, t] of Object.entries(targets))
    m.annotations[id] = { id, kind: 'elementTag', target: { kind: t.kind, id: t.id }, position: t.at, levelId: LEVEL_0_ID } as ElementTagAnno;
  return { m, targets, ids: { wall, opening, stair, column, beam, room, roof } };
};

const boxAll = (m: SceneModel): void => {
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, hiddenLayerIds: {}, history: { past: [], future: [] } });
  s().selectEntities(entitiesInRect(m, [-10_000, -10_000], [20_000, 20_000], 'window', null, LEVEL_0_ID), false);
};

const pos = (m: SceneModel, id: Id): Vec2 => (m.annotations[id] as ElementTagAnno).position as Vec2;

describe('a box selection moves the tags of every kind it holds, once', () => {
  it('Move: each tag shifts by the offset, boxed or not, as one undo step', () => {
    const { m, targets } = taggedHouse();
    boxAll(m);
    const refs = s().currentSelectionRefs();
    // The box holds the stair, the members, the room and the roof, and every tag but the far one.
    expect(refs.stairIds?.length).toBe(1);
    expect(refs.structuralIds?.length).toBe(2);
    expect(refs.roomIds?.length).toBe(1);
    expect(refs.roofIds?.length).toBe(1);
    expect(new Set(refs.annotationIds)).toEqual(new Set(Object.keys(targets).filter((k) => k !== 'tStairFar')));
    s().startSelectionMove();
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 1000);
    s().setMoveDelta('y', 500);
    s().commitMove();
    const after = s().model;
    for (const [id, t] of Object.entries(targets)) expect(pos(after, id), id).toEqual([t.at[0] + 1000, t.at[1] + 500]);
    expect(s().history.past).toHaveLength(1);
    s().undo();
    for (const [id, t] of Object.entries(targets)) expect(pos(s().model, id), id).toEqual(t.at);
  });

  it('Rotate: each tag turns about the pivot once', () => {
    const { m, targets } = taggedHouse();
    boxAll(m);
    s().startSelectionRotate();
    s().addRotatePoint([0, 0]);
    s().setRotateAngle(90);
    s().commitRotate();
    const after = s().model;
    for (const [id, t] of Object.entries(targets)) {
      expect(pos(after, id)[0], id).toBeCloseTo(-t.at[1], 6);
      expect(pos(after, id)[1], id).toBeCloseTo(t.at[0], 6);
    }
  });
});

describe('copied tags name the copied elements', () => {
  it('Copy, then Paste on another storey: every tag lands there and names its copy', () => {
    const { m, targets, ids } = taggedHouse();
    boxAll(m);
    s().copySelection();
    useStore.setState({ activeLevelId: 'L1' });
    const before = new Set(Object.keys(s().model.annotations));
    s().pasteClipboard();
    const after = s().model;
    const fresh = Object.values(after.annotations).filter((a): a is ElementTagAnno => !before.has(a.id) && a.kind === 'elementTag');
    expect(fresh).toHaveLength(Object.keys(targets).length - 1);
    const originals = new Set<Id>(Object.values(ids));
    for (const t of fresh) {
      expect(t.levelId).toBe('L1');
      expect(originals.has(t.target.id), `${t.target.kind} tag names the original`).toBe(false);
    }
    // Each copied element carries the tag of its kind.
    const pastedOf = (kind: Kind): Id[] => fresh.filter((t) => t.target.kind === kind).map((t) => t.target.id);
    expect(Object.keys(after.stairs!)).toEqual(expect.arrayContaining(pastedOf('stair')));
    expect(Object.keys(after.rooms!)).toEqual(expect.arrayContaining(pastedOf('room')));
    expect(Object.keys(after.roofs!)).toEqual(expect.arrayContaining(pastedOf('roof')));
    expect(pastedOf('structural')).toHaveLength(2);
    for (const id of pastedOf('structural')) expect(after.structuralMembers![id].levelId).toBe('L1');
    expect(after.openings![pastedOf('opening')[0]]).toBeDefined();
    expect(after.walls[pastedOf('wall')[0]].levelId).toBe('L1');
  });

  it('Move + Copy: the copied stair carries its copied tag, moved once; the originals stay', () => {
    const { m, ids } = taggedHouse();
    const pasted = cloneAndTransform(
      m,
      { ...emptyRefs(), stairIds: [ids.stair], roofIds: [ids.roof], annotationIds: ['tStair', 'tRoof'] },
      { kind: 'translate', dx: 0, dy: 10_000 },
      LEVEL_0_ID,
    );
    const copies = pasted.annotationIds.map((id) => m.annotations[id] as ElementTagAnno);
    const stairTag = copies.find((t) => t.target.kind === 'stair')!;
    const roofTag = copies.find((t) => t.target.kind === 'roof')!;
    expect(stairTag.target.id).toBe(pasted.stairIds![0]);
    expect(roofTag.target.id).toBe(pasted.roofIds![0]);
    expect(stairTag.position).toEqual([1500, 11_800]);
    expect(roofTag.position).toEqual([3000, 14_800]);
    expect(pos(m, 'tStair')).toEqual([1500, 1800]);
    expect(pos(m, 'tStairFar')).toEqual([40_000, 40_000]);
  });
});

const emptyRefs = () => ({
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [],
  annotationIds: [] as Id[], filledRegionIds: [], importedModelIds: [],
});
