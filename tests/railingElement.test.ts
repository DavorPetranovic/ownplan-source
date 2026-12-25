/**
 * Railings (v95, gap G07): the core element. Baluster count and spacing on a
 * 3 m run, the 125 mm gap check, a stair railing on the pitch line at 865 mm,
 * a slab railing on the slab top, the parts each type builds, section jobs and
 * a cut through a railing, picking, patches, and the save format.
 */
import { describe, expect, it } from 'vitest';
import {
  balustersInBay,
  buildSectionScene,
  createPolygonProfile,
  createRailing,
  createStair,
  deserializeModel,
  emptyModel,
  gatherSectionJobs,
  makeId,
  patchedRailing,
  pickCandidatesAt,
  projectModelElevation,
  railingHomeLevel,
  railingGapCheck,
  railingGapWarning,
  railingLayout,
  railingMovedBy,
  railingOnSlabSpec,
  railingOnStairSpec,
  railingParts,
  railingPlan,
  resolveRailingPath,
  serializeModel,
  LEVEL_0_ID,
  RAILING_BALUSTER_SIZE,
  RAILING_DEFAULT_BALUSTER_SPACING,
  RAILING_MAX_GAP,
  RAILING_STAIR_HEIGHT,
  SCHEMA_VERSION,
  type SceneModel,
  type SectionLine,
} from '../src/core/index';

const run3m = (spacing?: number): { m: SceneModel; id: string } => {
  const m = emptyModel();
  const id = createRailing(m, { path: [[0, 0], [3000, 0]], ...(spacing ? { balusterSpacing: spacing } : {}) });
  return { m, id };
};

const zRange = (positions: Float32Array): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    lo = Math.min(lo, positions[i]);
    hi = Math.max(hi, positions[i]);
  }
  return [lo, hi];
};

describe('balusters on a 3 m run', () => {
  it('posts every 1500 mm at most, 13 balusters per bay at 110 mm centres, both end gaps within the regular gap', () => {
    const { m, id } = run3m();
    const layout = railingLayout(m, m.railings![id])!;
    expect(layout.posts.map((p) => p.at[0])).toEqual([0, 1500, 3000]);
    expect(layout.bays).toHaveLength(2);
    expect(layout.bays.map((b) => b.balusters)).toEqual([13, 13]);
    expect(layout.balusters).toHaveLength(26);
    const xs = layout.balusters.map((b) => b.at[0]);
    // Centres 110 apart inside a bay, the row centred in the bay.
    for (let i = 1; i < 13; i++) expect(xs[i] - xs[i - 1]).toBeCloseTo(RAILING_DEFAULT_BALUSTER_SPACING, 6);
    expect((xs[0] + xs[12]) / 2).toBeCloseTo(750, 6);
    // The end gap from the post face (25 mm from its centre) is no wider than the regular gap.
    const endGap = xs[0] - RAILING_BALUSTER_SIZE / 2 - 25;
    expect(endGap).toBeGreaterThan(0);
    expect(endGap).toBeLessThanOrEqual(RAILING_DEFAULT_BALUSTER_SPACING - RAILING_BALUSTER_SIZE + 1e-6);
    expect(layout.maxGap).toBeCloseTo(90, 6);
  });

  it('the count is the fewest that keeps the end gaps within the regular gap', () => {
    expect(balustersInBay(1450, 110)).toEqual({ count: 13, gap: 90 });
    // A bay narrower than one gap needs no baluster.
    expect(balustersInBay(80, 110).count).toBe(0);
    // Exactly one regular gap either side of one baluster.
    expect(balustersInBay(200, 110)).toEqual({ count: 1, gap: 90 });
  });

  it('builds posts and rails, then balusters, as closed boxes', () => {
    const { m, id } = run3m();
    const parts = railingParts(m, m.railings![id]);
    expect(parts.map((p) => p.part)).toEqual(['frame', 'balusters']);
    // 26 balusters, 8 corners and 12 triangles each.
    expect(parts[1].mesh.positions.length / 3).toBe(26 * 8);
    expect(parts[1].mesh.indices.length / 3).toBe(26 * 12);
    expect(zRange(parts[0].mesh.positions)).toEqual([0, 1000]);
  });
});

