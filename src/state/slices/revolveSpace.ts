/**
 * Revolve-space slice: a **revolve editor** is an ordinary 2D+3D Space (so every
 * plan tool — draw, select, vertex edit, fillet, materials, links, parameters —
 * works natively on its real model entities) whose 3D pane revolves each drawn
 * Region around the vertical axis at x = 0 instead of extruding it (plan x =
 * radius, plan y = height). `placeRevolve` copies the sections into the target
 * (building) Space as one multi-section upright {@link RevolveSolid}.
 *
 * Placed revolves are **live instances** (v49): each carries `source`
 * ({editor spaceId, definition hash}); entering a Space re-syncs any instance
 * whose editor definition changed — sections, links, and variables rebuild
 * from the editor while the instance keeps its transform (`axisOrigin` /
 * `axisDir` — move/rotate never touch profile coordinates), its own
 * properties (name, level, layer, renovation, storeys), and its own variable
 * VALUES. Anything authored directly on an instance (extra links, instance
 * variables) is definition-less and does not survive a sync.
 */
import { cloneData } from '@core/cloneData';
import {
  createPolygonProfile,
  createRevolve,
  revolveUprightOutline,
  profileEdges,
  profileRing,
  makeId,
  withReno,
  type Id,
  type ParallelOffsetLink,
  type VertexOffsetLink,
  type FilletLink,
  type RevolveSection,
  type RevolveSolid,
  type SceneModel,
  type SurfaceMaterial,
  type TextureAsset,
  type Variable,
  adoptMaterialTextures,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { applyTransform, type Transform } from '@core/geometry/transform';
import { newElementLayer } from './toolDefaults';
import { newPlanDisplay } from './planDisplay';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

/** The revolve axis: the vertical world line through plan (0, 0). */
const AXIS_ORIGIN: Vec2 = [0, 0];
const AXIS_DIR: Vec2 = [0, 1];
const clampAngle = (deg: number): number => Math.max(1, Math.min(360, deg));

/** 32-bit FNV-1a over a string, as hex — cheap content fingerprint. */
const fnv = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
};

/** One editor region, reduced to what a placed section needs. */
interface DefSection {
  points: Vec2[];
  sweeps: number[];
  /** The editor edges the points came from — link endpoints remap through these. */
  srcEdgeIds: Id[];
  /** The editor region (extrusion record) — legacy regionRadius bindings remap through it. */
  srcRegionId: Id;
  materialId?: Id;
}

/**
 * Everything `placeRevolve`/`syncPlacedRevolves` need from a revolve editor,
 * plus a content hash identifying this exact definition. The hash covers
 * geometry, links, and variable *identities* — variable VALUES are deliberately
 * excluded (tweaking a value in the editor must not rebuild instances; each
 * keeps its own).
 */
interface RevolveDefinition {
  sections: DefSection[];
  /** Parallel/vertex offset links whose BOTH edges live inside the sections (editor ids). */
  links: (ParallelOffsetLink | VertexOffsetLink)[];
  /** Fillet links whose arc + both neighbours live inside the sections (editor ids). */
  filletLinks: FilletLink[];
  /** The editor's model-scoped variables (v48). */
  variables: Variable[];
  /** Material records the sections reference (they live in the editor's model). */
  materials: SurfaceMaterial[];
  /** The editor model's texture images, for the materials that draw with one. */
  textures: Record<Id, TextureAsset>;
  /** Sweep in radians (from the editor Space's setting, clamped). */
  sweepAngle: number;
  hash: string;
}

/**
 * Gather one section per drawn region (creation order): raw points + per-edge
 * arc sweeps (fillets survive), its material, and a validity check with the
 * exact mesh the placed solid will derive (straddling / degenerate skip).
 * Null when nothing is placeable — callers keep existing instances untouched.
 */
