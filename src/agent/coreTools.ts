/**
 * M1 read + M2 write starter toolset (P4.17) — the first concrete tools in
 * the registry (`tools.ts` shipped empty at M0). Reads serialize live model
 * state; writes drive the SAME store actions the user's gestures call
 * (`startDrawRegion` → `addDrawPoint` → `closeDraw`, `setExtrusionHeight`,
 * `setExtrusionAreaClass`), so every agent edit is an ordinary undoable
 * commit that lands in the P1 action log like any human edit. This is the
 * reproduction loop's Route B: tool-driven authoring through the command
 * surface, not save-file injection.
 *
 * Registered once from App.tsx (`registerCoreAgentTools()`); the module is
 * UI-independent so headless tests register it too.
 */
import {
  areaByClassM2,
  daScheduleRows,
  resolveRoof,
  AREA_CLASSES,
  type AreaClass,
  type RoofPatch,
  type SceneModel,
} from '@core/index';
import { slabTypeOf } from '@core/slabs';
import { useStore } from '@state/store';
import { registerAgentTool } from './tools';

const TABLES = [
  'edges',
  'profiles',
  'extrusions',
  'walls',
  'terrains',
  'levels',
  'layers',
  'parameters',
  'views',
  'sheets',
  'annotations',
  'references',
  'sectionLines',
  'groups',
  'stairs',
  'stairStyles',
  'sectionProfiles',
  'structuralMembers',
  'roofs',
  'rooms',
  'railings',
  'wallTypes',
] as const;

const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const xy = (v: unknown, what: string): [number, number] => {
  if (!Array.isArray(v) || v.length !== 2 || !v.every(finiteNum)) throw new Error(`${what} must be [x, y] in mm`);
  return [v[0], v[1]];
};

/**
 * The section profile id a structural tool input names: `profileId` (an id of
 * model.sectionProfiles) or `catalogueKey` (imported first, through the same
 * store action the Profiles window runs). Undefined = the default profile.
 */
const profileIdOf = (input: Record<string, unknown>): string | undefined => {
  if (typeof input.profileId === 'string' && input.profileId) {
    if (!useStore.getState().model.sectionProfiles?.[input.profileId]) throw new Error(`no section profile "${input.profileId}"`);
    return input.profileId;
  }
  if (typeof input.catalogueKey === 'string' && input.catalogueKey) {
    const id = useStore.getState().importCatalogueProfile(input.catalogueKey);
    if (!id) throw new Error(`unknown catalogue key "${input.catalogueKey}" (keys look like "au:310UB40.4")`);
    return id;
  }
  return undefined;
};

const tableOf = (m: SceneModel, table: string): Record<string, { id?: string; name?: string }> | null => {
  if (!(TABLES as readonly string[]).includes(table)) return null;
  return (m as unknown as Record<string, Record<string, { id?: string; name?: string }>>)[table] ?? null;
};

const isAreaClass = (v: unknown): v is AreaClass =>
  typeof v === 'string' && (AREA_CLASSES as readonly string[]).includes(v);

