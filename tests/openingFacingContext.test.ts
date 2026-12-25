// @vitest-environment jsdom
/**
 * Stage 17: the door and window schedule works out each storey's room
 * outlines and wall centre once (facingContext) instead of once per opening.
 * Oracle: every opening's facing with the shared context equals the facing
 * computed on its own (a fresh context, today's per-opening walk), on medium
 * and along seeded wall moves and room-affecting edits.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { hostedOpenings } from './helpers/hostedOpening';
import { useStore } from '@state/store';
import { serializeModel, type Id, type SceneModel } from '@core/index';
import { facingContext, openingDocRows, openingFacing } from '@core/schedule/docTables';
import { generateStressProject } from '@state/stress/catalog';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const m = (): SceneModel => s().model;

const sel = (patch: Partial<Record<string, Id[]>>) =>
  ({ edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [], importedModelIds: [], ...patch }) as never;

const expectSameFacings = (model: SceneModel) => {
  const ctx = facingContext(model);
  let n = 0;
  for (const o of Object.values(model.openings ?? {})) {
    expect(openingFacing(model, o, ctx)).toEqual(openingFacing(model, o));
    n++;
  }
  return n;
};

describe('opening facing with a shared storey context', () => {
  it('equals the per-opening facing on medium and along 30 seeded wall moves', () => {
    s().loadJson(serializeModel(generateStressProject('medium', 1)));
    expect(Object.keys(m().rooms ?? {}).length).toBeGreaterThan(0);
    expect(expectSameFacings(m())).toBeGreaterThan(10);
    let seed = 4242;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const walls = Object.keys(m().walls);
    for (let i = 0; i < 30; i++) {
      const id = walls[Math.floor(rnd() * walls.length)];
      s().startSelectionMove(sel({ wallIds: [id] }));
      s().setMoveBase([0, 0]);
      s().setMoveDelta('x', Math.round(rnd() * 3000 - 1500));
      s().setMoveDelta('y', Math.round(rnd() * 3000 - 1500));
      s().commitMove();
      expectSameFacings(m());
    }
    // The schedule rows (which use the shared context) still name every opening once.
    const rows = openingDocRows(m());
    expect(rows.reduce((a, r) => a + r.count, 0)).toBe(hostedOpenings(m()).filter((o) => m().walls[o.wallId]).length);
  });

  it('a storey with no walls has no centre; one without rooms has no rings', () => {
    const model = generateStressProject('medium', 1);
    const ctx = facingContext(model);
    expect(ctx.centre('no-such-storey')).toBeNull();
    expect(ctx.rings('no-such-storey')).toEqual([]);
  });
});
