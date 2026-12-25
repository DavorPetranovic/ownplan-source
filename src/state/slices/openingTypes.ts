/**
 * Opening object types in the store (v81, doors and windows as object types).
 *
 * A door or window type is an ordinary object editor Space flagged with
 * `object.host`. A wall opening names it by Space id (`WallOpening.typeId`) and
 * the opening's model keeps one snapshot per type in `model.openingTypes`
 * (never one per opening), which the pure resolver in core/openingObjects
 * evaluates per opening. Snapshots follow their editor on the same cadence as
 * placed objects: `syncOpeningTypes` runs on every Space switch beside
 * `syncPlacedObjects`, and once after a file loads (rebuilding every snapshot
 * whose Space still exists, since load migrations never reach a nested model).
 * A type whose Space was deleted keeps drawing from its last snapshot.
 */
import { cloneData } from '@core/cloneData';
import {
  installOpeningType,
  retireOpeningType,
  makeId,
  createPolygonProfile,
  detectOffset,
  effectiveVariableValue,
  OPENING_RESERVED,
  reservedKey,
  isOperationOfKind,
  patchOpeningSpec,
  type DoorStyle,
  type WindowOperation,
  type Id,
  type ObjectHostKind,
  type OpeningObjectType,
  type SceneModel,
  type Space,
  type Variable,
  type WallOpening,
  roofOpeningTypeIds,
  viewOf,
} from '@core/index';
import { collectObjectDefinition, openingTypeRevision, snapshotObjectType } from './objectSpace';
import { syncRevolvesIn } from './revolveSpace';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { commitView } from './hostCommit';

type OpeningTypesSlice = Pick<
  AppState,
  'addOpeningObjectSpace' | 'setSpaceObjectHost' | 'setOpeningTypeSpec' | 'setOpeningType' | 'setOpeningValue' | 'syncOpeningTypes' | 'addFrameMembers' | 'setOpeningLines'
>;

/** The host variables a new opening type starts with (mm; OpenAngle in degrees). */
const HOST_VARIABLES: Record<ObjectHostKind, { name: string; value: number; unit: 'mm' | 'deg' }[]> = {
  door: [
    { name: 'Width', value: 920, unit: 'mm' },
    { name: 'Height', value: 2040, unit: 'mm' },
    { name: 'WallThickness', value: 110, unit: 'mm' },
    { name: 'OpenAngle', value: 0, unit: 'deg' },
  ],
  window: [
    { name: 'Width', value: 1200, unit: 'mm' },
    { name: 'Height', value: 1200, unit: 'mm' },
    { name: 'WallThickness', value: 110, unit: 'mm' },
  ],
  // v101: Width along the eave, Height up the slope, WallThickness the roof's.
  skylight: [
    { name: 'Width', value: 780, unit: 'mm' },
    { name: 'Height', value: 980, unit: 'mm' },
    { name: 'WallThickness', value: 250, unit: 'mm' },
  ],
};

/** True when a variable name is one of the reserved host names (Width, Height, WallThickness, OpenAngle, OpenSlide). */
export const isReservedOpeningVariable = (name: string): boolean =>
  (Object.values(OPENING_RESERVED) as string[]).includes(reservedKey(name));

/** Add the missing host variables of `kind` to a model's own table (plain values, no bindings). */
export const ensureHostVariables = (m: SceneModel, kind: ObjectHostKind): void => {
  const have = new Set(Object.values(m.variables ?? {}).map((v) => reservedKey(v.name)));
  for (const hv of HOST_VARIABLES[kind]) {
    if (have.has(reservedKey(hv.name))) continue;
    const id = makeId('var');
    (m.variables ??= {})[id] = { id, name: hv.name, value: hv.value, unit: hv.unit, bindings: [] };
  }
};

/** Where the store keeps each Space's model: the active one, or parked. */
export interface ModelSource {
  spaces: Record<Id, Space>;
  editorModel: (spaceId: Id) => SceneModel | undefined;
}

