/**
 * Wall types (v96, gap G09; UI: Wall Types): reusable build-ups of skins. This
 * module is the data half (no geometry): resolving a wall's type, the total
 * thickness, validation of an edit, load normalisation, presets, the next free
 * mark and the wall type schedule rows. The drawn skin bands live in skins.ts.
 *
 * A type lists its skins from the wall's LEFT face (looking along the drawn
 * baseline) to its RIGHT face; `Wall.typeFlipped` reverses that. The total
 * thickness is the sum of the skins, and it replaces the wall's own thickness
 * (and any thickness parameter) while the type is assigned.
 */
import type { Id, SceneModel, Wall, WallSkin, WallSkinFunction, WallType } from '../types';

export const WALL_SKIN_FUNCTIONS: readonly WallSkinFunction[] = ['structure', 'insulation', 'cavity', 'finish'];

export const WALL_SKIN_FUNCTION_LABELS: Record<WallSkinFunction, string> = {
  structure: 'Structure',
  insulation: 'Insulation',
  cavity: 'Cavity',
  finish: 'Finish',
};

/** Fill of a skin without a material, by function (opaque, prints the same on white). */
export const WALL_SKIN_FUNCTION_COLORS: Record<WallSkinFunction, string> = {
  structure: '#aab6c4',
  insulation: '#f1e3a0',
  cavity: '#ffffff',
  finish: '#e2e8f0',
};

/** Skins are drawn at plan and section scales up to 1:100; smaller scales draw the outline only. */
export const WALL_SKIN_MAX_SCALE = 100;

/** Whether a drawing at scale 1:`scale` shows wall skins. */
export const showsWallSkins = (scale: number): boolean => !(scale > WALL_SKIN_MAX_SCALE);

/** Sum of the skin thicknesses (mm). */
export const wallTypeThickness = (t: Pick<WallType, 'skins'>): number =>
  t.skins.reduce((s, k) => s + (Number.isFinite(k.thickness) && k.thickness > 0 ? k.thickness : 0), 0);

/** The wall's type when it names one that exists and has thickness, else null (a plain wall). */
export const wallTypeOf = (m: Pick<SceneModel, 'wallTypes'>, wall: Pick<Wall, 'wallTypeId'>): WallType | null => {
  const t = wall.wallTypeId ? m.wallTypes?.[wall.wallTypeId] : undefined;
  return t && t.skins.length > 0 && wallTypeThickness(t) > 0 ? t : null;
};

/** Every wall type of the model, in table order. */
export const wallTypesOf = (m: Pick<SceneModel, 'wallTypes'>): WallType[] => Object.values(m.wallTypes ?? {});

/** The skin's fill colour: its material's colour, else its function's. */
export const wallSkinColor = (m: Pick<SceneModel, 'materials'>, skin: WallSkin): string =>
  (skin.materialId ? m.materials[skin.materialId]?.color : undefined) ?? WALL_SKIN_FUNCTION_COLORS[skin.function] ?? WALL_SKIN_FUNCTION_COLORS.structure;

const isFunction = (v: unknown): v is WallSkinFunction => typeof v === 'string' && (WALL_SKIN_FUNCTIONS as readonly string[]).includes(v);

/** A skin read tolerantly, or null when it has no usable thickness. */
const cleanSkin = (raw: unknown): WallSkin | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<WallSkin>;
  const thickness = typeof r.thickness === 'number' && Number.isFinite(r.thickness) && r.thickness > 0 ? r.thickness : null;
  if (thickness === null) return null;
  return {
    name: typeof r.name === 'string' ? r.name : '',
    thickness,
    function: isFunction(r.function) ? r.function : 'structure',
    ...(typeof r.materialId === 'string' && r.materialId ? { materialId: r.materialId } : {}),
  };
};

/** A core range clamped to `n` skins, ordered; the whole wall when it cannot be read. */
const cleanCore = (core: unknown, n: number): [number, number] => {
  if (!Array.isArray(core) || core.length !== 2 || !core.every((i) => Number.isInteger(i))) return [0, n - 1];
  const a = Math.max(0, Math.min(n - 1, core[0] as number));
  const b = Math.max(0, Math.min(n - 1, core[1] as number));
  return a <= b ? [a, b] : [b, a];
};

/**
 * A wall type read from a save, or null when it has no skin of any thickness
 * (it could never draw). Bad skins are dropped, the core is clamped to the
 * skins left, and a missing name or mark reads as an empty string.
 */
