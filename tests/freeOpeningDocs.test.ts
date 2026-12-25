/**
 * Free doors and windows (v118, Requests cb9573c0) in the documents: marks and
 * schedules list them with their own storey, layer and status; the schedule
 * faces them by rooms or their swing side; IFC writes them as a door or window
 * in their storey with no opening element; the SVG and DXF plans draw them on
 * their storey and layer; the renovation filter and the eye hide them by their
 * own status and id; and tags find them on their own storey.
 */
import { describe, expect, it } from 'vitest';
import {
  createOpening,
  createWall,
  emptyModel,
  LEVEL_0_ID,
  openingDocRows,
  openingKindCounts,
  type Id,
  type RenovationFilter,
  type SceneModel,
  type View,
} from '@core/index';
import { openingMarks } from '@core/schedule/openingMarks';
import { scheduleRows } from '@core/schedule/builder';
import { compassPoint, openingFacing } from '@core/schedule/docTables';
import { exportIfcModel } from '@core/export/ifc';
import { freeOpeningsOnPlan, sheetToSvg } from '@core/export/svg';
import { DXF_FALLBACK_LAYERS, viewDrawingPrims } from '@core/export/dxfPrims';
import { renoHiddenCandidate, type RenoContext } from '@core/renovation';
import { tagAllPoint, tagAllTargets, tagTargetLevelId, tagTargetOnLevel } from '@core/annotation/annoKit';

const LV1 = 'lv1';

/** Level 0 and a first floor at 3000; a layer "Doors". */
const base = (): SceneModel => {
  const m = emptyModel();
  m.levels[LV1] = { id: LV1, name: 'First', elevation: 3000, height: 2800 };
  m.layers.doors = { id: 'doors', name: 'Doors' };
  return m;
};

/** {@link base} with a wall on each storey, so each plan has content to place (planContentBounds reads walls). */
const withPlans = (): SceneModel => {
  const m = base();
  createWall(m, [[0, 3000], [5000, 3000]], 'Ground');
  createWall(m, [[0, 3000], [5000, 3000]], 'First', { levelId: LV1 });
  return m;
};

/** A free opening at (1000, 500), width axis along +X, 100 deep. */
const addFree = (m: SceneModel, over: { kind?: 'door' | 'window'; levelId?: Id; layerId?: Id; at?: [number, number] } = {}): Id => {
  const kind = over.kind ?? 'window';
  const id = createOpening(m, {
    free: { at: over.at ?? [1000, 500], angle: 0, thickness: 100 },
    levelId: over.levelId ?? LV1,
    ...(over.layerId ? { layerId: over.layerId } : {}),
    width: 900,
    kind,
    sillHeight: kind === 'window' ? 900 : 0,
    headHeight: 2100,
  });
  expect(id).not.toBeNull();
  return id!;
};

const planView = (levelId: Id, extra: Partial<View> = {}): View =>
  ({ id: 'v', name: 'Plan', kind: 'plan', levelId, scale: 100, ...extra }) as View;

describe('free openings in marks and schedules', () => {
  it('shares a mark with a hosted opening alike in every field', () => {
    const m = base();
    const wallId = createWall(m, [[0, 0], [5000, 0]], 'W');
    const hosted = createOpening(m, { wallId, segIndex: 0, distance: 500, width: 900, kind: 'window', sillHeight: 900, headHeight: 2100 })!;
    const free = addFree(m);
    const marks = openingMarks(m);
    expect(marks[free]).toBe('W1');
    expect(marks[hosted]).toBe('W1');
    expect(openingDocRows(m)[0].openingIds.sort()).toEqual([free, hosted].sort());
  });

  it('gets a schedule row with its own storey, layer and status, and counts', () => {
    const m = base();
    const id = addFree(m, { kind: 'door', layerId: 'doors' });
    const o = m.openings![id];
    o.renovation = 'proposed';
    const rows = scheduleRows(m, { sources: ['opening'], match: 'all', conditions: [], columns: ['mark', 'level', 'layer', 'renovation'] });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id);
    expect(rows[0].values.level).toBe('First');
    expect(rows[0].values.layer).toBe('Doors');
    expect(rows[0].values.renovation).not.toBe(
      scheduleRows({ ...m, openings: { [id]: { ...o, renovation: undefined } } }, {
        sources: ['opening'], match: 'all', conditions: [], columns: ['renovation'],
      })[0].values.renovation,
    );
    expect(openingKindCounts(m)).toEqual({ door: 1, window: 0 });
  });

  it('faces the side it swings to when no room is on either side', () => {
    const m = base();
    const id = addFree(m);
    expect(compassPoint(openingFacing(m, m.openings![id])!)).toBe('N');
    m.openings![id].flipSwing = true;
    expect(compassPoint(openingFacing(m, m.openings![id])!)).toBe('S');
  });
});

