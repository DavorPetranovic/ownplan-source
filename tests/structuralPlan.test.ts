import './ui/indexedDBStub'; // must load before @state/store
/**
 * Beams and columns in plan (v82): the hover pick finds a column inside its
 * profile and a beam on its outline, and misses the hole of a hollow section;
 * wall snapping offers a member's edges; deleting a storey moves its members
 * (and drops a column top linked to it); plan bounds and the Navigator list
 * them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  LEVEL_0_ID,
  createStructuralMember,
  emptyModel,
  modelPlanBounds,
  pickCandidatesAt,
  planContentBounds,
  wallSnapCandidates,
  type Column,
  type SceneModel,
} from '@core/index';
import { useStore } from '@state/store';
import { modelElements } from '../src/ui/navigator/treeLenses';
import { structuralShownOnPlan, shiftedStructural } from '../src/render/scene2d/Structural2D';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** A model with a 400 CHS (20 wall) column at the origin and a default-profile beam along +X at y = 2000. */
const fixture = (): { m: SceneModel; column: string; beam: string } => {
  const m = emptyModel();
  m.sectionProfiles = { ...m.sectionProfiles, 'chs-400': { id: 'chs-400', name: '400CHS', shape: 'chs', dims: { d: 400, t: 20 } } };
  const column = createStructuralMember(m, { kind: 'column', position: [0, 0], sectionProfileId: 'chs-400' });
  const beam = createStructuralMember(m, { kind: 'beam', start: [0, 2000], end: [4000, 2000] });
  return { m, column, beam };
};

const structuralIds = (m: SceneModel, p: [number, number], radius = 10): string[] =>
  pickCandidatesAt(m, p, radius, null, null, LEVEL_0_ID)
    .map((r) => r.candidate)
    .flatMap((c) => (c.kind === 'structural' ? [c.id] : []));

describe('structural picking', () => {
  it('finds a column by a click inside its profile wall', () => {
    const { m, column } = fixture();
    expect(structuralIds(m, [190, 0], 1)).toEqual([column]);
  });

  it('misses a click in the hole of a hollow section', () => {
    const { m } = fixture();
    expect(structuralIds(m, [0, 0], 10)).toEqual([]);
    expect(structuralIds(m, [50, 30], 10)).toEqual([]);
  });

  it('finds a beam by a click inside its outline (the resting pick, dist 0)', () => {
    const { m, beam } = fixture();
    const hit = pickCandidatesAt(m, [2000, 2000], 10, null, null, LEVEL_0_ID).find((r) => r.candidate.kind === 'structural');
    expect(hit?.candidate).toEqual({ kind: 'structural', id: beam });
    expect(hit?.dist).toBe(0);
  });

  it('picks only on the member storey, at top level', () => {
    const { m, column } = fixture();
    m.levels['level-up'] = { id: 'level-up', name: 'Up', elevation: 3000 } as SceneModel['levels'][string];
    expect(pickCandidatesAt(m, [190, 0], 1, null, null, 'level-up').some((r) => r.candidate.kind === 'structural')).toBe(false);
    expect(pickCandidatesAt(m, [190, 0], 1, 'some-group', null, LEVEL_0_ID).some((r) => r.candidate.kind === 'structural')).toBe(false);
    expect(structuralIds(m, [190, 0], 1)).toEqual([column]);
  });
});

describe('beam outline pick tolerance', () => {
  it('a click just off the beam edge hits within the radius and misses outside it', () => {
    const { m, beam } = fixture();
    // The default profile's width decides where the edge sits: find it from the pick itself.
    let edgeY = 2000;
    while (structuralIds(m, [2000, edgeY + 1], 0.001).length > 0 && edgeY < 4000) edgeY += 1;
    expect(edgeY).toBeGreaterThan(2000);
    expect(structuralIds(m, [2000, edgeY + 5], 10)).toEqual([beam]);
    expect(structuralIds(m, [2000, edgeY + 50], 10)).toEqual([]);
  });
});

describe('structural snapping', () => {
  it('wall snap candidates include a member outline edge and the beam reference line', () => {
    const { m } = fixture();
    const cands = wallSnapCandidates(m);
    const hasSeg = (a: [number, number], b: [number, number]) =>
      cands.some((c) => Math.hypot(c.start[0] - a[0], c.start[1] - a[1]) < 1e-6 && Math.hypot(c.end[0] - b[0], c.end[1] - b[1]) < 1e-6);
    expect(hasSeg([0, 2000], [4000, 2000])).toBe(true);
    // A point on the column's outer circle is an end of some candidate.
    expect(cands.some((c) => Math.abs(Math.hypot(c.start[0], c.start[1]) - 200) < 1e-3)).toBe(true);
  });
});

describe('storeys', () => {
  it('deleting a storey moves its members to the fallback and drops a column top linked to it', () => {
    const m = emptyModel();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const up = s().addLevel('First', 3000);
    const roof = s().addLevel('Roof', 6000);
    useStore.setState({ activeLevelId: roof });
    const beam = s().addStructural({ kind: 'beam', start: [0, 0], end: [3000, 0] });
    useStore.setState({ activeLevelId: LEVEL_0_ID });
    const col = s().addStructural({ kind: 'column', position: [0, 0], topLevelId: up });
    expect((s().model.structuralMembers![col] as Column).topLevelId).toBe(up);
    s().deleteLevel(roof);
    expect(s().model.structuralMembers![beam].levelId).toBe(up);
    s().deleteLevel(up);
    expect(s().model.structuralMembers![beam].levelId).toBe(LEVEL_0_ID);
    expect((s().model.structuralMembers![col] as Column).topLevelId).toBeUndefined();
  });
});

describe('plan bounds and the Navigator', () => {
  it('plan extents and printable bounds include members', () => {
    const { m } = fixture();
    const b = modelPlanBounds(m)!;
    expect(b.maxX).toBeGreaterThanOrEqual(4000);
    expect(b.minX).toBeLessThanOrEqual(-200 + 1e-6);
    const c = planContentBounds(m, LEVEL_0_ID)!;
    expect(c.max[0]).toBeGreaterThanOrEqual(4000);
    expect(c.min[1]).toBeLessThanOrEqual(-200 + 1e-6);
  });

  it('members are listed as elements', () => {
    const { m, beam, column } = fixture();
    const refs = modelElements(m).filter((e) => e.ref.kind === 'structural').map((e) => e.ref.id);
    expect(refs.sort()).toEqual([beam, column].sort());
  });

  it('the plan layer draws a member on its home storey and follows a Move', () => {
    const { m, column } = fixture();
    const x = m.structuralMembers![column];
    expect(structuralShownOnPlan(m, x, LEVEL_0_ID, true)).toBe(true);
    expect(structuralShownOnPlan(m, x, 'elsewhere', true)).toBe(false);
    expect(structuralShownOnPlan(m, x, 'elsewhere', false)).toBe(true);
    const moved = shiftedStructural(x, 100, -50) as Column;
    expect(moved.position).toEqual([100, -50]);
    expect(shiftedStructural(x, 0, 0)).toBe(x);
  });
});