export const modelSourceOf = (s: Pick<AppState, 'spaces' | 'activeSpaceId' | 'model' | 'inactiveSpaceData'>): ModelSource => ({
  spaces: s.spaces,
  editorModel: (sid) => (sid === s.activeSpaceId ? s.model : s.inactiveSpaceData[sid]?.model),
});

/**
 * The opening type editor of `spaceId` brought current: a clone of its model
 * with placed revolve legs re-synced from their own editors (the same
 * recursive collection `syncPlacedObjects` does). Null when the Space is not
 * a hosted object editor.
 */
const typeEditorModel = (src: ModelSource, spaceId: Id): SceneModel | null => {
  const space = src.spaces[spaceId];
  const em = space?.object?.host ? src.editorModel(spaceId) : undefined;
  if (!em) return null;
  const clone = cloneData(em);
  syncRevolvesIn(clone, (sid) => {
    const rev = src.spaces[sid]?.revolve;
    const rm = rev ? src.editorModel(sid) : undefined;
    return rev && rm ? { model: rm, sweepAngleDeg: rev.sweepAngleDeg } : undefined;
  });
  return clone;
};

/**
 * The operation a type's snapshot carries: the one its Space states (a catalog
 * type does), else what the snapshot had (a door defaults to hinged). Pure.
 */
export const typeOperation = (
  space: Space,
  prev: Pick<OpeningObjectType, 'operation' | 'windowOperation'> | undefined,
): Pick<OpeningObjectType, 'operation' | 'windowOperation'> => {
  const kind = space.object?.host;
  const stated = kind && isOperationOfKind(kind, space.object?.operation) ? space.object!.operation : undefined;
  if (kind === 'door') return { operation: (stated as DoorStyle | undefined) ?? prev?.operation ?? 'hinged' };
  const win = (stated as WindowOperation | undefined) ?? prev?.windowOperation;
  return win ? { windowOperation: win } : {};
};

/** The size range and catalog origin a type's snapshot carries from its Space. Pure. */
export const typeOrigin = (space: Space): Pick<OpeningObjectType, 'range' | 'catalog' | 'spec'> => ({
  ...(space.object?.range ? { range: space.object.range } : {}),
  ...(space.object?.catalog ? { catalog: space.object.catalog } : {}),
  ...(space.object?.spec ? { spec: space.object.spec } : {}),
});

/** True when a stored snapshot no longer matches its Space (definition, name, kind, operation, range or catalog origin). */
const isStale = (src: ModelSource, spaceId: Id, prev: OpeningObjectType | undefined, em: SceneModel): boolean => {
  const space = src.spaces[spaceId];
  if (!prev || !space?.object?.host) return true;
  if (prev.name !== space.name || prev.kind !== space.object.host) return true;
  const op = typeOperation(space, prev);
  if (op.operation !== prev.operation || op.windowOperation !== prev.windowOperation) return true;
  const origin = typeOrigin(space);
  if (JSON.stringify(origin.range) !== JSON.stringify(prev.range) || origin.catalog?.rev !== prev.catalog?.rev || origin.catalog?.id !== prev.catalog?.id)
    return true;
  if (JSON.stringify(origin.spec ?? null) !== JSON.stringify(prev.spec ?? null)) return true;
  const od = collectObjectDefinition(em, space.name);
  return !od || openingTypeRevision(em, od) !== prev.rev;
};

/** A fresh snapshot of a hosted object Space as an opening type, or null. */
const snapshotType = (src: ModelSource, spaceId: Id, em: SceneModel, prev?: OpeningObjectType): OpeningObjectType | null => {
  const space = src.spaces[spaceId];
  const kind = space?.object?.host;
  if (!kind) return null;
  const snap = snapshotObjectType(em, space.name);
  if (!snap) return null;
  return {
    id: spaceId,
    name: space.name,
    kind,
    rev: snap.rev,
    ...typeOperation(space, prev),
    ...typeOrigin(space),
    // The links to project materials carry over; installOpeningType brings them up to date.
    ...(prev?.materials ? { materials: prev.materials } : {}),
    def: snap.def,
  };
};

