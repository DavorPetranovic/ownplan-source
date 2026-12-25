/**
 * Sections stage 4 — sections as sheet drawings. Covers the shared
 * assembly (`assembleSectionDrawing`/`buildSectionDrawingContent`) and its
 * two pure-core consumers (`sheetToSvg`, `sheetsToPdf`), plus the render-layer
 * export helper (`precomputeSectionBeyond`) that bridges HLR into them
 * without core depending on three.js. The live canvas / SheetView screen path
 * (the cached `useHlrPlanSegments` hook) isn't exercised here — that's the
 * same machinery tests/sectionHlr.test.ts already proves for HLR correctness;
 * this file is about the EXPORT wiring being present and shaped right.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  makeId,
  createPolygonProfile,
  buildSectionScene,
  assembleSectionDrawing,
  buildSectionDrawingContent,
  sheetToSvg,
  sheetsToPdf,
  type SceneModel,
  type SectionLine,
  type Id,
} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';

const MM2PT = 72 / 25.4;

/** A box extrusion `w×d×h` at plan offset (x, y); returns its id. */
const box = (m: SceneModel, x: number, y: number, w: number, d: number, h: number, materialId?: Id): Id => {
  const profileId = createPolygonProfile(m, [[x, y], [x + w, y], [x + w, y + d], [x, y + d]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId,
    name: 'S',
    type: 'extrudeRegion',
    outerProfileId: profileId,
    holeProfileIds: [],
    height: h,
    ...(materialId ? { materialId } : {}),
  };
  return exId;
};

/** A model with a crossing box + a lineId section line + a sheet placing its view. */
const sectionSheetModel = (): { m: SceneModel; sheetId: Id; line: SectionLine } => {
  const m = emptyModel();
  m.materials['mat-red'] = { id: 'mat-red', name: 'Red', color: '#ff0000', roughness: 1, metalness: 0 };
  box(m, 0, 0, 4000, 3000, 2500, 'mat-red'); // crossed by a line at y=1500
  box(m, 0, 3000, 1000, 1000, 1000); // beyond, north of the line — beyond linework
  const viewId = makeId('view');
  const lineId = makeId('secline');
  const line: SectionLine = { id: lineId, name: 'S-01', a: [-1000, 1500], b: [5000, 1500], side: 1, viewId };
  m.sectionLines[lineId] = line;
  m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale: 100, sectionLineId: lineId };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-201',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
  };
  return { m, sheetId, line };
};

describe('assembleSectionDrawing / buildSectionDrawingContent', () => {
  it('assembles cuts + ground baseline + levels from a scene, converting flat beyond segments to pairs', () => {
    const { m, line } = sectionSheetModel();
    const lvl = makeId('level');
    m.levels[lvl] = { id: lvl, name: 'L1', elevation: 3000 };
    const scene = buildSectionScene(m, line);
    const beyond = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]); // two segments
    const content = assembleSectionDrawing(scene, m, beyond)!;
    expect(content).not.toBeNull();
    expect(content.cuts.length).toBeGreaterThan(0);
    expect(content.beyond).toEqual([
      [[1, 2], [3, 4]],
      [[5, 6], [7, 8]],
    ]);
    expect(content.groundBaseline).toBeCloseTo(scene.bounds!.vMin - 2000, 6);
    expect(content.levels.some((l) => l.name === 'L1' && l.at === 3000)).toBe(true);
  });

  it('omitting beyondSegments yields an empty beyond array, not a crash', () => {
    const { m, line } = sectionSheetModel();
    const content = buildSectionDrawingContent(m, line)!;
    expect(content.beyond).toEqual([]);
    expect(content.cuts.length).toBeGreaterThan(0);
  });

  it('returns null for a line with nothing in front of the plane', () => {
    const m = emptyModel();
    const line: SectionLine = { id: 'l', name: 'S', a: [0, 5000], b: [1000, 5000], side: 1, viewId: 'v' };
    expect(buildSectionDrawingContent(m, line)).toBeNull();
  });
});

describe('precomputeSectionBeyond', () => {
  it('computes real HLR segments for the section views placed on the given sheets', () => {
    const { m, sheetId, line } = sectionSheetModel();
    const out = precomputeSectionBeyond(m, [sheetId]);
    expect(Object.keys(out)).toEqual([line.viewId]); // keyed by view (v86)
    expect(out[line.viewId]).toBeInstanceOf(Float32Array);
    expect(out[line.viewId].length).toBeGreaterThan(0); // the beyond box's rim
  });

  it('ignores sheets with no section-view viewports', () => {
    const m = emptyModel();
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'A', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 0, y: 0, w: 100, h: 100 } } } };
    expect(precomputeSectionBeyond(m, [sheetId])).toEqual({});
  });
});

describe('sheetToSvg — section drawings', () => {
  it('emits cut poché (even-odd fill) and heavy cut-outline strokes', () => {
    const { m, sheetId } = sectionSheetModel();
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('fill="#ff0000"'); // the crossed box's material colour
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toContain('stroke="#0f172a"'); // heavy cut ink
  });

  it('draws HLR beyond linework when the caller supplies precomputed segments', () => {
    const { m, sheetId } = sectionSheetModel();
    const sectionBeyond = precomputeSectionBeyond(m, [sheetId]);
    const svg = sheetToSvg(m, sheetId, undefined, sectionBeyond);
    expect(svg).toContain('stroke="#475569"'); // thin beyond ink
  });

  it('a section view with no matching sectionLineId falls back to the legacy flat projector', () => {
    const { m, sheetId } = sectionSheetModel();
    const view = Object.values(m.views)[0];
    delete view.sectionLineId;
    const svg = sheetToSvg(m, sheetId);
    // Legacy branch's fixed stroke colour/width, not the section poché ink.
    expect(svg).toContain('stroke="#1e293b" stroke-width="0.25"');
    expect(svg).not.toContain('fill-rule="evenodd"');
  });
});

describe('sheetsToPdf — section drawings', () => {
  it('emits fill ops (rg + f*) for cut poché and stroke ops for the cut outline', () => {
    const { m, sheetId } = sectionSheetModel();
    const bytes = sheetsToPdf(m, [sheetId]);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('1.000 0.000 0.000 rg'); // the crossed box's red material
    expect(text).toContain('f*');
    // Heavy cut-outline colour + weight.
    expect(text).toContain(`${(0.35 * MM2PT).toFixed(3)} w`);
  });

  it('draws dashed storey datum lines when the model has levels', () => {
    const { m, sheetId } = sectionSheetModel();
    const lvl = makeId('level');
    m.levels[lvl] = { id: lvl, name: 'L1', elevation: 1200 };
    const bytes = sheetsToPdf(m, [sheetId]);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toMatch(/\[\d+(\.\d+)? \d+(\.\d+)?\] 0 d/); // dash pattern op
    // v69: datum labels carry the RL and anchor to the frame, not the model
    // extent (visual finding V12 — model-anchored labels were clipped away).
    expect(text).toContain('(L1 RL 1.200) Tj');
  });
});