const collectDefinition = (srcModel: SceneModel, sweepAngleDeg: number): RevolveDefinition | null => {
  const sweepDeg = clampAngle(sweepAngleDeg);
  const sweepAngle = (sweepDeg * Math.PI) / 180;
  const sections: DefSection[] = [];
  for (const ex of Object.values(srcModel.extrusions)) {
    const edges = profileEdges(srcModel, ex.outerProfileId);
    if (edges.length < 3) continue;
    if (!revolveUprightOutline(profileRing(srcModel, ex.outerProfileId), AXIS_ORIGIN, AXIS_DIR, sweepAngle, 0)) continue;
    sections.push({
      points: edges.map((e) => [e.start[0], e.start[1]]),
      sweeps: edges.map((e) => e.sweep ?? 0),
      srcEdgeIds: edges.map((e) => e.id),
      srcRegionId: ex.id,
      ...(ex.materialId ? { materialId: ex.materialId } : {}),
    });
  }
  if (sections.length === 0) return null;

  // Parallel + vertex offset links whose BOTH edges live inside the copied
  // sections: they carry onto the placed profiles so the solver keeps driving
  // them there — a link-distance variable then gives each placed instance its
  // own trunk diameter. Rigid links are left behind (their offset vector
  // wouldn't survive the placed solid's transforms).
  const links = Object.values(srcModel.links).filter(
    (l): l is ParallelOffsetLink | VertexOffsetLink =>
      (l.type === 'parallelOffset' || l.type === 'vertexOffset') &&
      sections.some((s) => s.srcEdgeIds.includes(l.referenceEdgeId)) &&
      sections.some((s) => s.srcEdgeIds.includes(l.dependentEdgeId)),
  );
  // Fillet links whose arc + both neighbour edges live inside the copied
  // sections carry onto the placed profiles, so each placed instance keeps a
  // live rounded corner (and can own its own radius via a filletRadius variable).
  const filletLinks = Object.values(srcModel.filletLinks ?? {}).filter(
    (f) =>
      sections.some((s) => s.srcEdgeIds.includes(f.arcEdgeId)) &&
      sections.some((s) => s.srcEdgeIds.includes(f.edge1Id)) &&
      sections.some((s) => s.srcEdgeIds.includes(f.edge2Id)),
  );
  const variables = Object.values(srcModel.variables ?? {});

  // Section materials live in the editor's own model — carry the records over
  // so the placed solid's materialIds don't dangle in the target model.
  const materials: SurfaceMaterial[] = [];
  for (const s of sections) {
    const mat = s.materialId ? srcModel.materials[s.materialId] : undefined;
    if (mat) materials.push(mat);
  }

  const hash = fnv(
    JSON.stringify({
      sweepDeg,
      sections: sections.map((s) => ({ p: s.points, w: s.sweeps, m: s.materialId ?? null })),
      links: links.map((l) => ({
        t: l.type,
        r: l.referenceEdgeId,
        d: l.dependentEdgeId,
        e: l.type === 'vertexOffset' ? l.dependentEnd : null,
        s: l.side,
        f: l.distance ?? null,
        p: l.distanceParameterId ?? null,
        v: l.distanceVariable?.varId ?? null,
      })),
      fillets: filletLinks.map((f) => ({
        a: f.arcEdgeId,
        e1: f.edge1Id,
        e2: f.edge2Id,
        r: f.radius ?? null,
        p: f.radiusParameterId ?? null,
        v: f.radiusVariable?.varId ?? null,
      })),
      // expr/min/max/hidden are part of the definition — editing a formula,
      // limit or hidden flag must re-sync instances (values stay per-instance).
      vars: variables.map((v) => ({
        i: v.id,
        n: v.name,
        u: v.unit,
        b: v.bindings,
        e: v.expr ?? null,
        mn: v.min ?? null,
        mx: v.max ?? null,
        h: v.hidden ?? false,
      })),
    }),
  );
  return { sections, links, filletLinks, variables, materials, textures: srcModel.textures ?? {}, sweepAngle, hash };
};

/**
 * Tear out an instance's minted geometry ahead of a rebuild: its section
 * profiles, their edges, and every link touching those edges (instance links
 * are recreated from the definition; anything else pointing at a dead edge
 * would dangle). Variables are replaced wholesale by the caller.
 */
const removeInstanceGuts = (m: SceneModel, r: RevolveSolid): void => {
  const dead = new Set<Id>();
  for (const s of r.sections) {
    for (const eid of m.profiles[s.profileId]?.edgeIds ?? []) {
      dead.add(eid);
      delete m.edges[eid];
    }
    delete m.profiles[s.profileId];
  }
  for (const l of Object.values(m.links)) {
    if (dead.has(l.referenceEdgeId) || dead.has(l.dependentEdgeId)) delete m.links[l.id];
  }
  for (const f of Object.values(m.filletLinks ?? {})) {
    if (dead.has(f.arcEdgeId) || dead.has(f.edge1Id) || dead.has(f.edge2Id)) delete m.filletLinks[f.id];
  }
};