describe('the 125 mm gap check', () => {
  it('flags balusters at 150 mm centres (130 mm gaps)', () => {
    const { m, id } = run3m(150);
    const layout = railingLayout(m, m.railings![id]);
    const check = railingGapCheck(layout)!;
    expect(check.maxGap).toBeCloseTo(150 - RAILING_BALUSTER_SIZE, 6);
    expect(check.ok).toBe(false);
    expect(railingGapWarning(layout)).toBe(`Gap 130 mm is over ${RAILING_MAX_GAP} mm`);
  });

  it('passes the default spacing, and does not apply to glass or a solid wall', () => {
    const { m, id } = run3m();
    expect(railingGapCheck(railingLayout(m, m.railings![id]))?.ok).toBe(true);
    expect(railingGapWarning(railingLayout(m, m.railings![id]))).toBe('');
    m.railings![id].type = 'glass';
    expect(railingGapCheck(railingLayout(m, m.railings![id]))).toBeNull();
    m.railings![id].type = 'solid';
    expect(railingGapCheck(railingLayout(m, m.railings![id]))).toBeNull();
  });
});

describe('a railing on a stair', () => {
  /** A basic stair at the origin climbing +x: 15 risers of 175 (no storey above), going 250, 1000 wide. */
  const stairModel = () => {
    const m = emptyModel();
    const stairId = createStair(m, { position: [0, 0], rotation: 0, width: 1000, going: 250, risers: 15, levelId: LEVEL_0_ID });
    return { m, stairId };
  };

  it('runs along the side, inset 50, on the pitch line, with the top rail 865 mm above it', () => {
    const { m, stairId } = stairModel();
    const spec = railingOnStairSpec(m, stairId, 'left')!;
    expect(spec.height).toBe(RAILING_STAIR_HEIGHT);
    const id = createRailing(m, spec);
    const path = resolveRailingPath(m, m.railings![id])!;
    expect(path.source).toBe('stair');
    // 14 goings of 250; the left edge at y = 500, inset 50.
    expect(path.path).toEqual([
      [0, 450],
      [3500, 450],
    ]);
    // The pitch line: the first nosing at one riser (175), the arrival edge at the full rise (15 x 175).
    expect(path.floor[0]).toBeCloseTo(175, 6);
    expect(path.floor[1]).toBeCloseTo(2625, 6);

    const layout = railingLayout(m, m.railings![id])!;
    const pitch = (x: number) => 175 + (x / 3500) * (2625 - 175);
    // Every post and baluster stands on the pitch line where it is.
    for (const st of [...layout.posts, ...layout.balusters]) expect(st.z).toBeCloseTo(pitch(st.at[0]), 6);
    // The top rail: 865 above the pitch line at both ends.
    const frame = railingParts(m, m.railings![id]).find((p) => p.part === 'frame')!;
    const pos = frame.mesh.positions;
    let topAtStart = -Infinity;
    let topAtEnd = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      if (Math.abs(pos[i]) < 1e-3) topAtStart = Math.max(topAtStart, pos[i + 2]);
      if (Math.abs(pos[i] - 3500) < 1e-3) topAtEnd = Math.max(topAtEnd, pos[i + 2]);
    }
    expect(topAtStart).toBeCloseTo(175 + RAILING_STAIR_HEIGHT, 3);
    expect(topAtEnd).toBeCloseTo(2625 + RAILING_STAIR_HEIGHT, 3);
  });

  it('every post runs down to the tread under it', () => {
    const { m, stairId } = stairModel();
    const id = createRailing(m, railingOnStairSpec(m, stairId, 'left')!);
    const layout = railingLayout(m, m.railings![id])!;
    // Treads: riser faces at i x 250, tread tops at (i + 1) x 175.
    const tread = (x: number) => 175 * (Math.floor(x / 250 + 1e-6) + 1);
    expect(layout.posts.map((p) => Math.round(p.at[0]))).toEqual([0, 1167, 2333, 3500]);
    for (const p of layout.posts) expect(p.foot ?? p.z).toBeCloseTo(tread(p.at[0]), 6);
    expect(layout.posts[1].foot).toBeCloseTo(875, 6);
    expect(layout.posts[2].foot).toBeCloseTo(1750, 6);
    // The body reaches the tread: the lowest vertex of the frame near x = 1166.7 sits at 875.
    const frame = railingParts(m, m.railings![id]).find((p) => p.part === 'frame')!;
    const pos = frame.mesh.positions;
    let low = Infinity;
    for (let i = 0; i < pos.length; i += 3) if (Math.abs(pos[i] - 3500 / 3) < 26) low = Math.min(low, pos[i + 2]);
    expect(low).toBeCloseTo(875, 3);
  });

  it('the right side mirrors the left, and the railing follows the stair when it moves', () => {
    const { m, stairId } = stairModel();
    const id = createRailing(m, railingOnStairSpec(m, stairId, 'right')!);
    expect(resolveRailingPath(m, m.railings![id])!.path[0]).toEqual([0, -450]);
    m.stairs![stairId].position = [1000, 2000];
    expect(resolveRailingPath(m, m.railings![id])!.path).toEqual([
      [1000, 1550],
      [4500, 1550],
    ]);
    // Move leaves a hosted railing to its host.
    expect(railingMovedBy(m.railings![id], [10, 10])).toBe(m.railings![id]);
  });

  it('a stair that is gone leaves the stored path, flat on the storey', () => {
    const { m, stairId } = stairModel();
    const id = createRailing(m, railingOnStairSpec(m, stairId, 'left')!);
    delete m.stairs![stairId];
    const path = resolveRailingPath(m, m.railings![id])!;
    expect(path.source).toBe('stored');
    expect(path.floor).toEqual([0, 0]);
  });
});

