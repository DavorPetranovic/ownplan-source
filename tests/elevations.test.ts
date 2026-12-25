/**
 * Elevations on the section engine (v84, decision D3, gap G14): the
 * four-elevation command, the elevation drawing (no cut, cropped, on a ground
 * line), interior elevations, the plan marker in print, and the load
 * migration of legacy flat elevation views.
 */
import { describe, it, expect } from 'vitest';
import { textHalfExtents } from '../src/core/annotation/textBackground';
import {
  emptyModel,
  makeId,
  addFourElevations,
  elevationFaceOf,
  addInteriorElevation,
  buildingPlanBox,
  buildSectionScene,
  buildSectionDrawingContent,
  elevationMarkerGlyph,
  migrateLegacyElevations,
  isElevationView,
  sectionNormal,
  sectionCropOf,
  cropRing,
  cropSegment,
  cropPolyline,
  serializeModel,
  deserializeModel,
  sheetToSvg,
  sheetsToPdf,

  ELEVATION_GROUND_INK,
  ELEVATION_MARKER_MM,
  SCHEMA_VERSION,
  type SceneModel,
  type Id,

} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';
import { annotationPrintSet } from '../src/core/export/annoPrint';

let n = 0;
const ids = { makeId: (p: string) => `${p}-${++n}` };

/** A walled rectangle room `w × d` from the origin, 200 thick, 2700 high. */
type Vec2 = [number, number];

const room = (m: SceneModel, w = 6000, d = 4000): void => {
  const pts: Vec2[] = [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ];
  pts.forEach((p, i) => {
    const id = `wall-${i}`;
    m.walls[id] = { id, name: 'W', baseline: [p, pts[(i + 1) % 4]], justification: 'center', thickness: 200, height: 2700 };
  });
};

/** A sheet placing `viewId` in one frame; returns the sheet id. */
const sheetWith = (m: SceneModel, viewId: Id): Id => {
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-301', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 500, h: 350 } } } };
  return sheetId;
};

describe('the Elevations command', () => {
  it('creates four named section-engine elevations looking at the building', () => {
    const m = emptyModel();
    room(m);
    const lineIds = addFourElevations(m, ids);
    expect(lineIds).toHaveLength(4);
    const lines = lineIds.map((id) => m.sectionLines[id]);
    expect(lines.map((l) => l.name)).toEqual(['North Elevation', 'East Elevation', 'South Elevation', 'West Elevation']);
    for (const l of lines) {
      expect(l.marker).toBe('elevation');
      const v = m.views[l.viewId];
      expect(v).toMatchObject({ kind: 'section', sectionLineId: l.id, name: l.name });
      expect(isElevationView(m, v)).toBe(true);
    }
    // Each looks at its face: north looks south, east looks west, and so on.
    const normals = lines.map((l) => sectionNormal(l)!.map((c) => Math.round(c) + 0));
    expect(normals).toEqual([
      [0, -1],
      [-1, 0],
      [0, 1],
      [1, 0],
    ]);
    // Placed outside the building box, far enough to see all of it.
    const box = buildingPlanBox(m)!;
    expect(lines[0].a[1]).toBeGreaterThan(box.maxY);
    expect(lines[0].depth!).toBeGreaterThan(lines[0].a[1] - box.minY);
  });

  it('does nothing in an empty model, and a second run creates only the missing directions', () => {
    expect(addFourElevations(emptyModel(), ids)).toEqual([]);
    const m = emptyModel();
    room(m);
    const first = addFourElevations(m, ids);
    expect(addFourElevations(m, ids)).toEqual([]);
    expect(Object.keys(m.sectionLines)).toHaveLength(4);
    // Delete the east marker (and its view): the command adds East back, alone.
    const east = first[1];
    delete m.views[m.sectionLines[east].viewId];
    delete m.sectionLines[east];
    const again = addFourElevations(m, ids);
    expect(again.map((id) => m.sectionLines[id].name)).toEqual(['East Elevation']);
    expect(Object.values(m.sectionLines).map((l) => elevationFaceOf(l)).sort()).toEqual(['east', 'north', 'south', 'west']);
  });

  it('draws an elevation with no cut, cropped to its marker, standing on a ground line', () => {
    const m = emptyModel();
    room(m);
    const [north] = addFourElevations(m, ids);
    const line = m.sectionLines[north];
    const scene = buildSectionScene(m, line);
    expect(scene.cuts).toEqual([]);
    expect(scene.bodies.length).toBeGreaterThan(0);
    const crop = sectionCropOf(line)!;
    expect(scene.bounds!.hMin).toBeGreaterThanOrEqual(crop.h![0] - 1e-6);
    expect(scene.bounds!.hMax).toBeLessThanOrEqual(crop.h![1] + 1e-6);
    // No terrain: a flat ground line at the lowest storey across the crop.
    expect(scene.ground!.natural).toBe(false);
    expect(scene.ground!.segments[0][0][1]).toBe(0);
  });

  it('exports an elevation whose SVG holds the walls and the ground line, and prints the same in PDF', () => {
    const m = emptyModel();
    room(m);
    const [north] = addFourElevations(m, ids);
    const sheetId = sheetWith(m, m.sectionLines[north].viewId);
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    expect(beyond[m.sectionLines[north].viewId].length).toBeGreaterThan(0);
    const svg = sheetToSvg(m, sheetId, undefined, beyond);
    expect(svg).toContain('stroke="#475569"'); // the walls, hidden-line linework
    expect(svg).toContain(`stroke="${ELEVATION_GROUND_INK}"`); // the ground line
    expect(svg).not.toContain('fill-rule="evenodd"'); // nothing cut
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, beyond));
    expect(pdf).toContain('0.486 0.361 0.180 RG'); // ground ink #7c5c2e
  });
});

