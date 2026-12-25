// @vitest-environment jsdom
/**
 * Schema v71 documentation data (doc workspace S1): absent-safe loading of
 * every new collection, the whole migration chain from the bundled demo (v23)
 * and a v69 dev save with sheets, stored sheet + drawing numbers written from today's
 * positions with byte-identical printed output (R-06, M-INV-7), the numbering
 * helpers, and the D3 source -> view -> drawing cascade as one undo step.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  deserializeModel,
  deserializeProject,
  serializeModel,
  serializeProject,
  sheetToSvg,
  sheetsToPdf,
  nextSheetNumber,
  nextDrawingNumber,
  stampDocNumbers,
  sheetsInBookOrder,
  sheetNumberOf,
  drawingNumberOf,
  cascadeOf,
  viewIdsOfSource,
  SCHEMA_VERSION,
  type SceneModel,
  type LoadedProject,
} from '../src/core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const ROOT = join(__dirname, '..');
const DOC_KEYS = ['viewFolders', 'viewPresets', 'layerPresets', 'sheetGroups', 'issueSets'] as const;

const expectDocDefaults = (m: SceneModel) => {
  for (const k of DOC_KEYS) expect(m[k]).toEqual({});
  expect(Array.isArray(m.sheetOrder)).toBe(true);
  expect(m.docSettings).toEqual({ revisionScheme: 'letter' });
};

/** A host model with two sheets, three drawings and two plan levels (raw, pre-v71 shape). */
const legacyHost = (): SceneModel => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
  m.edges.e1 = { id: 'e1', start: [0, 0], end: [5000, 0] } as SceneModel['edges'][string];
  m.edges.e2 = { id: 'e2', start: [0, 0], end: [0, 4000], levelId: 'level-1' } as SceneModel['edges'][string];
  m.views.vg = { id: 'vg', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
  m.views.v1 = { id: 'v1', name: 'First', kind: 'plan', levelId: 'level-1', scale: 100 };
  m.sheets.sa = {
    id: 'sa', name: 'Plans', size: 'A3',
    viewports: {
      p1: { id: 'p1', viewId: 'vg', sheetRect: { x: 10, y: 10, w: 80, h: 60 } },
      p2: { id: 'p2', viewId: 'v1', sheetRect: { x: 120, y: 10, w: 80, h: 60 } },
    },
  };
  m.sheets.sb = {
    id: 'sb', name: 'More', size: 'A3',
    viewports: { p3: { id: 'p3', viewId: 'v1', sheetRect: { x: 10, y: 10, w: 80, h: 60 } } },
  };
  return m;
};

/** Serialise `m` as a file of schema `version` without any v71 field. */
const asOldFile = (m: SceneModel, version: number): string => {
  const raw = JSON.parse(serializeModel(m)) as Record<string, unknown>;
  raw.version = version;
  for (const k of [...DOC_KEYS, 'sheetOrder', 'docSettings']) delete raw[k];
  for (const sh of Object.values(raw.sheets as Record<string, { number?: string; viewports: Record<string, { number?: string }> }>)) {
    delete sh.number;
    for (const vp of Object.values(sh.viewports)) delete vp.number;
  }
  return JSON.stringify(raw);
};

describe('v71 schema', () => {
  it('a new model carries every documentation collection, empty', () => {
    expect(SCHEMA_VERSION).toBe(129); // v129: pictures of 3D views on sheets
    expectDocDefaults(emptyModel());
    expect(emptyModel().sheetOrder).toEqual([]);
  });

  it('a v70 model without the new fields loads with them as {} / []', () => {
    const m = deserializeModel(asOldFile(emptyModel(), 70));
    expect(m.version).toBe(SCHEMA_VERSION);
    expectDocDefaults(m);
    expect(m.sheetOrder).toEqual([]);
  });

  it('refuses a file from a newer schema', () => {
    const raw = JSON.parse(serializeModel(emptyModel()));
    raw.version = SCHEMA_VERSION + 1;
    expect(() => deserializeModel(JSON.stringify(raw))).toThrow(/newer app version/);
  });

  it('round-trips the documentation data verbatim', () => {
    const m = emptyModel();
    m.layers.L = { id: 'L', name: 'Furniture', locked: true };
    m.layerPresets.lp = { id: 'lp', name: 'DA', states: { L: 'hidden' }, otherLayers: 'visible', locked: ['L'] };
    m.viewPresets.vp = { id: 'vp', name: 'DA plan', settings: { layerPresetId: 'lp', scale: 200 } };
    m.viewFolders.f = { id: 'f', name: 'Plans', order: 0, items: ['v'], viewPresetId: 'vp' };
    m.views.v = { id: 'v', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100, settingsMode: 'inherit' };
    m.sheetGroups.g = { id: 'g', name: 'DA', order: 0, numberPrefix: 'DA-', numbering: { mode: 'own', start: 100, step: 10 } };
    m.sheets.s = { id: 's', name: 'Site', size: 'A3', viewports: {}, number: 'DA-100', groupId: 'g' };
    m.sheetOrder = ['s'];
    m.issueSets.i = {
      id: 'i', name: 'DA lodgement', purposeDefault: 'DA lodgement',
      documents: [{ id: 'd', name: 'Drawings', entries: [{ kind: 'group', groupId: 'g' }], format: 'pdf', fileNameTemplate: '{{Issue Set}}', split: 'one-file' }],
    };
    m.docSettings = { revisionScheme: 'number', defaultTemplateId: 'space_master' };
    const back = deserializeModel(serializeModel(m));
    expect(back).toEqual(m);
  });
});