describe('a railing on a slab edge', () => {
  it('runs around the outline inset 50, closed, on the slab top', () => {
    const m = emptyModel();
    const profileId = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Deck');
    const exId = makeId('extrusion');
    m.extrusions[exId] = { id: exId, name: 'Deck', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 200, baseOffset: 600 };
    const spec = railingOnSlabSpec(m, exId)!;
    expect(spec.closed).toBe(true);
    const id = createRailing(m, spec);
    const path = resolveRailingPath(m, m.railings![id])!;
    expect(path.closed).toBe(true);
    expect(path.path.map((p) => p.map((v) => Math.round(v)))).toEqual([
      [50, 50],
      [3950, 50],
      [3950, 2950],
      [50, 2950],
    ]);
    expect(path.floor).toEqual([800, 800, 800, 800]);
    // A closed path has a post at every corner and no extra end post.
    const layout = railingLayout(m, m.railings![id])!;
    expect(layout.posts.filter((p) => p.at[0] === 50 && p.at[1] === 50)).toHaveLength(1);
  });
});

describe('types', () => {
  it('glass builds posts and rail, then panels; solid builds one wall', () => {
    const { m, id } = run3m();
    m.railings![id].type = 'glass';
    const glass = railingParts(m, m.railings![id]);
    expect(glass.map((p) => [p.part, p.material])).toEqual([
      ['frame', 'frame'],
      ['panels', 'panel'],
    ]);
    m.railings![id].type = 'solid';
    const solid = railingParts(m, m.railings![id]);
    expect(solid.map((p) => p.part)).toEqual(['wall']);
    expect(zRange(solid[0].mesh.positions)).toEqual([0, 1000]);
    // A solid wall has no posts on plan.
    expect(railingPlan(m, m.railings![id])!.posts).toHaveLength(0);
  });
});

describe('sections and elevations', () => {
  it('gathers one section job per part, under the railing id', () => {
    const { m, id } = run3m();
    const jobs = gatherSectionJobs(m).filter((j) => j.solidId.startsWith(id));
    expect(jobs.map((j) => j.solidId)).toEqual([`${id}#0`, `${id}#1`]);
  });

  it('a section across the run cuts the rails and a post', () => {
    const { m, id } = run3m();
    const line: SectionLine = { id: 'sl', name: 'S-01', a: [1500, -1000], b: [1500, 1000], side: 1, viewId: 'v' };
    const scene = buildSectionScene(m, line);
    const cut = scene.cuts.filter((c) => c.solidId.startsWith(id));
    expect(cut.length).toBeGreaterThan(0);
    expect(cut.some((c) => c.regions.length > 0)).toBe(true);
  });

  it('a section through a post leaves no hole in its poché (the bottom rail is not a void)', () => {
    const { m, id } = run3m();
    const line: SectionLine = { id: 'sl', name: 'S-01', a: [1500, -1000], b: [1500, 1000], side: 1, viewId: 'v' };
    const cut = buildSectionScene(m, line).cuts.filter((c) => c.solidId.startsWith(id));
    const regions = cut.flatMap((c) => c.regions);
    expect(regions.length).toBeGreaterThan(0);
    for (const r of regions) expect(r.holes).toEqual([]);
    // The post, the bottom rail and the top rail still cover 0 to 1000 between them.
    const vs = regions.flatMap((r) => r.outer.map((p) => p[1]));
    expect(Math.min(...vs)).toBeCloseTo(0, 3);
    expect(Math.max(...vs)).toBeCloseTo(1000, 3);
  });

  it('a lineless elevation draws the railing', () => {
    const { m, id } = run3m();
    expect(projectModelElevation(m, 'y').length).toBeGreaterThan(0);
    expect(projectModelElevation(m, 'y', (eid) => eid !== id)).toHaveLength(0);
  });

  it('a hidden layer drops its railings from the jobs', () => {
    const { m, id } = run3m();
    m.railings![id].layerId = 'lay';
    expect(gatherSectionJobs(m, { lay: true }).some((j) => j.solidId.startsWith(id))).toBe(false);
  });
});

