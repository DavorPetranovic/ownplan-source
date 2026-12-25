/**
 * Clipboard — copy/paste of model items across storeys. Exercises the core engine
 * (`collectClipboard` snapshot + `cloneInto` paste) directly, plus a thin store
 * harness for the copy/paste slice wiring.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  createPolygonProfile,
  createOpenPathProfile,
  createGroup,
  createFilledRegion,
  defMemberIds,
  makeId,
  collectClipboard,
  cloneInto,
  cloneAndTransform,
  clipboardIsEmpty,
  linkDistance,
  linkVariableDriver,
  LEVEL_0_ID,
  type SceneModel,
  type SelectionRefs,
  type Id,
} from '../src/core/index';
import { createClipboardSlice } from '@state/slices/clipboard';
import { createRevolve, createGroup as createGroupCore } from '../src/core/index';

const emptyRefs = (): SelectionRefs => ({
  edgeIds: [], extrusionIds: [], revolveIds: [], wallIds: [], terrainIds: [], groupIds: [], annotationIds: [], filledRegionIds: [],
});

/** Add a unit square extrusion at offset `ox`, returning its id + edge ids. */
const addSolid = (m: SceneModel, ox = 0): { exId: Id; edges: Id[] } => {
  const pid = createPolygonProfile(m, [[ox, 0], [ox + 1000, 0], [ox + 1000, 1000], [ox, 1000]], 'P');
  const exId = makeId('extrusion');
  m.extrusions[exId] = {
    id: exId, name: 'S', type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: 3000,
    levelId: LEVEL_0_ID,
  };
  return { exId, edges: m.profiles[pid].edgeIds };
};

/** Add an upright two-section revolve at `origin`, with a section material. */
const addRevolve = (m: SceneModel, origin: [number, number] = [0, 0]): Id => {
  m.materials['mat-a'] = { id: 'mat-a', name: 'A', color: '#ff0000', roughness: 0.8, metalness: 0.1 };
  const p1 = createPolygonProfile(m, [[origin[0] + 100, origin[1]], [origin[0] + 300, origin[1]], [origin[0] + 300, origin[1] + 500], [origin[0] + 100, origin[1] + 500]], 's1');
  const p2 = createPolygonProfile(m, [[origin[0] + 300, origin[1]], [origin[0] + 500, origin[1]], [origin[0] + 500, origin[1] + 200], [origin[0] + 300, origin[1] + 200]], 's2');
  return createRevolve(m, [{ profileId: p1, materialId: 'mat-a' }, { profileId: p2 }], {
    axisOrigin: origin, axisDir: [0, 1], upright: true, levelId: LEVEL_0_ID,
  });
};