/**
 * The type `spaceId` as a model should hold it: the stored snapshot when it is
 * current (or its Space is gone), else a fresh one. Null when there is neither.
 */
const currentType = (src: ModelSource, model: SceneModel, spaceId: Id): OpeningObjectType | null => {
  const prev = model.openingTypes?.[spaceId];
  const em = typeEditorModel(src, spaceId);
  if (!em) return prev ?? null;
  if (!isStale(src, spaceId, prev, em)) return prev!;
  return snapshotType(src, spaceId, em, prev) ?? prev ?? null;
};

/**
 * The model's opening type table with every snapshot an opening references
 * rebuilt where its Space has moved on (`force`: rebuilt whenever its Space
 * exists, the after-load pass), or null when nothing changes. Pure.
 */
export const refreshedOpeningTypes = (
  model: SceneModel,
  src: ModelSource,
  force = false,
): Record<Id, OpeningObjectType> | null => {
  const referenced = referencedOpeningTypeIds(model);
  let out: Record<Id, OpeningObjectType> | null = null;
  for (const sid of referenced) {
    const em = typeEditorModel(src, sid);
    if (!em) continue; // Space gone (or no longer hosted): keep the last snapshot
    const prev = model.openingTypes?.[sid];
    if (!force && !isStale(src, sid, prev, em)) continue;
    const next = snapshotType(src, sid, em, prev);
    if (!next) continue;
    out ??= { ...(model.openingTypes ?? {}) };
    out[sid] = next;
  }
  return out;
};

/** The after-load pass over a just-loaded host model (see {@link refreshedOpeningTypes}). */
export const withRefreshedOpeningTypes = (
  model: SceneModel,
  spaces: Record<Id, Space>,
  editorModel: (spaceId: Id) => SceneModel | undefined,
): SceneModel => {
  if (referencedOpeningTypeIds(model).size === 0) return model;
  const table = refreshedOpeningTypes(model, { spaces, editorModel }, true);
  if (!table) return model;
  const next: SceneModel = { ...model, materials: { ...model.materials }, openingTypes: { ...model.openingTypes } };
  for (const type of Object.values(table)) if (type) installOpeningType(next, type);
  return next;
};

/** Every type id a wall opening or (v101) a roof opening references. Pure. */
export const referencedOpeningTypeIds = (m: Pick<SceneModel, 'openings' | 'roofs'>): Set<Id> => {
  const out = roofOpeningTypeIds(m);
  for (const o of Object.values(m.openings ?? {})) if (o.typeId) out.add(o.typeId);
  return out;
};

/** Drop snapshots no opening references any more. */
export const pruneOpeningTypes = (m: SceneModel): void => {
  if (!m.openingTypes) return;
  const used = referencedOpeningTypeIds(m);
  for (const id of Object.keys(m.openingTypes)) if (!used.has(id)) retireOpeningType(m, id);
  if (Object.keys(m.openingTypes).length === 0) delete m.openingTypes;
};

/** Write a type's door operation onto an opening (absent = hinged). */
const applyOperation = (o: WallOpening, type: OpeningObjectType): void => {
  if (o.kind !== 'door' || !type.operation) return;
  if (type.operation === 'hinged') delete o.doorStyle;
  else o.doorStyle = type.operation;
};

/**
 * The current snapshot of skylight type `spaceId` written into `m`'s type
 * table inside a commit (v101, roof openings), or null when it is not a
 * skylight type.
 */
export const stampSkylightType = (
  s: Pick<AppState, 'spaces' | 'activeSpaceId' | 'model' | 'inactiveSpaceData'>,
  m: SceneModel,
  spaceId: Id,
): OpeningObjectType | null => {
  const type = currentType(modelSourceOf(s), m, spaceId);
  if (!type || type.kind !== 'skylight') return null;
  if (m.openingTypes?.[spaceId] !== type) installOpeningType(m, cloneData(type));
  return type;
};

