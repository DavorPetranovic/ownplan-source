/**
 * V16 annotation printing: core annoPrint flattens plan annotations into
 * neutral line+text primitives (model-space geometry, paper-mm text heights)
 * that both sheet emitters draw. Values must come through the same helpers
 * the canvas uses, so print and screen can never disagree.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, makeId, type SceneModel, type View } from '@core/index';
import { annotationPrintSet } from '../src/core/export/annoPrint';

const planView = (levelId = 'level-0'): View =>
  ({ id: 'view_t', name: 'Plan', kind: 'plan', levelId, scale: 100 }) as View;

describe('annotationPrintSet', () => {
  it('prints a free text note at its position with a scaled paper height', () => {
    const m = emptyModel();
    const id = makeId('anno');
    m.annotations[id] = { id, kind: 'text', position: [1_000, 2_000], text: 'LIVING' } as SceneModel['annotations'][string];
    const out = annotationPrintSet(m, planView(), 'level-0');
    const t = out.texts.find((x) => x.text === 'LIVING');
    expect(t).toBeDefined();
    expect(t!.at).toEqual([1_000, 2_000]);
    // default style height is model-mm; at 1:100 it prints at height/100 paper mm
    expect(t!.height).toBeGreaterThan(0.8);
    expect(t!.height).toBeLessThan(10);
  });

  it('storey-scopes text notes but keeps legacy unscoped notes everywhere', () => {
    const m = emptyModel();
    const scoped = makeId('anno');
    const legacy = makeId('anno');
    m.annotations[scoped] = { id: scoped, kind: 'text', position: [0, 0], text: 'UPSTAIRS', levelId: 'level-1' } as SceneModel['annotations'][string];
    m.annotations[legacy] = { id: legacy, kind: 'text', position: [0, 0], text: 'EVERYWHERE' } as SceneModel['annotations'][string];
    const gf = annotationPrintSet(m, planView(), 'level-0');
    expect(gf.texts.map((t) => t.text)).toContain('EVERYWHERE');
    expect(gf.texts.map((t) => t.text)).not.toContain('UPSTAIRS');
  });

  it('prints an aligned dimension as witness+line+ticks and a formatted number', () => {
    const m = emptyModel();
    const id = makeId('anno');
    m.annotations[id] = {
      id,
      kind: 'dimension',
      dimType: 'aligned',
      a: { point: [0, 0] },
      b: { point: [5_000, 0] },
      offset: -600,
    } as SceneModel['annotations'][string];
    const out = annotationPrintSet(m, planView(), 'level-0');
    // 2 witness + 1 main + 2 ticks
    expect(out.lines.length).toBe(5);
    const num = out.texts.find((t) => t.text.includes('5'));
    expect(num).toBeDefined();
    expect(num!.anchor).toBe('middle');
    // dimension line sits at the offset side (y = -600)
    const main = out.lines[2];
    expect(main.a[1]).toBeCloseTo(-600, 3);
    expect(main.b[1]).toBeCloseTo(-600, 3);
  });

  it('prints the live area schedule as a titled table with rules', () => {
    const m = emptyModel();
    const id = makeId('anno');
    m.annotations[id] = { id, kind: 'schedule', position: [10_000, 10_000], title: 'Area schedule' } as SceneModel['annotations'][string];
    const out = annotationPrintSet(m, planView(), 'level-0');
    expect(out.texts.some((t) => t.text === 'Area schedule')).toBe(true);
    // at least the title rule printed
    expect(out.lines.length).toBeGreaterThan(0);
    // table lays out DOWNWARD from the anchor
    expect(Math.min(...out.lines.map((l) => l.a[1]))).toBeLessThan(10_000);
  });

  it('hides dimensions on a view-hidden layer', () => {
    const m = emptyModel();
    m.layers['ly'] = { id: 'ly', name: 'Dims' };
    const id = makeId('anno');
    m.annotations[id] = {
      id,
      kind: 'dimension',
      dimType: 'aligned',
      a: { point: [0, 0] },
      b: { point: [1_000, 0] },
      layerId: 'ly',
    } as SceneModel['annotations'][string];
    const shown = annotationPrintSet(m, planView(), 'level-0');
    const hidden = annotationPrintSet(m, { ...planView(), hiddenLayers: ['ly'] } as View, 'level-0');
    expect(shown.lines.length).toBe(5);
    expect(hidden.lines.length).toBe(0);
  });
});