describe('clipboard — revolves (dev note: copying revolve in plan)', () => {
  it('copy + paste clones a revolve with fresh section profiles/edges + seeded materials', () => {
    const m = emptyModel();
    const rid = addRevolve(m);
    const data = collectClipboard(m, { ...emptyRefs(), revolveIds: [rid] }, LEVEL_0_ID);
    expect(clipboardIsEmpty(data)).toBe(false);

    // Paste into a fresh model (cross-space): materials must be re-seeded.
    const m2 = emptyModel();
    const pasted = cloneInto(m2, data, LEVEL_0_ID);
    expect(pasted.revolveIds).toHaveLength(1);
    const nr = m2.revolves[pasted.revolveIds[0]];
    expect(nr).toBeDefined();
    expect(nr.id).not.toBe(rid);
    expect(nr.sections).toHaveLength(2);
    // Fresh profiles + edges, fully remapped (no dangling refs into the source).
    for (const sec of nr.sections) {
      const prof = m2.profiles[sec.profileId];
      expect(prof).toBeDefined();
      for (const eid of prof.edgeIds) expect(m2.edges[eid]).toBeDefined();
    }
    expect(m2.materials['mat-a']).toBeDefined(); // section material re-seeded
    // Cross-section edges are NOT selection edges on the paste.
    expect(pasted.edgeIds).toHaveLength(0);
  });

  it('move-copy (cloneAndTransform) offsets the clone rigidly, axis included', () => {
    const m = emptyModel();
    const rid = addRevolve(m, [1000, 2000]);
    const pasted = cloneAndTransform(m, { ...emptyRefs(), revolveIds: [rid] }, { kind: 'translate', dx: 5000, dy: 0 }, LEVEL_0_ID);
    expect(pasted.revolveIds).toHaveLength(1);
    const copy = m.revolves[pasted.revolveIds[0]];
    expect(copy.axisOrigin).toEqual([6000, 2000]); // axis moved with the clone
    expect(m.revolves[rid].axisOrigin).toEqual([1000, 2000]); // original untouched
    expect(Object.keys(m.revolves)).toHaveLength(2);
  });

  it('a group containing a revolve member copies + pastes with the member intact', () => {
    const m = emptyModel();
    const rid = addRevolve(m);
    createGroupCore(m, [rid], 'G', 'g1');
    const data = collectClipboard(m, { ...emptyRefs(), groupIds: ['g1'] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    expect(pasted.groupIds).toHaveLength(1);
    expect(pasted.revolveIds).toHaveLength(0); // member rides via the group, not top-level
    const ng = m.groups[pasted.groupIds[0]];
    const members = defMemberIds(m, ng);
    expect(members).toHaveLength(1);
    expect(members[0]).not.toBe(rid);
    expect(m.revolves[members[0]]).toBeDefined(); // the cloned member exists
  });
});

describe('clipboard core (collect + clone)', () => {
  it('pastes a solid to the target storey as a new entity, leaving the original', () => {
    const m = emptyModel();
    const { exId } = addSolid(m);
    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: [exId] }, LEVEL_0_ID);
    expect(clipboardIsEmpty(data)).toBe(false);

    const pasted = cloneInto(m, data, 'L1');
    expect(pasted.extrusionIds).toHaveLength(1);
    const newId = pasted.extrusionIds[0];
    expect(newId).not.toBe(exId);
    expect(m.extrusions[exId].levelId).toBe(LEVEL_0_ID); // original untouched
    expect(m.extrusions[newId].levelId).toBe('L1'); // copy on the target storey
    // Same XY: the cloned outer profile's first vertex matches the original's.
    const origEdge = m.edges[m.profiles[m.extrusions[exId].outerProfileId].edgeIds[0]];
    const newEdge = m.edges[m.profiles[m.extrusions[newId].outerProfileId].edgeIds[0]];
    expect(newEdge.start).toEqual(origEdge.start);
    expect(newEdge.id).not.toBe(origEdge.id);
  });

  it('clones a group with remapped members + reassigned level', () => {
    const m = emptyModel();
    const a = addSolid(m, 0);
    const b = addSolid(m, 5000);
    const gid = createGroup(m, [a.exId, b.exId], 'G');

    const data = collectClipboard(m, { ...emptyRefs(), groupIds: [gid] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, 'L1');

    expect(pasted.groupIds).toHaveLength(1);
    // Group members are represented by the group, not surfaced separately.
    expect(pasted.extrusionIds).toHaveLength(0);
    const ng = m.groups[pasted.groupIds[0]];
    expect(ng.levelId).toBe('L1');
    // The paste is a unique copy: a fresh definition with remapped members.
    expect(ng.defId).not.toBe(m.groups[gid].defId);
    const members = defMemberIds(m, ng);
    expect(members).toHaveLength(2);
    expect(members).not.toContain(a.exId);
    expect(members).not.toContain(b.exId);
    for (const mid of members) expect(m.extrusions[mid]).toBeTruthy();
  });

  it('clones a filled region with fresh, remapped profiles onto the target storey', () => {
    const m = emptyModel();
    const frId = createFilledRegion(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Region');
    const origProfile = m.filledRegions[frId].outerProfileId;

    const data = collectClipboard(m, { ...emptyRefs(), filledRegionIds: [frId] }, LEVEL_0_ID);
    expect(clipboardIsEmpty(data)).toBe(false);
    expect(Object.keys(data.filledRegions)).toEqual([frId]);

    const pasted = cloneInto(m, data, 'L1');
    expect(pasted.filledRegionIds).toHaveLength(1);
    const newId = pasted.filledRegionIds[0];
    expect(newId).not.toBe(frId);

    const orig = m.filledRegions[frId];
    const copy = m.filledRegions[newId];
    expect(orig.levelId).not.toBe('L1'); // original untouched
    expect(copy.levelId).toBe('L1'); // copy re-homed
    expect(copy.outerProfileId).not.toBe(origProfile); // fresh profile
    // Fresh edges, but same coordinates (paste in place).
    const origStart = m.edges[m.profiles[orig.outerProfileId].edgeIds[0]].start;
    const copyEdgeId = m.profiles[copy.outerProfileId].edgeIds[0];
    expect(copyEdgeId).not.toBe(m.profiles[orig.outerProfileId].edgeIds[0]);
    expect(m.edges[copyEdgeId].start).toEqual(origStart);
    // The region's profile edges are internal — not surfaced as loose top-level edges.
    expect(pasted.edgeIds).toHaveLength(0);
  });

  it('move-copies a filled region: clone offset by the delta, original in place', () => {
    const m = emptyModel();
    const frId = createFilledRegion(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Region');
    const origStart = m.edges[m.profiles[m.filledRegions[frId].outerProfileId].edgeIds[0]].start;

    const pasted = cloneAndTransform(
      m,
      { ...emptyRefs(), filledRegionIds: [frId] },
      { kind: 'translate', dx: 500, dy: 0 },
      LEVEL_0_ID,
    );
    expect(pasted.filledRegionIds).toHaveLength(1);
    const copy = m.filledRegions[pasted.filledRegionIds[0]];
    const copyStart = m.edges[m.profiles[copy.outerProfileId].edgeIds[0]].start;
    expect(copyStart).toEqual([origStart[0] + 500, origStart[1]]); // clone moved
    // Original untouched by the transform-on-clones.
    expect(m.edges[m.profiles[m.filledRegions[frId].outerProfileId].edgeIds[0]].start).toEqual(origStart);
  });

  it('auto-includes a dimension on copied geometry and remaps its anchors', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    const [e1] = m.profiles[pid].edgeIds;
    const dimId = 'dim1';
    m.annotations[dimId] = {
      id: dimId, kind: 'dimension', dimType: 'linear',
      a: { edgeId: e1, end: 'start' }, b: { edgeId: e1, end: 'end' },
    };

    const data = collectClipboard(m, { ...emptyRefs(), edgeIds: m.profiles[pid].edgeIds }, LEVEL_0_ID);
    expect(Object.keys(data.annotations)).toContain(dimId); // auto-included

    const pasted = cloneInto(m, data, 'L1');
    expect(pasted.annotationIds).toHaveLength(1);
    const nd = m.annotations[pasted.annotationIds[0]];
    if (nd.kind !== 'dimension') throw new Error('expected dimension');
    expect(nd.a.edgeId).not.toBe(e1); // remapped to the cloned edge
    expect(m.edges[nd.a.edgeId!]).toBeTruthy();
  });

  it('keeps original refs for an explicitly-copied annotation over non-copied geometry', () => {
    const m = emptyModel();
    const { exId } = addSolid(m); // NOT copied
    const tagId = 'tag1';
    m.annotations[tagId] = { id: tagId, kind: 'tag', extrusionId: exId, position: [0, 0], field: 'area' };

    // Select only the annotation (its solid is not in the copy set).
    const data = collectClipboard(m, { ...emptyRefs(), annotationIds: [tagId] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, 'L1');
    const nt = m.annotations[pasted.annotationIds[0]];
    if (nt.kind !== 'tag') throw new Error('expected tag');
    expect(nt.extrusionId).toBe(exId); // dangling ref kept, points at the original solid
  });

  it('clones a link only when both endpoints are copied', () => {
    const m = emptyModel();
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0], [1000, 1000]], 'PL');
    const [e1, e2] = m.profiles[pid].edgeIds;
    const outside = addSolid(m, 9000);
    m.links['linkIn'] = { id: 'linkIn', type: 'parallelOffset', referenceEdgeId: e1, dependentEdgeId: e2, distance: 300, side: 'left' };
    m.links['linkOut'] = { id: 'linkOut', type: 'parallelOffset', referenceEdgeId: e1, dependentEdgeId: outside.edges[0], distance: 300, side: 'left' };

    const data = collectClipboard(m, { ...emptyRefs(), edgeIds: m.profiles[pid].edgeIds }, LEVEL_0_ID);
    expect(Object.keys(data.links)).toEqual(['linkIn']); // linkOut dropped (one endpoint outside)

    const before = Object.keys(m.links).length;
    cloneInto(m, data, 'L1');
    expect(Object.keys(m.links).length).toBe(before + 1); // one new link
  });

  it('is a snapshot: editing the original after copy does not change the paste', () => {
    const m = emptyModel();
    const { exId } = addSolid(m);
    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: [exId] }, LEVEL_0_ID);
    m.extrusions[exId].height = 9999; // mutate original after copy

    const pasted = cloneInto(m, data, LEVEL_0_ID);
    expect(m.extrusions[pasted.extrusionIds[0]].height).toBe(3000); // snapshot value
  });
});

