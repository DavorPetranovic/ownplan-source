// @vitest-environment jsdom
/**
 * Calculated variables (v53): the safe expression engine, name↔id compilation,
 * the effective-value resolver (calculated vars evaluate against siblings +
 * global parameters, cycles/dangling refs fall back), solver integration (a
 * calculated variable drives a fillet radius), read-only enforcement,
 * persistence, and per-table (per-instance) independence.
 */
import './ui/indexedDBStub';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  emptyModel,
  createPolygonProfile,
  filletProfileVertex,
  resolveModel,
  arcRadius,
  parseExpr,
  evalExpr,
  compileExpr,
  displayExpr,
  effectiveVariableValue,
  variableClamp,
  serializeModel,
  deserializeModel,
  SCHEMA_VERSION,
  type FilletLink,
  type SceneModel,
  type Variable,
} from '../src/core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const evalWith = (src: string, vals: Record<string, number>) => {
  const ast = parseExpr(src);
  return ast ? evalExpr(ast, (id) => vals[id]) : NaN;
};

describe('expression engine', () => {
  it('honours arithmetic precedence and parens', () => {
    expect(evalWith('1 + 2 * 3', {})).toBe(7);
    expect(evalWith('(1 + 2) * 3', {})).toBe(9);
    expect(evalWith('-@x + 5', { x: 3 })).toBe(2);
    expect(evalWith('@a / @b', { a: 10, b: 4 })).toBe(2.5);
  });

  it('evaluates the function registry', () => {
    expect(evalWith('min(@a, @b, 2)', { a: 5, b: 9 })).toBe(2);
    expect(evalWith('max(@a, @b)', { a: 5, b: 9 })).toBe(9);
    expect(evalWith('clamp(@x, 0, 10)', { x: 15 })).toBe(10);
    expect(evalWith('round(@x / 2)', { x: 7 })).toBe(4);
  });

  it('returns NaN for a missing ref or unknown/mis-arity function', () => {
    expect(evalWith('@missing + 1', {})).toBeNaN();
    expect(evalWith('tan(@x)', { x: 1 })).toBeNaN(); // not registered (sin is, since v81)
    expect(evalWith('clamp(@x, 0)', { x: 1 })).toBeNaN(); // wrong arity
  });
});

describe('compileExpr / displayExpr (name ⇄ id)', () => {
  const resolve = (name: string) => ({ Height: 'v_h', Radius: 'v_r', 'Corner radius': 'v_c' }[name]);

  it('compiles names to @id (bare and bracketed)', () => {
    const r = compileExpr('min(Height, Radius) / 2 - 5', resolve);
    expect('src' in r && r.src).toBe('min ( @v_h , @v_r ) / 2 - 5');
    const b = compileExpr('[Corner radius] + 1', resolve);
    expect('src' in b && b.src).toBe('@v_c + 1');
  });

  it('round-trips through display (bracketing names with spaces)', () => {
    const nameOf = (id: string) => ({ v_h: 'Height', v_c: 'Corner radius' }[id]);
    expect(displayExpr('@v_h * 2', nameOf)).toBe('Height * 2');
    expect(displayExpr('@v_c / 2', nameOf)).toBe('[Corner radius] / 2');
  });

  it('reports unknown names, unknown functions, and bad arity', () => {
    expect('error' in compileExpr('Nope + 1', resolve)).toBe(true);
    expect('error' in compileExpr('wobble(Height)', resolve)).toBe(true);
    expect('error' in compileExpr('clamp(Height, 0)', resolve)).toBe(true);
  });
});