export const normalizeWallType = (id: Id, raw: unknown): WallType | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<WallType>;
  const skins = (Array.isArray(r.skins) ? r.skins : []).map(cleanSkin).filter((k): k is WallSkin => k !== null);
  if (skins.length === 0) return null;
  return {
    id,
    name: typeof r.name === 'string' ? r.name : '',
    mark: typeof r.mark === 'string' ? r.mark : '',
    skins,
    core: cleanCore(r.core, skins.length),
  };
};

/** Every wall type of a save through {@link normalizeWallType}. */
export const normalizeWallTypes = (raw: unknown): Record<Id, WallType> => {
  const out: Record<Id, WallType> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const t = normalizeWallType(k, v);
    if (t) out[k] = t;
  }
  return out;
};

/** Why a skin list cannot be a wall type, or null when it can. */
export const wallTypeProblem = (skins: readonly WallSkin[]): string | null => {
  if (skins.length === 0) return 'A wall type needs at least one skin.';
  if (skins.some((k) => !(Number.isFinite(k.thickness) && k.thickness > 0))) return 'Every skin needs a thickness above 0.';
  return null;
};

/**
 * `cur` with `patch` applied, or null when the result could not draw (no skin,
 * a skin without thickness). A new skin list keeps the core when it still
 * fits, else the core is clamped to it.
 */
export const patchedWallType = (cur: WallType, patch: Partial<Omit<WallType, 'id'>>): WallType | null => {
  const skins = (patch.skins ?? cur.skins).map((k) => ({ ...k }));
  if (wallTypeProblem(skins)) return null;
  const next: WallType = {
    id: cur.id,
    name: patch.name ?? cur.name,
    mark: patch.mark ?? cur.mark,
    skins,
    core: cleanCore(patch.core ?? cur.core, skins.length),
  };
  return next;
};

/** The core spanning the skins flagged in it (the first skin when none is). */
const coreOfFlags = (flags: boolean[]): [number, number] => {
  const on = flags.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  return on.length ? [on[0], on[on.length - 1]] : [0, 0];
};

/** Skins and core after moving skin `index` by `d` places; the core goes with its skins. */
export const movedSkin = (t: Pick<WallType, 'skins' | 'core'>, index: number, d: number): Pick<WallType, 'skins' | 'core'> => {
  const j = index + d;
  if (j < 0 || j >= t.skins.length || index < 0 || index >= t.skins.length) return { skins: t.skins, core: t.core };
  const skins = [...t.skins];
  const flags = t.skins.map((_, i) => i >= t.core[0] && i <= t.core[1]);
  [skins[index], skins[j]] = [skins[j], skins[index]];
  [flags[index], flags[j]] = [flags[j], flags[index]];
  return { skins, core: coreOfFlags(flags) };
};

/** Skins and core without skin `index` (the last skin stays). */
export const removedSkin = (t: Pick<WallType, 'skins' | 'core'>, index: number): Pick<WallType, 'skins' | 'core'> => {
  if (t.skins.length <= 1 || index < 0 || index >= t.skins.length) return { skins: t.skins, core: t.core };
  const keep = (_: unknown, i: number) => i !== index;
  const flags = t.skins.map((_, i) => i >= t.core[0] && i <= t.core[1]).filter(keep);
  return { skins: t.skins.filter(keep), core: coreOfFlags(flags) };
};

/** The core after clicking skin `i`'s core button: it grows to take the skin in, or gives up an end skin. */
export const toggledCore = (core: [number, number], i: number): [number, number] => {
  const [a, b] = core;
  if (i < a || i > b) return [Math.min(a, i), Math.max(b, i)];
  if (a === b) return core; // the core keeps at least one skin
  if (i === a) return [a + 1, b];
  if (i === b) return [a, b - 1];
  return core; // a middle skin: the core stays one run
};

/** "WT1", "WT2" ...: the first mark of that form no type uses. */
export const nextWallTypeMark = (m: Pick<SceneModel, 'wallTypes'>): string => {
  const taken = new Set(wallTypesOf(m).map((t) => t.mark));
  for (let i = 1; ; i++) if (!taken.has(`WT${i}`)) return `WT${i}`;
};

/** A starting build-up for the New button and presets (skins left to right, core indices). */
export interface WallTypePreset {
  name: string;
  skins: WallSkin[];
  core: [number, number];
}