describe('migration chain', () => {
  it('the bundled demo (v23) loads at the current schema, every Space absent-safe, and reloads identically', () => {
    const json = readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8');
    expect(JSON.parse(json).version).toBe(23);
    const project = deserializeProject(json)!;
    expect(project).not.toBeNull();
    for (const m of Object.values(project.models)) {
      expect(m.version).toBe(SCHEMA_VERSION);
      expectDocDefaults(m);
    }
    const again: LoadedProject = deserializeProject(serializeProject(project))!;
    expect(again).toEqual(project);
  });

  it('a v70 save with sheets (tests/fixtures/save-v70.json) stamps sheet and drawing numbers from positions', () => {
    const json = readFileSync(join(ROOT, 'tests', 'fixtures', 'save-v70.json'), 'utf8');
    const project = deserializeProject(json)!;
    let sheets = 0;
    for (const m of Object.values(project.models)) {
      expect(m.sheetOrder).toEqual(Object.keys(m.sheets));
      Object.values(m.sheets).forEach((sh, i) => {
        sheets++;
        expect(sh.number).toBe(String(i + 1));
        Object.values(sh.viewports).forEach((vp, j) => expect(vp.number).toBe(String(j + 1)));
      });
    }
    expect(sheets).toBeGreaterThan(0);
  });

  it('stamps v70 positions and prints byte-identically (M-INV-7)', () => {
    const raw = asOldFile(legacyHost(), 70);
    const m = deserializeModel(raw);
    expect(m.sheets.sa.number).toBe('1');
    expect(m.sheets.sb.number).toBe('2');
    expect(m.sheets.sa.viewports.p2.number).toBe('2');
    expect(m.sheets.sb.viewports.p3.number).toBe('1');
    expect(m.sheetOrder).toEqual(['sa', 'sb']);
    // The pre-v71 reading: no stored numbers, positions printed.
    const positional = structuredClone(m);
    for (const sh of Object.values(positional.sheets)) {
      delete sh.number;
      for (const vp of Object.values(sh.viewports)) delete vp.number;
    }
    for (const id of ['sa', 'sb']) expect(sheetToSvg(m, id)).toBe(sheetToSvg(positional, id));
    expect(sheetsToPdf(m, ['sa', 'sb'])).toEqual(sheetsToPdf(positional, ['sa', 'sb']));
  });

  it('a v71 file keeps its stored numbers (no re-stamp from positions)', () => {
    const m = legacyHost();
    m.sheets.sb.number = 'A-7';
    m.sheets.sa.viewports.p2.number = '9';
    stampDocNumbers(m, false);
    const back = deserializeModel(serializeModel(m));
    expect(back.sheets.sb.number).toBe('A-7');
    expect(back.sheets.sa.viewports.p2.number).toBe('9');
    expect(back.sheets.sa.viewports.p1.number).toBe('10');
  });
});