export const registerCoreAgentTools = (): void => {
  // ── M1 reads ───────────────────────────────────────────────────────────
  registerAgentTool({
    name: 'model.summary',
    description:
      'Counts per entity table for the ACTIVE Space model, plus the Space list and active level. Call first to orient.',
    inputSchema: { type: 'object', properties: {} },
    run: (_input, s) => {
      const counts: Record<string, number> = {};
      for (const t of TABLES) counts[t] = Object.keys(tableOf(s.model, t) ?? {}).length;
      return JSON.stringify({
        activeSpace: s.spaces[s.activeSpaceId]?.name ?? s.activeSpaceId,
        spaces: s.spaceOrder.map((id) => s.spaces[id]?.name ?? id),
        activeLevelId: s.activeLevelId,
        counts,
      });
    },
  });

  registerAgentTool({
    name: 'model.list',
    description: 'List records of one table (id + name), capped at 200 rows.',
    inputSchema: {
      type: 'object',
      properties: { table: { type: 'string', enum: [...TABLES] } },
      required: ['table'],
    },
    run: (input, s) => {
      const table = tableOf(s.model, String(input.table));
      if (!table) throw new Error(`unknown table "${String(input.table)}" (one of: ${TABLES.join(', ')})`);
      const rows = Object.values(table)
        .slice(0, 200)
        .map((r) => ({ id: r.id, name: r.name }));
      return JSON.stringify(rows);
    },
  });

  registerAgentTool({
    name: 'model.get',
    description: 'Fetch one record by table + id (full JSON, capped at 20 kB).',
    inputSchema: {
      type: 'object',
      properties: { table: { type: 'string', enum: [...TABLES] }, id: { type: 'string' } },
      required: ['table', 'id'],
    },
    run: (input, s) => {
      const table = tableOf(s.model, String(input.table));
      const rec = table?.[String(input.id)];
      if (!rec) throw new Error(`no ${String(input.table)} record "${String(input.id)}"`);
      const json = JSON.stringify(rec);
      return json.length > 20_000 ? `${json.slice(0, 20_000)}… (truncated)` : json;
    },
  });

  registerAgentTool({
    name: 'schedule.area',
    description:
      'The live DA area schedule: GFA per level (living class only), totals, site area/coverage, plus the per-area-class breakdown.',
    inputSchema: { type: 'object', properties: {} },
    run: (_input, s) =>
      JSON.stringify({ rows: daScheduleRows(s.model), byClass: areaByClassM2(s.model) }),
  });

  // ── M2 writes ──────────────────────────────────────────────────────────
  registerAgentTool({
    name: 'solid.createRegion',
    description:
      'Draw a slab: a closed outline extruded into a solid, through the same draw command a user runs. points: [[x,y]…] in mm (3+, unclosed ring); optional height (mm), areaClass (living|garage|porch|outdoor|other). Creates on the active level with an auto name ("Slab N" — no rename action exists yet). Returns the new solid id.',
    inputSchema: {
      type: 'object',
      properties: {
        points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, minItems: 3 },
        height: { type: 'number' },
        areaClass: { type: 'string', enum: [...AREA_CLASSES] },
      },
      required: ['points'],
    },
    run: (input, s) => {
      const pts = input.points as [number, number][];
      if (!Array.isArray(pts) || pts.length < 3) throw new Error('points must be 3+ [x,y] pairs');
      for (const p of pts) {
        if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) {
          throw new Error(`bad point ${JSON.stringify(p)} — each must be [x, y] in mm`);
        }
      }
      const before = new Set(Object.keys(s.model.extrusions));
      // `s` is a snapshot: its action refs are live (they close over the
      // store's set/get) but its DATA goes stale the moment an action runs —
      // post-action reads must go through useStore.getState().
      s.startDrawRegion();
      for (const [x, y] of pts) s.addDrawPoint([x, y]);
      s.closeDraw(undefined, true);
      s.cancelDraw(); // the Slab tool stays armed for a person; the agent is done with it
      const fresh = useStore.getState();
      const created = Object.keys(fresh.model.extrusions).find((id) => !before.has(id));
      if (!created) throw new Error('draw did not produce a solid (points may be collinear/self-intersecting)');
      if (typeof input.height === 'number' && Number.isFinite(input.height)) {
        fresh.setExtrusionHeight(created, input.height);
      }
      if (isAreaClass(input.areaClass) && input.areaClass !== 'living') {
        fresh.setExtrusionAreaClass(created, input.areaClass);
      }
      return JSON.stringify({ id: created });
    },
  });

  registerAgentTool({
    name: 'roof.create',
    description:
      'Create a roof (v83) on the active level: points = the plate line [[x,y]...] in mm (4+, right-angled, unclosed); ' +
      'pitchDeg (default 22.5), plateHeight = plate above the storey (mm, default 0), overhang (mm, default 450), ' +
      'vergeOverhang (mm, gable edges), thickness (mm, default 250), gableEdges = indices i of the edges points[i] -> ' +
      'points[i+1] that are gable ends, materialId, name. Returns the new id and whether the solver accepted it.',
    inputSchema: {
      type: 'object',
      properties: {
        points: { type: 'array', items: { type: 'array', items: { type: 'number' } }, minItems: 4 },
        pitchDeg: { type: 'number' },
        plateHeight: { type: 'number' },
        overhang: { type: 'number' },
        vergeOverhang: { type: 'number' },
        thickness: { type: 'number' },
        gableEdges: { type: 'array', items: { type: 'integer' } },
        materialId: { type: 'string' },
        name: { type: 'string' },
      },
      required: ['points'],
    },
    run: (input, s) => {
      const pts = input.points as [number, number][];
      if (!Array.isArray(pts) || pts.length < 4) throw new Error('points must be 4+ [x,y] pairs');
      for (const p of pts)
        if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))
          throw new Error(`bad point ${JSON.stringify(p)}: each must be [x, y] in mm`);
      const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      const gables = new Set(Array.isArray(input.gableEdges) ? (input.gableEdges as unknown[]).filter((i) => Number.isInteger(i)) : []);
      const pitchDeg = num(input.pitchDeg);
      const materialId = typeof input.materialId === 'string' ? input.materialId : undefined;
      if (materialId && !s.model.materials[materialId]) throw new Error(`no material "${materialId}"`);
      const id = s.createRoof({
        footprint: pts,
        ...(typeof input.name === 'string' && input.name ? { name: input.name } : {}),
        ...(pitchDeg !== undefined ? { pitch: (pitchDeg * Math.PI) / 180 } : {}),
        baseOffset: num(input.plateHeight),
        overhang: num(input.overhang),
        vergeOverhang: num(input.vergeOverhang),
        thickness: num(input.thickness),
        ...(gables.size ? { edges: pts.map((_, i) => (gables.has(i) ? { gable: true } : {})) } : {}),
        ...(materialId ? { materialId } : {}),
      });
      const fresh = useStore.getState();
      const r = resolveRoof(fresh.model, fresh.model.roofs![id]);
      return JSON.stringify(
        r.status === 'solved'
          ? { id, solved: true, eaveZ: r.eaveZ, ridgeZ: r.ridgeZ, planes: r.faces.length }
          : { id, solved: false, reason: r.reason, detail: r.detail },
      );
    },
  });

  registerAgentTool({
    name: 'roof.update',
    description:
      'Change a roof (v83): id, and any of pitchDeg, plateHeight (mm above its storey), overhang (mm), ' +
      'vergeOverhang (mm, gable edges; 0 removes it), thickness (mm), gableEdges = indices i of the edges points[i] -> ' +
      'points[i+1] that are gable ends (the full set; [] makes every edge pitched), materialId, name, levelId. ' +
      'Returns whether the solver accepted the result.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        pitchDeg: { type: 'number' },
        plateHeight: { type: 'number' },
        overhang: { type: 'number' },
        vergeOverhang: { type: 'number' },
        thickness: { type: 'number' },
        gableEdges: { type: 'array', items: { type: 'integer' } },
        materialId: { type: 'string' },
        name: { type: 'string' },
        levelId: { type: 'string' },
      },
      required: ['id'],
    },
    run: (input, s) => {
      const id = String(input.id);
      const roof = s.model.roofs?.[id];
      if (!roof) throw new Error(`no roof "${id}"`);
      const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      const patch: RoofPatch = {};
      const pitchDeg = num(input.pitchDeg);
      if (pitchDeg !== undefined) {
        if (pitchDeg <= 0 || pitchDeg >= 90) throw new Error('pitchDeg must be between 0 and 90');
        patch.pitch = (pitchDeg * Math.PI) / 180;
        patch.pitchParameterId = undefined; // an explicit pitch unlinks the parameter
      }
      if (num(input.plateHeight) !== undefined) patch.baseOffset = num(input.plateHeight);
      if (num(input.overhang) !== undefined) patch.overhang = num(input.overhang);
      if (num(input.vergeOverhang) !== undefined) patch.vergeOverhang = num(input.vergeOverhang);
      if (num(input.thickness) !== undefined) {
        if (num(input.thickness)! <= 0) throw new Error('thickness must be > 0');
        patch.thickness = num(input.thickness);
      }
      if (Array.isArray(input.gableEdges)) {
        const gables = new Set((input.gableEdges as unknown[]).filter((i) => Number.isInteger(i)));
        // Restating the gables keeps each edge's own pitch.
        patch.edges = roof.footprint.map((_, i) => {
          const pitch = roof.edges?.[i]?.pitch;
          return { ...(gables.has(i) ? { gable: true } : {}), ...(pitch !== undefined ? { pitch } : {}) };
        });
      }
      if (typeof input.materialId === 'string') {
        if (input.materialId && !s.model.materials[input.materialId]) throw new Error(`no material "${input.materialId}"`);
        patch.materialId = input.materialId || undefined;
      }
      if (typeof input.name === 'string' && input.name) patch.name = input.name;
      if (typeof input.levelId === 'string') {
        if (!s.model.levels[input.levelId]) throw new Error(`no storey "${input.levelId}"`);
        patch.levelId = input.levelId;
      }
      s.updateRoof(id, patch);
      const fresh = useStore.getState();
      const r = resolveRoof(fresh.model, fresh.model.roofs![id]);
      return JSON.stringify(
        r.status === 'solved'
          ? { id, solved: true, eaveZ: r.eaveZ, ridgeZ: r.ridgeZ, planes: r.faces.length }
          : { id, solved: false, reason: r.reason, detail: r.detail },
      );
    },
  });

  registerAgentTool({
    name: 'roof.delete',
    description: 'Delete a roof (v83) by id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: (input, s) => {
      const id = String(input.id);
      if (!s.model.roofs?.[id]) throw new Error(`no roof "${id}"`);
      s.deleteRoof(id);
      return JSON.stringify({ id, deleted: true });
    },
  });

  registerAgentTool({
    name: 'solid.setAreaClass',
    description: 'Set a solid’s statutory area class (GFA counts living only).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, areaClass: { type: 'string', enum: [...AREA_CLASSES] } },
      required: ['id', 'areaClass'],
    },
    run: (input, s) => {
      if (!s.model.extrusions[String(input.id)]) throw new Error(`no solid "${String(input.id)}"`);
      if (!isAreaClass(input.areaClass)) throw new Error(`areaClass must be one of ${AREA_CLASSES.join('|')}`);
      s.setExtrusionAreaClass(String(input.id), input.areaClass);
      return JSON.stringify({ id: input.id, areaClass: input.areaClass });
    },
  });

  registerAgentTool({
    name: 'profile.import',
    description:
      'Import a catalogue section size (AU steel and timber) into the project as a section profile; returns the existing profile when that size is already in. catalogueKey like "au:310UB40.4". Returns the profile id.',
    inputSchema: {
      type: 'object',
      properties: { catalogueKey: { type: 'string' } },
      required: ['catalogueKey'],
    },
    run: (input, s) => {
      const key = String(input.catalogueKey ?? '');
      const id = s.importCatalogueProfile(key);
      if (!id) throw new Error(`unknown catalogue key "${key}" (keys look like "au:310UB40.4")`);
      return JSON.stringify({ id });
    },
  });

  registerAgentTool({
    name: 'structural.create',
    description:
      'Place a beam or a column on the active level through the same store command the Beam / Column tools use. Beam: start, end ([x,y] mm), optional startZ / endZ (mm above the storey; endZ defaults to startZ). Column: position ([x,y] mm), optional rotation (radians), baseOffset (mm), height (mm; sets an unlinked top). Section: profileId (a sectionProfiles id) or catalogueKey (imported first); neither = the default profile. Returns the new id.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['beam', 'column'] },
        start: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        end: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        startZ: { type: 'number' },
        endZ: { type: 'number' },
        position: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
        rotation: { type: 'number' },
        baseOffset: { type: 'number' },
        height: { type: 'number' },
        profileId: { type: 'string' },
        catalogueKey: { type: 'string' },
        name: { type: 'string' },
      },
      required: ['kind'],
    },
    run: (input, s) => {
      const sectionProfileId = profileIdOf(input);
      const common = {
        ...(sectionProfileId ? { sectionProfileId } : {}),
        ...(typeof input.name === 'string' && input.name.trim() ? { name: input.name.trim() } : {}),
      };
      let id: string;
      if (input.kind === 'beam') {
        id = s.addStructural({
          kind: 'beam',
          start: xy(input.start, 'start'),
          end: xy(input.end, 'end'),
          ...(finiteNum(input.startZ) ? { startZ: input.startZ } : {}),
          ...(finiteNum(input.endZ) ? { endZ: input.endZ } : {}),
          ...common,
        });
      } else if (input.kind === 'column') {
        const height = finiteNum(input.height) && input.height > 0 ? input.height : undefined;
        id = s.addStructural({
          kind: 'column',
          position: xy(input.position, 'position'),
          ...(finiteNum(input.rotation) ? { rotation: input.rotation } : {}),
          ...(finiteNum(input.baseOffset) ? { baseOffset: input.baseOffset } : {}),
          // A given height only takes effect on an unlinked top (the stair height rules).
          ...(height ? { height, topLinked: false } : {}),
          ...common,
        });
      } else {
        throw new Error('kind must be "beam" or "column"');
      }
      if (!id) throw new Error(`${String(input.kind)} was not created (a beam needs two different points)`);
      return JSON.stringify({ id });
    },
  });

  registerAgentTool({
    name: 'solid.setHeight',
    description: 'Set a solid’s extrusion height (mm).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, height: { type: 'number' } },
      required: ['id', 'height'],
    },
    run: (input, s) => {
      const ex = s.model.extrusions[String(input.id)];
      if (!ex) throw new Error(`no solid "${String(input.id)}"`);
      const h = Number(input.height);
      if (!Number.isFinite(h) || h <= 0) throw new Error('height must be a positive number of mm');
      if (slabTypeOf(s.model, ex)) throw new Error('height is set by the slab build-up: change its slab type instead');
      s.setExtrusionHeight(String(input.id), h);
      return JSON.stringify({ id: input.id, height: h });
    },
  });
};