describe('picking', () => {
  it('picks the railing on or near its rail, on its storey', () => {
    const { m, id } = run3m();
    const hit = pickCandidatesAt(m, [1000, 30], 20, null, null, LEVEL_0_ID);
    expect(hit.some((c) => c.candidate.kind === 'railing' && c.candidate.id === id)).toBe(true);
    expect(pickCandidatesAt(m, [1000, 300], 20, null, null, LEVEL_0_ID).some((c) => c.candidate.kind === 'railing')).toBe(false);
    m.levels['l1'] = { id: 'l1', name: 'L1', elevation: 3000 };
    expect(pickCandidatesAt(m, [1000, 30], 20, null, null, 'l1').some((c) => c.candidate.kind === 'railing')).toBe(false);
  });
});

describe('records', () => {
  it('a patch with a bad value writes nothing; a good one writes', () => {
    const { m, id } = run3m();
    const r = m.railings![id];
    expect(patchedRailing(r, { height: 50 })).toBeNull();
    expect(patchedRailing(r, { balusterSpacing: 10 })).toBeNull();
    expect(patchedRailing(r, { type: 'rope' as never })).toBeNull();
    expect(patchedRailing(r, { height: 1100, type: 'glass' })).toMatchObject({ height: 1100, type: 'glass' });
  });

  it('a free railing moves by its path', () => {
    const { m, id } = run3m();
    expect(railingMovedBy(m.railings![id], [100, 200]).path).toEqual([
      [100, 200],
      [3100, 200],
    ]);
  });

  it('saves and loads, and the load drops a railing without a path', () => {
    const { m, id } = run3m();
    m.railings!.bad = { id: 'bad', name: 'Bad', path: [[0, 0]], type: 'balusters', height: 1000 };
    m.railings!.odd = { id: 'odd', name: 'Odd', path: [[0, 0], [1, 1]], type: 'rope' as never, height: 1000, levelId: 'gone' };
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(Object.keys(back.railings ?? {}).sort()).toEqual([id, 'odd'].sort());
    expect(back.railings![id]).toEqual(m.railings![id]);
    expect(back.railings!.odd.type).toBe('balusters');
    expect(back.railings!.odd.levelId).toBeUndefined();
  });

  it('the load names a railing that has no name', () => {
    const { m, id } = run3m();
    m.railings![id].name = '  ';
    const back = deserializeModel(serializeModel(m));
    expect(back.railings![id].name).toBe('Railing 1');
  });

  it('a hosted railing takes its storey from the host', () => {
    const m = emptyModel();
    m.levels['l1'] = { id: 'l1', name: 'L1', elevation: 3000 };
    const profileId = createPolygonProfile(m, [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 'Deck');
    const exId = makeId('extrusion');
    m.extrusions[exId] = { id: exId, name: 'Deck', type: 'extrudeRegion', outerProfileId: profileId, holeProfileIds: [], height: 200 };
    // A slab with no storey belongs to the ground storey; the spec says so.
    expect(railingOnSlabSpec(m, exId)!.levelId).toBe(LEVEL_0_ID);
    const id = createRailing(m, { ...railingOnSlabSpec(m, exId)!, levelId: 'l1' });
    expect(railingHomeLevel(m, m.railings![id])!.id).toBe(LEVEL_0_ID);
    m.extrusions[exId].levelId = 'l1';
    expect(railingHomeLevel(m, m.railings![id])!.id).toBe('l1');
    // A host that is gone hands back to the stored storey.
    m.railings![id].levelId = LEVEL_0_ID;
    delete m.extrusions[exId];
    expect(railingHomeLevel(m, m.railings![id])!.id).toBe(LEVEL_0_ID);
  });

  it('a file without railings loads with none', () => {
    const m = emptyModel();
    const raw = JSON.parse(serializeModel(m));
    delete raw.railings;
    expect(deserializeModel(JSON.stringify(raw)).railings).toEqual({});
  });
});

describe('the railings demo', () => {
  it('builds a deck, a stair with two railings, a solid balustrade and one failing railing', async () => {
    const { insertRailingsDemo } = await import('../src/core/index');
    const m = emptyModel();
    const { railingIds } = insertRailingsDemo(m);
    expect(railingIds).toHaveLength(5);
    const failing = railingIds.filter((id) => railingGapCheck(railingLayout(m, m.railings![id]))?.ok === false);
    expect(failing.map((id) => m.railings![id].name)).toEqual(['Wide balusters']);
    for (const id of railingIds) expect(railingParts(m, m.railings![id]).length).toBeGreaterThan(0);
  });
});