/**
 * Mint a definition into `m` for the instance `ownerId`: fresh section
 * profiles, recreated links (edge endpoints + variable back-refs re-homed),
 * and the translated variable set — `regionRadius` (legacy) rebinds to the
 * placed section's index, `linkDistance` to the recreated link; a binding
 * whose target didn't carry is dropped, but the variable itself always carries
 * (v55 — including unbound inputs/calculated vars, so instance formulas still
 * evaluate). `priorValues` (by variable id) keeps an existing instance's own
 * values across a re-sync.
 */
const buildInstance = (
  m: SceneModel,
  def: RevolveDefinition,
  ownerId: Id,
  priorValues: Record<Id, number>,
): { minted: RevolveSection[]; variables?: Record<Id, Variable> } => {
  // A material new to this model comes with its texture image.
  const seeded: SurfaceMaterial[] = [];
  for (const mat of def.materials) if (!m.materials[mat.id]) seeded.push((m.materials[mat.id] = cloneData(mat)));
  adoptMaterialTextures(m, def.textures, seeded);

  const edgeMap: Record<Id, Id> = {}; // source editor edge → placed profile edge
  const minted: RevolveSection[] = def.sections.map((s, i) => {
    const profileId = createPolygonProfile(m, s.points, `Revolve section ${i + 1}`, undefined, s.sweeps);
    // createPolygonProfile mints one edge per point, in point order — which is
    // exactly the section's profileEdges order, so the maps align.
    m.profiles[profileId].edgeIds.forEach((eid, k) => (edgeMap[s.srcEdgeIds[k]] = eid));
    return { profileId, ...(s.materialId ? { materialId: s.materialId } : {}) };
  });

  const linkMap: Record<Id, Id> = {};
  for (const l of def.links) {
    const nl = cloneData(l);
    nl.id = makeId('link');
    linkMap[l.id] = nl.id;
    nl.referenceEdgeId = edgeMap[l.referenceEdgeId];
    nl.dependentEdgeId = edgeMap[l.dependentEdgeId];
    // The driving variable now lives on the placed solid.
    if (nl.distanceVariable) nl.distanceVariable = { ownerId, varId: nl.distanceVariable.varId };
    m.links[nl.id] = nl;
  }

  // Fillet links: remap the arc + neighbour edges onto the placed profile, and
  // re-home the radius variable onto the placed solid (so each instance owns
  // its corner radius). `filletMap` remaps filletRadius variable bindings below.
  const filletMap: Record<Id, Id> = {};
  for (const f of def.filletLinks) {
    const nf: FilletLink = cloneData(f);
    nf.id = makeId('fillet');
    filletMap[f.id] = nf.id;
    nf.arcEdgeId = edgeMap[f.arcEdgeId];
    nf.edge1Id = edgeMap[f.edge1Id];
    nf.edge2Id = edgeMap[f.edge2Id];
    if (nf.radiusVariable) nf.radiusVariable = { ownerId, varId: nf.radiusVariable.varId };
    (m.filletLinks ??= {})[nf.id] = nf;
  }

  const sectionIndexByRegion: Record<Id, number> = {};
  def.sections.forEach((s, i) => (sectionIndexByRegion[s.srcRegionId] = i));
  const variables: Record<Id, Variable> = {};
  for (const src of def.variables) {
    const v = cloneData(src);
    v.bindings = v.bindings.flatMap((b): Variable['bindings'] => {
      if (b.target === 'regionRadius') {
        const i = sectionIndexByRegion[b.regionId];
        return i === undefined ? [] : [{ target: 'sectionRadius', sectionIndex: i }];
      }
      if (b.target === 'linkDistance') {
        const nlid = linkMap[b.linkId];
        return nlid ? [{ target: 'linkDistance', linkId: nlid }] : [];
      }
      if (b.target === 'arcRadius' || b.target === 'arcSweep') {
        const neid = edgeMap[b.edgeId];
        return neid ? [{ target: b.target, edgeId: neid }] : [];
      }
      if (b.target === 'filletRadius') {
        const nfid = filletMap[b.filletId];
        return nfid ? [{ target: 'filletRadius', filletId: nfid }] : [];
      }
      return [b];
    });
    // Carry EVERY editor variable, even unbound ones (v55). A calculated var and
    // its formula INPUTS (e.g. "Crown Height" feeding "Crown Top") may drive no
    // geometry directly, yet the instance needs them so its bound/calculated
    // vars still evaluate — and the user asked to see the full set. Sibling refs
    // in a formula resolve by id within this same carried table. A binding whose
    // target didn't survive placement is dropped, but the variable stays.
    if (priorValues[v.id] !== undefined) v.value = priorValues[v.id];
    variables[v.id] = v;
  }

  // The minted profile is built in the editor's canonical frame (axis at
  // AXIS_ORIGIN pointing AXIS_DIR). A placed instance that was moved/rotated
  // after placement carries its transform on `axisOrigin`/`axisDir` — re-place
  // the fresh profile there so it stays aligned with the axis (a rebuild of a
  // moved instance would otherwise revolve an off-axis profile → a thin ring).
  // Identity at placement (axis still canonical), so `placeRevolve` is a no-op.
  const owner = m.revolves[ownerId];
  if (owner) {
    const t: Transform = {
      position: [owner.axisOrigin[0], owner.axisOrigin[1]],
      rotation: Math.atan2(owner.axisDir[1], owner.axisDir[0]) - Math.atan2(AXIS_DIR[1], AXIS_DIR[0]),
    };
    if (t.position[0] !== AXIS_ORIGIN[0] || t.position[1] !== AXIS_ORIGIN[1] || t.rotation !== 0) {
      for (const sec of minted) {
        for (const eid of m.profiles[sec.profileId].edgeIds) {
          const e = m.edges[eid];
          e.start = applyTransform(t, e.start);
          e.end = applyTransform(t, e.end);
        }
      }
    }
  }

  return { minted, ...(Object.keys(variables).length > 0 ? { variables } : {}) };
};