/** A type's own Width and Height values (mm), where it has them. */
export const openingTypeNominalSize = (type: OpeningObjectType | undefined): { width?: number; height?: number } => {
  const vars = Object.values(Object.values(type?.def.groups ?? {})[0]?.variables ?? {});
  const value = (k: string): number | undefined => {
    const v = vars.find((x) => reservedKey(x.name) === k)?.value;
    return typeof v === 'number' && v > 0 ? v : undefined;
  };
  return { width: value(OPENING_RESERVED.width), height: value(OPENING_RESERVED.height) };
};

/**
 * Stamp a type onto a just-created opening inside a commit (the Door and
 * Window tools, from `toolDefaults.openingType`). No-op when the type does not
 * resolve or is of the other kind. `from` is the type it takes over from,
 * whose project materials it then draws with.
 */
export const stampOpeningType = (
  s: Pick<AppState, 'spaces' | 'activeSpaceId' | 'model' | 'inactiveSpaceData'>,
  m: SceneModel,
  openingId: Id,
  spaceId: Id | null | undefined,
  from?: OpeningObjectType,
): void => {
  const o = m.openings?.[openingId];
  if (!o || !spaceId) return;
  const type = currentType(modelSourceOf(s), m, spaceId);
  if (!type || type.kind !== o.kind) return;
  if (m.openingTypes?.[spaceId] !== type) installOpeningType(m, cloneData(type), from);
  o.typeId = spaceId;
  applyOperation(o, type);
};

/** True for OpenAngle and OpenSlide: reserved names that are set per opening, on the card. */
const isMotionVariable = (name: string): boolean =>
  reservedKey(name) === OPENING_RESERVED.openAngle || reservedKey(name) === OPENING_RESERVED.openSlide;

/** True for the reserved names the opening itself writes (Width, Height, WallThickness); OpenAngle and OpenSlide are set per opening. */
const isHostWrittenVariable = (name: string): boolean => isReservedOpeningVariable(name) && !isMotionVariable(name);

/** The variables of an opening type a user sets per opening: plain, visible, not written by the host (OpenAngle and OpenSlide included). */
export const openingTypeEditableVariables = (type: OpeningObjectType | undefined): Variable[] => {
  const g = type ? Object.values(type.def.groups)[0] : undefined;
  return Object.values(g?.variables ?? {}).filter((v) => !v.expr && !v.hidden && !isHostWrittenVariable(v.name));
};

/**
 * The per-opening variables split for the card: OpenAngle, OpenSlide and the
 * variables the type marks `card` on its main surface, every other one in the
 * folded Settings group.
 */
export const openingCardVariables = (type: OpeningObjectType | undefined): { card: Variable[]; folded: Variable[] } => {
  const all = openingTypeEditableVariables(type);
  const onCard = (v: Variable) => v.card === true || isMotionVariable(v.name);
  return { card: all.filter(onCard), folded: all.filter((v) => !onCard(v)) };
};

/**
 * The warning an opening of `size` gets when it is outside its type's range
 * (null inside it, or when the type states none), e.g.
 * 'Width 600 is outside this type's range 1700 to 4000 mm.'
 */
export const openingRangeWarning = (type: OpeningObjectType | undefined, size: { width: number; height: number }): string | null => {
  const r = type?.range;
  if (!r) return null;
  const out: string[] = [];
  const check = (label: string, value: number, lim?: [number, number]) => {
    if (lim && (value < lim[0] - 0.5 || value > lim[1] + 0.5)) out.push(`${label} ${Math.round(value)} (made ${lim[0]} to ${lim[1]})`);
  };
  check('Width', size.width, r.width);
  check('Height', size.height, r.height);
  return out.length ? `Outside the type's sizes: ${out.join(', ')} mm.` : null;
};

/**
 * The value an opening's override of `varId` is drawn at: the typed value with
 * the type's min and max applied at the opening's size (a limit may follow
 * Width or Height). Undefined when the type has no such variable.
 */
