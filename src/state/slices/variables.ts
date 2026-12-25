/**
 * Variables slice (v46, reworked v48): CRUD + binding management for the named
 * scalars that drive solids. Two scopes share one shape:
 *  - a **placed solid** ({@link VariableOwner} kind revolve/extrusion) — the
 *    per-instance set carried by placement/paste;
 *  - the **model itself** (kind 'model') — a revolve editor's own table, local
 *    to the whole editor so one variable can drive several items.
 * All edits commit (undoable); driven bodies re-derive on the next mesh pass
 * (the parameter propagation pattern — only link distances involve the solver,
 * via the link back-ref).
 */
import { uniqueIfDiverged } from '@core/sharedDefs';
import {
  makeId,
  variableFor,
  bindingMatches,
  linkDistance,
  filletRadius,
  compileExpr,
  wouldVariableCycle,
  effectiveVariableValue,
  memberOffsetValues,
  memberShapeKey,
  resolvedPlaneOffset,
  type Id,
  type SceneModel,
  type Variable,
  type VariableTarget,
} from '@core/index';
import { isArc, arcRadius, sweepForRadius } from '@core/index';
import { slabTypeOf } from '@core/slabs';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

/** Where a variable lives: on one placed solid, a placed object (group), or the
 *  model (editor) itself. */
export type VariableOwner =
  | { kind: 'revolve' | 'extrusion' | 'group'; id: Id }
  | { kind: 'model' };

const ownerRecord = (
  m: SceneModel,
  owner: VariableOwner,
): { variables?: Record<Id, Variable> } | undefined =>
  owner.kind === 'model'
    ? m
    : owner.kind === 'revolve'
      ? m.revolves[owner.id]
      : owner.kind === 'group'
        ? m.groups[owner.id]
        : m.extrusions[owner.id];

const slotKey = (b: VariableTarget): number | Id | undefined =>
  b.target === 'sectionRadius'
    ? b.sectionIndex
    : b.target === 'regionRadius'
      ? b.regionId
      : b.target === 'linkDistance'
        ? b.linkId
        : b.target === 'arcRadius'
          ? b.edgeId
          : b.target === 'arcSweep'
            ? b.edgeId
            : b.target === 'filletRadius'
              ? b.filletId
              : b.target === 'memberOffsetX' ||
                  b.target === 'memberOffsetY' ||
                  b.target === 'memberOffsetZ' ||
                  b.target === 'memberRotation' ||
                  b.target === 'memberHeight' ||
                  b.target === 'memberArrayCount' ||
                  b.target === 'memberArraySpacing'
                ? b.memberId
                : b.target === 'memberVariable'
                  ? b.varId
                  : b.target === 'planeOffset'
                    ? b.planeId
                    : b.target === 'memberVertex' || b.target === 'memberTilt'
                      ? memberShapeKey(b)
                      : undefined;

/** Does a model hold this member (any placeable primitive)? */
const memberExists = (m: SceneModel, memberId: Id): boolean =>
  !!m.extrusions[memberId] || !!m.revolves[memberId] || !!m.filledRegions[memberId];

/**
 * Is this binding legal to CREATE/wire? Only a link's distance is authorable
 * (in the editor or on a placed instance — the geometry knob is always an
 * edge link). `sectionRadius` bindings are minted solely by `placeRevolve`'s
 * translation; `regionRadius`/`sweepAngle`/`height` only exist in legacy
 * files — all still resolve (and bake where a fixed slot exists), but can't
 * be authored.
 */
const bindingValid = (m: SceneModel, _owner: VariableOwner, b: VariableTarget): boolean => {
  if (b.target === 'linkDistance') {
    const link = m.links[b.linkId];
    return !!link && (link.type === 'parallelOffset' || link.type === 'vertexOffset');
  }
  if (b.target === 'arcRadius' || b.target === 'arcSweep') {
    const e = m.edges[b.edgeId];
    return !!e && isArc(e.sweep);
  }
  if (b.target === 'filletRadius') {
    return !!m.filletLinks?.[b.filletId];
  }
  // Object-editor member positioning (v56): a member offset binds to any existing
  // member; `memberVariable` aliases onto a variable the member actually has.
  if (
    b.target === 'memberOffsetX' ||
    b.target === 'memberOffsetY' ||
    b.target === 'memberOffsetZ' ||
    b.target === 'memberRotation'
  ) {
    return memberExists(m, b.memberId);
  }
  if (b.target === 'memberHeight') {
    return !!m.extrusions[b.memberId]; // only extrusions have a height
  }
  if (b.target === 'memberArrayCount' || b.target === 'memberArraySpacing') {
    return memberExists(m, b.memberId) && !!m.memberArrays?.[b.memberId]; // the array comes first
  }
  if (b.target === 'memberVariable') {
    const rec = m.extrusions[b.memberId] ?? m.revolves[b.memberId];
    return !!rec?.variables?.[b.varId];
  }
  if (b.target === 'planeOffset') {
    return !!m.referencePlanes?.[b.planeId];
  }
  return false;
};

