/**
 * The planning envelope (v93, gap G27): setback lines on a skewed lot, the
 * height plane following sloping natural ground, breach detection on a roof
 * ridge, existing and finished ground lines in print, the "Ground at" and
 * site setters, and the save format.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  makeId,
  setbackLines,
  envelopeBreaches,
  buildSectionScene,
  buildSectionDrawingContent,
  sectionPlaneOf,
  serializeModel,
  deserializeModel,
  sheetToSvg,
  sheetsToPdf,
  insertEnvelopeDemo,
  insertRoofDemo,
  envelopeDemoGround,
  buildingFaceDistance,
  envelopeAfterVertexInsert,
  envelopeAfterVertexDelete,
  setEdgeSetback,
  siteSetbackPrint,
  HEIGHT_PLANE_INK,
  FINISHED_GROUND_LABEL,
  NATURAL_GROUND_LABEL,
  SCHEMA_VERSION,
  type SceneModel,
  type Terrain,
  type Id,

} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';
import { useStore } from '../src/state/store';

type Vec2 = [number, number];

/** A planar terrain over `ring` with ground z = f(x, y). */
const terrain = (id: string, ring: Vec2[], f: (x: number, y: number) => number, extra: Partial<Terrain> = {}): Terrain => ({
  id,
  name: id,
  boundary: ring.map(([x, y]) => [x, y, f(x, y)]),
  points: {},
  contours: {},
  regions: {},
  ...extra,
});

/** The skewed lot: a parallelogram whose sides lean 1 in 5. */
const LOT: Vec2[] = [
  [0, 0],
  [20000, 0],
  [26000, 30000],
  [6000, 30000],
];

const distToLine = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.hypot(dx, dy);
};

