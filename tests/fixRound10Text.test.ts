/**
 * Round 10, text group: a 'paper' text note on a 1:1 sheet template sizes at
 * its paper height (style 250 gives 2.5 mm) on the template canvas, on the
 * sheet (SVG chunks), in SVG export and in PDF export. Before the fix the
 * emitters used the style height as paper-mm (250 mm letters on an A1 page)
 * and the canvas sized against the global plan scale.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, emitMasterSvg, emitMasterPdf, sheetToSvg, sheetsToPdf, type MasterRef, type SceneModel, type TextAnno } from '@core/index';
import { pageTextHeight } from '@core/layout/masterContent';
import { textWorldHeight, textPlanScale } from '../src/render/scene2d/textSize';

const STYLE_ID = 'ts-250';

/** A template model with one 250-high text style and a note in `space`. */
const templateModel = (space: 'model' | 'paper' | undefined): SceneModel => {
  const m = emptyModel();
  m.textStyles[STYLE_ID] = { id: STYLE_ID, name: 'Default 250', height: 250, color: '#111111' };
  const anno: TextAnno = { id: 't1', kind: 'text', position: [400, 50], text: 'Client', styleId: STYLE_ID, ...(space ? { space } : {}) };
  m.annotations[anno.id] = anno;
  return m;
};

const hostModel = (): SceneModel => {
  const m = emptyModel();
  m.sheets['sh1'] = { id: 'sh1', name: 'A-101', size: 'A1', viewports: {}, masterId: 'tpl' };
  return m;
};

const masters = (model: SceneModel): Record<string, MasterRef> => ({ tpl: { size: 'A1', model } });

const fontSizes = (svg: string): number[] => [...svg.matchAll(/<text font-size="([\d.]+)"/g)].map((r) => Number(r[1]));

describe('paper-space text on a 1:1 sheet template', () => {
  it('pageTextHeight: paper 250 is 2.5 mm, model 250 stays 250 mm', () => {
    expect(pageTextHeight(250, 'paper')).toBeCloseTo(2.5, 9);
    expect(pageTextHeight(250, 'model')).toBe(250);
    expect(pageTextHeight(5, undefined)).toBe(5);
  });

  it('template canvas sizes paper text at 1:1, matching print', () => {
    // On a template the plan scale (here 100, or 50) must not apply.
    expect(textWorldHeight(250, 'paper', textPlanScale(100, true))).toBeCloseTo(pageTextHeight(250, 'paper'), 9);
    expect(textWorldHeight(250, 'paper', textPlanScale(50, true))).toBeCloseTo(2.5, 9);
    // Elsewhere the plan scale still drives paper text (1:50 halves it).
    expect(textWorldHeight(250, 'paper', textPlanScale(50, false))).toBe(125);
  });

  it('sheet render chunks (emitMasterSvg) print a paper 250 note at font-size 2.5', () => {
    const chunks: string[] = [];
    emitMasterSvg(templateModel('paper'), 594, (s) => s, chunks);
    expect(fontSizes(chunks.join(''))).toEqual([2.5]);
    const modelChunks: string[] = [];
    emitMasterSvg(templateModel('model'), 594, (s) => s, modelChunks);
    expect(fontSizes(modelChunks.join(''))).toEqual([250]);
  });

  it('SVG export of a sheet using the template prints the note at 2.5 mm', () => {
    const svg = sheetToSvg(hostModel(), 'sh1', masters(templateModel('paper')));
    expect(svg).toContain('>Client</tspan>');
    expect(fontSizes(svg)).toContain(2.5);
    expect(fontSizes(svg)).not.toContain(250);
  });

  it('PDF export (emitMasterPdf + sheetsToPdf) sets the font at 2.5 mm in points', () => {
    const out: string[] = [];
    emitMasterPdf(templateModel('paper'), (s) => s, out);
    const pt = ((2.5 * 72) / 25.4).toFixed(2); // 7.09
    expect(out).toContain(`/F1 ${pt} Tf`);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(hostModel(), ['sh1'], masters(templateModel('paper'))));
    expect(pdf).toContain(`/F1 ${pt} Tf`);
    expect(pdf).not.toContain(`/F1 ${((250 * 72) / 25.4).toFixed(2)} Tf`);
  });
});