describe('numbering helpers', () => {
  it('next sheet number: book scope, group prefix and own sequence with padding', () => {
    const m = emptyModel();
    expect(nextSheetNumber(m)).toBe('1');
    m.sheets.a = { id: 'a', name: 'A', size: 'A3', viewports: {}, number: '1' };
    m.sheets.b = { id: 'b', name: 'B', size: 'A3', viewports: {}, number: '4' };
    expect(nextSheetNumber(m)).toBe('5');
    m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'DA-', numbering: { mode: 'own', start: 0, step: 10, digits: 3 } };
    expect(nextSheetNumber(m, 'da')).toBe('DA-000');
    m.sheets.c = { id: 'c', name: 'C', size: 'A3', viewports: {}, number: 'DA-010', groupId: 'da' };
    expect(nextSheetNumber(m, 'da')).toBe('DA-020');
    // Never a number already taken anywhere.
    m.sheets.d = { id: 'd', name: 'D', size: 'A3', viewports: {}, number: 'DA-020' };
    expect(nextSheetNumber(m, 'da')).toBe('DA-030');
  });

  it('next drawing number is one past the highest, so a deleted drawing leaves no reuse', () => {
    const sheet = legacyHost().sheets.sa;
    stampDocNumbers({ ...emptyModel(), sheets: { sa: sheet } }, true);
    delete sheet.viewports.p1;
    expect(drawingNumberOf(sheet, 'p2')).toBe('2');
    expect(nextDrawingNumber(sheet)).toBe('3');
  });

  it('book order lists every sheet once: stored order first, then the rest', () => {
    const m = legacyHost();
    m.sheetOrder = ['sb', 'gone', 'sb'];
    expect(sheetsInBookOrder(m).map((x) => x.id)).toEqual(['sb', 'sa']);
    stampDocNumbers(m, true);
    expect(m.sheetOrder).toEqual(['sb', 'sa']);
    expect(sheetNumberOf(m, m.sheets.sa)).toBe('1');
  });
});

describe('store: stored numbers on create, kept on delete', () => {
  it('addSheet stamps the next number and the book order; deleteSheet drops it', () => {
    useStore.setState({ model: emptyModel() });
    const a = s().addSheet('A3', 'Site');
    const b = s().addSheet('A3', 'Plans');
    expect(s().model.sheets[a].number).toBe('1');
    expect(s().model.sheets[b].number).toBe('2');
    expect(s().model.sheetOrder).toEqual([a, b]);
    s().deleteSheet(a);
    expect(s().model.sheetOrder).toEqual([b]);
    expect(s().model.sheets[b].number).toBe('2'); // never renumbered
    const c = s().addSheet('A3', 'Elevations');
    expect(s().model.sheets[c].number).toBe('3');
  });

  it('removing a drawing never renumbers the others', () => {
    const m = legacyHost();
    stampDocNumbers(m, true);
    useStore.setState({ model: m });
    // Ground leaves the sheet first: a sheet never holds two drawings of one view (round 22).
    s().removeViewport('sa', 'p1');
    expect(s().model.sheets.sa.viewports.p2.number).toBe('2');
    const vp = s().addViewport('sa', 'vg')!;
    expect(s().model.sheets.sa.viewports[vp].number).toBe('3');
    const svg = sheetToSvg(s().model, 'sa');
    expect(svg).toContain('>2 · First · 1:100 @ A3<');
    expect(svg).toContain('>3 · Ground · 1:100 @ A3<');
  });
});

describe('D3 cascade: a source takes its views and their drawings', () => {
  it('cascadeOf lists the drawings and sheets a view delete takes', () => {
    const m = legacyHost();
    expect(viewIdsOfSource(m, { kind: 'storey', levelId: 'level-1' })).toEqual(['v1']);
    const c = cascadeOf(m, ['v1']);
    expect(c.drawings).toEqual([
      { sheetId: 'sa', viewportId: 'p2' },
      { sheetId: 'sb', viewportId: 'p3' },
    ]);
    expect(c.sheetIds).toEqual(['sa', 'sb']);
  });

  it('deleting a storey deletes its plan views, their drawings and folder entries in one undo step', () => {
    const m = legacyHost();
    m.viewFolders.f = { id: 'f', name: 'Plans', order: 0, items: ['vg', 'v1'] };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    s().setActiveView('v1');
    s().deleteLevel('level-1');
    const after = s().model;
    expect(after.views.v1).toBeUndefined();
    expect(after.views.vg).toBeDefined();
    expect(Object.keys(after.sheets.sa.viewports)).toEqual(['p1']);
    expect(after.sheets.sb.viewports).toEqual({});
    expect(after.viewFolders.f.items).toEqual(['vg']);
    expect(s().activeViewId).toBeNull();
    s().undo();
    expect(s().model.views.v1).toBeDefined();
    expect(Object.keys(s().model.sheets.sa.viewports)).toEqual(['p1', 'p2']);
    expect(s().model.viewFolders.f.items).toEqual(['vg', 'v1']);
  });

  it('deleteView also leaves its folder', () => {
    const m = legacyHost();
    m.viewFolders.f = { id: 'f', name: 'Plans', order: 0, items: ['vg', 'v1'] };
    useStore.setState({ model: m });
    s().deleteView('vg');
    expect(s().model.viewFolders.f.items).toEqual(['v1']);
    expect(s().model.sheets.sa.viewports.p1).toBeUndefined();
  });
});
