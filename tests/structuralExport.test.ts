// @vitest-environment jsdom
/**
 * Beams and columns in printed output and the agent kit (v82): a plan sheet
 * prints a column's profile filled under a cut-weight outline and a beam's
 * outline plus a dash-dot axis (SVG and PDF share structuralOnPlan /
 * structuralPrint); elevations project their bodies; the agent tools import a
 * catalogue size and place members through the store.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSolidOp,
  createStructuralMember,
  createWall,
  emptyModel,
  projectModelElevation,
  sheetToSvg,
  sheetsToPdf,
  sheetToDxf,
  LEVEL_0_ID,
  type SceneModel,
} from '../src/core/index';
import { structuralOnPlan, structuralPrint } from '../src/core/export/svg';
import { cutLineWeight } from '../src/core/export/planPrint';
import { useStore } from '@state/store';
import { addBlock, rect } from './terrainSolid.helpers';
import { registerCoreAgentTools } from '../src/agent/coreTools';
import { executeToolCall } from '../src/agent/tools';

const SHEET = 'sheet-1';

/** One wall (the plan's placement origin comes from linework), a beam, a column and a 1:100 plan sheet. */
const sample = (): { m: SceneModel; beamId: string; columnId: string } => {
  const m = emptyModel();
  createWall(m, [[0, -2_000], [6_000, -2_000]], 'W0', { thickness: 200, levelId: LEVEL_0_ID });
  const beamId = createStructuralMember(m, { kind: 'beam', start: [0, 1_000], end: [4_000, 1_000] });
  const columnId = createStructuralMember(m, { kind: 'column', position: [5_000, 0] });
  m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  m.sheets[SHEET] = {
    id: SHEET,
    name: 'S-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId: 'v1', sheetRect: { x: 20, y: 60, w: 500, h: 350 } } },
    titleBlock: { project: 'Test', drawingNo: 'S-101' },
  };
  return { m, beamId, columnId };
};

const GROUP = /<g stroke="[^"]+" stroke-width="[^"]+" fill="none"[^>]*><path d="[^"]*"\/><\/g>/g;
const groups = (svg: string): string[] => svg.match(GROUP) ?? [];

describe('plan print', () => {
  it('both members are on the plan; a column fills and cuts, a beam has a dash-dot axis', () => {
    const { m, beamId, columnId } = sample();
    const on = structuralOnPlan(m, m.views.v1, LEVEL_0_ID, null).map((x) => x.id);
    expect(on.sort()).toEqual([beamId, columnId].sort());

    const col = structuralPrint(m, m.structuralMembers![columnId], null)!;
    expect(col.fill).toBeTruthy();
    expect(col.outline.weight).toBe(cutLineWeight(100));
    expect(col.axis).toBeNull();

    const beam = structuralPrint(m, m.structuralMembers![beamId], null)!;
    expect(beam.fill).toBeNull();
    expect(beam.axis).not.toBeNull();
    expect(beam.axis!.a.lineType.segments.length).toBeGreaterThan(1);
  });

  it('the SVG sheet gains the column fill, both outlines and the dashed axis', () => {
    const { m } = sample();
    const without: SceneModel = { ...m, structuralMembers: {} };
    const base = new Set(groups(sheetToSvg(without, SHEET)));
    const svg = sheetToSvg(m, SHEET);
    const added = groups(svg).filter((g) => !base.has(g));
    // Column outline, beam outline, beam axis.
    expect(added.length).toBe(3);
    expect(added.some((g) => g.includes(`stroke-width="${cutLineWeight(100)}"`))).toBe(true);
    expect(added.filter((g) => g.includes('stroke-dasharray')).length).toBe(1);
    expect(svg).toMatch(/<path d="[^"]*Z" fill="[^"]+" fill-rule="evenodd" stroke="none"\/>/);
  });

  it('a member on another storey prints only there', () => {
    const { m, columnId } = sample();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
    m.structuralMembers![columnId] = { ...m.structuralMembers![columnId], levelId: 'level-1' };
    expect(structuralOnPlan(m, m.views.v1, LEVEL_0_ID, null).map((x) => x.id)).not.toContain(columnId);
    expect(structuralOnPlan(m, m.views.v1, 'level-1', null).map((x) => x.id)).toEqual([columnId]);
  });

  it('the PDF draws the same content (more ops than without members)', () => {
    const { m } = sample();
    const without: SceneModel = { ...m, structuralMembers: {} };
    const a = sheetsToPdf(m, [SHEET]);
    const b = sheetsToPdf(without, [SHEET]);
    const len = (x: unknown): number => (typeof x === 'string' ? x.length : (x as Uint8Array).length);
    expect(len(a)).toBeGreaterThan(len(b));
  });
});