describe('clipboard — link variables survive the copy (dev-note bug, 2026-07-17)', () => {
  /** Solid with an internal link (left edge drives right edge) at offset `ox`. */
  const solidWithLink = (m: SceneModel, ox = 0) => {
    const { exId, edges } = addSolid(m, ox);
    const eOf = (id: Id) => m.edges[id];
    const left = edges.find((id) => eOf(id).start[0] === ox && eOf(id).end[0] === ox)!;
    const right = edges.find((id) => eOf(id).start[0] === ox + 1000 && eOf(id).end[0] === ox + 1000)!;
    const linkId = makeId('link');
    m.links[linkId] = { id: linkId, type: 'parallelOffset', referenceEdgeId: left, dependentEdgeId: right, distance: 1000, side: 'left' };
    return { exId, linkId, left, right };
  };

  it('extrusion-owned variable: copy remaps owner + binding, value resolves (regression guard)', () => {
    const m = emptyModel();
    const { exId, linkId } = solidWithLink(m);
    m.extrusions[exId].variables = {
      v: { id: 'v', name: 'W', value: 750, unit: 'mm', bindings: [{ target: 'linkDistance', linkId }] },
    };
    m.links[linkId].distanceVariable = { ownerId: exId, varId: 'v' };

    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: [exId] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    const newEx = m.extrusions[pasted.extrusionIds[0]];
    const newLink = Object.values(m.links).find((l) => l.id !== linkId)!;
    expect(newLink.distanceVariable).toEqual({ ownerId: newEx.id, varId: 'v' });
    expect(linkDistance(m, newLink)).toBe(750);
    expect(linkVariableDriver(m, newLink)?.name).toBe('W');
  });

  it('group-owned variable (v56 placed object): owner remapped + binding rebound on the copy', () => {
    const m = emptyModel();
    const { exId, linkId } = solidWithLink(m);
    createGroupCore(m, [exId], 'Obj', 'g1');
    m.groups['g1'].variables = {
      v: { id: 'v', name: 'Spread', value: 620, unit: 'mm', bindings: [{ target: 'linkDistance', linkId }] },
    };
    m.links[linkId].distanceVariable = { ownerId: 'g1', varId: 'v' };

    const data = collectClipboard(m, { ...emptyRefs(), groupIds: ['g1'] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    const ng = m.groups[pasted.groupIds[0]];
    const newLink = Object.values(m.links).find((l) => l.id !== linkId)!;
    // The copy is a fully independent parametric instance: its link points at
    // the COPIED group's variable, and that variable drives the COPIED link.
    expect(newLink.distanceVariable).toEqual({ ownerId: ng.id, varId: 'v' });
    expect(ng.variables!.v.bindings).toEqual([{ target: 'linkDistance', linkId: newLink.id }]);
    expect(linkDistance(m, newLink)).toBe(620);
    // Editing the copy's variable must NOT touch the original.
    ng.variables!.v.value = 900;
    expect(linkDistance(m, newLink)).toBe(900);
    expect(linkDistance(m, m.links[linkId])).toBe(620);
  });

  it('model-scoped variable (editor table): the pasted link joins the SAME shared variable', () => {
    const m = emptyModel();
    const { exId, linkId } = solidWithLink(m);
    m.variables = {
      v: { id: 'v', name: 'W', value: 800, unit: 'mm', bindings: [{ target: 'linkDistance', linkId }] },
    };
    m.links[linkId].distanceVariable = { varId: 'v' };

    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: [exId] }, LEVEL_0_ID);
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    expect(pasted.extrusionIds).toHaveLength(1);
    const newLink = Object.values(m.links).find((l) => l.id !== linkId)!;
    // Shared table: one variable now drives both links to the same length.
    expect(linkDistance(m, newLink)).toBe(800);
    expect(linkDistance(m, m.links[linkId])).toBe(800);
    expect(m.variables.v.bindings).toEqual([
      { target: 'linkDistance', linkId },
      { target: 'linkDistance', linkId: newLink.id },
    ]);
  });

  it('model-scoped variable missing in the target model: ref dropped, link reads Fixed (no phantom name)', () => {
    const m = emptyModel();
    const { exId, linkId } = solidWithLink(m);
    m.variables = {
      v: { id: 'v', name: 'W', value: 800, unit: 'mm', bindings: [{ target: 'linkDistance', linkId }] },
    };
    m.links[linkId].distanceVariable = { varId: 'v' };

    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: [exId] }, LEVEL_0_ID);
    const m2 = emptyModel(); // cross-space paste: no shared table there
    cloneInto(m2, data, LEVEL_0_ID);
    const newLink = Object.values(m2.links)[0];
    expect(newLink.distanceVariable).toBeUndefined();
    expect(linkVariableDriver(m2, newLink)).toBeUndefined();
    expect(linkDistance(m2, newLink)).toBe(1000); // fixed fallback
  });

  it('a binding to a link that was NOT copied is dropped from the copy (no cross-talk)', () => {
    const m = emptyModel();
    const a = solidWithLink(m, 0);
    const other = addSolid(m, 9000);
    // Second variable on the same solid drives a link whose other endpoint is
    // outside the copy set — that link is dropped by collect, so the copied
    // solid's variable must not keep a binding into the ORIGINAL's link.
    const outLinkId = makeId('link');
    m.links[outLinkId] = { id: outLinkId, type: 'parallelOffset', referenceEdgeId: a.left, dependentEdgeId: other.edges[0], distance: 400, side: 'left' };
    m.extrusions[a.exId].variables = {
      vIn: { id: 'vIn', name: 'In', value: 750, unit: 'mm', bindings: [{ target: 'linkDistance', linkId: a.linkId }] },
      vOut: { id: 'vOut', name: 'Out', value: 400, unit: 'mm', bindings: [{ target: 'linkDistance', linkId: outLinkId }] },
    };
    m.links[a.linkId].distanceVariable = { ownerId: a.exId, varId: 'vIn' };
    m.links[outLinkId].distanceVariable = { ownerId: a.exId, varId: 'vOut' };

    const data = collectClipboard(m, { ...emptyRefs(), extrusionIds: [a.exId] }, LEVEL_0_ID);
    expect(Object.keys(data.links)).toEqual([a.linkId]); // outLink not copied
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    const newEx = m.extrusions[pasted.extrusionIds[0]];
    expect(newEx.variables!.vIn.bindings).toHaveLength(1); // rebound to the new link
    expect(newEx.variables!.vOut.bindings).toEqual([]); // dangling binding dropped
    // The original's outLink still resolves from ITS OWN variable, untouched.
    expect(linkDistance(m, m.links[outLinkId])).toBe(400);
  });
});

