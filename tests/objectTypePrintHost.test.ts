// @vitest-environment jsdom
/**
 * General object types (v90, decision D4): plan symbols print in both sheet
 * emitters in place of the members' footprints, and wall-mount objects host
 * on a wall face and follow the wall.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  createGroup,
  createPolygonProfile,
  createWall,
  emptyModel,
  followWallHosts,
  makeId,
  nearestWallHost,
  planPrintEdges,
  planSymbolPrint,
  sheetToSvg,
  sheetsToPdf,
  wallHostTransform,
  SYMBOL_INK,
  SYMBOL_PRINT_WEIGHT,
  type Id,
  type SceneModel,
} from '@core/index';
import '@state/slices/objectCatalog';

const MM2PT = 72 / 25.4;
const rgb = (hex: string, op: 'rg' | 'RG'): string => {
  const n = parseInt(hex.slice(1), 16);
  return `${(((n >> 16) & 255) / 255).toFixed(3)} ${(((n >> 8) & 255) / 255).toFixed(3)} ${((n & 255) / 255).toFixed(3)} ${op}`;
};
const pdfWeight = (mm: number) => `${(mm * MM2PT).toFixed(3)} w`;

/** A plan view at 1:100 on level-0 and an A1 sheet showing it. */
const withSheet = (m: SceneModel): { sheetId: Id; viewId: Id } => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } },
    titleBlock: { project: 'Test', drawingNo: 'A-101' },
  };
  return { sheetId, viewId };
};

describe('an object plan symbol prints in both emitters (v90)', () => {
  const FILL = '#d0e4f0';
  const model = () => {
    const m = emptyModel();
    const pid = createPolygonProfile(m, [[0, 0], [1000, 0], [1000, 600], [0, 600]], 'P');
    const ex = makeId('extrusion');
    m.extrusions[ex] = { id: ex, name: 'Body', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 800 };
    // A second solid beside it keeps the sheet's extent independent of the group.
    const pid2 = createPolygonProfile(m, [[-3000, -3000], [-2000, -3000], [-2000, -2000], [-3000, -2000]], 'Q');
    m.extrusions['ex-loose'] = { id: 'ex-loose', name: 'Loose', type: 'extrudeRegion', outerProfileId: pid2, holeProfileIds: [], height: 800 };
    const gid = createGroup(m, [ex], 'Fixture');
    m.groups[gid].transform = { position: [2000, 1000], rotation: 0 };
    m.groups[gid].planSymbol = {
      items: [
        { kind: 'line', points: [[0, 0], [1000, 0], [1000, 600], [0, 600]], closed: true, fill: FILL },
        { kind: 'circle', center: [500, 300], radius: 150 },
        { kind: 'line', points: [[0, 0], [1000, 600]], dashed: true },
      ],
    };
    return { m, gid, ...withSheet(m) };
  };

  it('core gives the symbol through the transform and drops the members from the printed edges', () => {
    const { m, gid, viewId } = model();
    const view = m.views[viewId];
    const sym = planSymbolPrint(m, view, 'level-0', null);
    expect(sym.fills).toEqual([{ rings: [[[2000, 1000], [3000, 1000], [3000, 1600], [2000, 1600]]], color: FILL, id: gid }]);
    const solid = sym.strokes.find((s) => !s.dash)!;
    const dashed = sym.strokes.find((s) => s.dash)!;
    expect(solid).toMatchObject({ color: SYMBOL_INK, weight: SYMBOL_PRINT_WEIGHT });
    expect(dashed.segments).toEqual([[[2000, 1000], [3000, 1600]]]);
    // The members' outline is not printed: the symbol stands in.
    const groupEdges = new Set(Object.values(m.profiles).flatMap((p) => p.edgeIds));
    const memberEdges = m.componentDefs[m.groups[gid].defId].memberIds.flatMap((id) => m.profiles[m.extrusions[id].outerProfileId].edgeIds);
    expect(memberEdges.length).toBe(4);
    const printed = planPrintEdges(m, view, 'level-0', null).map((e) => e.edge.id);
    for (const id of memberEdges) expect(printed).not.toContain(id);
    expect(groupEdges.size).toBeGreaterThan(4);
    // Without the symbol the members print again.
    delete m.groups[gid].planSymbol;
    const again = planPrintEdges(m, view, 'level-0', null).map((e) => e.edge.id);
    for (const id of memberEdges) expect(again).toContain(id);
  });

  it('the SVG and the PDF both draw the symbol strokes and fill', () => {
    const { m, sheetId } = model();
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain(`<g stroke="${SYMBOL_INK}" stroke-width="${SYMBOL_PRINT_WEIGHT}" fill="none">`);
    expect(svg).toContain(`fill="${FILL}"`);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    expect(pdf).toContain(`${rgb(SYMBOL_INK, 'RG')}\n${pdfWeight(SYMBOL_PRINT_WEIGHT)}`);
    expect(pdf).toContain(rgb(FILL, 'rg'));
  });

  it('a hidden-layer object prints no symbol', () => {
    const { m, gid, viewId } = model();
    const layerId = 'layer-fixtures';
    m.layers[layerId] = { id: layerId, name: 'Fixtures' };
    m.groups[gid].layerId = layerId;
    m.views[viewId].hiddenLayers = [layerId];
    const sym = planSymbolPrint(m, m.views[viewId], 'level-0', null);
    expect(sym.strokes.length + sym.fills.length).toBe(0);
  });
});