export const openingValueAsDrawn = (
  type: OpeningObjectType,
  varId: Id,
  typed: number,
  size: { width: number; height: number },
): number | undefined => {
  const table = Object.values(type.def.groups)[0]?.variables;
  if (!table?.[varId]) return undefined;
  const scratch: Record<Id, Variable> = { ...table, [varId]: { ...table[varId], value: typed } };
  for (const v of Object.values(table)) {
    const k = reservedKey(v.name);
    if (k === OPENING_RESERVED.width) scratch[v.id] = { ...v, value: size.width };
    else if (k === OPENING_RESERVED.height) scratch[v.id] = { ...v, value: size.height };
  }
  return effectiveVariableValue(type.def, scratch, varId);
};

/** The card label of a per-opening variable ('Open Angle' for OpenAngle, 'Open Slide' for OpenSlide). */
export const openingVariableLabel = (v: Variable): string =>
  reservedKey(v.name) === OPENING_RESERVED.openAngle ? 'Open Angle' : reservedKey(v.name) === OPENING_RESERVED.openSlide ? 'Open Slide' : v.name;

/** The frame bar size a new Frame variable starts with (mm). */
export const DEFAULT_FRAME = 50;

/**
 * Add Frame (v81): jamb, head and (with 4 sides) sill boxes in an opening type
 * editor, as ordinary extrusions driven by the host variables. In the object
 * frame (X along the opening from the hinge jamb, Y across the wall, Z up from
 * the sill) the jambs run the full Height at X = 0 and X = Width - Frame, the
 * head and sill sit between them, and every bar is as deep as the wall, centred
 * on it. Each box is drawn at the origin and sized by two parallel links (its
 * length by Frame or Width - 2 Frame, its depth by WallThickness), its height
 * by Height or Frame, and brought home by member offsets. The helper variables
 * are calculated and hidden. Mutates `m`; returns the new member ids, or null
 * when Width, Height or WallThickness is missing.
 */
