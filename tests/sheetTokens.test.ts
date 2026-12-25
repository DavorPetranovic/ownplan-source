/**
 * Text fields on sheets (doc workspace S8; DM-33, R-10 A): one field list in
 * double braces, the older names still print, and values resolve highest
 * first: built-ins, the sheet's fields, its group chain's fields, the issue
 * context, project information. The tokens resolve the same on screen (the
 * resolver), in SVG and in PDF; issue tokens print blank before the first issue.
 */
import { describe, expect, it } from 'vitest';
import {
  emptyModel,
  sheetTextResolver,
  sheetTextTokens,
  templateFieldTokens,
  formatIssueDate,
  isBuiltInToken,
  layoutResolver,
  sheetToSvg,
  sheetsToPdf,
  docOps,
  type SceneModel,
  type TextAnno,
} from '../src/core/index';

const host = (): SceneModel => {
  const m = emptyModel();
  m.projectInfo['pi-name'].value = 'Example House';
  m.views.v1 = { id: 'v1', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v2 = { id: 'v2', name: 'Site', kind: 'plan', levelId: 'level-0', scale: 200 };
  m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA-', fields: { Status: 'For approval', Drawn: 'DP' } };
  m.sheetGroups.plans = { id: 'plans', name: 'Plans', order: 0, parentId: 'da', fields: { Status: 'Preliminary' } };
  m.sheets.s1 = {
    id: 's1',
    name: 'Ground floor plan',
    number: 'DA-100',
    size: 'A1',
    groupId: 'plans',
    fields: { Checked: 'MK' },
    viewports: {
      a: { id: 'a', viewId: 'v1', number: '1', sheetRect: { x: 20, y: 60, w: 100, h: 80 } },
      b: { id: 'b', viewId: 'v2', number: '2', sheetRect: { x: 200, y: 60, w: 100, h: 80 } },
    },
  };
  m.sheetOrder = ['s1'];
  return m;
};

/** A sheet template whose text uses new names, old names and its own fields. */
const template = (): SceneModel => {
  const t = emptyModel();
  const text = (id: string, s: string, y: number): TextAnno =>
    ({ id, kind: 'text', text: s, position: [400, y] } as TextAnno);
  t.annotations.t1 = text('t1', '{{Sheet Number}} {{Sheet Name}}', 30);
  t.annotations.t2 = text('t2', '{{Layout Number}}/{{Layout Name}} {{Project Name}}', 24);
  t.annotations.t3 = text('t3', 'Rev [{{Revision}}] {{Status}} {{Drawn}} {{Checked}}', 18);
  return t;
};

describe('sheet text tokens', () => {
  it('resolves the new names and keeps the older ones printing', () => {
    const m = host();
    const r = sheetTextResolver(m, m.sheets.s1, 'A1');
    expect(r('{{Sheet Number}} {{Sheet Name}}')).toBe('DA-100 Ground floor plan');
    expect(r('{{Layout Number}} {{Layout Name}} {{Sheet Title}}')).toBe('DA-100 Ground floor plan Ground floor plan');
    expect(r('{{sheet size}} {{Sheet Group}}')).toBe('A1 DA / Plans');
    // {{Scale}} keeps today's rule (the first drawing's scale); {{Scales}} lists them with the paper.
    expect(r('{{Scale}} | {{Scales}}')).toBe('1:100 | 1:100, 1:200 @ A1');
    expect(r('{{Project Name}}')).toBe('Example House');
    expect(r('{{Nope}}')).toBe('{{Nope}}');
  });

  it('resolves highest first: built-ins, sheet fields, group chain (nearest wins), project info', () => {
    const m = host();
    m.projectInfo.extra = { id: 'extra', name: 'Status', value: 'From project' };
    const r = sheetTextResolver(m, m.sheets.s1, 'A1');
    expect(r('{{Checked}}')).toBe('MK'); // the sheet's own
    expect(r('{{Status}}')).toBe('Preliminary'); // the nearer group wins over DA
    expect(r('{{Drawn}}')).toBe('DP'); // inherited from the outer group
    m.sheets.s1.fields = { 'Sheet Number': 'X', Status: 'Mine' };
    // A sheet field never overrides a built-in.
    expect(sheetTextResolver(m, m.sheets.s1, 'A1')('{{Sheet Number}} {{Status}}')).toBe('DA-100 Mine');
  });

  it('issue tokens print blank before the first issue and fill from the issue context', () => {
    const m = host();
    const draft = sheetTextResolver(m, m.sheets.s1, 'A1');
    expect(draft('Rev [{{Revision}}] [{{Revision Date}}] [{{Issue Purpose}}] [{{Issue Date:DDMMYY}}]')).toBe('Rev [] [] [] []');
    const issued = sheetTextResolver(m, m.sheets.s1, 'A1', {
      issue: { revision: 'B', revisionDate: '30.10.26', purpose: 'DA lodgement', setName: 'DA set', date: '2026-10-30' },
    });
    expect(issued('{{Revision}} {{Revision Date}} {{Issue Purpose}} {{Issue Set}}')).toBe('B 30.10.26 DA lodgement DA set');
    expect(issued('{{Issue Date}} {{Issue Date:DDMMYY}} {{Issue Date:YYYY}}')).toBe('2026-10-30 301026 2026');
    expect(formatIssueDate('2026-10-30', 'DD/MM/YY')).toBe('30/10/26');
  });

  it('a renamed project field answers to both names', () => {
    const m = host();
    m.projectInfo.addr = { id: 'addr', name: 'Project Address', value: '1 Example St' };
    const r = sheetTextResolver(m, m.sheets.s1, 'A1');
    expect(r('{{Address}} | {{Project Address}}')).toBe('1 Example St | 1 Example St');
  });

  it('drawing tokens resolve from the drawing context', () => {
    const m = host();
    const tokens = sheetTextTokens(m, m.sheets.s1, 'A1', { drawing: { number: '2', title: 'Site', scale: 200 } });
    expect(tokens['Drawing Number']).toBe('2');
    expect(tokens['Drawing Title']).toBe('Site');
  });

  it('a template exposes its own fields to its sheets, never built-ins or project fields', () => {
    const m = host();
    expect(templateFieldTokens(template(), m)).toEqual(['Status', 'Drawn', 'Checked']);
    expect(isBuiltInToken('Layout Number')).toBe(true);
    expect(isBuiltInToken('Issue Date:DDMMYY')).toBe(true);
    expect(isBuiltInToken('Status')).toBe(false);
  });

  it('the layout resolver (screen) and both exporters print the same values', () => {
    const m = host();
    m.sheets.s1.masterId = 'tpl';
    const masters = { tpl: { size: 'A1' as const, model: template() } };
    expect(layoutResolver(m, m.sheets.s1, 'DA-100', 'A1')('{{Sheet Number}}')).toBe('DA-100');
    const svg = sheetToSvg(m, 's1', masters);
    expect(svg).toContain('DA-100 Ground floor plan');
    expect(svg).toContain('DA-100/Ground floor plan Example House');
    expect(svg).toContain('Rev [] Preliminary DP MK');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, ['s1'], masters));
    expect(pdf).toContain('(DA-100 Ground floor plan) Tj');
    expect(pdf).toContain('(Rev [] Preliminary DP MK) Tj');
    // The issue context reaches the template text on publish (S9 passes it).
    const issued = sheetToSvg(m, 's1', masters, undefined, { issue: { revision: 'A' } });
    expect(issued).toContain('Rev [A] Preliminary DP MK');
  });

  it('sheet and group fields are set and cleared through one op each; built-ins are refused', () => {
    const m = host();
    expect(docOps.setSheetField(m, 's1', 'Status', 'Final')).toBe(true);
    expect(m.sheets.s1.fields).toEqual({ Checked: 'MK', Status: 'Final' });
    expect(docOps.setSheetField(m, 's1', 'status', null)).toBe(true);
    expect(m.sheets.s1.fields).toEqual({ Checked: 'MK' });
    expect(docOps.setSheetField(m, 's1', 'Sheet Number', 'X')).toBe(false);
    expect(docOps.setSheetGroupField(m, 'da', 'Drawn', null)).toBe(true);
    expect(m.sheetGroups.da.fields).toEqual({ Status: 'For approval' });
  });
});