describe('free openings in exports', () => {
  it('IFC: a free door is an IfcDoor in its storey, with no opening element, voids or fills', () => {
    const m = base();
    const id = addFree(m, { kind: 'door' });
    const res = exportIfcModel(m, { timestamp: new Date('2026-01-01T00:00:00Z') });
    expect(res.elements[id]).toMatchObject({ ifcClass: 'IFCDOOR', storeyLevelId: LV1 });
    expect(res.text).not.toContain('IFCOPENINGELEMENT');
    expect(res.text).not.toContain('IFCRELVOIDSELEMENT');
    expect(res.text).not.toContain('IFCRELFILLSELEMENT');
    expect(res.leftOut.join(' ')).not.toMatch(/door|window/i);
  });

  it('IFC: a hosted door still fills a void in its wall', () => {
    const m = base();
    const wallId = createWall(m, [[0, 0], [5000, 0]], 'W');
    createOpening(m, { wallId, segIndex: 0, distance: 500, width: 900, kind: 'door', headHeight: 2100 });
    addFree(m, { kind: 'window' });
    const res = exportIfcModel(m, { timestamp: new Date('2026-01-01T00:00:00Z') });
    expect(res.text.match(/IFCOPENINGELEMENT\(/g)).toHaveLength(1);
    expect(res.text.match(/IFCRELFILLSELEMENT\(/g)).toHaveLength(1);
    expect(res.text.match(/IFCWINDOW\(/g)).toHaveLength(1);
  });

  it('plans list a free opening on its own storey and visible layer only', () => {
    const m = base();
    const id = addFree(m, { layerId: 'doors' });
    expect(freeOpeningsOnPlan(m, planView(LV1), LV1, null).map((o) => o.id)).toEqual([id]);
    expect(freeOpeningsOnPlan(m, planView(LEVEL_0_ID), LEVEL_0_ID, null)).toEqual([]);
    expect(freeOpeningsOnPlan(m, planView(LV1, { hiddenLayers: ['doors'] }), LV1, null)).toEqual([]);
  });

  it('SVG: the plan sheet draws the free opening', () => {
    const sheetOf = (m: SceneModel): Id => {
      m.views.v = planView(LV1);
      m.sheets.s = { id: 's', name: 'Plans', size: 'A1', viewports: { vp1: { id: 'vp1', viewId: 'v', sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
      return 's';
    };
    const plain = withPlans();
    const withOpening = withPlans();
    addFree(withOpening, { kind: 'door' });
    const symbols = (svg: string): number => (svg.match(/stroke-width="0\.18"/g) ?? []).length;
    expect(symbols(sheetToSvg(withOpening, sheetOf(withOpening)))).toBeGreaterThan(symbols(sheetToSvg(plain, sheetOf(plain))));
  });

  it('DXF: the free opening goes on its own layer, else the openings layer', () => {
    const m = withPlans();
    addFree(m, { layerId: 'doors' });
    addFree(m, { at: [3000, 500] });
    const layers = new Set(viewDrawingPrims(m, planView(LV1))!.strokes.map((s) => s.layer));
    expect(layers.has('Doors')).toBe(true);
    expect(layers.has(DXF_FALLBACK_LAYERS.openings)).toBe(true);
    const ground = viewDrawingPrims(m, planView(LEVEL_0_ID))!.strokes.map((s) => s.layer);
    expect(ground).not.toContain('Doors');
  });
});

describe('free openings: renovation and tags', () => {
  it('the renovation filter reads its own status, the eye its own id', () => {
    const m = base();
    const id = addFree(m);
    const hideProposed: RenovationFilter = { id: 'f', name: 'f', perStatus: { existing: 'show', demolition: 'show', proposed: 'hide' } };
    const ctx: RenoContext = { filter: hideProposed, styles: m.renovationStyles };
    expect(renoHiddenCandidate(m, ctx, { kind: 'opening', id })).toBe(false);
    m.openings![id].renovation = 'proposed';
    expect(renoHiddenCandidate(m, ctx, { kind: 'opening', id })).toBe(true);
    m.openings![id].renovation = 'existing';
    expect(renoHiddenCandidate(m, { ...ctx, hiddenIds: new Set([id]) }, { kind: 'opening', id })).toBe(true);
  });

  it('a tag finds it on its own storey, offset by its own depth', () => {
    const m = base();
    const id = addFree(m);
    const t = { kind: 'opening' as const, id };
    expect(tagTargetLevelId(m, t)).toBe(LV1);
    expect(tagTargetOnLevel(m, t, LV1)).toBe(true);
    expect(tagTargetOnLevel(m, t, LEVEL_0_ID)).toBe(false);
    expect(tagAllTargets(m, LV1)).toEqual([t]);
    expect(tagAllTargets(m, LEVEL_0_ID)).toEqual([]);
    const p = tagAllPoint(m, t, 100)!;
    expect(p[0]).toBeCloseTo(1000);
    expect(p[1]).toBeCloseTo(500 + 50 + 500);
  });
});
