import './ui/indexedDBStub'; // must load before @state/store
/**
 * The ends of a beam's reference line (request c4f96418): picked like a wall
 * node, moved by the shared Move command, the beams joined there carried along.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { LEVEL_0_ID, beamEndDragSet, emptyModel, pickCandidatesAt, type Beam } from '@core/index';
import { useStore } from '@state/store';
import { clickBeamHandle } from '@state/slices/hover';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
type P = [number, number];

const start = (): void => useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
const beam = (a: P, b: P, extra: { startZ?: number; endZ?: number } = {}): string => s().addStructural({ kind: 'beam', start: a, end: b, ...extra });
const of = (id: string): Beam => s().model.structuralMembers![id] as Beam;
const pick = (p: P, radius = 100) => pickCandidatesAt(s().model, p, radius, null, null, LEVEL_0_ID).map((c) => c.candidate);

describe('picking a beam end', () => {
  it('right on the end it is the click; a little off it the beam is, and the end is one Tab away', () => {
    start();
    const id = beam([0, 0], [4000, 0]);
    expect(pick([4010, 0])[0]).toEqual({ kind: 'beamEnd', id, end: 'end' });
    const off = pick([3930, 0]);
    expect(off[0]).toEqual({ kind: 'structural', id });
    expect(off).toContainEqual({ kind: 'beamEnd', id, end: 'end' });
    expect(pick([2000, 0]).some((c) => c.kind === 'beamEnd')).toBe(false);
  });

  it('joined ends are one candidate, and a column under the end stays the click', () => {
    start();
    beam([0, 0], [4000, 0]);
    beam([4000, 0], [4000, 3000]);
    expect(pick([4000, 0]).filter((c) => c.kind === 'beamEnd')).toHaveLength(1);
    const col = s().addStructural({ kind: 'column', position: [4000, 0] });
    expect(pick([4000, 0])[0]).not.toMatchObject({ kind: 'beamEnd' });
    expect(pick([4000, 0])).toContainEqual({ kind: 'structural', id: col });
    expect(pick([4000, 0]).some((c) => c.kind === 'beamEnd')).toBe(true);
  });
});

describe('a beam end in the hover pick', () => {
  const hover = (p: P) => {
    s().updateHoverAt(p, 100, [0, 0]);
    return (s().hover?.candidates ?? []).filter((c) => c.kind === 'beamEnd');
  };

  it('a hidden beam does not take the end of the visible one joined to it', () => {
    start();
    const a = beam([0, 0], [4000, 0]);
    const b = beam([4000, 0], [4000, 3000]);
    useStore.setState({ hiddenElementIds: { [a]: true } });
    expect(hover([4000, 0])).toEqual([{ kind: 'beamEnd', id: b, end: 'start' }]);
  });

  it('a hidden column does not take the click from the end', () => {
    start();
    beam([0, 0], [4000, 0]);
    const col = s().addStructural({ kind: 'column', position: [4000, 0] });
    useStore.setState({ hiddenElementIds: { [col]: true } });
    hover([4000, 0]);
    expect(s().hover?.candidates[0]).toMatchObject({ kind: 'beamEnd' });
  });

  it('of two joined beams the selected one leads', () => {
    start();
    beam([0, 0], [4000, 0]);
    const b = beam([4000, 0], [4000, 3000]);
    s().selectStructural(b);
    hover([4000, 0]);
    s().commitPick(false, 0, 0);
    expect(s().palette?.target).toEqual({ kind: 'beamEnd', id: b, end: 'start' });
    expect(s().selectedStructuralId).toBe(b);
  });
});

describe('a click on the handle of a selected beam', () => {
  it('opens the end; Shift takes the beam out and keeps the others', () => {
    start();
    const a = beam([0, 0], [4000, 0]);
    const b = beam([0, 2000], [4000, 2000]);
    const c = beam([0, 4000], [4000, 4000]);
    clickBeamHandle(s(), a, 'end', false, 0, 0);
    expect(s().palette?.target).toEqual({ kind: 'beamEnd', id: a, end: 'end' });
    s().selectStructural(a);
    s().toggleInSelection({ kind: 'structural', id: b }, { x: 0, y: 0 });
    s().toggleInSelection({ kind: 'structural', id: c }, { x: 0, y: 0 });
    clickBeamHandle(s(), b, 'end', true, 0, 0);
    expect([...(s().currentSelectionRefs().structuralIds ?? [])].sort()).toEqual([a, c].sort());
  });

  it('a waiting solid operation takes the column under the handle, and is offered no beam end', () => {
    start();
    const col = s().addStructural({ kind: 'column', position: [4000, 0] });
    const a = beam([0, 0], [4000, 0]);
    s().selectStructural(a);
    s().beginSolidOp('subtract', a);
    s().updateHoverAt([4000, 0], 100, [0, 0]);
    expect(s().hover?.candidates.some((c) => c.kind === 'beamEnd')).toBe(false);
    s().setHoverIndex(s().hover!.candidates.findIndex((c) => c.kind === 'structural' && c.id === col));
    clickBeamHandle(s(), a, 'end', false, 0, 0);
    expect(s().solidOpDraft).toBeNull();
    expect(Object.values(s().model.solidOps ?? {})).toHaveLength(1);
  });
});

describe('moving a beam end', () => {
  it('the end follows the cursor at once; the other end and the heights stay; one undo step', () => {
    start();
    const id = beam([0, 0], [4000, 0], { startZ: 2700, endZ: 3000 });
    s().openPalette({ kind: 'beamEnd', id, end: 'end' }, 0, 0);
    expect(s().selectedStructuralId).toBe(id);
    const steps = s().history.past.length;
    s().startMoveBeamEnd(id, 'end');
    expect(s().move?.base).toEqual([4000, 0]);
    s().moveCursor([6000, 500], false, 0);
    s().commitMove();
    expect(s().move).toBeNull();
    expect(of(id)).toMatchObject({ start: [0, 0], end: [6000, 500], startZ: 2700, endZ: 3000 });
    expect(s().history.past.length).toBe(steps + 1);
    s().undo();
    expect(of(id).end).toEqual([4000, 0]);
  });

  it('a joined beam comes along, Alt leaves it, and one at another height is not joined', () => {
    start();
    const a = beam([0, 0], [4000, 0]);
    const b = beam([4000, 0], [4000, 3000]);
    const high = beam([4000, 0], [8000, 0], { startZ: 6000, endZ: 6000 });
    expect(beamEndDragSet(s().model, a, 'end')).toEqual([{ id: a, end: 'end' }, { id: b, end: 'start' }]);
    s().startMoveBeamEnd(a, 'end');
    s().setMoveDelta('x', 500);
    s().commitMove();
    expect(of(a).end).toEqual([4500, 0]);
    expect(of(b).start).toEqual([4500, 0]);
    expect(of(high).start).toEqual([4000, 0]);
    s().startMoveBeamEnd(a, 'end');
    s().setMoveDelta('x', 500);
    s().commitMove({ detach: true });
    expect(of(a).end).toEqual([5000, 0]);
    expect(of(b).start).toEqual([4500, 0]);
  });

  it('the end snaps onto another beam’s end', () => {
    start();
    const a = beam([0, 0], [4000, 0]);
    beam([5000, 2000], [9000, 2000]);
    s().startMoveBeamEnd(a, 'end');
    s().moveCursor([5010, 1990], false, 60);
    s().commitMove();
    expect(of(a).end).toEqual([5000, 2000]);
  });

  it('an end dropped on the other end is refused with a notice and the command stays', () => {
    start();
    const id = beam([0, 0], [4000, 0]);
    s().startMoveBeamEnd(id, 'end');
    s().setMoveDelta('x', -4000);
    s().commitMove();
    expect(s().notice).toBe('A beam needs two different ends.');
    expect(s().move).not.toBeNull();
    expect(of(id).end).toEqual([4000, 0]);
  });
});