describe('effectiveVariableValue', () => {
  const table = (vars: Record<string, Partial<Variable>>): Record<string, Variable> => {
    const out: Record<string, Variable> = {};
    for (const [id, v] of Object.entries(vars))
      out[id] = { id, name: v.name ?? id, value: v.value ?? 0, unit: 'mm', bindings: [], expr: v.expr };
    return out;
  };
  const m = (t: Record<string, Variable>): SceneModel => ({ ...emptyModel(), variables: t });

  it('computes a calculated value from siblings', () => {
    const t = table({ v_h: { value: 200 }, v_c: { expr: '@v_h * 0.2' } });
    expect(effectiveVariableValue(m(t), t, 'v_c')).toBeCloseTo(40, 6);
  });

  it('resolves chained dependencies', () => {
    const t = table({ a: { value: 10 }, b: { expr: '@a * 2' }, c: { expr: '@b + 1' } });
    expect(effectiveVariableValue(m(t), t, 'c')).toBe(21);
  });

  it('falls back to raw value on a cycle (no infinite loop)', () => {
    const t = table({ a: { value: 7, expr: '@b + 1' }, b: { value: 3, expr: '@a + 1' } });
    // Whichever it starts from, the cycle breaks with a raw value — finite, no hang.
    expect(Number.isFinite(effectiveVariableValue(m(t), t, 'a')!)).toBe(true);
  });

  it('falls back to raw value on a dangling ref', () => {
    const t = table({ a: { value: 42, expr: '@gone * 2' } });
    expect(effectiveVariableValue(m(t), t, 'a')).toBe(42);
  });

  it('reads a global parameter', () => {
    const t = table({ a: { expr: '@p_x + 1' } });
    const model = { ...m(t), parameters: { p_x: { id: 'p_x', name: 'X', value: 99, unit: 'mm' as const } } };
    expect(effectiveVariableValue(model, t, 'a')).toBe(100);
  });
});

describe('solver: a calculated variable drives a fillet radius', () => {
  const filleted = () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Square');
    const r = filletProfileVertex(m, pid, [1000, 1000], 100);
    const link: FilletLink = {
      id: 'fl', type: 'fillet', arcEdgeId: r.arcEdgeId!,
      edge1Id: r.incomingId!, end1: 'end', edge2Id: r.outgoingId!, end2: 'start',
      radiusVariable: { varId: 'v_c' },
    };
    m.filletLinks[link.id] = link;
    m.variables = {
      v_h: { id: 'v_h', name: 'Height', value: 900, unit: 'mm', bindings: [] },
      v_c: { id: 'v_c', name: 'Rounding', value: 0, unit: 'mm', bindings: [{ target: 'filletRadius', filletId: 'fl' }], expr: '@v_h * 0.2' },
    };
    return { m, arcId: r.arcEdgeId! };
  };

  it('resolves the arc radius to the computed value, and follows the input', () => {
    let { m, arcId } = filleted();
    m = resolveModel(m);
    const rOf = () => arcRadius(Math.hypot(m.edges[arcId].end[0] - m.edges[arcId].start[0], m.edges[arcId].end[1] - m.edges[arcId].start[1]), m.edges[arcId].sweep!);
    expect(rOf()).toBeCloseTo(180, 2); // 900 * 0.2

    m.variables!.v_h.value = 500; // change the input variable
    m = resolveModel(m);
    expect(rOf()).toBeCloseTo(100, 2); // 500 * 0.2 — the fillet followed
  });
});

describe('read-only + persistence', () => {
  it('setVariableValue is a no-op on a calculated variable', () => {
    s().addRevolveSpace();
    const id = s().addVariable({ kind: 'model' }, null, 'Calc')!;
    s().setVariableExpr({ kind: 'model' }, id, '2 + 3');
    expect(s().model.variables![id].expr).toBe('2 + 3');
    s().setVariableValue({ kind: 'model' }, id, 999);
    expect(s().model.variables![id].value).not.toBe(999); // ignored (expr owns it)
  });

  it('clearing an expression bakes the computed value so nothing jumps', () => {
    s().addRevolveSpace();
    const id = s().addVariable({ kind: 'model' }, null, 'Calc')!;
    s().setVariableExpr({ kind: 'model' }, id, '10 * 4');
    s().setVariableExpr({ kind: 'model' }, id, null);
    expect(s().model.variables![id].expr).toBeUndefined();
    expect(s().model.variables![id].value).toBeCloseTo(40, 6);
  });

  it('round-trips expression + limits and is schema v54', () => {
    const m = emptyModel();
    m.variables = { a: { id: 'a', name: 'A', value: 5, unit: 'mm', bindings: [], expr: '@b + 1', min: '0', max: '@b / 2' } };
    const back = deserializeModel(serializeModel(m));
    expect(back.variables!.a.expr).toBe('@b + 1');
    expect(back.variables!.a.min).toBe('0');
    expect(back.variables!.a.max).toBe('@b / 2');
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });
});