type RevolveSpaceSlice = Pick<
  AppState,
  'addRevolveSpace' | 'setSpaceRevolveAngle' | 'setSpaceRevolveTarget' | 'placeRevolve' | 'syncPlacedRevolves'
>;

export const createRevolveSpaceSlice: StoreSlice<RevolveSpaceSlice> = (set, get, commit) => ({
  addRevolveSpace: () => {
    const source = get().activeSpaceId; // the Space "Place Revolve" will default to
    const count = Object.values(get().spaces).filter((s) => s.revolve).length + 1;
    const id = get().addSpace(`Revolve ${count}`, '2d3d');
    const { spaces } = get();
    set({
      spaces: {
        ...spaces,
        [id]: { ...spaces[id], revolve: { targetSpaceId: source, sweepAngleDeg: 360 } },
      },
    });
    return id;
  },

  setSpaceRevolveAngle: (spaceId, deg) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space?.revolve) return;
    set({
      spaces: {
        ...spaces,
        [spaceId]: { ...space, revolve: { ...space.revolve, sweepAngleDeg: clampAngle(deg) } },
      },
    });
  },

  setSpaceRevolveTarget: (spaceId, targetSpaceId) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space?.revolve || !spaces[targetSpaceId] || targetSpaceId === spaceId) return;
    set({
      spaces: {
        ...spaces,
        [spaceId]: { ...space, revolve: { ...space.revolve, targetSpaceId } },
      },
    });
  },

  placeRevolve: (fromSpaceId) => {
    const { spaces, activeSpaceId, spaceOrder, inactiveSpaceData } = get();
    // Two entry points: from inside the editor (no arg — resolve + switch to
    // the target Space, the original flow), or the Place tool (fromSpaceId —
    // a PARKED editor's solid drops into the ACTIVE Space, no switching).
    const editorId = fromSpaceId ?? activeSpaceId;
    const space = spaces[editorId];
    if (!space?.revolve) return null;
    const editorModel = editorId === activeSpaceId ? get().model : inactiveSpaceData[editorId]?.model;
    if (!editorModel) return null;
    const def = collectDefinition(editorModel, space.revolve.sweepAngleDeg);
    if (!def) {
      get().setNotice('Nothing to place — draw a region entirely on one side of the axis (x = 0).');
      return null;
    }

    if (editorId !== activeSpaceId) {
      // Place tool: the active Space is the target — a revolve may live in an
      // object editor (a leg of an object), just never inside a revolve editor.
      if (spaces[activeSpaceId]?.revolve) {
        get().setNotice('Switch out of the revolve editor to place a revolve.');
        return null;
      }
    } else {
      // Resolve the target Space: the configured one, else the first other
      // non-revolve Space (preferring 2D+3D so the placed solid is visible).
      let targetId = space.revolve.targetSpaceId;
      if (!targetId || targetId === activeSpaceId || !spaces[targetId]) {
        const eligible = (sid: Id) => sid !== activeSpaceId && !spaces[sid]?.revolve;
        targetId =
          spaceOrder.find((sid) => eligible(sid) && spaces[sid]?.kind === '2d3d') ??
          spaceOrder.find(eligible);
      }
      if (!targetId) {
        get().setNotice('No target space to place into — add one in the Spaces panel.');
        return null;
      }
      // Switch to the target Space (existing instances re-sync there), then
      // commit the new instance (normal undoable flow).
      get().switchSpace(targetId);
    }
    let newId: Id | null = null;
    commit((m) => {
      newId = createRevolve(m, [], {
        axisOrigin: AXIS_ORIGIN,
        axisDir: AXIS_DIR,
        sweepAngle: def.sweepAngle,
        upright: true,
        levelId: get().activeLevelId,
      });
      const r = m.revolves[newId];
      const { minted, variables } = buildInstance(m, def, newId, {});
      r.sections = minted;
      if (variables) r.variables = variables;
      r.source = { spaceId: editorId, rev: def.hash };
      Object.assign(
        r,
        newElementLayer({ toolDefaults: get().toolDefaults, model: m }),
        withReno(get().workingRenovationStatus ?? 'existing'),
        newPlanDisplay(get()),
      );
      return m;
    });
    if (newId) get().selectRevolve(newId);
    return newId;
  },

  // Re-sync every placed instance in the ACTIVE model whose editor definition
  // changed (v49). Runs on space switch; one undoable commit covers all stale
  // instances. Instances keep their transform, properties, and variable
  // values; sections/links/variables rebuild from the editor.
  syncPlacedRevolves: () => {
    const { model, spaces, inactiveSpaceData } = get();
    const editorFor = (sid: Id) =>
      spaces[sid]?.revolve && inactiveSpaceData[sid]?.model
        ? { model: inactiveSpaceData[sid].model, sweepAngleDeg: spaces[sid].revolve!.sweepAngleDeg }
        : undefined;
    if (!hasStaleRevolves(model, editorFor)) return;
    commit((m) => {
      syncRevolvesIn(m, editorFor);
      return m;
    });
  },
});