describe('plan print under the plan cut: solid-op operands', () => {
  const PLAN_CUT = { planCut: true };
  /** Every print format of the sheet under the plan cut, as comparable tokens. */
  const prints = (m: SceneModel): { svg: string[]; pdf: string[]; dxf: string[] } => ({
    svg: sheetToSvg(m, SHEET, undefined, undefined, PLAN_CUT).split('<'),
    pdf: new TextDecoder('latin1').decode(sheetsToPdf(m, [SHEET], undefined, undefined, PLAN_CUT)).split('stream')[1].split('\n'),
    dxf: dxfEntities(sheetToDxf(m, SHEET, PLAN_CUT)),
  });
  /** The ENTITIES section as one token per entity, handles left out (they renumber). */
  const dxfEntities = (dxf: string): string[] => {
    const lines = dxf.split('\n');
    const out: string[] = [];
    let on = false;
    let cur: string[] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = Number(lines[i]);
      const value = lines[i + 1];
      if (code === 2 && value === 'ENTITIES') on = true;
      if (!on) continue;
      if (code === 0) {
        if (cur.length) out.push(cur.join(' '));
        cur = [];
        if (value === 'ENDSEC') break;
      }
      if (code !== 5 && code !== 330) cur.push(`${code}:${value}`);
    }
    return out;
  };
  /** What `b` holds that `a` does not (multiset). */
  const gained = (a: string[], b: string[]): string[] => {
    const left = new Map<string, number>();
    for (const x of a) left.set(x, (left.get(x) ?? 0) + 1);
    return b.filter((x) => {
      const n = left.get(x) ?? 0;
      if (n) left.set(x, n - 1);
      return n === 0;
    });
  };
  /** One wall for the placement origin, a column, a beam and a plan sheet. */
  const base = (): { m: SceneModel; beamId: string; columnId: string } => {
    const r = sample();
    r.m.views.v1 = { ...r.m.views.v1, scale: 100 };
    return r;
  };

  it('structuralOnPlan leaves an operand member out only under the plan cut', () => {
    const { m, beamId, columnId } = base();
    const plainCol = createStructuralMember(m, { kind: 'column', position: [5_500, 0] });
    createSolidOp(m, 'subtract', columnId, [beamId]);
    const ids = (cut: boolean): string[] => structuralOnPlan(m, m.views.v1, LEVEL_0_ID, null, cut).map((x) => x.id);
    expect(ids(false).sort()).toEqual([beamId, columnId, plainCol].sort());
    expect(ids(true)).toEqual([plainCol]);
  });

  it('an operator column prints nothing of its own in SVG, PDF and DXF', () => {
    const { m, beamId, columnId } = base();
    delete m.structuralMembers![beamId];
    const slab = addBlock(m, rect(600, 600, 4_700, -300), 200, 1_000);
    const without: SceneModel = structuredClone(m);
    delete without.structuralMembers![columnId];
    createSolidOp(m, 'subtract', slab, [columnId]);
    const a = prints(without);
    const b = prints(m);
    for (const k of ['svg', 'pdf', 'dxf'] as const) expect(gained(a[k], b[k]), k).toEqual([]);
  });

  it('a target column prints its poche without the ring symbol; a plain column still prints both', () => {
    const { m, beamId, columnId } = base();
    // The beam (an operator) cuts the column: both are operands. While the CSG
    // engine is pending the column's poche is its plain body, so the only
    // difference from the plain column is the ring symbol.
    const plain: SceneModel = structuredClone(m);
    delete plain.structuralMembers![beamId];
    const none: SceneModel = structuredClone(plain);
    delete none.structuralMembers![columnId];
    createSolidOp(m, 'subtract', columnId, [beamId]);
    const p = prints(plain);
    const t = prints(m);
    const n = prints(none);
    for (const k of ['svg', 'pdf', 'dxf'] as const) {
      // The plain column prints over the empty plan (poche + symbol).
      expect(gained(n[k], p[k]).length, k).toBeGreaterThan(0);
      // The target prints a strict subset of the plain column: its symbol is gone.
      expect(gained(p[k], t[k]), k).toEqual([]);
      expect(gained(t[k], p[k]).length, k).toBeGreaterThan(0);
      // ...and it still prints its poche over the empty plan.
      expect(gained(n[k], t[k]).length, k).toBeGreaterThan(0);
    }
  });
});