describe('limits (v54)', () => {
  const table = (vars: Record<string, Partial<Variable>>): Record<string, Variable> => {
    const out: Record<string, Variable> = {};
    for (const [id, v] of Object.entries(vars))
      out[id] = { id, name: v.name ?? id, value: v.value ?? 0, unit: 'mm', bindings: [], expr: v.expr, min: v.min, max: v.max };
    return out;
  };
  const m = (t: Record<string, Variable>): SceneModel => ({ ...emptyModel(), variables: t });

  it('clamps a plain value to a literal floor/ceiling', () => {
    const hi = table({ a: { value: 150, max: '100' } });
    expect(effectiveVariableValue(m(hi), hi, 'a')).toBe(100);
    const lo = table({ a: { value: 20, min: '50' } });
    expect(effectiveVariableValue(m(lo), lo, 'a')).toBe(50);
    const ok = table({ a: { value: 70, min: '0', max: '100' } });
    expect(effectiveVariableValue(m(ok), ok, 'a')).toBe(70);
  });

  it('clamps to an expression limit over siblings', () => {
    // Rounding.max = min(Height, Radius) / 2  → the fillet-collapse guard.
    const t = table({ v_h: { value: 200 }, v_r: { value: 400 }, v_c: { value: 150, max: 'min(@v_h, @v_r) / 2' } });
    expect(effectiveVariableValue(m(t), t, 'v_c')).toBeCloseTo(100, 6); // min(200,400)/2 = 100
  });

  it('clamps a calculated value too (expr then limit)', () => {
    const t = table({ v_h: { value: 200 }, v_c: { expr: '@v_h * 0.9', max: '50' } });
    expect(effectiveVariableValue(m(t), t, 'v_c')).toBe(50); // 180 clamped to 50
  });

  it('variableClamp reports raw vs effective + the clamped flag', () => {
    const t = table({ a: { value: 150, max: '100' } });
    const c = variableClamp(m(t), t, 'a')!;
    expect(c.raw).toBe(150);
    expect(c.effective).toBe(100);
    expect(c.clamped).toBe(true);
    const t2 = table({ a: { value: 80, max: '100' } });
    expect(variableClamp(m(t2), t2, 'a')!.clamped).toBe(false);
  });
});

describe('limits guard the fillet from collapsing', () => {
  it('a max = min(Height,Radius)/2 keeps a driven radius in range', () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Square');
    const r = filletProfileVertex(m, pid, [1000, 1000], 100);
    m.filletLinks['fl'] = {
      id: 'fl', type: 'fillet', arcEdgeId: r.arcEdgeId!,
      edge1Id: r.incomingId!, end1: 'end', edge2Id: r.outgoingId!, end2: 'start',
      radiusVariable: { varId: 'v_c' },
    };
    m.variables = {
      v_h: { id: 'v_h', name: 'Height', value: 600, unit: 'mm', bindings: [] },
      v_r: { id: 'v_r', name: 'Radius', value: 800, unit: 'mm', bindings: [] },
      // The user drives this absurdly high; the limit pins it to min(600,800)/2 = 300.
      v_c: { id: 'v_c', name: 'Rounding', value: 5000, unit: 'mm', bindings: [{ target: 'filletRadius', filletId: 'fl' }], max: 'min(@v_h, @v_r) / 2' },
    };
    const out = resolveModel(m);
    const arc = out.edges[r.arcEdgeId!];
    // The fillet resolved to the clamped 300 (a valid arc), not the collapsing 5000.
    expect(arcRadius(Math.hypot(arc.end[0] - arc.start[0], arc.end[1] - arc.start[1]), arc.sweep!)).toBeCloseTo(300, 2);
  });
});
