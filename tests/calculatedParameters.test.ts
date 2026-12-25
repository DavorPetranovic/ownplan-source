// @vitest-environment jsdom
/**
 * Calculated global parameters (v74, Dev Note 2026-11-10): a Parameter with an
 * `expr` is a formula over OTHER parameters, read-only, its result written back
 * into `value` on every commit and at load so every `.value` reader (and every
 * Space's synced table) sees it. Covers the pure evaluator, the cycle guard, the
 * shared in-use check, the store actions, Space sync, save/load, and the
 * variable side-fix (height / tilt / sweep read a calculated variable's result).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  evaluateParameters,
  recomputeCalculatedParameters,
  wouldParameterCycle,
  parameterInUse,
  resolveHeight,
  resolveRevolveSweep,
  SCHEMA_VERSION,
  type Extrusion,
  type Parameter,
  type RevolveSolid,
  type SceneModel,
} from '@core/index';
import { mergeGlobalParameters } from '../src/core/persistence/serialize';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const P = (id: string, value: number, expr?: string): Parameter => ({
  id,
  name: id.toUpperCase(),
  value,
  unit: 'mm',
  ...(expr ? { expr } : {}),
});
const table = (...ps: Parameter[]): Record<string, Parameter> => Object.fromEntries(ps.map((p) => [p.id, p]));

describe('evaluateParameters / recomputeCalculatedParameters (core)', () => {
  it('evaluates a chain in any declaration order', () => {
    // c = b + 1, b = a * 2, a = 10 (c declared first)
    const t = table(P('c', 0, '@b + 1'), P('b', 0, '@a * 2'), P('a', 10));
    const v = evaluateParameters(t);
    expect(v.get('a')).toBe(10);
    expect(v.get('b')).toBe(20);
    expect(v.get('c')).toBe(21);
  });

  it('a cycle, a dangling reference or a parse error keeps the last value', () => {
    const t = table(P('x', 5, '@y + 1'), P('y', 7, '@x + 1'), P('d', 3, '@gone * 2'), P('e', 4, '1 +'));
    const v = evaluateParameters(t);
    expect(Number.isFinite(v.get('x')!)).toBe(true);
    expect(Number.isFinite(v.get('y')!)).toBe(true);
    expect(v.get('d')).toBe(3);
    expect(v.get('e')).toBe(4);
  });

  it('functions work (clamp covers limits)', () => {
    const t = table(P('a', 900), P('b', 0, 'clamp(@a * 2, 100, 600)'));
    expect(evaluateParameters(t).get('b')).toBe(600);
  });

  it('returns the same table when nothing changes, a new one with fresh records when it does', () => {
    const plain = table(P('a', 1), P('b', 2));
    expect(recomputeCalculatedParameters(plain)).toBe(plain);
    const settled = table(P('a', 10), P('b', 20, '@a * 2'));
    expect(recomputeCalculatedParameters(settled)).toBe(settled);
    const stale = table(P('a', 10), P('b', 0, '@a * 2'));
    const next = recomputeCalculatedParameters(stale);
    expect(next).not.toBe(stale);
    expect(next.b.value).toBe(20);
    expect(stale.b.value).toBe(0); // input untouched
    expect(next.a).toBe(stale.a); // unchanged records shared
  });
});

describe('wouldParameterCycle', () => {
  it('rejects self and indirect cycles, allows a fresh chain', () => {
    const t = table(P('a', 1), P('b', 0, '@a + 1'), P('c', 0, '@b + 1'));
    expect(wouldParameterCycle(t, 'a', '@a + 1')).toBe(true);
    expect(wouldParameterCycle(t, 'a', '@c * 2')).toBe(true);
    expect(wouldParameterCycle(t, 'd', '@c * 2')).toBe(false);
    expect(wouldParameterCycle(t, 'c', '@a * 3')).toBe(false);
  });
});

describe('parameterInUse', () => {
  const base = (): SceneModel => {
    const m = emptyModel();
    m.parameters = table(P('a', 1), P('b', 0, '@a * 2'));
    return m;
  };
  it('names another parameter\'s formula', () => {
    expect(parameterInUse([base()], 'a')).toBe('Used in the formula of B');
    expect(parameterInUse([base()], 'b')).toBeNull();
  });
  it('sees a variable formula (expr, min or max)', () => {
    const m = base();
    m.variables = { v: { id: 'v', name: 'Width', value: 1, unit: 'mm', bindings: [], max: '@b' } };
    expect(parameterInUse([m], 'b')).toBe('Used in the formula of variable Width');
  });
  it('sees a binding in a parked Space', () => {
    const active = base();
    const parked = emptyModel();
    parked.walls['w'] = { thicknessParameterId: 'b' } as unknown as SceneModel['walls'][string];
    expect(parameterInUse([active], 'b')).toBeNull();
    expect(parameterInUse([active, parked], 'b')).toBe('Used by a wall');
  });
});

describe('store: calculated parameters', () => {
  const two = () => {
    const a = s().addParameter('Wall', 200);
    const b = s().addParameter('Double wall', 0);
    return { a, b };
  };

  it('a name-based formula compiles, settles at once and follows its inputs', () => {
    const { a, b } = two();
    s().setParameterExpr(b, '[Wall] * 2 + 10');
    expect(s().model.parameters[b].expr).toBe(`@${a} * 2 + 10`);
    expect(s().model.parameters[b].value).toBe(410);
    s().setParameterValue(a, 300);
    expect(s().model.parameters[b].value).toBe(610);
  });

  it('a calculated parameter cannot be typed over', () => {
    const { b } = two();
    s().setParameterExpr(b, 'Wall * 2');
    s().setParameterValue(b, 999);
    expect(s().model.parameters[b].value).toBe(400);
  });

  it('clearing the formula keeps the last value and makes it plain', () => {
    const { b } = two();
    s().setParameterExpr(b, 'Wall * 2');
    s().setParameterExpr(b, '');
    expect(s().model.parameters[b].expr).toBeUndefined();
    expect(s().model.parameters[b].value).toBe(400);
    s().setParameterValue(b, 50);
    expect(s().model.parameters[b].value).toBe(50);
  });

  it('rejects an unknown name, its own name and a cycle, with a notice', () => {
    const { a, b } = two();
    s().setParameterExpr(b, 'Nope * 2');
    expect(s().model.parameters[b].expr).toBeUndefined();
    s().setParameterExpr(b, '[Double wall] + 1'); // self: not offered, unknown
    expect(s().model.parameters[b].expr).toBeUndefined();
    s().setParameterExpr(b, 'Wall * 2');
    s().setParameterExpr(a, '[Double wall] / 2');
    expect(s().model.parameters[a].expr).toBeUndefined();
    expect(s().notice).toMatch(/cycle/);
  });

  it('delete is refused while another formula uses it', () => {
    const { a, b } = two();
    s().setParameterExpr(b, 'Wall * 2');
    s().deleteParameter(a);
    expect(s().model.parameters[a]).toBeDefined();
    s().deleteParameter(b);
    expect(s().model.parameters[b]).toBeUndefined();
    s().deleteParameter(a);
    expect(s().model.parameters[a]).toBeUndefined();
  });

  it('undo restores the formula and its value together', () => {
    const { b } = two();
    s().setParameterExpr(b, 'Wall * 2');
    s().undo();
    expect(s().model.parameters[b].expr).toBeUndefined();
    expect(s().model.parameters[b].value).toBe(0);
  });

  it('carries across Spaces and through save + load', () => {
    const home = s().activeSpaceId;
    const { a, b } = two();
    s().setParameterExpr(b, 'Wall * 2');
    const other = s().addSpace('Other', '2d3d');
    expect(s().model.parameters[b].expr).toBe(`@${a} * 2`);
    s().setParameterValue(a, 250); // edited away from home
    s().switchSpace(home);
    expect(s().model.parameters[b].value).toBe(500);
    const json = s().exportJson();
    expect(JSON.parse(json).version).toBe(SCHEMA_VERSION);
    useStore.setState(INITIAL_STATE, true);
    s().loadJson(json);
    expect(s().model.parameters[b].expr).toBe(`@${a} * 2`);
    expect(s().model.parameters[b].value).toBe(500);
    expect(other).toBeTruthy();
  });

  it('load settles a stale stored value (an older build edited the input)', () => {
    const m = emptyModel();
    m.parameters = table(P('a', 300), P('b', 400, '@a * 2')); // b stale: should be 600
    mergeGlobalParameters({ s1: m }, ['s1']);
    expect(m.parameters.b.value).toBe(600);
  });
});

describe('store: names stay unique; formulas use parameters only (review fixes)', () => {
  it('a new parameter with a taken name is suffixed', () => {
    const a = s().addParameter('Width', 1);
    const b = s().addParameter('Width', 2);
    expect(s().model.parameters[a].name).toBe('Width');
    expect(s().model.parameters[b].name).toBe('Width (2)');
  });

  it('a rename onto a taken name is refused with a notice', () => {
    s().addParameter('Width', 1);
    const b = s().addParameter('Depth', 2);
    s().renameParameter(b, 'Width');
    expect(s().model.parameters[b].name).toBe('Depth');
    expect(s().notice).toMatch(/already exists/);
  });

  it('a typed @id that is not a parameter is refused', () => {
    s().addParameter('Wall', 200);
    const b = s().addParameter('Other', 0);
    s().setParameterExpr(b, '@v17 * 2');
    expect(s().model.parameters[b].expr).toBeUndefined();
    expect(s().notice).toMatch(/only use other parameters/);
  });

  it('unbinding a calculated height variable keeps the solid at its formula height', () => {
    const m = emptyModel();
    m.extrusions['ex1'] = {
      id: 'ex1',
      name: 'Prism',
      type: 'extrudeRegion',
      outerProfileId: 'prof-x',
      holeProfileIds: [],
      height: 3000,
      variables: {
        base: { id: 'base', name: 'Base', value: 1000, unit: 'mm', bindings: [] },
        h: { id: 'h', name: 'H', value: 1, unit: 'mm', bindings: [{ target: 'height' }], expr: '@base * 2' },
      },
    };
    useStore.setState({ model: m });
    s().unbindVariable({ kind: 'extrusion', id: 'ex1' }, 'h', { target: 'height' });
    expect(s().model.extrusions['ex1'].height).toBe(2000);
  });
});

describe('variable side-fix: height / tilt / sweep read the effective variable value', () => {
  it('a calculated height variable drives the extrusion', () => {
    const m = emptyModel();
    const ex: Extrusion = {
      id: 'ex1',
      name: 'Prism',
      type: 'extrudeRegion',
      outerProfileId: 'prof-x',
      holeProfileIds: [],
      height: 3000,
      variables: {
        base: { id: 'base', name: 'Base', value: 1000, unit: 'mm', bindings: [] },
        h: { id: 'h', name: 'H', value: 1, unit: 'mm', bindings: [{ target: 'height' }], expr: '@base * 2' },
      },
    };
    m.extrusions[ex.id] = ex;
    expect(resolveHeight(m, ex)).toBe(2000);
  });

  it('a limited sweep variable is clamped', () => {
    const m = emptyModel();
    const r = {
      id: 'r1',
      sweepAngle: Math.PI,
      variables: { v: { id: 'v', name: 'Sweep', value: 500, unit: 'deg', bindings: [{ target: 'sweepAngle' }], max: '270' } },
    } as unknown as RevolveSolid;
    expect(resolveRevolveSweep(m, r)).toBeCloseTo((270 * Math.PI) / 180, 9);
  });
});
