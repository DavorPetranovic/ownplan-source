/**
 * Object-space slice: an **object editor** is an ordinary 2D+3D Space where you
 * compose several primitives — extruded regions, placed revolves (lathe legs),
 * filled regions — into one placeable, variable-driven object (a table = four
 * revolve legs + an extruded top). Unlike a revolve editor the geometry behaves
 * normally; `placeObject` copies every member into the target (building) Space as
 * one component instance (a {@link Group} + its own {@link ComponentDef}).
 *
 * Placed objects are **live, sealed instances** (v56): the Group carries `source`
 * ({editor spaceId, definition hash}); entering a Space rebuilds any instance
 * whose editor definition changed — its members are re-copied from the editor
 * while the instance keeps its transform, properties, and object-variable VALUES.
 *
 * Phase 1 scope: members are copied **frozen and self-contained** — internal
 * links/fillets keep their solved geometry but their driving variable/parameter
 * refs are dropped (they resolve to their fixed distance in the target), member
 * revolves lose their own `source` (the object governs re-sync, not the leg
 * editor), and per-member variables are dropped. Object-level variables ride onto
 * the Group for surfacing. Wiring object variables to member positioning /
 * per-member aliasing is phases 2–3; recursive editor re-sync during collection
 * is phase 4.
 */
import { cloneData } from '@core/cloneData';
import { adoptMaterialTextures } from '@core/textures';
import {
  LEVEL_0_ID,
  datumFromLine,
  emptyModel,
  makeId,
  appliedOffsetOf,
  unapplyPoint,
  variableFor,
  resolvedPlaneOffset,
  withReno,
  type Extrusion,
  type Id,
  type SceneModel,
  type Variable,
  type VariableTarget,
  type MemberPlacement,
  type MemberArray,
  type Anchor,
  type Group,
  type SpaceObject,
  drawsPlanSymbol,
} from '@core/index';
import { syncRevolvesIn } from './revolveSpace';
import { clearedSelection } from './clearTransient';
import { freeformStandDown } from './freeformTool';
import { newElementLayer } from './toolDefaults';
import { newPlanDisplay } from './planDisplay';
import { objectEditorTiles } from './tiles';
import { classifyLayout } from '../tileLayout';
import { requestFit } from '../fitEvent';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

/** 32-bit FNV-1a over a string, as hex — cheap content fingerprint. */
const fnv = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
};

/** The edge id named by a glue anchor, if it anchors to edge geometry. */
const anchorEdgeId = (a: Anchor): Id | undefined =>
  a.kind === 'edge' || a.kind === 'vertex' ? a.edgeId : undefined;

/**
 * The top-level object members of a model: every extrusion, revolve and filled
 * region **not already inside a group** (composing nests one level only; phase
 * 1's primitive set is revolve + extrusion + filled region). Order is stable —
 * extrusions, then revolves, then filled regions — so a rebuild lines up.
 */
const topLevelMemberIds = (m: SceneModel): Id[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) {
    for (const id of m.componentDefs[g.defId]?.memberIds ?? []) grouped.add(id);
  }
  const sweepRails = new Set(Object.values(m.sweeps).map((s) => s.railProfileId));
  const ids: Id[] = [];
  for (const id of Object.keys(m.extrusions)) if (!grouped.has(id)) ids.push(id);
  for (const id of Object.keys(m.revolves)) if (!grouped.has(id)) ids.push(id);
  for (const id of Object.keys(m.filledRegions)) if (!grouped.has(id)) ids.push(id);
  // Standalone open-path polylines (reference/construction lines + loose linework)
  // are members too, so edges linked to them keep their link on placement. Sweep
  // rails are excluded — they belong to their sweep, not the object.
  for (const [id, p] of Object.entries(m.profiles)) {
    if (p.type === 'openPath' && !grouped.has(id) && !sweepRails.has(id)) ids.push(id);
  }
  return ids;
};

/** The closed set of geometry a member set owns (members + profiles + edges +
 *  the links / glues / fillets / solid-ops that live entirely inside it). */
interface Closure {
  memberIds: Id[];
  edgeIds: Set<Id>;
  profileIds: Set<Id>;
  extrusionIds: Set<Id>;
  revolveIds: Set<Id>;
  filledRegionIds: Set<Id>;
  openPathIds: Set<Id>;
  linkIds: Set<Id>;
  glueIds: Set<Id>;
  filletIds: Set<Id>;
  solidOpIds: Set<Id>;
  materialIds: Set<Id>;
}

const buildClosure = (m: SceneModel, memberIds: Id[]): Closure => {
  const c: Closure = {
    memberIds,
    edgeIds: new Set(),
    profileIds: new Set(),
    extrusionIds: new Set(),
    revolveIds: new Set(),
    filledRegionIds: new Set(),
    openPathIds: new Set(),
    linkIds: new Set(),
    glueIds: new Set(),
    filletIds: new Set(),
    solidOpIds: new Set(),
    materialIds: new Set(),
  };
  const addProfile = (pid: Id): void => {
    const p = m.profiles[pid];
    if (!p) return;
    c.profileIds.add(pid);
    for (const eid of p.edgeIds) c.edgeIds.add(eid);
  };
  for (const mid of memberIds) {
    const ex = m.extrusions[mid];
    const rev = m.revolves[mid];
    const fr = m.filledRegions[mid];
    if (ex) {
      c.extrusionIds.add(mid);
      addProfile(ex.outerProfileId);
      ex.holeProfileIds.forEach(addProfile);
      if (ex.materialId) c.materialIds.add(ex.materialId);
    } else if (rev) {
      c.revolveIds.add(mid);
      for (const s of rev.sections) {
        addProfile(s.profileId);
        if (s.materialId) c.materialIds.add(s.materialId);
      }
      if (rev.materialId) c.materialIds.add(rev.materialId);
    } else if (fr) {
      c.filledRegionIds.add(mid);
      addProfile(fr.outerProfileId);
      fr.holeProfileIds.forEach(addProfile);
    } else if (m.profiles[mid]?.type === 'openPath') {
      c.openPathIds.add(mid);
      addProfile(mid); // a reference/construction line member is just its profile + edges
    }
  }
  for (const l of Object.values(m.links)) {
    if (c.edgeIds.has(l.referenceEdgeId) && c.edgeIds.has(l.dependentEdgeId)) c.linkIds.add(l.id);
  }
  for (const f of Object.values(m.filletLinks ?? {})) {
    if (c.edgeIds.has(f.arcEdgeId) && c.edgeIds.has(f.edge1Id) && c.edgeIds.has(f.edge2Id)) c.filletIds.add(f.id);
  }
  for (const g of Object.values(m.glues)) {
    const a = anchorEdgeId(g.a);
    const b = anchorEdgeId(g.b);
    if (a && b && c.edgeIds.has(a) && c.edgeIds.has(b)) c.glueIds.add(g.id);
  }
  for (const op of Object.values(m.solidOps)) {
    if (c.extrusionIds.has(op.targetId) && op.operatorIds.every((id) => c.extrusionIds.has(id))) c.solidOpIds.add(op.id);
  }
  return c;
};