describe('elevation', () => {
  it('projects member bodies', () => {
    const { m } = sample();
    const without: SceneModel = { ...m, structuralMembers: {} };
    expect(projectModelElevation(m, 'x').length).toBeGreaterThan(projectModelElevation(without, 'x').length);
  });
});

describe('agent tools', () => {
  const INITIAL_STATE = useStore.getState();
  afterEach(() => useStore.setState(INITIAL_STATE, true));
  registerCoreAgentTools();
  const call = (tool: string, input: Record<string, unknown> = {}) =>
    executeToolCall({ id: 't1', tool, input }, useStore.getState());

  it('profile.import adds a catalogue size once', () => {
    const a = call('profile.import', { catalogueKey: 'au:310UB40.4' });
    expect(a.ok).toBe(true);
    const id = (JSON.parse(a.output) as { id: string }).id;
    expect(useStore.getState().model.sectionProfiles[id]?.catalogueKey).toBe('au:310UB40.4');
    const b = call('profile.import', { catalogueKey: 'au:310UB40.4' });
    expect((JSON.parse(b.output) as { id: string }).id).toBe(id);
    expect(call('profile.import', { catalogueKey: 'au:nope' }).ok).toBe(false);
  });

  it('structural.create places a beam with a catalogue profile through the store', () => {
    const r = call('structural.create', { kind: 'beam', start: [0, 0], end: [5_000, 0], startZ: 2_400, catalogueKey: 'au:310UB40.4' });
    expect(r.ok).toBe(true);
    const id = (JSON.parse(r.output) as { id: string }).id;
    const s = useStore.getState();
    const beam = s.model.structuralMembers?.[id];
    expect(beam?.kind).toBe('beam');
    if (beam?.kind !== 'beam') return;
    expect(beam.start).toEqual([0, 0]);
    expect(beam.end).toEqual([5_000, 0]);
    expect(beam.startZ).toBe(2_400);
    expect(beam.endZ).toBe(2_400);
    expect(s.model.sectionProfiles[beam.sectionProfileId!]?.catalogueKey).toBe('au:310UB40.4');
    expect(call('model.list', { table: 'structuralMembers' }).output).toContain(id);
  });

  it('structural.create places a column and refuses bad input', () => {
    const r = call('structural.create', { kind: 'column', position: [1_000, 2_000], height: 2_800 });
    expect(r.ok).toBe(true);
    const id = (JSON.parse(r.output) as { id: string }).id;
    const col = useStore.getState().model.structuralMembers?.[id];
    expect(col?.kind).toBe('column');
    expect(call('structural.create', { kind: 'beam', start: [0, 0], end: [0, 0] }).ok).toBe(false);
    expect(call('structural.create', { kind: 'brace' }).ok).toBe(false);
    expect(call('structural.create', { kind: 'column', position: [1] }).ok).toBe(false);
  });
});