/** The value the binding's target currently shows — what a new binding seeds with. */
const drivenValue = (m: SceneModel, b: VariableTarget): number => {
  if (b.target === 'linkDistance') {
    const link = m.links[b.linkId];
    return link ? linkDistance(m, link) : 0;
  }
  if (b.target === 'arcRadius') {
    const e = m.edges[b.edgeId];
    if (!e || !isArc(e.sweep)) return 0;
    return arcRadius(Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1]), e.sweep);
  }
  if (b.target === 'arcSweep') {
    const e = m.edges[b.edgeId];
    if (!e || !isArc(e.sweep)) return 0;
    return Math.round((e.sweep * 180) / Math.PI);
  }
  if (b.target === 'filletRadius') {
    const link = m.filletLinks?.[b.filletId];
    return link ? filletRadius(m, link) : 0;
  }
  if (
    b.target === 'memberOffsetX' ||
    b.target === 'memberOffsetY' ||
    b.target === 'memberOffsetZ' ||
    b.target === 'memberRotation'
  ) {
    const o = memberOffsetValues(m, b.memberId);
    return b.target === 'memberOffsetX'
      ? o.x
      : b.target === 'memberOffsetY'
        ? o.y
        : b.target === 'memberOffsetZ'
          ? o.z
          : o.rotation;
  }
  if (b.target === 'memberHeight') {
    return m.extrusions[b.memberId]?.height ?? 0;
  }
  if (b.target === 'memberArrayCount') return m.memberArrays?.[b.memberId]?.count ?? 0;
  if (b.target === 'memberArraySpacing') return m.memberArrays?.[b.memberId]?.spacing ?? 0;
  if (b.target === 'memberVariable') {
    const rec = m.extrusions[b.memberId] ?? m.revolves[b.memberId];
    return effectiveVariableValue(m, rec?.variables, b.varId) ?? 0;
  }
  if (b.target === 'planeOffset') {
    const plane = m.referencePlanes?.[b.planeId];
    return plane ? resolvedPlaneOffset(m, plane) : 0;
  }
  return 0;
};

/**
 * Detach one binding, keeping the current driven look where a fixed slot
 * exists: sweep/height/link distance bake the variable's value back; a radius
 * has no fixed slot — its ring simply returns to the authored profile.
 */