/**
 * A distilled object definition: the editor's member ids (in the editor model),
 * its object-level variables, and a content hash. The hash covers member
 * geometry (resolved edge coordinates + solid parameters) and variable
 * *identities/formulas/limits/hidden* — variable VALUES are excluded, so a value
 * tweak never rebuilds placements (each keeps its own).
 */
export interface ObjectDefinition {
  memberIds: Id[];
  variables: Variable[];
  name: string;
  hash: string;
}

/** The fixed (un-driven) placement of a member, for the definition hash — so
 *  changing a fixed offset re-syncs, but a variable-driven offset value (a
 *  per-instance concern) does not. */
const fixedPlacement = (m: SceneModel, id: Id): unknown => {
  const pl = m.memberPlacements?.[id];
  if (!pl) return null;
  return [pl.x ?? 0, pl.y ?? 0, pl.z ?? 0, pl.rotation ?? 0];
};

/**
 * A stable geometric fingerprint of one member. Edge coordinates are taken at
 * the member's **base** position (the applied placement offset removed), so a
 * variable-driven offset — a per-instance value — never changes the definition
 * hash (mirrors the revolve rule that variable VALUES are excluded). The fixed
 * placement + bindings ARE part of the definition (bindings ride in the variable
 * snapshot).
 */
/** A member's array (v81) for the definition hash: the axis always, and the
 *  count / spacing only when fixed (a driven value is per instance). */
const arraySnap = (m: SceneModel, id: Id): unknown => {
  const arr = m.memberArrays?.[id];
  if (!arr) return null;
  return {
    ax: arr.axis,
    n: variableFor(m.variables, 'memberArrayCount', id) ? null : arr.count,
    s: variableFor(m.variables, 'memberArraySpacing', id) ? null : arr.spacing,
  };
};

/** A member's tilt (v81) for the definition hash, in its base frame. */
const tiltSnap = (
  m: SceneModel,
  id: Id,
  tilt: NonNullable<Extrusion['tilt']>,
  off: { x: number; y: number; rot: number },
): unknown => {
  const dir = unapplyPoint({ x: 0, y: 0, rot: off.rot }, tilt.axisDir);
  const driven = Object.values(m.variables ?? {}).some((v) => v.bindings.some((b) => b.target === 'memberTilt' && b.memberId === id));
  if (driven) return { ax: dir };
  return { ax: dir, p: unapplyPoint(off, tilt.pivot), pz: tilt.pivotZ, a: tilt.angle, ap: tilt.angleParameterId ?? null };
};

const memberSnap = (m: SceneModel, id: Id): unknown => {
  const off = appliedOffsetOf(m, id);
  const profSnap = (pid: Id): unknown => {
    const p = m.profiles[pid];
    if (!p) return null;
    return p.edgeIds.map((eid) => {
      const e = m.edges[eid];
      return e ? [unapplyPoint(off, e.start), unapplyPoint(off, e.end), e.sweep ?? 0] : null;
    });
  };
  // Member variable IDENTITIES (not values — those are per-instance, like the
  // revolve rule) are part of the definition, so a leg's variable-structure
  // change re-syncs placements.
  const varsSnap = (vars: Record<Id, Variable> | undefined): unknown =>
    vars
      ? Object.values(vars).map((v) => ({ i: v.id, n: v.name, b: v.bindings, e: v.expr ?? null, mn: v.min ?? null, mx: v.max ?? null, h: v.hidden ?? false }))
      : null;
  const ex = m.extrusions[id];
  if (ex) {
    return {
      k: 'ex',
      // A variable-driven height is a per-instance value (like an offset), so it's
      // excluded from the definition hash; a fixed height IS part of the definition.
      h: variableFor(m.variables, 'memberHeight', id) ? null : ex.height,
      t: ex.taperAngle ?? 0,
      b: (ex.baseOffset ?? 0) - off.z,
      o: profSnap(ex.outerProfileId),
      holes: ex.holeProfileIds.map(profSnap),
      mat: ex.materialId ?? null,
      pl: fixedPlacement(m, id),
      // Only when an array exists: a null key would change the hash of every
      // array-free object and re-sync every placed instance stored before v81.
      ...(m.memberArrays?.[id] ? { arr: arraySnap(m, id) } : {}),
      // Only when tilted (v81): the line in the member's base frame; a driven
      // field is a per-instance value, so the tilt keeps its direction only.
      ...(ex.tilt ? { tl: tiltSnap(m, id, ex.tilt, off) } : {}),
      vars: varsSnap(ex.variables),
    };
  }
  const rev = m.revolves[id];
  if (rev) {
    return {
      k: 'rev',
      up: rev.upright ?? false,
      sw: rev.sweepAngle,
      b: (rev.baseOffset ?? 0) - off.z,
      sections: rev.sections.map((s) => ({ p: profSnap(s.profileId), mat: s.materialId ?? null })),
      pl: fixedPlacement(m, id),
      ...(m.memberArrays?.[id] ? { arr: arraySnap(m, id) } : {}),
      vars: varsSnap(rev.variables),
    };
  }
  const fr = m.filledRegions[id];
  if (fr) {
    return { k: 'fr', o: profSnap(fr.outerProfileId), holes: fr.holeProfileIds.map(profSnap), pl: fixedPlacement(m, id) };
  }
  const op = m.profiles[id];
  if (op?.type === 'openPath') {
    return { k: 'op', closed: op.closed ?? false, con: op.construction ?? false, o: profSnap(id) };
  }
  return null;
};

/**
 * Gather the object definition from an editor model. Null when nothing is
 * placeable — callers keep existing instances untouched.
 */