describe('clipboard slice (copy/paste wiring)', () => {
  const harness = (model: SceneModel, refs: SelectionRefs) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let state: any = {
      model,
      activeLevelId: LEVEL_0_ID,
      selectedEdgeIds: [],
      multiSelection: [],
      selectedGroupId: null,
      selectedExtrusionId: null,
      selectedTerrainId: null,
      selectedWallId: null,
      selectedAnnotationId: null,
      selectedLinkId: null,
      selectedVertex: null,
      currentSelectionRefs: () => refs,
    };
    const set = (patch: any) =>
      (state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) });
    const get = () => state;
    const commit = (fn: (m: SceneModel) => SceneModel) => {
      state.model = fn(structuredClone(state.model));
    };
    Object.assign(state, createClipboardSlice(set, get, commit));
    return { get, set, state: () => state };
  };

  it('copySelection snapshots; pasteClipboard adds to the active storey and selects it', () => {
    const m = emptyModel();
    const { exId } = addSolid(m);
    const h = harness(m, { ...emptyRefs(), extrusionIds: [exId] });
    h.set({ activeLevelId: 'L1' });

    h.get().copySelection();
    expect(h.state().clipboard).not.toBeNull();

    h.get().pasteClipboard();
    const exs = Object.values(h.state().model.extrusions) as { id: Id; levelId?: Id }[];
    expect(exs).toHaveLength(2);
    const pasted = exs.find((e) => e.id !== exId)!;
    expect(pasted.levelId).toBe('L1');
    // The paste becomes the active selection.
    expect(h.state().multiSelection).toContainEqual({ kind: 'extrusion', id: pasted.id });
  });

  it('pasteClipboard is a no-op with an empty clipboard', () => {
    const m = emptyModel();
    const h = harness(m, emptyRefs());
    h.get().pasteClipboard();
    expect(Object.keys(h.state().model.extrusions)).toHaveLength(0);
  });
});

describe('clipboard: wall openings (BIMCraft adoption scan item 2)', () => {
  it('copy + paste re-hosts the openings on the pasted wall', async () => {
    const { createWall, createOpening } = await import('../src/core/index');
    const m = emptyModel();
    const wallId = createWall(m, [[0, 0], [5_000, 0]], 'W');
    const oid = createOpening(m, { wallId, segIndex: 0, distance: 1_000, width: 900, kind: 'window' })!;
    const data = collectClipboard(m, { ...emptyRefs(), wallIds: [wallId] }, LEVEL_0_ID);
    expect(Object.keys(data.openings ?? {})).toEqual([oid]);
    const pasted = cloneInto(m, data, LEVEL_0_ID);
    const newWall = pasted.wallIds[0];
    const copies = Object.values(m.openings!).filter((o) => o.wallId === newWall);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ segIndex: 0, distance: 1_000, width: 900, kind: 'window', sillHeight: 900 });
    expect(copies[0].id).not.toBe(oid);
    expect(m.openings![oid].wallId).toBe(wallId); // source untouched
  });
});