describe('wall hosting (core)', () => {
  const wallModel = (justification: 'center' | 'left' | 'right' = 'center') => {
    const m = emptyModel();
    const wid = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200 });
    m.walls[wid].justification = justification;
    return { m, wid };
  };

  it('finds the face a point is nearest and seats the origin on it, front outward', () => {
    const { m, wid } = wallModel();
    const left = nearestWallHost(m, [1000, 150])!;
    expect(left).toEqual({ wallId: wid, side: 'left', along: 1000 });
    const tl = wallHostTransform(m, left)!;
    expect(tl.position[0]).toBeCloseTo(1000);
    expect(tl.position[1]).toBeCloseTo(100);
    expect(tl.rotation).toBeCloseTo(0);
    const right = nearestWallHost(m, [3000, -400])!;
    expect(right.side).toBe('right');
    const tr = wallHostTransform(m, right)!;
    expect(tr.position[1]).toBeCloseTo(-100);
    expect(Math.abs(tr.rotation)).toBeCloseTo(Math.PI);
    // Out of reach, past the wall's end, or a curved wall: no host.
    expect(nearestWallHost(m, [1000, 2000])).toBeNull();
    expect(nearestWallHost(m, [5000, 100])).toBeNull();
  });

  it('a left-justified wall puts its left face a whole thickness off the baseline', () => {
    const { m } = wallModel('left');
    const h = nearestWallHost(m, [500, 250])!;
    expect(h.side).toBe('left');
    expect(wallHostTransform(m, h)!.position[1]).toBeCloseTo(200);
  });

  it('a hosted object follows its wall turned and drops its host when the wall is gone', () => {
    const { m, wid } = wallModel();
    m.groups['g'] = { id: 'g', name: 'G', transform: { position: [0, 0], rotation: 0 }, defId: 'd', wallMount: true, wallHost: { wallId: wid, side: 'left', along: 1000 } };
    m.componentDefs['d'] = { id: 'd', name: 'D', memberIds: [] };
    // The wall turned to run up +Y: its left face looks toward -X.
    m.walls[wid].baseline = [[0, 0], [0, 4000]];
    const out = followWallHosts(m);
    expect(out).not.toBe(m);
    expect(out.groups.g.transform.position[0]).toBeCloseTo(-100);
    expect(out.groups.g.transform.position[1]).toBeCloseTo(1000);
    expect(out.groups.g.transform.rotation).toBeCloseTo(Math.PI / 2);
    // Settled: a second pass changes nothing.
    expect(followWallHosts(out)).toBe(out);
    delete out.walls[wid];
    const freed = followWallHosts(out);
    expect(freed.groups.g.wallHost).toBeUndefined();
    expect(freed.groups.g.transform).toEqual(out.groups.g.transform);
  });
});