describe('setback lines', () => {
  it('draws each setback parallel to its edge at its distance on a skewed lot, meeting the neighbours', () => {
    const t = terrain('lot', LOT, () => 0, {
      envelope: {
        edges: [
          { role: 'front', distance: 6000 },
          { role: 'side', distance: 1500 },
          { role: 'rear', distance: 3000 },
          { role: 'side', distance: 1500 },
        ],
      },
    });
    const lines = setbackLines(t);
    expect(lines.map((l) => l.edge)).toEqual([0, 1, 2, 3]);
    // Every point of every line sits its distance off its own edge.
    for (const l of lines) {
      const a = LOT[l.edge];
      const b = LOT[(l.edge + 1) % 4];
      for (const [p, q] of l.segments) {
        expect(distToLine(p, a, b)).toBeCloseTo(l.distance, 3);
        expect(distToLine(q, a, b)).toBeCloseTo(l.distance, 3);
      }
    }
    // The front line runs along y = 6000 between the two side lines.
    const front = lines[0];
    const xs = front.segments.flatMap(([p, q]) => [p[0], q[0]]);
    const ys = front.segments.flatMap(([p, q]) => [p[1], q[1]]);
    for (const y of ys) expect(y).toBeCloseTo(6000, 3);
    const k = 1500 * Math.hypot(1, 0.2); // a side setback measured along x
    expect(Math.min(...xs)).toBeCloseTo(0.2 * 6000 + k, 2);
    expect(Math.max(...xs)).toBeCloseTo(20000 + 0.2 * 6000 - k, 2);
    expect(front.label).toBe('FRONT SETBACK 6.0 m');
    // The caption sits in the middle of the strip, upright along the edge.
    expect(front.labelAt[1]).toBeCloseTo(3000, 3);
    expect(front.angle).toBeCloseTo(0, 9);
    expect(lines[1].label).toBe('SIDE SETBACK 1.5 m');
  });

  it('draws nothing for an edge with no distance, and keeps setbacks on their edges as vertices come and go', () => {
    const t = terrain('lot', LOT, () => 0);
    setEdgeSetback(t, 2, { role: 'rear', distance: 3000 });
    expect(t.envelope?.edges).toEqual([null, null, { role: 'rear', distance: 3000 }]);
    expect(setbackLines(t).map((l) => l.edge)).toEqual([2]);
    // A vertex inserted in edge 1 (new index 2) shifts the rear edge to 3.
    t.boundary.splice(2, 0, [23000, 15000, 0]);
    envelopeAfterVertexInsert(t, 2);
    expect(t.envelope?.edges?.[3]).toEqual({ role: 'rear', distance: 3000 });
    t.boundary.splice(2, 1);
    envelopeAfterVertexDelete(t, 2);
    expect(t.envelope?.edges?.[2]).toEqual({ role: 'rear', distance: 3000 });
    // Clearing the last setback removes the envelope.
    setEdgeSetback(t, 2, null);
    expect(t.envelope).toBeUndefined();
  });

  it('prints the setback lines dashed and captioned in plan, in SVG and PDF alike', () => {
    const m = emptyModel();
    m.terrains.lot = terrain('lot', LOT, () => 0, { envelope: { edges: [{ role: 'front', distance: 6000 }] } });
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Site plan', kind: 'plan', levelId: 'level-0', scale: 200 };
    const layer = siteSetbackPrint(m, m.views[viewId], 'level-0', null);
    expect(layer.strokes).toHaveLength(1);
    expect(layer.strokes[0].dash).not.toBeNull();
    expect(layer.texts.map((t) => t.text)).toEqual(['FRONT SETBACK 6.0 m']);
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'A-001', size: 'A1', viewports: { vp: { id: 'vp', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
    expect(sheetToSvg(m, sheetId)).toContain('FRONT SETBACK 6.0 m');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(pdf).toContain('(FRONT SETBACK 6.0 m) Tj');
  });
});

/** The roof demo house (ridge about 4.4 m) on ground rising 1 in 25 to the north, with a limit. */
const housed = (maxHeight: number): SceneModel => {
  const m = emptyModel();
  insertRoofDemo(m);
  m.terrains.site = terrain(
    'site',
    [
      [-8000, -8000],
      [24000, -8000],
      [24000, 20000],
      [-8000, 20000],
    ],
    (_x, y) => envelopeDemoGround(y),
    { envelope: { maxHeight } },
  );
  return m;
};

/** An east elevation looking west at the house, so the drawing runs along the slope (h = y + 6000). */
const eastElevation = (m: SceneModel): Id => {
  const viewId = makeId('view');
  const id = makeId('sl');
  m.sectionLines[id] = { id, name: 'East', a: [16000, -6000], b: [16000, 18000], side: 1, viewId, marker: 'elevation', groundAt: 4000, depth: 30000 };
  m.views[viewId] = { id: viewId, name: 'East', kind: 'section', scale: 100, sectionLineId: id };
  return id;
};

describe('the height plane', () => {
  it('follows the sloping natural ground, the maximum height above it', () => {
    const m = housed(4200);
    const line = m.sectionLines[eastElevation(m)];
    const scene = buildSectionScene(m, line);
    const env = scene.envelope!;
    const plane = env.lines.find((l) => l.color === HEIGHT_PLANE_INK && l.dash)!;
    expect(plane.segments.length).toBeGreaterThan(10);
    const p = sectionPlaneOf(line)!;
    for (const [a, b] of plane.segments)
      for (const [h, v] of [a, b]) {
        const y = p.origin[1] + p.h[1] * h;
        expect(v).toBeCloseTo(envelopeDemoGround(y) + 4200, 6);
      }
    // It slopes: one end higher than the other by the ground's fall.
    const vs = plane.segments.flatMap(([a, b]) => [a[1], b[1]]);
    expect(Math.max(...vs) - Math.min(...vs)).toBeGreaterThan(500);
    expect(env.texts.some((t) => t.text === 'HEIGHT PLANE 4.2 m')).toBe(true);
  });

  it('finds the roof ridge above the plane, and nothing when the limit clears it', () => {
    const m = housed(4200);
    const roofId = Object.keys(m.roofs!)[0];
    const breaches = envelopeBreaches(m);
    expect(breaches.length).toBeGreaterThan(0);
    expect(breaches[0].solidId.startsWith(roofId)).toBe(true);
    // Walls (2.7 m) stay under.
    expect(breaches.some((b) => m.walls[b.solidId])).toBe(false);
    // The ridge: the highest roof point.
    expect(breaches[0].at[2]).toBeGreaterThan(4000);

    // The elevation draws the breach: a tinted area above the plane, captioned with the excess.
    const scene = buildSectionScene(m, m.sectionLines[eastElevation(m)]);
    expect(scene.envelope!.fills.length).toBeGreaterThan(0);
    expect(scene.envelope!.breachMm).toBeGreaterThan(0);
    expect(scene.envelope!.texts.some((t) => t.text.startsWith('+'))).toBe(true);

    const clear = housed(9000);
    expect(envelopeBreaches(clear)).toEqual([]);
    expect(buildSectionScene(clear, clear.sectionLines[eastElevation(clear)]).envelope!.fills).toEqual([]);
  });

  it('draws the height plane on a plain section too', () => {
    const m = housed(4200);
    const viewId = makeId('view');
    const id = makeId('sl');
    m.sectionLines[id] = { id, name: 'S-01', a: [3000, -6000], b: [3000, 18000], side: 1, viewId };
    m.views[viewId] = { id: viewId, name: 'S-01', kind: 'section', scale: 100, sectionLineId: id };
    const env = buildSectionScene(m, m.sectionLines[id]).envelope!;
    expect(env.lines.some((l) => l.color === HEIGHT_PLANE_INK && l.dash)).toBe(true);
  });
});

describe('existing and finished ground', () => {
  const withPad = (): SceneModel => {
    const m = housed(9000);
    m.terrains.pad = terrain(
      'pad',
      [
        [-1500, -1500],
        [13500, -1500],
        [13500, 11500],
        [-1500, 11500],
      ],
      () => 0,
      { ground: 'finished' },
    );
    return m;
  };

  it('reads the natural line from the existing ground only and adds the finished line', () => {
    const m = withPad();
    const line = m.sectionLines[eastElevation(m)];
    const scene = buildSectionScene(m, line);
    // The natural line still slopes: the flat pad does not lift it.
    const p = sectionPlaneOf(line)!;
    for (const [a] of scene.ground!.segments) expect(a[1]).toBeCloseTo(envelopeDemoGround(p.origin[1] + p.h[1] * a[0]), 6);
    const fin = scene.envelope!.lines.find((l) => scene.envelope!.texts.some((t) => t.text === FINISHED_GROUND_LABEL && t.color === l.color))!;
    expect(fin.segments.length).toBeGreaterThan(0);
    for (const [a, b] of fin.segments) {
      expect(a[1]).toBeCloseTo(0, 6);
      expect(b[1]).toBeCloseTo(0, 6);
    }
  });

  it('prints both ground lines with their captions, in SVG and PDF', () => {
    const m = withPad();
    const line = m.sectionLines[eastElevation(m)];
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'A-301', size: 'A1', viewports: { vp: { id: 'vp', viewId: line.viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    const svg = sheetToSvg(m, sheetId, undefined, beyond);
    expect(svg).toContain(NATURAL_GROUND_LABEL);
    expect(svg).toContain(FINISHED_GROUND_LABEL);
    expect(svg).toContain('HEIGHT PLANE 9.0 m');
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, beyond));
    expect(pdf).toContain(`(${NATURAL_GROUND_LABEL}) Tj`);
    expect(pdf).toContain(`(${FINISHED_GROUND_LABEL}) Tj`);
    expect(pdf).toContain('(HEIGHT PLANE 9.0 m) Tj');
    // The content carries the envelope for both emitters.
    expect(buildSectionDrawingContent(m, line)!.envelope).toBeDefined();
  });

  it('prints the breach tint and outline in both emitters', () => {
    const m = housed(4200);
    const line = m.sectionLines[eastElevation(m)];
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'A-302', size: 'A1', viewports: { vp: { id: 'vp', viewId: line.viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('fill="#fbd5d5"');
    expect(svg).toContain(`stroke="${HEIGHT_PLANE_INK}"`);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(pdf).toContain('0.984 0.835 0.835 rg'); // the breach tint #fbd5d5
  });
});

describe('Ground at and the site setters', () => {
  it('measures the nearest building face along the view', () => {
    const m = housed(9000);
    const line = m.sectionLines[eastElevation(m)];
    // The line stands at x = 16000 looking west; the house's east face is at x = 12000 (+ wall and eaves).
    const d = buildingFaceDistance(m, line)!;
    expect(d).toBeGreaterThan(3000);
    expect(d).toBeLessThan(4000);
  });

  it('sets ground, height, setbacks and Ground at through the store, one undo step each', () => {
    const m = emptyModel();
    m.terrains.lot = terrain('lot', LOT, () => 0);
    const viewId = makeId('view');
    m.sectionLines.sl = { id: 'sl', name: 'S', a: [0, -1000], b: [10000, -1000], side: 1, viewId, marker: 'elevation' };
    m.views[viewId] = { id: viewId, name: 'S', kind: 'section', scale: 100, sectionLineId: 'sl' };
    useStore.getState().loadJson(serializeModel(m));
    const s = () => useStore.getState();
    s().setTerrainGround('lot', 'finished');
    expect(s().model.terrains.lot.ground).toBe('finished');
    s().setTerrainGround('lot', 'existing');
    expect(s().model.terrains.lot.ground).toBeUndefined();
    s().setSiteMaxHeight('lot', 8500);
    s().setSiteEdgeSetback('lot', 0, { role: 'front', distance: 4500 });
    expect(s().model.terrains.lot.envelope).toEqual({ maxHeight: 8500, edges: [{ role: 'front', distance: 4500 }] });
    s().setSectionGroundAt('sl', 2500);
    expect(s().model.sectionLines.sl.groundAt).toBe(2500);
    s().setSectionGroundAt('sl', null);
    expect(s().model.sectionLines.sl.groundAt).toBeUndefined();
    s().undo();
    expect(s().model.sectionLines.sl.groundAt).toBe(2500);
  });
});

describe('save format (v93)', () => {
  it('bumped the schema to 93 (now 110: print settings)', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });

  it('round-trips the envelope and ground kind, and drops malformed values on load', () => {
    const m = emptyModel();
    insertEnvelopeDemo(m);
    const back = deserializeModel(serializeModel(m));
    expect(back.terrains).toEqual(m.terrains);
    const raw = JSON.parse(serializeModel(m)) as { terrains: Record<string, Record<string, unknown>> };
    const site = Object.values(raw.terrains).find((t) => t.envelope)!;
    site.envelope = { maxHeight: -5, edges: [{ distance: 'x' }, { role: 'nope', distance: 2000 }] };
    site.ground = 'maybe';
    const loaded = deserializeModel(JSON.stringify(raw));
    const t = loaded.terrains[site.id as string];
    expect(t.envelope).toEqual({ edges: [null, { distance: 2000 }] });
    expect(t.ground).toBeUndefined();
  });

  it('the demo breaches on its ridge and draws its setbacks', () => {
    const m = emptyModel();
    const { siteId, elevationIds } = insertEnvelopeDemo(m);
    expect(elevationIds).toHaveLength(4);
    expect(setbackLines(m.terrains[siteId])).toHaveLength(4);
    expect(envelopeBreaches(m).length).toBeGreaterThan(0);
  });
});