export const collectObjectDefinition = (m: SceneModel, name: string): ObjectDefinition | null => {
  const memberIds = topLevelMemberIds(m);
  if (memberIds.length === 0) return null;
  const variables = Object.values(m.variables ?? {});
  const hash = fnv(
    JSON.stringify({
      members: memberIds.map((id) => memberSnap(m, id)),
      // Reference planes are part of the definition by IDENTITY + axis + whether
      // their offset is driven — the offset VALUE is per-instance (drivable like a
      // link distance), so a datum move never rebuilds placements.
      planes: Object.values(m.referencePlanes ?? {}).map((p) => ({
        i: p.id,
        n: p.name,
        ax: p.normal,
        d: !!(p.offsetVariable || p.offsetParameterId),
      })),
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
  return { memberIds, variables, name, hash };
};

/**
 * Deep-copy the closure of `def.memberIds` from `src` into `dst` under fresh
 * ids, returning the member id map (editor id → placed id). Members stay **live**
 * (v56 phase 3): each member keeps its own variables and the internal
 * links/fillets that drive them (edge + owner refs remapped), so a placed leg
 * keeps its parametric radius and can be aliased by an object variable. Only refs
 * that would dangle across models are dropped: revolve `source` (the object
 * governs re-sync) and global-**parameter** refs on edges/links/fillets (they
 * fall back to the solved fixed value). Materials are carried by id (deduped).
 * Mirrors `buildInstance`'s remap but crosses models.
 */
interface CloneMaps {
  memberMap: Record<Id, Id>;
  linkMap: Map<Id, Id>;
  filletMap: Map<Id, Id>;
  edgeMap: Map<Id, Id>;
}

const cloneMembersInto = (src: SceneModel, dst: SceneModel, c: Closure, groupId: Id): CloneMaps => {
  const edgeMap = new Map<Id, Id>();
  const profileMap = new Map<Id, Id>();
  const exMap = new Map<Id, Id>();
  const revMap = new Map<Id, Id>();
  const frMap = new Map<Id, Id>();
  const linkMap = new Map<Id, Id>();
  const filletMap = new Map<Id, Id>();
  for (const id of c.edgeIds) edgeMap.set(id, makeId('edge'));
  for (const id of c.profileIds) profileMap.set(id, makeId('profile'));
  for (const id of c.extrusionIds) exMap.set(id, makeId('extrusion'));
  for (const id of c.revolveIds) revMap.set(id, makeId('revolve'));
  for (const id of c.filledRegionIds) frMap.set(id, makeId('fillregion'));
  const remapOwner = (ownerId: Id | undefined): Id | undefined =>
    ownerId === undefined ? undefined : revMap.get(ownerId) ?? exMap.get(ownerId);

  // A material new to the target comes with its texture image.
  const seeded: SceneModel['materials'][Id][] = [];
  for (const mid of c.materialIds) {
    const mat = src.materials[mid];
    if (mat && !dst.materials[mid]) seeded.push((dst.materials[mid] = cloneData(mat)));
  }
  adoptMaterialTextures(dst, src.textures, seeded);
  for (const oid of c.edgeIds) {
    const e = src.edges[oid];
    if (!e) continue;
    const ne = cloneData(e);
    ne.id = edgeMap.get(oid)!;
    if (ne.profileId) ne.profileId = profileMap.get(ne.profileId) ?? ne.profileId;
    // radiusParameterId/sweepParameterId carry through unchanged: parameters
    // are project-global (v58), so the same id resolves correctly in the
    // target model too — this used to `delete` them ("would dangle") before
    // parameters left per-Space isolation.
    dst.edges[ne.id] = ne;
  }
  for (const oid of c.profileIds) {
    const p = src.profiles[oid];
    if (!p) continue;
    const np = cloneData(p);
    np.id = profileMap.get(oid)!;
    np.edgeIds = np.edgeIds.map((id) => edgeMap.get(id) ?? id);
    dst.profiles[np.id] = np;
  }
  for (const oid of c.extrusionIds) {
    const ex = src.extrusions[oid];
    const nx = cloneData(ex);
    nx.id = exMap.get(oid)!;
    nx.outerProfileId = profileMap.get(nx.outerProfileId) ?? nx.outerProfileId;
    nx.holeProfileIds = nx.holeProfileIds.map((id) => profileMap.get(id) ?? id);
    // heightParameterId carries through unchanged (project-global parameters, v58).
    dst.extrusions[nx.id] = nx; // keeps `.variables` — remapped after links/fillets
  }
  for (const oid of c.revolveIds) {
    const r = src.revolves[oid];
    const nr = cloneData(r);
    nr.id = revMap.get(oid)!;
    nr.sections = nr.sections.map((s) => ({ ...s, profileId: profileMap.get(s.profileId) ?? s.profileId }));
    delete nr.source; // the object governs re-sync, not the leg editor
    // sweepAngleParameterId carries through unchanged (project-global parameters, v58).
    dst.revolves[nr.id] = nr; // keeps `.variables` — remapped after links/fillets
  }
  for (const oid of c.filledRegionIds) {
    const fr = src.filledRegions[oid];
    const nfr = cloneData(fr);
    nfr.id = frMap.get(oid)!;
    nfr.outerProfileId = profileMap.get(nfr.outerProfileId) ?? nfr.outerProfileId;
    nfr.holeProfileIds = nfr.holeProfileIds.map((id) => profileMap.get(id) ?? id);
    dst.filledRegions[nfr.id] = nfr;
  }
  for (const oid of c.linkIds) {
    const l = src.links[oid];
    const nl = cloneData(l);
    nl.id = makeId('link');
    linkMap.set(oid, nl.id);
    nl.referenceEdgeId = edgeMap.get(l.referenceEdgeId)!;
    nl.dependentEdgeId = edgeMap.get(l.dependentEdgeId)!;
    // distanceParameterId carries through unchanged (project-global parameters, v58).
    // Re-home the distance driver: a member-owned variable follows its placed
    // member; a MODEL-scoped one (an object variable driving the link directly)
    // now lives on the placed group, so the solver resolves it live per instance.
    if (nl.distanceVariable) {
      const ownerId = nl.distanceVariable.ownerId;
      const varId = nl.distanceVariable.varId;
      if (ownerId === undefined) nl.distanceVariable = { ownerId: groupId, varId };
      else {
        const owner = remapOwner(ownerId);
        if (owner) nl.distanceVariable = { ownerId: owner, varId };
        else delete nl.distanceVariable; // owner member didn't carry → fixed fallback
      }
    }
    dst.links[nl.id] = nl;
  }
  for (const oid of c.filletIds) {
    const f = src.filletLinks[oid];
    const nf = cloneData(f);
    nf.id = makeId('fillet');
    filletMap.set(oid, nf.id);
    nf.arcEdgeId = edgeMap.get(f.arcEdgeId)!;
    nf.edge1Id = edgeMap.get(f.edge1Id)!;
    nf.edge2Id = edgeMap.get(f.edge2Id)!;
    // radiusParameterId carries through unchanged (project-global parameters, v58).
    if (nf.radiusVariable) {
      const ownerId = nf.radiusVariable.ownerId;
      const varId = nf.radiusVariable.varId;
      if (ownerId === undefined) nf.radiusVariable = { ownerId: groupId, varId };
      else {
        const owner = remapOwner(ownerId);
        if (owner) nf.radiusVariable = { ownerId: owner, varId };
        else delete nf.radiusVariable;
      }
    }
    (dst.filletLinks ??= {})[nf.id] = nf;
  }

  // Remap each carried member's own variable bindings onto the placed link /
  // fillet / edge ids (the geometry those variables drive was cloned above).
  const remapVarBindings = (variables: Record<Id, Variable> | undefined): void => {
    for (const v of Object.values(variables ?? {})) {
      v.bindings = v.bindings.flatMap((b): VariableTarget[] => {
        if (b.target === 'linkDistance') {
          const n = linkMap.get(b.linkId);
          return n ? [{ target: 'linkDistance', linkId: n }] : [];
        }
        if (b.target === 'filletRadius') {
          const n = filletMap.get(b.filletId);
          return n ? [{ target: 'filletRadius', filletId: n }] : [];
        }
        if (b.target === 'arcRadius' || b.target === 'arcSweep') {
          const n = edgeMap.get(b.edgeId);
          return n ? [{ target: b.target, edgeId: n }] : [];
        }
        return [b]; // sectionRadius (index stable), height, sweepAngle — carry as-is
      });
    }
  };
  for (const nid of exMap.values()) remapVarBindings(dst.extrusions[nid]?.variables);
  for (const nid of revMap.values()) remapVarBindings(dst.revolves[nid]?.variables);
  for (const oid of c.glueIds) {
    const g = src.glues[oid];
    const ng = cloneData(g);
    ng.id = makeId('glue');
    if (ng.a.kind === 'edge' || ng.a.kind === 'vertex') ng.a.edgeId = edgeMap.get(ng.a.edgeId)!;
    if (ng.b.kind === 'edge' || ng.b.kind === 'vertex') ng.b.edgeId = edgeMap.get(ng.b.edgeId)!;
    dst.glues[ng.id] = ng;
  }
  for (const oid of c.solidOpIds) {
    const op = src.solidOps[oid];
    const no = cloneData(op);
    no.id = makeId('solidop');
    no.targetId = exMap.get(op.targetId)!;
    no.operatorIds = op.operatorIds.map((id) => exMap.get(id)!);
    dst.solidOps[no.id] = no;
  }

  const memberMap: Record<Id, Id> = {};
  for (const id of c.memberIds) {
    // Open-path members ARE profiles, so they remap through profileMap.
    const nid = exMap.get(id) ?? revMap.get(id) ?? frMap.get(id) ?? profileMap.get(id);
    if (nid) memberMap[id] = nid;
  }
  return { memberMap, linkMap, filletMap, edgeMap };
};

/** Remap an object variable's binding onto the placed geometry: member targets
 *  through `memberMap`, and a `linkDistance` / `filletRadius` / `arc*` target
 *  (an object variable driving an edge link, e.g. a reference-line distance)
 *  through the placed link / fillet / edge ids. A binding whose target didn't
 *  carry is dropped, but the variable itself always stays. */
const remapBinding = (b: VariableTarget, maps: CloneMaps): VariableTarget[] => {
  switch (b.target) {
    case 'memberOffsetX':
    case 'memberOffsetY':
    case 'memberOffsetZ':
    case 'memberRotation':
    case 'memberHeight':
    case 'memberArrayCount':
    case 'memberArraySpacing':
    case 'memberVertex':
    case 'memberTilt':
    case 'memberVariable': {
      const nid = maps.memberMap[b.memberId];
      return nid ? [{ ...b, memberId: nid }] : [];
    }
    case 'linkDistance': {
      const n = maps.linkMap.get(b.linkId);
      return n ? [{ target: 'linkDistance', linkId: n }] : [];
    }
    case 'filletRadius': {
      const n = maps.filletMap.get(b.filletId);
      return n ? [{ target: 'filletRadius', filletId: n }] : [];
    }
    case 'arcRadius':
    case 'arcSweep': {
      const n = maps.edgeMap.get(b.edgeId);
      return n ? [{ target: b.target, edgeId: n }] : [];
    }
    case 'planeOffset':
      // Reference planes stay editor-scoped in v1 (they aren't carried onto placed
      // objects — a placed instance is driven by the carried variable, not the
      // datum), so a `planeOffset` binding is dropped; the variable itself keeps
      // its member bindings and still positions the placed members live.
      return [];
    default:
      return [b];
  }
};

/** Carry the object-level variables onto a placed instance: bindings remap onto
 *  the placed geometry, and an existing instance's own values are preserved
 *  across a re-sync (matched by variable id). */
const carryVariables = (
  vars: Variable[],
  maps: CloneMaps,
  prior: Record<Id, number>,
): Record<Id, Variable> | undefined => {
  if (vars.length === 0) return undefined;
  const out: Record<Id, Variable> = {};
  for (const src of vars) {
    const v = cloneData(src);
    v.bindings = v.bindings.flatMap((b) => remapBinding(b, maps));
    if (prior[v.id] !== undefined) v.value = prior[v.id];
    out[v.id] = v;
  }
  return out;
};

/** Carry member placement offsets onto the placed members (remapping the key +
 *  keeping `applied*` so the already-baked geometry isn't offset twice). */
const carryPlacements = (src: SceneModel, dst: SceneModel, memberMap: Record<Id, Id>): void => {
  for (const [oldId, pl] of Object.entries(src.memberPlacements ?? {})) {
    const nid = memberMap[oldId];
    if (!nid) continue;
    (dst.memberPlacements ??= {})[nid] = { ...cloneData(pl), memberId: nid };
  }
};

/** Carry member arrays (v81) onto the placed members, keyed by the new ids. */
const carryArrays = (src: SceneModel, dst: SceneModel, memberMap: Record<Id, Id>): void => {
  for (const [oldId, arr] of Object.entries(src.memberArrays ?? {})) {
    const nid = memberMap[oldId];
    if (!nid) continue;
    (dst.memberArrays ??= {})[nid] = { ...cloneData(arr), memberId: nid };
  }
};

/**
 * Mint a definition into `dst` for a placed object: clone the members, build a
 * fresh {@link ComponentDef}, and carry the object variables. Returns the new
 * def id + carried variables; the caller owns the {@link Group} record (so
 * `placeObject` sets the transform and `syncPlacedObjects` preserves it).
 */
export const buildObjectInstance = (
  dst: SceneModel,
  src: SceneModel,
  def: ObjectDefinition,
  groupId: Id,
  prior: Record<Id, number>,
): { defId: Id; variables?: Record<Id, Variable> } => {
  const closure = buildClosure(src, def.memberIds);
  const maps = cloneMembersInto(src, dst, closure, groupId);
  const defId = makeId('def');
  dst.componentDefs[defId] = {
    id: defId,
    name: def.name,
    memberIds: def.memberIds.map((id) => maps.memberMap[id]).filter(Boolean),
  };
  carryPlacements(src, dst, maps.memberMap);
  carryArrays(src, dst, maps.memberMap);
  const variables = carryVariables(def.variables, maps, prior);
  return { defId, ...(variables ? { variables } : {}) };
};

/**
 * The revision of an opening type taken from an editor model (v81). Placed
 * objects keep their own variable values, so the definition hash leaves values
 * and material content out; an opening type's snapshot is the only carrier of
 * both, so its revision adds every plain variable value (object and member
 * level) and the content of every material the members use. The same string
 * keys the opening evaluation cache and the 3D body key.
 */
export const openingTypeRevision = (editorModel: SceneModel, od: ObjectDefinition): string => {
  const plain = (vars: Record<Id, Variable> | undefined): [Id, number][] =>
    Object.values(vars ?? {})
      .filter((v) => !v.expr)
      .map((v) => [v.id, v.value]);
  const memberVars = od.memberIds.flatMap((id) =>
    plain(editorModel.extrusions[id]?.variables ?? editorModel.revolves[id]?.variables),
  );
  const mats = [...buildClosure(editorModel, od.memberIds).materialIds]
    .sort()
    .map((mid) => editorModel.materials[mid] ?? null);
  return fnv(od.hash + JSON.stringify({ v: plain(editorModel.variables), mv: memberVars, mats }));
};

/**
 * Snapshot an object editor model as an opening object type (v81): an
 * otherwise empty model holding ONE placed object at identity (a {@link Group}
 * whose variables drive its members' links, offsets and heights), plus the
 * opening type revision it was taken at ({@link openingTypeRevision}). The editor's own copies of the members'
 * materials win over the empty model's seeded defaults, so an edited material
 * reaches the type. Null when the editor holds nothing placeable.
 */
export const snapshotObjectType = (
  editorModel: SceneModel,
  name: string,
): { rev: string; def: SceneModel } | null => {
  const od = collectObjectDefinition(editorModel, name);
  if (!od) return null;
  const def = emptyModel();
  const gid = makeId('group');
  const { defId, variables } = buildObjectInstance(def, editorModel, od, gid, {});
  for (const mid of buildClosure(editorModel, od.memberIds).materialIds) {
    const mat = editorModel.materials[mid];
    if (mat) def.materials[mid] = cloneData(mat);
  }
  // A type's snapshot keeps colours only: its nested model is saved inline, so it holds no images.
  for (const mat of Object.values(def.materials)) delete mat.texture;
  def.textures = {};
  def.groups[gid] = {
    id: gid,
    name,
    transform: { position: [0, 0], rotation: 0 },
    defId,
    ...(variables ? { variables } : {}),
  };
  return { rev: openingTypeRevision(editorModel, od), def };
};

/**
 * What a placed object carries from its type (v90): category, plan symbol
 * and whether it mounts on a wall. Absent fields stay absent.
 */
export const objectTypeFields = (o: SpaceObject | undefined): Pick<Group, 'category' | 'planSymbol' | 'wallMount'> => ({
  ...(o?.category ? { category: o.category } : {}),
  ...(o?.planSymbol ? { planSymbol: cloneData(o.planSymbol) } : {}),
  ...(o?.wallMount ? { wallMount: true } : {}),
});

const typeFieldsKey = (f: Pick<Group, 'category' | 'planSymbol' | 'wallMount'>): string =>
  JSON.stringify([f.category ?? null, f.planSymbol ?? null, !!f.wallMount]);

/** Write a type's fields onto a placed object; one that no longer mounts on a wall comes free. */
const applyTypeFields = (g: Group, o: SpaceObject | undefined): void => {
  delete g.category;
  delete g.planSymbol;
  delete g.wallMount;
  Object.assign(g, objectTypeFields(o));
  if (!g.wallMount) delete g.wallHost;
};

/** Tear out a placed object's minted geometry + its def ahead of a rebuild. The
 *  Group record itself (transform, properties, variable values) is kept. */
const removeObjectInstanceGuts = (m: SceneModel, defId: Id): void => {
  const def = m.componentDefs[defId];
  if (!def) return;
  const c = buildClosure(m, def.memberIds);
  for (const id of c.memberIds) delete m.memberPlacements?.[id];
  for (const id of c.memberIds) delete m.memberArrays?.[id];
  for (const id of c.edgeIds) delete m.edges[id];
  for (const id of c.profileIds) delete m.profiles[id];
  for (const id of c.extrusionIds) delete m.extrusions[id];
  for (const id of c.revolveIds) delete m.revolves[id];
  for (const id of c.filledRegionIds) delete m.filledRegions[id];
  for (const id of c.linkIds) delete m.links[id];
  for (const id of c.filletIds) delete m.filletLinks?.[id];
  for (const id of c.glueIds) delete m.glues[id];
  for (const id of c.solidOpIds) delete m.solidOps[id];
  delete m.componentDefs[defId];
};

type ObjectSpaceSlice = Pick<
  AppState,
  | 'addObjectSpace'
  | 'setSpaceObjectTarget'
  | 'placeObject'
  | 'syncPlacedObjects'
  | 'setMemberOffset'
  | 'setMemberArray'
  | 'addReferencePlane'
  | 'setReferencePlaneOffset'
  | 'assignPlaneParameter'
  | 'renameReferencePlane'
  | 'removeReferencePlane'
  | 'objectSketchPlane'
  | 'setObjectSketchPlane'
  | 'selectPlane'
  | 'linkMemberToDatum'
  | 'beginDatumLink'
  | 'cancelDatumLink'
  | 'datumLinkSource'
  | 'datumTool'
  | 'startDatumTool'
  | 'setDatumToolCursor'
  | 'datumToolClick'
  | 'cancelDatumTool'
  | 'objectMemberFocus'
  | 'focusObjectMember'
  | 'exitObjectMemberFocus'
>;

export const createObjectSpaceSlice: StoreSlice<ObjectSpaceSlice> = (set, get, commit) => ({
  // Transient view state — the object editor's 2D sketch plane (not modelled,
  // not undoable, reset on space swap by clearedTransient).
  // With view tiles it is the plane of the live 2D tile: setting it turns that
  // tile (reconcileTiles keeps the live tile's item in step), and focusing
  // another tile brings its plane back here (tiles.ts mirror2d).
  objectSketchPlane: 'top',
  setObjectSketchPlane: (plane) => set({ objectSketchPlane: plane }),

  // Focused-member editing (v60) — transient, same reset story as objectSketchPlane
  // above. Focusing also selects the member (so the existing Placement/Variable
  // sections track it) and forces Top, since a member's profile is plan-XY only.
  objectMemberFocus: null,
  focusObjectMember: (memberId, kind) => {
    const state = get();
    if (!state.spaces[state.activeSpaceId]?.object) return;
    set({
      ...clearedSelection(),
      selectedExtrusionId: kind === 'extrusion' ? memberId : null,
      selectedFilledRegionId: kind === 'filledRegion' ? memberId : null,
      objectMemberFocus: { memberId, kind },
      ...freeformStandDown(state),
      objectSketchPlane: 'top',
    });
  },
  exitObjectMemberFocus: () => set({ objectMemberFocus: null }),

  selectPlane: (planeId) => set({ ...clearedSelection(), selectedPlaneId: planeId }),

  // The Datum tool: draw a datum as a line (two clicks in a Top / Front / Side /
  // Left tile). Object editors only: datums live in the editor's model.
  datumTool: null,
  startDatumTool: () => {
    if (!get().spaces[get().activeSpaceId]?.object) return;
    set({
      datumTool: { a: null, cursor: null, plane: null },
      datumLinkSource: null,
      palette: null,
      hover: null,
      ...clearedSelection(),
    });
  },
  setDatumToolCursor: (point, plane) => {
    const tool = get().datumTool;
    if (!tool) return;
    // Before the first click the cursor just follows the tile it is over.
    if (tool.a === null) set({ datumTool: { a: null, cursor: point, plane } });
    else if (tool.plane === plane) set({ datumTool: { ...tool, cursor: point } });
  },
  datumToolClick: (point, plane) => {
    const tool = get().datumTool;
    if (!tool) return null;
    // First click, or a click in another tile: (re)start the line there.
    if (tool.a === null || tool.plane !== plane) {
      set({ datumTool: { a: point, cursor: point, plane } });
      return null;
    }
    const { normal, offset } = datumFromLine(plane, tool.a, point);
    const id = get().addReferencePlane(normal, offset);
    // Stay armed for the next datum; the one just drawn shows selected in every view.
    set({ datumTool: { a: null, cursor: point, plane }, ...(id ? { selectedPlaneId: id } : {}) });
    return id;
  },
  cancelDatumTool: () => set({ datumTool: null }),

  datumLinkSource: null,
  beginDatumLink: (planeId) => {
    if (!get().model.referencePlanes?.[planeId]) return;
    set({ datumLinkSource: planeId, palette: null });
    get().setNotice('Click a member’s top or bottom in the elevation to link it to this datum.');
  },
  cancelDatumLink: () => set({ datumLinkSource: null }),

  // Link a member's face to a datum: one object variable drives BOTH the datum's
  // offset and the member, so the face sits on the datum and follows it. A BOTTOM
  // face drives `memberOffsetZ` (the base sits on the datum); a TOP face drives an
  // extrusion's `memberHeight` (it grows so its top reaches the datum — exact when
  // the member is authored at Z base 0, the object-editor default). If the datum is
  // Fixed, a driver variable is minted (named after the datum, seeded at its offset).
  // Re-linking the same face hands the slot over. Its value is then editable — and
  // reference a parameter or variable — from the datum's Fixed/Parameters/Variables
  // offset control, exactly like a plan link's distance.
  linkMemberToDatum: (memberId, face, planeId) => {
    const m0 = get().model;
    if (!m0.referencePlanes?.[planeId]) return;
    const isEx = !!m0.extrusions[memberId];
    if (!isEx && !m0.revolves[memberId] && !m0.filledRegions[memberId]) return;
    const target: VariableTarget =
      face === 'top' && isEx ? { target: 'memberHeight', memberId } : { target: 'memberOffsetZ', memberId };
    commit((m) => {
      const plane = m.referencePlanes![planeId];
      let varId = plane.offsetVariable?.varId;
      if (!varId || !m.variables?.[varId]) {
        varId = makeId('var');
        const seed = resolvedPlaneOffset(m, plane);
        (m.variables ??= {})[varId] = {
          id: varId,
          name: plane.name,
          value: Math.round(seed * 100) / 100,
          unit: 'mm',
          bindings: [{ target: 'planeOffset', planeId }],
        };
        plane.offsetVariable = { varId };
      }
      // Hand this member's Z/height slot over to the datum variable (one per slot).
      for (const other of Object.values(m.variables!)) {
        other.bindings = other.bindings.filter(
          (b) => !(b.target === target.target && 'memberId' in b && b.memberId === memberId),
        );
      }
      const v = m.variables![varId];
      if (!v.bindings.some((b) => b.target === target.target && 'memberId' in b && b.memberId === memberId)) {
        v.bindings.push(target);
      }
      return m;
    });
    set({ datumLinkSource: null });
  },

  addObjectSpace: () => {
    const source = get().activeSpaceId; // the Space "Place Object" will default to
    const count = Object.values(get().spaces).filter((s) => s.object).length + 1;
    const id = get().addSpace(`Object ${count}`, '2d3d');
    const { spaces } = get();
    // The new editor opens on its four views (Top, Front, Left, 3D): `addSpace`
    // gave it a plain Space's tiles before it was marked an object.
    const tiles = objectEditorTiles();
    set({
      spaces: {
        ...spaces,
        [id]: { ...spaces[id], object: { targetSpaceId: source } },
      },
      tiles,
      viewportLayout: classifyLayout(tiles),
      pendingTileCameras: {},
      objectSketchPlane: 'top',
    });
    // The new editor opens on its origin: frame each 2D view once its canvas
    // has drawn (two frames, as a new sheet template does).
    if (typeof requestAnimationFrame === 'function')
      requestAnimationFrame(() => requestAnimationFrame(() => requestFit('2d')));
    return id;
  },

  setSpaceObjectTarget: (spaceId, targetSpaceId) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space?.object || !spaces[targetSpaceId] || targetSpaceId === spaceId) return;
    set({
      spaces: {
        ...spaces,
        [spaceId]: { ...space, object: { ...space.object, targetSpaceId } },
      },
    });
  },

  // Set a member's fixed placement offset on one axis (mm; rotation in degrees).
  // Takes effect unless a variable drives that axis (the variable wins); the
  // reposition pass in commit() re-applies it. Clears an all-zero record.
  setMemberOffset: (memberId, axis, value) => {
    if (!Number.isFinite(value)) return;
    commit((m) => {
      if (!m.extrusions[memberId] && !m.revolves[memberId] && !m.filledRegions[memberId]) return m;
      const pl: MemberPlacement = (m.memberPlacements ??= {})[memberId] ?? { memberId };
      pl[axis] = value;
      m.memberPlacements[memberId] = pl;
      return m;
    });
  },

  // Give a member an array of copies, change it, or (null) remove it with the
  // bindings that drove its count and spacing (v81). The fixed count is kept a
  // whole number >= 0; a bound variable wins over the fixed values.
  setMemberArray: (memberId, patch) => {
    commit((m) => {
      if (!m.extrusions[memberId] && !m.revolves[memberId] && !m.filledRegions[memberId]) return m;
      if (patch === null) {
        if (!m.memberArrays?.[memberId]) return m;
        delete m.memberArrays[memberId];
        if (Object.keys(m.memberArrays).length === 0) delete m.memberArrays;
        const strip = (table?: Record<Id, Variable>): void => {
          for (const v of Object.values(table ?? {}))
            v.bindings = v.bindings.filter(
              (b) => !((b.target === 'memberArrayCount' || b.target === 'memberArraySpacing') && b.memberId === memberId),
            );
        };
        strip(m.variables);
        for (const g of Object.values(m.groups)) strip(g.variables);
        return m;
      }
      const cur: MemberArray = m.memberArrays?.[memberId] ?? { memberId, axis: 'x', count: 2, spacing: 500 };
      const next: MemberArray = { ...cur };
      if (patch.axis) next.axis = patch.axis;
      if (patch.count !== undefined && Number.isFinite(patch.count)) next.count = Math.max(0, Math.round(patch.count));
      if (patch.spacing !== undefined && Number.isFinite(patch.spacing)) next.spacing = patch.spacing;
      (m.memberArrays ??= {})[memberId] = next;
      return m;
    });
  },

  // Add an axis-aligned reference plane (a datum) to the active object editor.
  // `offset` is its position along the normal (mm). The name defaults to a
  // per-axis label ("Datum 1" …). Returns the new id.
  addReferencePlane: (normal, offset, name) => {
    if (!Number.isFinite(offset)) return null;
    const id = makeId('plane');
    const count = Object.keys(get().model.referencePlanes ?? {}).length + 1;
    commit((m) => {
      (m.referencePlanes ??= {})[id] = { id, name: name?.trim() || `Datum ${count}`, normal, offset };
      return m;
    });
    return id;
  },

  // Set a plane's fixed offset. No effect while a variable drives it (the
  // variable wins, exactly like a link distance) — unbind first to type a value.
  setReferencePlaneOffset: (planeId, offset) => {
    if (!Number.isFinite(offset)) return;
    commit((m) => {
      const p = m.referencePlanes?.[planeId];
      if (p && !p.offsetVariable) p.offset = offset;
      return m;
    });
  },

  // Drive a datum's offset by a global parameter (variable > parameter > fixed).
  assignPlaneParameter: (planeId, parameterId) => {
    commit((m) => {
      const p = m.referencePlanes?.[planeId];
      if (!p) return m;
      if (parameterId && m.parameters[parameterId]) p.offsetParameterId = parameterId;
      else delete p.offsetParameterId;
      return m;
    });
  },

  renameReferencePlane: (planeId, name) => {
    const t = name.trim();
    if (!t) return;
    commit((m) => {
      const p = m.referencePlanes?.[planeId];
      if (p) p.name = t;
      return m;
    });
  },

  // Delete a plane and drop any `planeOffset` binding that drove it (in the
  // model's own table or any placed group's), so no variable dangles.
  removeReferencePlane: (planeId) => {
    commit((m) => {
      if (!m.referencePlanes?.[planeId]) return m;
      delete m.referencePlanes[planeId];
      if (Object.keys(m.referencePlanes).length === 0) delete m.referencePlanes;
      const strip = (table?: Record<Id, Variable>): void => {
        for (const v of Object.values(table ?? {})) {
          v.bindings = v.bindings.filter((b) => !(b.target === 'planeOffset' && b.planeId === planeId));
        }
      };
      strip(m.variables);
      for (const g of Object.values(m.groups)) strip(g.variables);
      return m;
    });
  },

  placeObject: (fromSpaceId) => {
    const { spaces, activeSpaceId, spaceOrder, inactiveSpaceData } = get();
    // Two entry points: from inside the editor (no arg — resolve + switch to
    // the target Space, the original flow), or the Place tool (fromSpaceId —
    // a PARKED editor's object drops into the ACTIVE Space, no switching).
    const editorId = fromSpaceId ?? activeSpaceId;
    const space = spaces[editorId];
    if (!space?.object) return null;
    const objectModel = editorId === activeSpaceId ? get().model : inactiveSpaceData[editorId]?.model;
    if (!objectModel) return null;
    const def = collectObjectDefinition(objectModel, space.name);
    if (!def) {
      get().setNotice('Nothing to place — draw a slab or place a revolve in this object editor first.');
      return null;
    }

    if (editorId !== activeSpaceId) {
      // Place tool: the active Space is the target — refuse inside an editor
      // (objects don't nest into editors; place into a model Space instead).
      if (spaces[activeSpaceId]?.revolve || spaces[activeSpaceId]?.object || spaces[activeSpaceId]?.profile) {
        get().setNotice('Switch to a model space to place an object.');
        return null;
      }
    } else {
      // Resolve the target Space: the configured one, else the first other
      // non-editor Space (preferring 2D+3D so the placed object is visible).
      let targetId = space.object.targetSpaceId;
      if (!targetId || targetId === activeSpaceId || !spaces[targetId]) {
        const eligible = (sid: Id) => sid !== activeSpaceId && !spaces[sid]?.revolve && !spaces[sid]?.object && !spaces[sid]?.profile;
        targetId = spaceOrder.find((sid) => eligible(sid) && spaces[sid]?.kind === '2d3d') ?? spaceOrder.find(eligible);
      }
      if (!targetId) {
        get().setNotice('No target space to place into — add one in the Spaces panel.');
        return null;
      }
      get().switchSpace(targetId);
    }
    const gid = makeId('group'); // minted up front so link drivers can re-home to it
    const levelId = get().activeLevelId;
    // The object lands at the origin and the caller's drag (or catalog drop)
    // places it, so a wall-mount type hosts on that commit, never on this one.
    const typeFields = objectTypeFields(space.object);
    commit((m) => {
      const { defId, variables } = buildObjectInstance(m, objectModel, def, gid, {});
      m.groups[gid] = {
        id: gid,
        name: def.name,
        transform: { position: [0, 0], rotation: 0 },
        // Placed on the storey in view: it shows there and hosts on its walls.
        ...(levelId !== LEVEL_0_ID && m.levels[levelId] ? { levelId } : {}),
        defId,
        ...(variables ? { variables } : {}),
        source: { spaceId: editorId, rev: def.hash },
        ...typeFields,
        // The Object tool card's basics, like every other new element.
        ...newElementLayer({ toolDefaults: get().toolDefaults, model: m }),
        ...withReno(get().workingRenovationStatus ?? 'existing'),
        // Drawn whole on a cut plan until set otherwise (Dev Note 54795db2);
        // a type with its own plan symbol draws the symbol, so it takes none.
        ...(drawsPlanSymbol(typeFields) ? {} : newPlanDisplay(get())),
      };
      return m;
    }, undefined, { unhosted: [gid] });
    get().selectGroup(gid);
    return gid;
  },

  // Re-sync every placed object in the ACTIVE model whose editor definition
  // changed (v56). Runs on space switch; one undoable commit covers all stale
  // instances. Instances keep their transform, properties, and variable values;
  // members + object variables rebuild from the editor.
  syncPlacedObjects: () => {
    const { model, spaces, inactiveSpaceData } = get();
    // A revolve editor's model + sweep, for RECURSIVE collection: an object's
    // revolve legs are first brought current from THEIR editors, so editing a leg
    // then jumping straight to the model space still cascades to placed objects
    // (the object editor need not be re-entered).
    const revEditorFor = (sid: Id) =>
      spaces[sid]?.revolve && inactiveSpaceData[sid]?.model
        ? { model: inactiveSpaceData[sid].model, sweepAngleDeg: spaces[sid].revolve!.sweepAngleDeg }
        : undefined;
    // A recursively-synced clone of an object editor model (legs brought current)
    // — used for BOTH the definition hash and the rebuild, so they agree.
    const synced: Record<Id, SceneModel | null> = {};
    const syncedModelFor = (sid: Id): SceneModel | null => {
      if (!(sid in synced)) {
        const em = spaces[sid]?.object ? inactiveSpaceData[sid]?.model : undefined;
        if (!em) synced[sid] = null;
        else {
          const clone = cloneData(em);
          syncRevolvesIn(clone, revEditorFor);
          synced[sid] = clone;
        }
      }
      return synced[sid];
    };
    const defs: Record<Id, ObjectDefinition | null> = {};
    const defFor = (sid: Id): ObjectDefinition | null => {
      if (!(sid in defs)) {
        const em = syncedModelFor(sid);
        defs[sid] = em ? collectObjectDefinition(em, spaces[sid].name) : null;
      }
      return defs[sid];
    };
    const stale = Object.values(model.groups).filter((g) => {
      if (!g.source) return false;
      const def = defFor(g.source.spaceId);
      return !!def && def.hash !== g.source.rev;
    });
    // Category, plan symbol and wall mount live on the type's Space (v90), outside
    // the definition hash: a placed object whose copy differs takes the type's.
    const retyped = Object.values(model.groups).filter(
      (g) => g.source && spaces[g.source.spaceId]?.object && typeFieldsKey(g) !== typeFieldsKey(objectTypeFields(spaces[g.source.spaceId].object)),
    );
    if (stale.length === 0 && retyped.length === 0) return;

    commit((m) => {
      for (const g0 of retyped) {
        const g = m.groups[g0.id];
        if (g?.source) applyTypeFields(g, spaces[g.source.spaceId]?.object);
      }
      for (const g0 of stale) {
        const g = m.groups[g0.id];
        if (!g?.source) continue;
        const editorModel = syncedModelFor(g.source.spaceId);
        const def = defFor(g.source.spaceId);
        if (!editorModel || !def) continue;
        const prior: Record<Id, number> = {};
        for (const v of Object.values(g.variables ?? {})) prior[v.id] = v.value;
        // Preserve per-instance MEMBER variable values across the rebuild, keyed
        // by (member position, varId) — member ids are reminted, but the member
        // order is stable (editor creation order). Aliased values are also
        // re-derived by the propagate pass, so this covers instance-edited ones.
        const oldMembers = m.componentDefs[g.defId]?.memberIds ?? [];
        const memberPrior = oldMembers.map((mid) => {
          const rec = m.revolves[mid] ?? m.extrusions[mid];
          const out: Record<Id, number> = {};
          for (const v of Object.values(rec?.variables ?? {})) out[v.id] = v.value;
          return out;
        });
        removeObjectInstanceGuts(m, g.defId);
        const { defId, variables } = buildObjectInstance(m, editorModel, def, g.id, prior);
        g.defId = defId;
        if (variables) g.variables = variables;
        else delete g.variables;
        g.source = { spaceId: g.source.spaceId, rev: def.hash };
        m.componentDefs[defId].memberIds.forEach((mid, i) => {
          const rec = m.revolves[mid] ?? m.extrusions[mid];
          const prev = memberPrior[i];
          if (!rec?.variables || !prev) return;
          for (const [vid, val] of Object.entries(prev)) {
            const mv = rec.variables[vid];
            if (mv && !mv.expr) mv.value = val;
          }
        });
      }
      return m;
    });
  },
});