export const WALL_TYPE_PRESETS: readonly WallTypePreset[] = [
  {
    name: 'Brick veneer',
    skins: [
      { name: 'Brick', thickness: 110, function: 'structure' },
      { name: 'Cavity', thickness: 40, function: 'cavity' },
      { name: 'Stud and insulation', thickness: 90, function: 'insulation' },
      { name: 'Plasterboard', thickness: 10, function: 'finish' },
    ],
    core: [2, 2],
  },
  {
    name: 'Cavity brick',
    skins: [
      { name: 'Brick', thickness: 110, function: 'structure' },
      { name: 'Cavity', thickness: 50, function: 'cavity' },
      { name: 'Brick', thickness: 110, function: 'structure' },
    ],
    core: [0, 2],
  },
  {
    name: 'Stud partition',
    skins: [
      { name: 'Plasterboard', thickness: 13, function: 'finish' },
      { name: 'Stud', thickness: 90, function: 'structure' },
      { name: 'Plasterboard', thickness: 13, function: 'finish' },
    ],
    core: [1, 1],
  },
];

/** A new wall type from a preset (the first preset by default). */
export const wallTypeFromPreset = (id: Id, mark: string, preset: WallTypePreset = WALL_TYPE_PRESETS[0], name?: string): WallType => ({
  id,
  name: name ?? preset.name,
  mark,
  skins: preset.skins.map((k) => ({ ...k })),
  core: [...preset.core] as [number, number],
});

/** How many walls use each type (by id). */
export const wallTypeUsage = (m: Pick<SceneModel, 'walls' | 'wallTypes'>): Record<Id, number> => {
  const out: Record<Id, number> = {};
  for (const w of Object.values(m.walls)) {
    const t = wallTypeOf(m, w);
    if (t) out[t.id] = (out[t.id] ?? 0) + 1;
  }
  return out;
};

/** The skins as one line, "Brick 110 / Cavity 40 / ...", the core in brackets. */
export const wallTypeSkinsText = (t: WallType): string =>
  t.skins
    .map((k, i) => {
      const label = `${k.name.trim() || WALL_SKIN_FUNCTION_LABELS[k.function]} ${fmtMm(k.thickness)}`;
      return i === t.core[0] && i === t.core[1] ? `[${label}]` : i === t.core[0] ? `[${label}` : i === t.core[1] ? `${label}]` : label;
    })
    .join(' / ');

const fmtMm = (v: number): string => String(Math.round(v * 10) / 10);

/** One row of the wall type schedule. */
export interface WallTypeScheduleRow {
  id: Id;
  mark: string;
  name: string;
  /** Total thickness (mm), the sum of the skins. */
  thickness: number;
  /** The skins, left to right, the core in brackets. */
  skins: string;
  /** Walls using the type. */
  count: number;
}

/** Wall type schedule rows, sorted by mark (natural order: WT2 before WT10). */
export const wallTypeScheduleRows = (m: Pick<SceneModel, 'walls' | 'wallTypes'>): WallTypeScheduleRow[] => {
  const usage = wallTypeUsage(m);
  return wallTypesOf(m)
    .map((t) => ({
      id: t.id,
      mark: t.mark,
      name: t.name,
      thickness: wallTypeThickness(t),
      skins: wallTypeSkinsText(t),
      count: usage[t.id] ?? 0,
    }))
    .sort((a, b) => a.mark.localeCompare(b.mark, undefined, { numeric: true }) || a.name.localeCompare(b.name));
};

/** Columns of the printed wall type schedule (paper mm from the left edge). */
export const WALL_TYPE_SCHEDULE_COLUMNS: readonly { label: string; at: number }[] = [
  { label: 'Mark', at: 0 },
  { label: 'Name', at: 14 },
  { label: 'Thickness', at: 52 },
  { label: 'Skins', at: 72 },
];
/** Printed width of the wall type schedule (paper mm). */
export const WALL_TYPE_SCHEDULE_WIDTH = 170;

/** The skins of a wall from its left face to its right face (the type's order, reversed when flipped). */
export const orderedWallSkins = (t: WallType, flipped: boolean | undefined): { skin: WallSkin; index: number; core: boolean }[] => {
  const list = t.skins.map((skin, index) => ({ skin, index, core: index >= t.core[0] && index <= t.core[1] }));
  return flipped ? list.reverse() : list;
};