describe('a wall-hosted fixture follows its wall (store)', () => {
  const INITIAL = useStore.getState();
  const s = () => useStore.getState();
  afterAll(() => useStore.setState(INITIAL, true));
  let wid: Id;

  beforeEach(() => {
    useStore.setState(INITIAL, true);
    s().loadJson(JSON.stringify(emptyModel()));
    useStore.setState((st) => {
      const m = structuredClone(st.model);
      wid = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 110 });
      return { model: m };
    });
  });

  const EMPTY = { edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [] };

  it('placed near a wall face, a basin hosts on it and sits on the face', () => {
    const gid = s().placeCatalogObject('fixture-basin', [1500, 200])!;
    const g = s().model.groups[gid];
    expect(g.wallHost).toEqual({ wallId: wid, side: 'left', along: 1500 });
    expect(g.transform.position[0]).toBeCloseTo(1500);
    expect(g.transform.position[1]).toBeCloseTo(55);
  });

  it('moves, turns and rethickens with the wall', () => {
    const gid = s().placeCatalogObject('fixture-wc', [1000, 60])!;
    s().startSelectionMove({ ...EMPTY, wallIds: [wid] });
    s().setMoveBase([0, 0]);
    s().setMoveDelta('y', 2000);
    s().commitMove();
    expect(s().model.walls[wid].baseline[0][1]).toBeCloseTo(2000);
    let g = s().model.groups[gid];
    expect(g.transform.position[1]).toBeCloseTo(2055);
    expect(g.transform.position[0]).toBeCloseTo(1000);
    s().setWallThickness(wid, 300);
    g = s().model.groups[gid];
    expect(g.transform.position[1]).toBeCloseTo(2150);
    // Undo puts the fixture back with the wall in one step.
    s().undo();
    expect(s().model.groups[gid].transform.position[1]).toBeCloseTo(2055);
  });

  it('moved off the wall it comes free; moved back on, it hosts again', () => {
    const gid = s().placeCatalogObject('fixture-wc', [1000, 60])!;
    expect(s().model.groups[gid].wallHost).toBeDefined();
    s().startMoveGroup(gid);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('y', 3000);
    s().commitMove();
    expect(s().model.groups[gid].wallHost).toBeUndefined();
    expect(s().model.groups[gid].transform.position[1]).toBeCloseTo(3055);
    s().startMoveGroup(gid);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 500);
    s().setMoveDelta('y', -3200);
    s().commitMove();
    // Now just under the wall: the right face.
    expect(s().model.groups[gid].wallHost).toMatchObject({ wallId: wid, side: 'right', along: 1500 });
    expect(s().model.groups[gid].transform.position[1]).toBeCloseTo(-55);
  });

  it('a free-standing table never hosts', () => {
    const gid = s().placeCatalogObject('furniture-dining-table-6', [1000, 60])!;
    expect(s().model.groups[gid].wallHost).toBeUndefined();
    expect(s().model.groups[gid].transform.position).toEqual([1000, 60]);
  });

  it('the fixtures demo places every type and hosts the wall-mount ones', () => {
    s().insertFixturesDemo();
    const groups = Object.values(s().model.groups);
    expect(groups.length).toBeGreaterThanOrEqual(8);
    for (const g of groups) expect(!!g.wallHost).toBe(!!g.wallMount);
    expect(s().insertFixturesDemo()).toBeNull();
  });

  // Review of PR #76, finding 1.
  it('insert node hands a fixture past the node to the second half, where it stays', () => {
    useStore.setState((st) => {
      const m = structuredClone(st.model);
      delete m.walls[wid];
      wid = createWall(m, [[0, 0], [6000, 0]], 'W', { thickness: 110 });
      return { model: m };
    });
    const near = s().placeCatalogObject('fixture-basin', [1000, 100])!;
    const far = s().placeCatalogObject('fixture-wc', [5000, 100])!;
    s().insertWallSegmentNode(wid, 0);
    s().cancelMove();
    const second = Object.keys(s().model.walls).find((id) => id !== wid)!;
    expect(s().model.groups[far].wallHost).toMatchObject({ wallId: second, side: 'left', along: 2000 });
    expect(s().model.groups[far].transform.position[0]).toBeCloseTo(5000);
    expect(s().model.groups[far].transform.position[1]).toBeCloseTo(55);
    expect(s().model.groups[near].wallHost).toMatchObject({ wallId: wid, along: 1000 });
    expect(s().model.groups[near].transform.position[0]).toBeCloseTo(1000);
  });

  it('a fixture keeps its spot when the wall start is stretched', () => {
    const gid = s().placeCatalogObject('fixture-wc', [1000, 60])!;
    s().startMoveWallVertex(wid, 0);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', -500);
    s().setMoveDelta('y', 0);
    s().commitMove();
    expect(s().model.walls[wid].baseline[0][0]).toBeCloseTo(-500);
    expect(s().model.groups[gid].wallHost).toMatchObject({ wallId: wid, along: 1500 });
    expect(s().model.groups[gid].transform.position[0]).toBeCloseTo(1000);
  });

  // Review of PR #76, finding 2.
  it('hosts only on walls of its own storey, and re-hosts when its storey changes', () => {
    const up = s().addLevel('L1', 3000);
    useStore.setState((st) => {
      const m = structuredClone(st.model);
      createWall(m, [[0, 400], [4000, 400]], 'Upper', { thickness: 110, levelId: up });
      return { model: m };
    });
    const upper = Object.keys(s().model.walls).find((id) => id !== wid)!;
    expect(s().model.walls[upper].levelId).toBe(up);
    // A ground-floor WC between the two walls, nearer the upper one: it takes the ground wall.
    const gid = s().placeCatalogObject('fixture-wc', [1000, 300])!;
    expect(s().model.groups[gid].levelId).toBeUndefined();
    expect(s().model.groups[gid].wallHost).toMatchObject({ wallId: wid });
    // Moved onto the upper storey, it re-hosts on that storey's wall.
    s().selectGroup(gid);
    s().assignSelectionToLevel(up);
    expect(s().model.groups[gid].levelId).toBe(up);
    expect(s().model.groups[gid].wallHost).toMatchObject({ wallId: upper });
    // Placed while the upper storey is in view, an object lands on that storey.
    s().setActiveLevel(up);
    const g2 = s().placeCatalogObject('fixture-basin', [2000, 300])!;
    expect(s().model.groups[g2].levelId).toBe(up);
    expect(s().model.groups[g2].wallHost).toMatchObject({ wallId: upper });
  });

  // Review of PR #76, finding 3.
  it('picking a catalog entry leaves it at the origin, unhosted, until the drag drops it', () => {
    useStore.setState((st) => {
      const m = structuredClone(st.model);
      delete m.walls[wid];
      wid = createWall(m, [[-3000, 300], [3000, 300]], 'W', { thickness: 110 });
      return { model: m };
    });
    const gid = s().placeCatalogObject('fixture-wc')!;
    let g = s().model.groups[gid];
    expect(g.transform).toEqual({ position: [0, 0], rotation: 0 });
    expect(g.wallHost).toBeUndefined();
    // The drag's commit is the placement: it hosts there.
    s().startMoveGroup(gid);
    s().setMoveBase([0, 0]);
    s().setMoveDelta('x', 1000);
    s().setMoveDelta('y', 500);
    s().commitMove();
    g = s().model.groups[gid];
    expect(g.wallHost).toMatchObject({ wallId: wid, side: 'left', along: 4000 });
  });
});