/** A revolve editor's model + sweep angle, for the pure re-sync driver below. */
type RevolveEditorFor = (spaceId: Id) => { model: SceneModel; sweepAngleDeg: number } | undefined;

/** Any placed revolve in `m` whose editor definition changed since last sync? */
export const hasStaleRevolves = (m: SceneModel, editorFor: RevolveEditorFor): boolean => {
  const defs: Record<Id, RevolveDefinition | null> = {};
  const defFor = (sid: Id): RevolveDefinition | null => {
    if (!(sid in defs)) {
      const ed = editorFor(sid);
      defs[sid] = ed ? collectDefinition(ed.model, ed.sweepAngleDeg) : null;
    }
    return defs[sid];
  };
  return Object.values(m.revolves).some((r) => {
    if (!r.source) return false;
    const def = defFor(r.source.spaceId);
    return !!def && def.hash !== r.source.rev;
  });
};

/**
 * Rebuild every placed revolve in `m` whose editor definition changed — the pure
 * core of `syncPlacedRevolves`, usable on any model (the active one, or a scratch
 * clone during recursive object-definition collection). Mutates `m`; instances
 * keep their transform, properties, and variable VALUES.
 */
export const syncRevolvesIn = (m: SceneModel, editorFor: RevolveEditorFor): void => {
  const defs: Record<Id, RevolveDefinition | null> = {};
  const defFor = (sid: Id): RevolveDefinition | null => {
    if (!(sid in defs)) {
      const ed = editorFor(sid);
      defs[sid] = ed ? collectDefinition(ed.model, ed.sweepAngleDeg) : null;
    }
    return defs[sid];
  };
  for (const r of Object.values(m.revolves)) {
    const src = r.source;
    if (!src) continue;
    const def = defFor(src.spaceId);
    if (!def || def.hash === src.rev) continue;
    const prior: Record<Id, number> = {};
    for (const v of Object.values(r.variables ?? {})) prior[v.id] = v.value;
    removeInstanceGuts(m, r);
    const { minted, variables } = buildInstance(m, def, r.id, prior);
    r.sections = minted;
    if (variables) r.variables = variables;
    else delete r.variables;
    r.sweepAngle = (r.sweepAngle < 0 ? -1 : 1) * def.sweepAngle;
    r.source = { spaceId: src.spaceId, rev: def.hash };
  }
};