describe('interior elevations', () => {
  it('spans the room between its side walls, stops at the wall looked at and crops to the storey', () => {
    const m = emptyModel();
    room(m, 6000, 4000);
    const id = addInteriorElevation(m, [3000, 1000], [3000, 3000], 'level-0', ids)!;
    const line = m.sectionLines[id];
    expect(line.marker).toBe('interior');
    expect(line.name).toBe('IE-01');
    expect(line.levelId).toBe('level-0');
    // Inner wall faces at x = 100 and 5900 (200 thick, centred); the far wall face at y = 3900.
    const xs = [line.a[0], line.b[0]].sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(100, 3);
    expect(xs[1]).toBeCloseTo(5900, 3);
    expect(line.depth!).toBeCloseTo(2900 + 100, 3);
    expect(sectionNormal(line)!.map((c) => Math.round(c) + 0)).toEqual([0, 1]);
    expect(line.vCrop).toEqual([-300, 3000]);
    const scene = buildSectionScene(m, line);
    const crop = sectionCropOf(line)!;
    expect(scene.bounds!.hMin).toBeGreaterThanOrEqual(crop.h![0] - 1e-6);
    expect(scene.bounds!.hMax).toBeLessThanOrEqual(crop.h![1] + 1e-6);
    expect(scene.bounds!.vMax).toBeLessThanOrEqual(3000 + 1e-6);
    expect(scene.ground).toBeUndefined();
  });

  it('finds the far wall through a door straight ahead in a room deeper than the fallback depth', () => {
    const m = emptyModel();
    room(m, 6000, 8000);
    // wall-2 runs from [6000, 8000] to [0, 8000]: the door spans x = 3450 .. 2550, right ahead.
    m.openings = { d1: { id: 'd1', wallId: 'wall-2', segIndex: 0, distance: 2550, width: 900, kind: 'door', sillHeight: 0, headHeight: 2100 } };
    const id = addInteriorElevation(m, [3000, 1000], [3000, 3000], 'level-0', ids)!;
    const line = m.sectionLines[id];
    expect(line.depth!).toBeCloseTo(6900 + 100, 3);
    const solids = buildSectionScene(m, line).bodies.map((b) => b.solidId);
    expect(solids).toContain('wall-2');
  });

  it('finds the side wall through a door beside the viewer', () => {
    const m = emptyModel();
    room(m, 6000, 4000);
    // wall-3 runs from [0, 4000] to [0, 0]: the door spans y = 1450 .. 550, beside the viewer at y = 1000.
    m.openings = { d1: { id: 'd1', wallId: 'wall-3', segIndex: 0, distance: 2550, width: 900, kind: 'door', sillHeight: 0, headHeight: 2100 } };
    const line = m.sectionLines[addInteriorElevation(m, [3000, 1000], [3000, 3000], 'level-0', ids)!];
    const xs = [line.a[0], line.b[0]].sort((p, q) => p - q);
    expect(xs[0]).toBeCloseTo(100, 3);
    expect(xs[1]).toBeCloseTo(5900, 3);
  });

  it('looks past a low object between the viewer and the wall', () => {
    const m = emptyModel();
    room(m, 6000, 4000);
    m.walls.bench = { id: 'bench', name: 'Bench', baseline: [[2000, 2000], [4000, 2000]], justification: 'center', thickness: 600, height: 900 };
    const line = m.sectionLines[addInteriorElevation(m, [3000, 1000], [3000, 3000], 'level-0', ids)!];
    expect(line.depth!).toBeCloseTo(2900 + 100, 3);
    const solids = buildSectionScene(m, line).bodies.map((b) => b.solidId);
    expect(solids).toContain('wall-2');
    expect(solids).toContain('bench');
  });

  it('shows its marker on its own storey plan only', () => {
    const m = emptyModel();
    room(m);
    m.levels.l1 = { id: 'l1', name: 'L1', elevation: 3000 };
    addInteriorElevation(m, [3000, 1000], [3000, 3000], 'level-0', ids);
    const plan = (levelId: Id) => ({ id: 'p', name: 'P', kind: 'plan' as const, levelId, scale: 100 });
    expect(annotationPrintSet(m, plan('level-0'), 'level-0').fills).toHaveLength(1);
    expect(annotationPrintSet(m, plan('l1'), 'l1').fills).toHaveLength(0);
  });
});

