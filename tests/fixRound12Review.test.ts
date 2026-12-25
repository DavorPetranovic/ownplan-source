/**
 * Round 12 review: a field the sheet template declares and nothing fills
 * prints blank in the SVG and PDF exports (the resolver the title block
 * prints through gets the template), while the publish check still reports
 * the field as having no value. Before the fix the new `template` context
 * was never passed by any printing caller, so `{{Stage}}` still printed.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, sheetToSvg, sheetsToPdf, type MasterRef, type SceneModel, type TextAnno } from '@core/index';
import { layoutResolver } from '@core/layout/masterContent';

const templateModel = (): SceneModel => {
  const m = emptyModel();
  const anno: TextAnno = { id: 't1', kind: 'text', position: [400, 50], text: 'S:{{Status}}|G:{{Stage}}|T:{{Stgae}}' };
  m.annotations[anno.id] = anno;
  return m;
};

const hostModel = (): SceneModel => {
  const m = emptyModel();
  m.sheets['sh1'] = { id: 'sh1', name: 'A-101', size: 'A1', viewports: {}, masterId: 'tpl', fields: { Status: 'DA' } } as SceneModel['sheets'][string];
  return m;
};

describe('declared template fields print blank on paper', () => {
  it('SVG export: unset Stage prints nothing, Status prints; every token in the template text is declared, so a typo there prints blank too and the publish check names it', () => {
    const tpl = templateModel();
    const masters: Record<string, MasterRef> = { tpl: { size: 'A1', model: tpl } };
    const svg = sheetToSvg(hostModel(), 'sh1', masters);
    expect(svg).not.toContain('{{Stage}}');
    expect(svg).toContain('S:DA|G:|T:');
  });

  it('PDF export: unset Stage prints nothing', () => {
    const masters: Record<string, MasterRef> = { tpl: { size: 'A1', model: templateModel() } };
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(hostModel(), ['sh1'], masters));
    expect(pdf).not.toContain('{{Stage}}');
    expect(pdf).toContain('S:DA|G:|T:');
  });

  it('layoutResolver without the template keeps the raw token (the publish check reads it)', () => {
    const host = hostModel();
    const r = layoutResolver(host, host.sheets.sh1, 1, 'A1');
    expect(r('{{Stage}}')).toBe('{{Stage}}');
    expect(layoutResolver(host, host.sheets.sh1, 1, 'A1', undefined, templateModel())('{{Stage}}')).toBe('');
  });
});
