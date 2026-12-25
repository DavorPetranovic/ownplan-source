/**
 * Section profiles (v82, UI: Profiles): outline generation per shape, the
 * catalogue, the tolerant read, edits, custom profiles from rings, cardinal
 * points, and persistence of the seeded table.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SECTION_PROFILE_ID,
  FALLBACK_SECTION_PROFILE,
  SECTION_CATALOGUE,
  SECTION_SHAPE_DIMS,
  cardinalPointOf,
  catalogueEntry,
  customSectionFromRings,
  deserializeModel,
  emptyModel,
  parametricRings,
  patchedSectionProfile,
  placedSectionRings,
  resolveSectionProfile,
  ringsArea,
  ringsBounds,
  ringsCentroid,
  sectionDimsProblem,
  sectionProfileRings,
  serializeModel,
  type SectionProfile,
  type SectionShape,
} from '@core/index';

const close = (a: number, b: number, tol = 1e-6): void => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

describe('parametric outlines', () => {
  it('every catalogue entry draws, with its stated depth and width as the bounding box, centred', () => {
    expect(SECTION_CATALOGUE.length).toBeGreaterThan(60);
    const keys = new Set<string>();
    for (const e of SECTION_CATALOGUE) {
      expect(keys.has(e.key)).toBe(false);
      keys.add(e.key);
      expect(sectionDimsProblem(e.shape, e.dims)).toBeNull();
      const r = parametricRings(e.shape, e.dims)!;
      expect(r).not.toBeNull();
      const b = ringsBounds(r);
      const D = e.dims.d!;
      const B = e.shape === 'chs' ? D : e.dims.b!;
      close(b.maxY - b.minY, D, 1e-3);
      close(b.maxX - b.minX, B, 1e-3);
      close(b.minX + b.maxX, 0, 1e-3);
      close(b.minY + b.maxY, 0, 1e-3);
      expect(ringsArea(r)).toBeGreaterThan(0);
    }
  });

  it('an I section has the area of its flanges and web, plus its four root fillets', () => {
    const dims = { d: 203.2, b: 133, tf: 7.8, tw: 5.8 };
    const sharp = parametricRings('ishape', dims)!;
    const plates = 2 * 133 * 7.8 + (203.2 - 2 * 7.8) * 5.8;
    close(ringsArea(sharp), plates, 1e-3);
    const r1 = 8.9;
    const filleted = parametricRings('ishape', { ...dims, r1 })!;
    const fillets = 4 * r1 * r1 * (1 - Math.PI / 4);
    // A root fillet is concave: its chords lie on the void side of the arc, so the
    // polygon carries a little more than the true fillet. 4 segments a quarter at
    // 0.25 mm: 16 x r²/2 (θ - sin θ) with θ = π/8 (about 6.3 mm²).
    const theta = Math.PI / 8;
    const chordGain = 16 * ((r1 * r1) / 2) * (theta - Math.sin(theta));
    close(ringsArea(filleted), plates + fillets + chordGain, 1e-3);
  });

  it('a hollow section has one hole and the net area of its wall', () => {
    const r = parametricRings('rhs', { d: 100, b: 50, t: 4 })!;
    expect(r.holes).toHaveLength(1);
    close(ringsArea(r), 100 * 50 - 92 * 42, 1e-6);
    const chs = parametricRings('chs', { d: 101.6, t: 3.2 })!;
    expect(chs.holes).toHaveLength(1);
    const exact = Math.PI * ((101.6 / 2) ** 2 - (101.6 / 2 - 3.2) ** 2);
    close(ringsArea(chs), exact, exact * 0.01);
  });

  it('an angle has its heel at the bottom left and its centroid toward the heel', () => {
    const r = parametricRings('angle', { d: 100, b: 75, t: 8 })!;
    const c = ringsCentroid(r);
    // Heel at (-37.5, -50); the centroid sits within the inner quarter.
    expect(c[0]).toBeLessThan(0);
    expect(c[1]).toBeLessThan(0);
    // Closed form from the heel: x = (b² + (h-t)t) / (2(b+h-t)).
    const xh = (75 ** 2 + (100 - 8) * 8) / (2 * (75 + 100 - 8));
    const yh = (100 ** 2 + (75 - 8) * 8) / (2 * (75 + 100 - 8));
    close(c[0], -37.5 + xh, 1e-6);
    close(c[1], -50 + yh, 1e-6);
  });

  it('refuses dimensions no section has (IFC WHERE rules)', () => {
    expect(sectionDimsProblem('ishape', { d: 100, b: 50, tf: 50, tw: 5 })).toMatch(/flanges/);
    expect(sectionDimsProblem('ishape', { d: 100, b: 50, tf: 5, tw: 60 })).toMatch(/web/);
    expect(sectionDimsProblem('rhs', { d: 50, b: 50, t: 25 })).toMatch(/wall/);
    expect(sectionDimsProblem('rectangle', { d: 0, b: 45 })).toMatch(/Depth/);
    expect(parametricRings('chs', { d: 50, t: 25 })).toBeNull();
  });

  it('lists the required dimensions of every parametric shape', () => {
    for (const shape of Object.keys(SECTION_SHAPE_DIMS) as SectionShape[]) {
      expect(SECTION_SHAPE_DIMS[shape as Exclude<SectionShape, 'custom'>].required.length).toBeGreaterThan(0);
    }
  });
});

describe('cardinal points and placement', () => {
  const r = parametricRings('rectangle', { d: 200, b: 100 })!;
  it('reads the nine bounding-box points and the centroid', () => {
    expect(cardinalPointOf(r, 1)).toEqual([-50, -100]);
    expect(cardinalPointOf(r, 5)).toEqual([0, 0]);
    expect(cardinalPointOf(r, 8)).toEqual([0, 100]);
    expect(cardinalPointOf(r, 9)).toEqual([50, 100]);
    const c = cardinalPointOf(r, 10);
    close(c[0], 0);
    close(c[1], 0);
    expect(cardinalPointOf(r, 42)).toEqual([0, 0]);
  });

  it('places the anchor on the origin, then mirrors and rolls', () => {
    const top = placedSectionRings(r, { anchor: 8 });
    const b = ringsBounds(top);
    close(b.maxY, 0);
    close(b.minY, -200);
    const angle = parametricRings('angle', { d: 100, b: 50, t: 5 })!;
    const mir = placedSectionRings(angle, { anchor: 1, mirrored: true });
    // Mirrored: the heel is now at the bottom RIGHT, so anchor 1 (bottom left) is the toe side.
    const mb = ringsBounds(mir);
    close(mb.minX, 0);
    close(mb.maxX, 50);
    expect(ringsArea(mir)).toBeGreaterThan(0); // still CCW
    const rolled = placedSectionRings(r, { anchor: 5, roll: Math.PI / 2 });
    const rb = ringsBounds(rolled);
    close(rb.maxX - rb.minX, 200, 1e-6);
  });
});

describe('the profile table', () => {
  it('seeds three profiles with the default first; the default is the 90 x 45', () => {
    const m = emptyModel();
    expect(Object.keys(m.sectionProfiles)).toEqual([DEFAULT_SECTION_PROFILE_ID, 'sp-200ub25', 'sp-89shs5']);
    expect(m.sectionProfiles['sp-200ub25'].catalogueKey).toBe('au:200UB25.4');
    expect(resolveSectionProfile(m).id).toBe(DEFAULT_SECTION_PROFILE_ID);
  });

  it('reads tolerantly: a dangling id, an undrawable record, an empty table', () => {
    const m = emptyModel();
    expect(resolveSectionProfile(m, 'nope').id).toBe(DEFAULT_SECTION_PROFILE_ID);
    m.sectionProfiles['bad'] = { id: 'bad', name: 'bad', shape: 'ishape', dims: { d: 10 } };
    expect(resolveSectionProfile(m, 'bad').id).toBe(DEFAULT_SECTION_PROFILE_ID);
    expect(resolveSectionProfile({ sectionProfiles: {} }, 'x')).toBe(FALLBACK_SECTION_PROFILE);
    expect(resolveSectionProfile({} as never, 'x')).toBe(FALLBACK_SECTION_PROFILE);
  });

  it('round-trips, and a file without the table (v80) seeds it', () => {
    const m = emptyModel();
    m.sectionProfiles['sp-x'] = { id: 'sp-x', name: 'Custom', shape: 'custom', outer: [[0, 0], [10, 0], [0, 10]], holes: [] };
    const back = deserializeModel(serializeModel(m));
    expect(back.sectionProfiles['sp-x']).toEqual(m.sectionProfiles['sp-x']);
    const old = JSON.parse(serializeModel(emptyModel()));
    delete old.sectionProfiles;
    delete old.structuralMembers;
    old.version = 80;
    const loaded = deserializeModel(JSON.stringify(old));
    expect(Object.keys(loaded.sectionProfiles)).toContain(DEFAULT_SECTION_PROFILE_ID);
    expect(loaded.structuralMembers).toEqual({});
  });
});

describe('edits', () => {
  const ub = (): SectionProfile => ({ id: 'p', name: '200UB25.4', shape: 'ishape', dims: { ...catalogueEntry('au:200UB25.4')!.dims }, catalogueKey: 'au:200UB25.4' });

  it('keeps the catalogue key while the size still matches it, and drops it after a change', () => {
    expect(patchedSectionProfile(ub(), { name: 'Main beam' })!.catalogueKey).toBe('au:200UB25.4');
    const edited = patchedSectionProfile(ub(), { dims: { tw: 7 } })!;
    expect(edited.dims!.tw).toBe(7);
    expect(edited.catalogueKey).toBeUndefined();
  });

  it('refuses an edit that cannot be drawn', () => {
    expect(patchedSectionProfile(ub(), { dims: { tf: 200 } })).toBeNull();
  });

  it('changing the shape keeps the shared dimensions and drops the rest', () => {
    const rect = patchedSectionProfile(ub(), { shape: 'rectangle' })!;
    expect(rect.shape).toBe('rectangle');
    expect(rect.dims).toEqual({ d: 203.2, b: 133 });
  });

  it('a custom profile from plan rings is recentred on its bounding box and keeps its holes', () => {
    const outer: [number, number][] = [[1000, 1000], [1200, 1000], [1200, 1100], [1000, 1100]];
    const hole: [number, number][] = [[1050, 1025], [1050, 1075], [1150, 1075], [1150, 1025]];
    const p = customSectionFromRings(outer, [hole], 'c', 'Box')!;
    const r = sectionProfileRings(p)!;
    const b = ringsBounds(r);
    expect([b.minX, b.maxX, b.minY, b.maxY]).toEqual([-100, 100, -50, 50]);
    expect(r.holes).toHaveLength(1);
    close(ringsArea(r), 200 * 100 - 100 * 50);
    expect(customSectionFromRings([[0, 0], [1, 1]], [], 'c', 'x')).toBeNull();
  });
});