const bakeBinding = (model: SceneModel, owner: VariableOwner, value: number, b: VariableTarget): void => {
  if (b.target === 'sweepAngle' && owner.kind === 'revolve') {
    model.revolves[owner.id].sweepAngle = (value * Math.PI) / 180;
  } else if (b.target === 'height' && owner.kind === 'extrusion') {
    // A typed slab keeps its build-up thickness (v89).
    const ex = model.extrusions[owner.id];
    if (ex && !slabTypeOf(model, ex)) ex.height = value;
  } else if (b.target === 'linkDistance') {
    const link = model.links[b.linkId];
    if (link && (link.type === 'parallelOffset' || link.type === 'vertexOffset')) link.distance = value;
    if (link) delete link.distanceVariable;
  } else if (b.target === 'arcRadius') {
    const e = model.edges[b.edgeId];
    if (e) {
      const sweep = sweepForRadius(Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1]), value, e.sweep ?? 0);
      if (isArc(sweep)) e.sweep = sweep;
    }
  } else if (b.target === 'arcSweep') {
    const e = model.edges[b.edgeId];
    if (e) {
      const sweep = (value * Math.PI) / 180;
      if (isArc(sweep)) e.sweep = sweep;
      else delete e.sweep;
    }
  } else if (b.target === 'filletRadius') {
    const link = model.filletLinks?.[b.filletId];
    if (link) {
      link.radius = value;
      delete link.radiusVariable;
    }
  } else if (
    b.target === 'memberOffsetX' ||
    b.target === 'memberOffsetY' ||
    b.target === 'memberOffsetZ' ||
    b.target === 'memberRotation'
  ) {
    // Bake the driven offset into the member's fixed placement slot so it holds
    // its position when the variable is unbound.
    const pl = ((model.memberPlacements ??= {})[b.memberId] ??= { memberId: b.memberId });
    if (b.target === 'memberOffsetX') pl.x = value;
    else if (b.target === 'memberOffsetY') pl.y = value;
    else if (b.target === 'memberOffsetZ') pl.z = value;
    else pl.rotation = value;
  } else if (b.target === 'memberHeight') {
    const ex = model.extrusions[b.memberId];
    if (ex && !slabTypeOf(model, ex)) ex.height = value;
  } else if (b.target === 'memberArrayCount' || b.target === 'memberArraySpacing') {
    // Bake into the array's fixed slot (the count as a whole number).
    const arr = model.memberArrays?.[b.memberId];
    if (arr) {
      if (b.target === 'memberArrayCount') arr.count = Math.max(0, Math.round(value));
      else arr.spacing = value;
    }
  } else if (b.target === 'memberVariable') {
    const rec = model.extrusions[b.memberId] ?? model.revolves[b.memberId];
    const mv = rec?.variables?.[b.varId];
    if (mv && !mv.expr) mv.value = value;
  } else if (b.target === 'planeOffset') {
    const plane = model.referencePlanes?.[b.planeId];
    if (plane) {
      plane.offset = value;
      delete plane.offsetVariable;
    }
  }
};

/** The back-ref a bound variable installs — model-scoped refs carry no ownerId. */
const backRef = (owner: VariableOwner, varId: Id) =>
  owner.kind === 'model' ? { varId } : { ownerId: owner.id, varId };

/** Point a link back at the variable now driving its distance. */
const setLinkBackRef = (model: SceneModel, owner: VariableOwner, varId: Id, linkId: Id): void => {
  const link = model.links[linkId];
  if (link) link.distanceVariable = backRef(owner, varId);
};

/** Point a fillet link back at the variable now driving its radius. */
const setFilletBackRef = (model: SceneModel, owner: VariableOwner, varId: Id, filletId: Id): void => {
  const link = model.filletLinks?.[filletId];
  if (link) link.radiusVariable = backRef(owner, varId);
};

/** Point a reference plane back at the variable now driving its offset. */
const setPlaneBackRef = (model: SceneModel, owner: VariableOwner, varId: Id, planeId: Id): void => {
  const plane = model.referencePlanes?.[planeId];
  if (plane) plane.offsetVariable = backRef(owner, varId);
};

/** Install the driver back-ref for whichever binding target carries one. */
const setBackRef = (model: SceneModel, owner: VariableOwner, varId: Id, binding: VariableTarget): void => {
  if (binding.target === 'linkDistance') setLinkBackRef(model, owner, varId, binding.linkId);
  else if (binding.target === 'filletRadius') setFilletBackRef(model, owner, varId, binding.filletId);
  else if (binding.target === 'planeOffset') setPlaneBackRef(model, owner, varId, binding.planeId);
};

/** The unit a variable minted for `binding` starts with. */
const unitForBinding = (binding: VariableTarget | null | undefined): Variable['unit'] =>
  binding?.target === 'arcSweep' || binding?.target === 'memberRotation'
    ? 'deg'
    : binding?.target === 'memberArrayCount'
      ? 'count'
      : 'mm';

type VariablesSlice = Pick<
  AppState,
  'addVariable' | 'setVariableValue' | 'renameVariable' | 'deleteVariable' | 'bindVariable' | 'unbindVariable' | 'setVariableExpr' | 'setVariableLimit' | 'setVariableHidden'
>;

/** The value a variable drives right now: its formula / clamped result, else its raw value. */
const currentVariableValue = (m: SceneModel, table: Record<Id, Variable> | undefined, v: Variable): number => {
  const e = effectiveVariableValue(m, table, v.id);
  return e !== undefined && Number.isFinite(e) ? e : v.value;
};