export const buildFrameMembers = (m: SceneModel, sides: 3 | 4): Id[] | null => {
  const table = (m.variables ??= {});
  const byKey = (key: string): Variable | undefined => Object.values(table).find((v) => reservedKey(v.name) === key);
  const W = byKey(OPENING_RESERVED.width);
  const H = byKey(OPENING_RESERVED.height);
  const T = byKey(OPENING_RESERVED.thickness);
  if (!W || !H || !T) return null;
  const valueOf = (v: Variable): number => {
    const e = effectiveVariableValue(m, table, v.id);
    return e !== undefined && Number.isFinite(e) ? e : v.value;
  };
  const uniqueName = (base: string): string => {
    const taken = new Set(Object.values(table).map((v) => v.name));
    if (!taken.has(base)) return base;
    let i = 2;
    while (taken.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  };
  let F = byKey('frame');
  if (!F) {
    const id = makeId('var');
    F = table[id] = { id, name: 'Frame', value: DEFAULT_FRAME, unit: 'mm', bindings: [] };
  }
  const w = valueOf(W);
  const h = valueOf(H);
  const t = valueOf(T);
  const f = valueOf(F);
  /** A hidden calculated helper (`expr` in the stored id form). */
  const calc = (name: string, expr: string, value: number): Variable => {
    const id = makeId('var');
    return (table[id] = { id, name: uniqueName(name), value, unit: 'mm', bindings: [], expr, hidden: true });
  };
  const frameY = calc('Frame Y', `- @${T.id} / 2`, -t / 2);
  const rightX = calc('Frame Right X', `@${W.id} - @${F.id}`, w - f);
  const inner = calc('Frame Inner', `@${W.id} - 2 * @${F.id}`, w - 2 * f);
  const headZ = calc('Frame Head Z', `@${H.id} - @${F.id}`, h - f);

  const link = (refId: Id, depId: Id, v: Variable): void => {
    const id = makeId('link');
    const { distance, side } = detectOffset(m.edges[refId], m.edges[depId]);
    m.links[id] = { id, type: 'parallelOffset', referenceEdgeId: refId, dependentEdgeId: depId, distance, side, distanceVariable: { varId: v.id } };
    v.bindings.push({ target: 'linkDistance', linkId: id });
  };
  /** One bar: `len` along X by the wall depth, height `height`. */
  const bar = (
    name: string,
    lenVar: Variable,
    len: number,
    heightVar: Variable,
    height: number,
    offsets: { x?: Variable; z?: Variable },
  ): Id => {
    const L = Math.max(1, len);
    const D = Math.max(1, t);
    const pid = createPolygonProfile(m, [[0, 0], [L, 0], [L, D], [0, D]], `${name} outline`);
    const exId = makeId('extrusion');
    m.extrusions[exId] = { id: exId, name, type: 'extrudeRegion', outerProfileId: pid, holeProfileIds: [], height: Math.max(1, height) };
    const [bottom, right, top, left] = m.profiles[pid].edgeIds;
    link(left, right, lenVar);
    link(bottom, top, T);
    heightVar.bindings.push({ target: 'memberHeight', memberId: exId });
    frameY.bindings.push({ target: 'memberOffsetY', memberId: exId });
    if (offsets.x) offsets.x.bindings.push({ target: 'memberOffsetX', memberId: exId });
    if (offsets.z) offsets.z.bindings.push({ target: 'memberOffsetZ', memberId: exId });
    return exId;
  };
  const ids = [
    bar('Jamb Left', F, f, H, h, {}),
    bar('Jamb Right', F, f, H, h, { x: rightX }),
    bar('Head', inner, w - 2 * f, F, f, { x: F, z: headZ }),
  ];
  if (sides === 4) ids.push(bar('Sill', inner, w - 2 * f, F, f, { x: F }));
  return ids;
};

export const createOpeningTypesSlice: StoreSlice<OpeningTypesSlice> = (set, get, commit) => ({
  addOpeningObjectSpace: (kind) => {
    const id = get().addObjectSpace();
    const { spaces } = get();
    const word = kind === 'door' ? 'Door' : kind === 'skylight' ? 'Skylight' : 'Window';
    const count = Object.values(spaces).filter((sp) => sp.object?.host === kind).length + 1;
    set({
      spaces: { ...spaces, [id]: { ...spaces[id], name: `${word} ${count}`, object: { ...spaces[id].object, host: kind } } },
    });
    commit((m) => {
      ensureHostVariables(m, kind);
      return m;
    }, 'opening.type.create');
    return id;
  },

  setSpaceObjectHost: (spaceId, host) => {
    const { spaces, activeSpaceId } = get();
    const space = spaces[spaceId];
    if (!space?.object || (space.object.host ?? null) === host) return;
    const object = { ...space.object };
    if (host) object.host = host;
    else delete object.host;
    set({ spaces: { ...spaces, [spaceId]: { ...space, object } } });
    // The editor in hand gets the host variables it lacks, so flexing works at once.
    if (host && spaceId === activeSpaceId) {
      commit((m) => {
        ensureHostVariables(m, host);
        return m;
      }, 'opening.type.host');
    }
  },

  setOpeningTypeSpec: (spaceId, patch) => {
    const { spaces } = get();
    const space = spaces[spaceId];
    if (!space?.object?.host) return;
    const spec = patchOpeningSpec(space.object.spec, patch);
    if (JSON.stringify(spec ?? null) === JSON.stringify(space.object.spec ?? null)) return;
    const object = { ...space.object };
    if (spec) object.spec = spec;
    else delete object.spec;
    // Space metadata, like the name and the host: no undo step. Host models
    // pick the new spec up when their Space is next activated
    // (syncOpeningTypes), so no half-undoable snapshot step is written here.
    set({ spaces: { ...spaces, [spaceId]: { ...space, object } } });
  },

  setOpeningType: (openingId, spaceId) => {
    const s = get();
    const o = s.model.openings?.[openingId];
    if (!o) return;
    if (spaceId === null) {
      if (!o.typeId) return;
      // A free door or window (v118) is drawn by its type alone: it keeps one.
      if (o.free) {
        s.setNotice(`A free ${o.kind} keeps a type: pick another one instead.`);
        return;
      }
      commit((m) => {
        const mo = m.openings![openingId];
        delete mo.typeId;
        delete mo.values;
        pruneOpeningTypes(m);
        return m;
      }, 'opening.type');
      return;
    }
    const type = currentType(modelSourceOf(s), s.model, spaceId);
    if (!type) return;
    if (type.kind !== o.kind) {
      s.setNotice(`${type.name} is a ${type.kind} type; this opening is a ${o.kind}.`);
      return;
    }
    commit((m) => {
      const mo = m.openings![openingId];
      if (m.openingTypes?.[spaceId]?.rev !== type.rev || m.openingTypes?.[spaceId]?.name !== type.name) {
        installOpeningType(m, cloneData(type));
      }
      if (mo.typeId !== spaceId) delete mo.values; // overrides name the old type's variables
      mo.typeId = spaceId;
      applyOperation(mo, type);
      pruneOpeningTypes(m);
      return m;
    }, 'opening.type');
  },

  setOpeningValue: (openingId, varId, value) => {
    if (value !== null && !Number.isFinite(value)) return;
    commit((m) => {
      const o = m.openings?.[openingId];
      const type = o?.typeId ? m.openingTypes?.[o.typeId] : undefined;
      if (!o || !type) return m;
      if (value === null) {
        if (!o.values) return m;
        delete o.values[varId];
        if (Object.keys(o.values).length === 0) delete o.values;
        return m;
      }
      if (!openingTypeEditableVariables(type).some((v) => v.id === varId)) return m;
      (o.values ??= {})[varId] = value;
      return m;
    }, 'opening.value');
  },

  addFrameMembers: (opts) => {
    const { spaces, activeSpaceId } = get();
    const host = spaces[activeSpaceId]?.object?.host;
    if (!host) {
      get().setNotice('Add Frame works in a door or window object (set Hosted as first).');
      return null;
    }
    const sides = opts?.sides ?? (host === 'window' ? 4 : 3);
    const have = new Set(Object.values(get().model.variables ?? {}).map((v) => reservedKey(v.name)));
    if (![OPENING_RESERVED.width, OPENING_RESERVED.height, OPENING_RESERVED.thickness].every((k) => have.has(k))) {
      get().setNotice('Add Frame needs the Width, Height and WallThickness variables.');
      return null;
    }
    let ids: Id[] | null = null;
    commit((m) => {
      ids = buildFrameMembers(m, sides);
      return m;
    }, 'opening.type.frame');
    return ids;
  },

  setOpeningLines: (mode, viewId) => {
    const m0 = get().model;
    if (viewId) {
      const view = viewOf(get(), viewId);
      if (!view || (view.openingLines ?? null) === mode) return;
      // The view lives in the model's one list, also a 2D drawing's (v115).
      commitView(get, set, commit, 'opening.lines', viewId, (m) => {
        const v = m.views[viewId];
        if (!v) return m;
        if (mode) v.openingLines = mode;
        else delete v.openingLines;
        return m;
      });
      return;
    }
    if ((m0.docSettings?.openingLines ?? null) === mode) return;
    commit((m) => {
      m.docSettings = { ...m.docSettings };
      if (mode) m.docSettings.openingLines = mode;
      else delete m.docSettings.openingLines;
      return m;
    }, 'opening.lines');
  },

  syncOpeningTypes: () => {
    const s = get();
    const table = refreshedOpeningTypes(s.model, modelSourceOf(s));
    if (!table) return;
    commit((m) => {
      // Entries are replaced whole, never edited in place: share them.
      for (const [id, type] of Object.entries(table)) if (type !== s.model.openingTypes?.[id]) installOpeningType(m, type);
      return m;
    }, 'opening.type.sync');
  },
});
