// @vitest-environment jsdom
/**
 * Placing a revolve carries its FULL variable set (dev-note, 2026-07-13):
 * "When placing a revolve in model, I don't see all variables." Previously only
 * variables that directly drove geometry carried; unbound inputs and calculated
 * intermediates were dropped, which also broke calculated vars that referenced
 * them on the instance. Now every editor variable carries, calculated vars still
 * evaluate on the placed solid, and the `hidden` flag (kept out of a placed
 * solid's properties) rides along.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { profileEdges, effectiveVariableValue, type RevolveSolid } from '@core/index';
import type { VariableOwner } from '@state/slices/variables';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const MODEL: VariableOwner = { kind: 'model' };

const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  return Object.keys(s().model.extrusions).filter((id) => !before.has(id))[0];
};

/** Author a trunk region + a link-distance variable + a plain input + a
 *  calculated var over the input, then return their ids. */
const authorTree = () => {
  s().addRevolveSpace();
  const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
  const edges = profileEdges(s().model, s().model.extrusions[ex].outerProfileId);
  const left = edges.find((e) => e.start[0] === 500 && e.end[0] === 500)!;
  const right = edges.find((e) => e.start[0] === 1500 && e.end[0] === 1500)!;
  // A geometry-driving variable (link distance = trunk radial extent).
  s().createParallelLink(left.id, right.id);
  const linkId = Object.keys(s().model.links)[0];
  const trunkRadius = s().addVariable(MODEL, { target: 'linkDistance', linkId }, 'Trunk Radius')!;
  // A plain input that drives NO geometry directly.
  const height = s().addVariable(MODEL, null, 'Height')!;
  s().setVariableValue(MODEL, height, 1500);
  // A calculated var over the input — also drives nothing directly.
  const calc = s().addVariable(MODEL, null, 'Twice Height')!;
  s().setVariableExpr(MODEL, calc, 'Height * 2');
  return { trunkRadius, height, calc };
};

const placedRevolve = (): RevolveSolid => Object.values(s().model.revolves)[0] as RevolveSolid;

describe('placeRevolve carries the full variable set (v55)', () => {
  it('carries bound, unbound and calculated variables onto the instance', () => {
    const { trunkRadius, height, calc } = authorTree();
    s().placeRevolve();
    const vars = placedRevolve().variables ?? {};
    // All three carry — previously only Trunk Radius (the bound one) would.
    expect(new Set(Object.keys(vars))).toEqual(new Set([trunkRadius, height, calc]));
  });

  it('a calculated variable still evaluates against its inputs on the instance', () => {
    const { height, calc } = authorTree();
    s().placeRevolve();
    const rev = placedRevolve();
    // Twice Height reads its sibling Height from the instance's own table.
    expect(effectiveVariableValue(s().model, rev.variables, calc)).toBeCloseTo(3000);
    // Editing the input on the instance re-derives the calculated value.
    s().setVariableValue({ kind: 'revolve', id: rev.id }, height, 800);
    expect(effectiveVariableValue(s().model, s().model.revolves[rev.id].variables, calc)).toBeCloseTo(1600);
  });
});

describe('hidden flag (v55)', () => {
  it('setVariableHidden toggles the flag (absent = shown)', () => {
    const { calc } = authorTree();
    s().setVariableHidden(MODEL, calc, true);
    expect(s().model.variables![calc].hidden).toBe(true);
    // Clearing removes the flag entirely rather than storing false.
    s().setVariableHidden(MODEL, calc, false);
    expect('hidden' in s().model.variables![calc]).toBe(false);
  });

  it('a hidden variable carries its flag onto the placed instance', () => {
    const { calc } = authorTree();
    s().setVariableHidden(MODEL, calc, true);
    s().placeRevolve(); // switches to the target space
    expect(placedRevolve().variables![calc].hidden).toBe(true);
  });
});