/** Resolve a name in an expression to a sibling variable id, else a global parameter id. */
const nameResolver = (m: SceneModel, table: Record<Id, Variable>, selfId: Id) => (name: string): Id | undefined => {
  for (const sib of Object.values(table)) if (sib.id !== selfId && sib.name === name) return sib.id;
  for (const p of Object.values(m.parameters)) if (p.name === name) return p.id;
  return undefined;
};

export const createVariablesSlice: StoreSlice<VariablesSlice> = (_set, get, commit) => ({
  // Create a variable, seeded with the CURRENT driven value (the resolved
  // link distance) so adding one never moves the geometry. `binding` null
  // creates an UNBOUND named value (a revolve editor's "+ Variable" — wired
  // to links later). Returns the id, or null when the owner is missing, the
  // binding isn't an authorable target, or the slot is already driven by
  // another variable.
  addVariable: (owner, binding, name) => {
    const m = get().model;
    const el = ownerRecord(m, owner);
    if (!el) return null;
    if (binding) {
      if (!bindingValid(m, owner, binding)) return null;
      // One driver per slot — a second binding to the same target is a no-op.
      if (variableFor(el.variables, binding.target, slotKey(binding))) return null;
      if (binding.target === 'linkDistance' && m.links[binding.linkId]?.distanceVariable) return null;
      if (binding.target === 'filletRadius' && m.filletLinks?.[binding.filletId]?.radiusVariable) return null;
      if (binding.target === 'planeOffset' && m.referencePlanes?.[binding.planeId]?.offsetVariable) return null;
    }

    const seed = binding ? drivenValue(m, binding) : 0;
    const id = makeId('var');
    const count = Object.keys(el.variables ?? {}).length;
    const v: Variable = {
      id,
      name: name?.trim() || `Variable ${count + 1}`,
      value: Math.round(seed * 100) / 100,
      unit: unitForBinding(binding),
      bindings: binding ? [binding] : [],
    };
    commit((model) => {
      const rec = ownerRecord(model, owner);
      if (!rec) return model;
      (rec.variables ??= {})[id] = v;
      if (binding) setBackRef(model, owner, id, binding);
      return model;
    });
    return id;
  },

  // Wire an EXISTING variable to one more target. If another variable in the
  // same scope currently drives that slot, it hands the slot over (its binding
  // is removed, no bake — the new driver's value takes effect). The target
  // adopts the variable's value on the next derive/resolve.
  bindVariable: (owner, varId, binding) => {
    const m = get().model;
    if (!ownerRecord(m, owner)?.variables?.[varId]) return;
    if (!bindingValid(m, owner, binding)) return;
    commit((model) => {
      const rec = ownerRecord(model, owner);
      const v = rec?.variables?.[varId];
      if (!v) return model;
      const key = slotKey(binding);
      for (const other of Object.values(rec.variables!)) {
        other.bindings = other.bindings.filter((b) => !bindingMatches(b, binding.target, key));
      }
      // A plain named value bound first to a copy count becomes a count (v81).
      if (v.bindings.length === 0 && binding.target === 'memberArrayCount') v.unit = 'count';
      v.bindings.push(binding);
      setBackRef(model, owner, varId, binding);
      return model;
    });
  },

  // Remove one binding from a variable, baking the driven value back where a
  // fixed slot exists (see bakeBinding). The variable itself stays.
  unbindVariable: (owner, varId, binding) => {
    commit((model) => {
      const rec = ownerRecord(model, owner);
      const v = rec?.variables?.[varId];
      if (!v) return model;
      const key = slotKey(binding);
      const hit = v.bindings.find((b) => bindingMatches(b, binding.target, key));
      if (!hit) return model;
      v.bindings = v.bindings.filter((b) => b !== hit);
      bakeBinding(model, owner, currentVariableValue(model, rec!.variables, v), hit);
      return model;
    });
  },

  setVariableValue: (owner, varId, value) => {
    if (!Number.isFinite(value)) return;
    // A calculated variable (v53) is read-only — its expression owns the value.
    if (ownerRecord(get().model, owner)?.variables?.[varId]?.expr) return;
    commit((model) => {
      const rec = ownerRecord(model, owner);
      const v = rec?.variables?.[varId];
      if (v) v.value = value;
      // Decision 2 (stage 13): an instance whose values now differ from a sibling's gets its own definition.
      if (owner.kind === 'group') uniqueIfDiverged(model, owner.id);
      return model;
    });
  },

  // Set (or clear) a variable's calculation expression (v53). `input` is the
  // user's NAME-based formula; it is compiled to the stored id form (references
  // resolve to a sibling variable, else a global parameter). Clearing (null /
  // empty) bakes the current computed value into `value` so nothing jumps.
  // A syntax error, unknown name, or a dependency cycle is surfaced and no-ops.
  setVariableExpr: (owner, varId, input) => {
    const m = get().model;
    const rec = ownerRecord(m, owner);
    const table = rec?.variables;
    const v = table?.[varId];
    if (!table || !v) return;

    if (input == null || input.trim() === '') {
      if (!v.expr) return;
      const baked = effectiveVariableValue(m, table, varId);
      commit((model) => {
        const vv = ownerRecord(model, owner)?.variables?.[varId];
        if (vv) {
          if (baked !== undefined && Number.isFinite(baked)) vv.value = baked;
          delete vv.expr;
        }
        if (owner.kind === 'group') uniqueIfDiverged(model, owner.id);
        return model;
      });
      return;
    }

    const compiled = compileExpr(input, nameResolver(m, table, varId));
    if ('error' in compiled) return get().setNotice(compiled.error);
    if (wouldVariableCycle(table, varId, compiled.src))
      return get().setNotice('That formula would create a cycle.');

    commit((model) => {
      const vv = ownerRecord(model, owner)?.variables?.[varId];
      if (vv) vv.expr = compiled.src;
      if (owner.kind === 'group') uniqueIfDiverged(model, owner.id);
      return model;
    });
  },

  // Set (or clear) a variable's floor/ceiling limit (v54). `input` is a
  // name-based literal or formula (same grammar as an expression); the effective
  // value is clamped to it on every read. Clearing (null / empty) removes the
  // bound. Errors / cycles are surfaced and no-op.
  setVariableLimit: (owner, varId, which, input) => {
    const m = get().model;
    const rec = ownerRecord(m, owner);
    const table = rec?.variables;
    const v = table?.[varId];
    if (!table || !v) return;

    if (input == null || input.trim() === '') {
      if (v[which] === undefined) return;
      commit((model) => {
        const vv = ownerRecord(model, owner)?.variables?.[varId];
        if (vv) delete vv[which];
        if (owner.kind === 'group') uniqueIfDiverged(model, owner.id);
        return model;
      });
      return;
    }

    const compiled = compileExpr(input, nameResolver(m, table, varId));
    if ('error' in compiled) return get().setNotice(compiled.error);
    if (wouldVariableCycle(table, varId, compiled.src))
      return get().setNotice('That limit would create a cycle.');

    commit((model) => {
      const vv = ownerRecord(model, owner)?.variables?.[varId];
      if (vv) vv[which] = compiled.src;
      if (owner.kind === 'group') uniqueIfDiverged(model, owner.id);
      return model;
    });
  },

  // Hide/show a variable in a placed solid's properties (v55). Authored in the
  // editor and part of the definition hash, so it carries onto every instance.
  setVariableHidden: (owner, varId, hidden) => {
    if (!ownerRecord(get().model, owner)?.variables?.[varId]) return;
    commit((model) => {
      const v = ownerRecord(model, owner)?.variables?.[varId];
      if (v) {
        if (hidden) v.hidden = true;
        else delete v.hidden;
      }
      return model;
    });
  },

  renameVariable: (owner, varId, name) => {
    const t = name.trim();
    if (!t) return;
    commit((model) => {
      const rec = ownerRecord(model, owner);
      const v = rec?.variables?.[varId];
      if (v) v.name = t;
      return model;
    });
  },

  // Deleting keeps the CURRENT driven look: every binding is baked back into
  // its fixed slot where one exists (sweep, height, link distance); a radius
  // has none — its ring simply returns to the authored profile.
  deleteVariable: (owner, varId) => {
    commit((model) => {
      const rec = ownerRecord(model, owner);
      const v = rec?.variables?.[varId];
      if (!rec || !v) return model;
      const driven = currentVariableValue(model, rec.variables, v);
      for (const b of v.bindings) bakeBinding(model, owner, driven, b);
      delete rec.variables![varId];
      if (Object.keys(rec.variables!).length === 0) delete rec.variables;
      return model;
    });
  },
});

export type { VariableTarget };
