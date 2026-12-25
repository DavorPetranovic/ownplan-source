/**
 * Formula functions added for opening types (v81, stage 5): floor, ceil, abs,
 * sin and cos (degrees). They compile from names, evaluate, check their arity
 * and need no parser change.
 */
import { describe, expect, it } from 'vitest';
import { compileExpr, evalExpr, FUNCTIONS, parseExpr } from '../src/core/expr';

const names: Record<string, string> = { Width: 'w', OpenAngle: 'a' };
const values: Record<string, number> = { w: 1250, a: 30 };

const run = (input: string): number => {
  const c = compileExpr(input, (n) => names[n]);
  if ('error' in c) throw new Error(c.error);
  return evalExpr(parseExpr(c.src)!, (id) => values[id]);
};

describe('formula functions: floor, ceil, abs, sin, cos', () => {
  it('are registered with one argument each', () => {
    for (const fn of ['floor', 'ceil', 'abs', 'sin', 'cos']) expect(FUNCTIONS[fn]?.arity).toBe(1);
  });

  it('round down and up', () => {
    expect(run('floor(Width / 400)')).toBe(3);
    expect(run('ceil(Width / 400)')).toBe(4);
    expect(run('floor(-0.5)')).toBe(-1);
    expect(run('ceil(2.0)')).toBe(2);
  });

  it('abs drops the sign', () => {
    expect(run('abs(-30)')).toBe(30);
    expect(run('abs(OpenAngle - 90)')).toBe(60);
  });

  it('sin and cos take degrees', () => {
    expect(run('sin(30)')).toBeCloseTo(0.5, 12);
    expect(run('cos(60)')).toBeCloseTo(0.5, 12);
    expect(run('cos(0)')).toBe(1);
    expect(run('Width * sin(OpenAngle)')).toBeCloseTo(625, 9);
  });

  it('nest with the existing functions', () => {
    expect(run('max(1, floor(Width / 600))')).toBe(2);
    expect(run('round(abs(cos(180)) * 10)')).toBe(10);
  });

  it('report a wrong argument count', () => {
    const c = compileExpr('floor(1, 2)', () => undefined);
    expect('error' in c && c.error).toBe('floor() takes 1 argument.');
    expect('error' in compileExpr('sin()', () => undefined)).toBe(true);
  });
});