describe('the plan marker in print', () => {
  it('prints the core glyph in SVG and PDF alike', () => {
    const m = emptyModel();
    room(m);
    const lineIds = addFourElevations(m, ids);
    const planId = 'plan-0';
    m.views[planId] = { id: planId, name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 100 };
    const sheetId = sheetWith(m, planId);
    // Scale bar and north point off (G20): the fill count below is the markers'.
    for (const vp of Object.values(m.sheets[sheetId].viewports)) Object.assign(vp, { scaleBar: false, northPoint: false });
    const set = annotationPrintSet(m, m.views[planId], 'level-0');
    // The pointer and label come straight from the glyph the canvas draws.
    const glyph = elevationMarkerGlyph(m.sectionLines[lineIds[0]], 100)!;
    expect(set.fills.map((f) => f.ring)).toContainEqual(glyph.pointer);
    expect(set.texts.some((t) => t.text === 'North Elevation' && t.at[0] === glyph.label.at[0] && t.at[1] === glyph.label.at[1])).toBe(true);
    expect(Math.hypot(glyph.circle[0][0] - glyph.center[0], glyph.circle[0][1] - glyph.center[1])).toBeCloseTo(ELEVATION_MARKER_MM.radius * 100, 6);
    const svg = sheetToSvg(m, sheetId);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    for (const name of ['North Elevation', 'East Elevation', 'South Elevation', 'West Elevation']) {
      expect(svg).toContain(`>${name}</text>`);
      expect(pdf).toContain(`(${name}) Tj`);
    }
    expect(svg.match(/<path d="[^"]*Z" fill="#1e293b" stroke="none"\/>/g)).toHaveLength(4);
    expect(pdf.match(/h f\n/g)).toHaveLength(4);
  });

  it('keeps name, sheet reference and circle apart in every direction', () => {
    const k = 100;
    for (const name of ['E', 'East Elevation']) {
      for (let i = 0; i < 24; i++) {
        const t = (i / 24) * Math.PI * 2;
        const g = elevationMarkerGlyph({ id: 'e', name, a: [0, 0], b: [4000 * Math.cos(t), 4000 * Math.sin(t)], side: 1, viewId: 'v', marker: 'interior' }, k)!;
        const tip = [g.pointer[2][0] - g.center[0], g.pointer[2][1] - g.center[1]];
        const sideways = Math.abs(tip[0]) > Math.abs(tip[1]) + 1e-3;
        // The two texts never share a line, and the reference is the lower one beside a marker.
        const dy = g.label.at[1] - g.refAt[1];
        expect(Math.abs(dy)).toBeGreaterThan(2 * k);
        if (!sideways) continue;
        expect(dy).toBeCloseTo(3 * k, 6);
        expect(g.refAt[0]).toBe(g.label.at[0]);
        // Behind the circle, with the whole name clear of it.
        const half = textHalfExtents(name, ELEVATION_MARKER_MM.text)[0] * k;
        expect(Math.sign(g.label.at[0] - g.center[0])).toBe(-Math.sign(tip[0]));
        expect(Math.abs(g.label.at[0] - g.center[0]) - half).toBeGreaterThan(ELEVATION_MARKER_MM.radius * k);
      }
    }
  });

  it('draws no marker for a plain section', () => {
    expect(elevationMarkerGlyph({ id: 's', name: 'S-01', a: [0, 0], b: [1000, 0], side: 1, viewId: 'v' }, 100)).toBeNull();
  });
});

describe('legacy elevation migration (v84)', () => {
  const legacy = (): SceneModel => {
    const m = emptyModel();
    room(m);
    m.views.vS = { id: 'vS', name: 'South', kind: 'elevation', scale: 100, elevationAxis: 'x', groundAt: 0 };
    m.views.vE = { id: 'vE', name: 'East', kind: 'elevation', scale: 50, elevationAxis: 'y' };
    sheetWith(m, 'vS');
    return m;
  };

  it('turns flat elevation views into marker-driven section views on load, keeping ids and names', () => {
    const raw = JSON.parse(serializeModel(legacy()));
    raw.version = 81;
    const m = deserializeModel(JSON.stringify(raw));
    expect(m.version).toBe(SCHEMA_VERSION);
    const s = m.views.vS;
    const e = m.views.vE;
    expect(s.kind).toBe('section');
    expect(s.elevationAxis).toBeUndefined();
    expect(s.groundAt).toBeUndefined();
    const sl = m.sectionLines[s.sectionLineId!];
    const el = m.sectionLines[e.sectionLineId!];
    expect(sl).toMatchObject({ name: 'South', viewId: 'vS', marker: 'elevation' });
    expect(el).toMatchObject({ name: 'East', viewId: 'vE', marker: 'elevation' });
    // Axis 'x' keeps +X to the right (a south elevation), 'y' keeps +Y (an east one).
    expect(sectionNormal(sl)!.map((c) => Math.round(c) + 0)).toEqual([0, 1]);
    expect(sectionNormal(el)!.map((c) => Math.round(c) + 0)).toEqual([-1, 0]);
    // The legacy ground plane (y = 0) sits groundAt in front of the marker line.
    expect(sl.a[1] + sl.groundAt!).toBeCloseTo(0, 6);
    expect(e.scale).toBe(50);
    // The sheet keeps its drawing, now through the section engine.
    const sheetId = Object.keys(m.sheets)[0];
    expect(Object.values(m.sheets[sheetId].viewports)[0].viewId).toBe('vS');
    expect(buildSectionDrawingContent(m, sl)!.ground).toBeDefined();
  });

  it('stands a legacy view with a mid-model groundAt in front of the face it named', () => {
    const m = emptyModel();
    room(m, 6000, 4000);
    m.views.vS = { id: 'vS', name: 'Fence', kind: 'elevation', scale: 100, elevationAxis: 'x', groundAt: 3000 };
    m.views.vE = { id: 'vE', name: 'Side', kind: 'elevation', scale: 100, elevationAxis: 'y', groundAt: 2500 };
    migrateLegacyElevations(m);
    const sl = m.sectionLines[m.views.vS.sectionLineId!];
    const el = m.sectionLines[m.views.vE.sectionLineId!];
    // The ground is read on the named plane and the marker stands in front of it.
    expect(sl.a[1] + sl.groundAt!).toBeCloseTo(3000, 6);
    expect(sl.a[1]).toBeGreaterThan(0);
    expect(el.a[0] - el.groundAt!).toBeCloseTo(2500, 6);
    expect(el.a[0]).toBeLessThan(6000);
    // The drawing reaches the far side of the building and leaves out what stood in front of the face.
    expect(sl.a[1] + sl.depth!).toBeGreaterThan(4000);
    const solids = buildSectionScene(m, sl).bodies.map((b) => b.solidId);
    expect(solids).toContain('wall-2');
    expect(solids).not.toContain('wall-0');
  });

  it('round-trips: a second save and load changes nothing', () => {
    const raw = JSON.parse(serializeModel(legacy()));
    raw.version = 81;
    const once = deserializeModel(JSON.stringify(raw));
    const twice = deserializeModel(serializeModel(once));
    expect(twice.sectionLines).toEqual(once.sectionLines);
    expect(twice.views).toEqual(once.views);
    const before = Object.keys(once.sectionLines).length;
    migrateLegacyElevations(twice);
    expect(Object.keys(twice.sectionLines)).toHaveLength(before);
  });
});

describe('section crop helpers', () => {
  const crop = { h: [0, 10] as [number, number], v: [0, 5] as [number, number] };
  it('crops rings, segments and polylines to the box', () => {
    const ring = cropRing(
      [
        [-5, -5],
        [5, -5],
        [5, 10],
        [-5, 10],
      ],
      crop,
    );
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...ys)).toBe(5);
    expect(cropRing([[20, 0], [30, 0], [30, 3]], crop)).toEqual([]);
    expect(cropSegment([-10, 2], [20, 2], crop)).toEqual([
      [0, 2],
      [10, 2],
    ]);
    expect(cropSegment([-10, 8], [20, 8], crop)).toBeNull();
    expect(
      cropPolyline(
        [
          [-5, 1],
          [5, 1],
          [5, 9],
          [8, 1],
        ],
        crop,
      ),
    ).toHaveLength(2);
  });
});
