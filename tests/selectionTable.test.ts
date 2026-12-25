/**
 * The selection table (gap G35): one `{ kind, id }` record with a row per unit
 * kind, kept in step with the legacy `selected*Id` mirrors.
 *
 *  - completeness: every pick kind (src/core/pick.ts) and every palette kind
 *    has a route, every `selected*Id` field in AppState belongs to a row, and
 *    `clearedSelection` clears them all;
 *  - round trips per kind: the record path (`select`) and the legacy path
 *    (`setState({ selectedWallId })`) land on the same state, and clearing
 *    clears both.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore, type AppState } from '@state/store';
import { clearedSelection } from '@state/slices/clearTransient';
import {
  SELECTION_TABLE,
  TARGET_ROUTES,
  UNIT_FIELDS,
  selectedIdOf,
  selectedUnits,
  syncSelectionPatch,
  unitEntry,
  unitOfTarget,
  type UnitField,
} from '@state/selectionTable';
import { SWEEP_DELETE_FIELDS } from '@state/slices/selection';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
});

const src = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

/** The `kind` literals of one exported union type in a source file. */
const unionKinds = (file: string, typeName: string): string[] => {
  const text = src(file);
  const start = text.indexOf(`export type ${typeName} =`);
  expect(start, `${typeName} in ${file}`).toBeGreaterThanOrEqual(0);
  // The union ends at its last member: the first `};` closing a line (a trailing comment allowed).
  const rest = text.slice(start);
  const end = rest.search(/\}\s*;[ \t]*(\/\/[^\n]*)?\r?\n/) + 1;
  const body = rest.slice(0, end);
  return [...new Set([...body.matchAll(/\{\s*kind:\s*'(\w+)'/g)].map((m) => m[1]))];
};

describe('selection table: completeness', () => {
  it('every pick kind in src/core/pick.ts has a route', () => {
    const kinds = unionKinds('src/core/pick.ts', 'PickCandidate');
    expect(kinds.length).toBeGreaterThan(20);
    for (const k of kinds) expect(TARGET_ROUTES, `pick kind "${k}"`).toHaveProperty(k);
  });

  it('every palette target kind has a route', () => {
    const kinds = unionKinds('src/state/store.ts', 'PaletteTarget');
    for (const k of kinds) expect(TARGET_ROUTES, `palette kind "${k}"`).toHaveProperty(k);
  });

  it('every route names a unit kind in the table', () => {
    for (const [k, r] of Object.entries(TARGET_ROUTES)) {
      if (r.route === 'own') continue;
      for (const u of Array.isArray(r.unit) ? r.unit : [r.unit]) expect(() => unitEntry(u), `route "${k}"`).not.toThrow();
    }
  });

  it('every selected*Id field in AppState is a table row (no hand-wired slot)', () => {
    const text = src('src/state/store.ts');
    const body = text.slice(text.indexOf('export interface AppState'));
    const fields = [...body.matchAll(/^\s+(selected\w+Id): Id \| null;/gm)].map((m) => m[1]);
    expect(fields.length).toBeGreaterThan(10);
    expect([...fields].sort()).toEqual([...UNIT_FIELDS].sort());
  });

  it('kinds and fields are unique, and clearedSelection clears every one', () => {
    expect(new Set(SELECTION_TABLE.map((e) => e.kind)).size).toBe(SELECTION_TABLE.length);
    expect(new Set(UNIT_FIELDS).size).toBe(UNIT_FIELDS.length);
    const cleared = clearedSelection() as Record<string, unknown>;
    expect(cleared.selection).toBeNull();
    for (const f of UNIT_FIELDS) expect(cleared, f).toHaveProperty(f, null);
  });

  it('a row with a palette names a palette kind that routes back to it', () => {
    for (const e of SELECTION_TABLE) {
      if (!e.paletteKind) continue;
      const r = TARGET_ROUTES[e.paletteKind];
      expect(r.route, e.kind).toBe('unit');
      expect(r.route === 'unit' && r.unit, e.kind).toBe(e.kind);
    }
  });
});

describe('selection table: round trips per kind', () => {
  const others = (field: UnitField | undefined) => UNIT_FIELDS.filter((f) => f !== field);

  it.each(SELECTION_TABLE.map((e) => [e.kind, e] as const))('%s: select sets the record and its mirror only', (_k, e) => {
    s().select(e.kind, 'u1');
    expect(s().selection).toEqual({ kind: e.kind, id: 'u1' });
    if (e.field) expect(s()[e.field]).toBe('u1');
    for (const f of others(e.field)) expect(s()[f], f).toBeNull();
    expect(selectedIdOf(s(), e.kind)).toBe('u1');
    expect(selectedUnits(s())).toEqual([{ kind: e.kind, id: 'u1' }]);
  });

  it.each(SELECTION_TABLE.filter((e) => e.field).map((e) => [e.kind, e] as const))(
    '%s: the legacy field write derives the record',
    (_k, e) => {
      useStore.setState({ ...clearedSelection(), [e.field!]: 'u2' } as Partial<AppState>);
      expect(s().selection).toEqual({ kind: e.kind, id: 'u2' });
      // And clearing it the legacy way clears the record.
      useStore.setState({ [e.field!]: null } as Partial<AppState>);
      expect(s().selection).toBeNull();
    },
  );

  it.each(SELECTION_TABLE.map((e) => [e.kind, e] as const))('%s: select(kind, null) and clearSelection clear both sides', (_k, e) => {
    s().select(e.kind, 'u3');
    s().select(e.kind, null);
    expect(s().selection).toBeNull();
    for (const f of UNIT_FIELDS) expect(s()[f]).toBeNull();
    s().select(e.kind, 'u3');
    s().clearSelection();
    expect(s().selection).toBeNull();
    for (const f of UNIT_FIELDS) expect(s()[f]).toBeNull();
  });

  it('selecting another kind replaces the record and clears the first mirror', () => {
    s().select('wall', 'w1');
    s().select('stair', 's1');
    expect(s().selection).toEqual({ kind: 'stair', id: 's1' });
    expect(s().selectedWallId).toBeNull();
    expect(s().selectedStairId).toBe('s1');
  });

  it('a paste that fills two slots keeps both mirrors; the record names the earlier row', () => {
    useStore.setState({ ...clearedSelection(), selectedRevolveId: 'r1', selectedImportedModelId: 'm1' });
    expect(s().selectedRevolveId).toBe('r1');
    expect(s().selectedImportedModelId).toBe('m1');
    expect(s().selection).toEqual({ kind: 'revolve', id: 'r1' });
    expect(selectedIdOf(s(), 'importedModel')).toBe('m1');
  });

  it('an unrelated write keeps the record object (no needless re-render)', () => {
    s().select('wall', 'w1');
    const rec = s().selection;
    useStore.setState({ snapTolerance: 7 });
    expect(s().selection).toBe(rec);
  });

  it('a palette target selects its unit (a part selects its owner)', () => {
    s().openPalette({ kind: 'wall', id: 'w9' }, 0, 0);
    expect(s().selection).toEqual({ kind: 'wall', id: 'w9' });
    s().openPalette({ kind: 'spot', terrainId: 't9', id: 'sp' }, 0, 0);
    expect(s().selection).toEqual({ kind: 'terrain', id: 't9' });
    expect(s().selectedTerrainId).toBe('t9');
    s().openPalette({ kind: 'stair', id: 'st9' }, 0, 0);
    expect(s().selection).toEqual({ kind: 'stair', id: 'st9' });
    s().openPalette({ kind: 'edge', id: 'e9' }, 0, 0);
    expect(s().selection).toBeNull();
    expect(s().selectedEdgeIds).toEqual(['e9']);
  });

  it('unitOfTarget reads the owner of a sub-element and leaves own-slot targets alone', () => {
    expect(unitOfTarget({ kind: 'wallSegment', wallId: 'w', segIndex: 1 })).toEqual({ kind: 'wall', id: 'w' });
    expect(unitOfTarget({ kind: 'face', id: 'x' })).toEqual({ kind: 'extrusion', id: 'x' });
    expect(unitOfTarget({ kind: 'datum', id: 'p' })).toEqual({ kind: 'plane', id: 'p' });
    expect(unitOfTarget({ kind: 'vertex', point: [0, 0] })).toBeNull();
    expect(unitOfTarget({ kind: 'selection' })).toBeNull();
  });

  it('syncSelectionPatch leaves a patch that touches neither side untouched', () => {
    const patch = { snapTolerance: 3 } as Partial<AppState>;
    expect(syncSelectionPatch(s(), patch)).toBe(patch);
  });

  it('a kind with its own delete action deletes through it (Delete key path)', () => {
    let deleted: string | null = null;
    useStore.setState({ deleteStair: (id: string) => void (deleted = id) } as Partial<AppState>);
    s().select('stair', 'st1');
    s().deleteSelection();
    expect(deleted).toBe('st1');
    expect(s().selection).toBeNull();
  });

  it('writing the record to null clears the selection and every mirror', () => {
    s().select('wall', 'w1');
    expect(s().selectedWallId).toBe('w1');
    useStore.setState({ selection: null });
    expect(s().selection).toBeNull();
    const st = s() as unknown as Record<string, unknown>;
    for (const f of UNIT_FIELDS) expect(st[f], f).toBeNull();
  });

  it('a null record written with a filled mirror still selects that mirror', () => {
    s().select('wall', 'w1');
    useStore.setState({ selection: null, selectedWallId: null, selectedStairId: 'st1' } as Partial<AppState>);
    expect(s().selection).toEqual({ kind: 'stair', id: 'st1' });
  });

  it('a legacy re-select of the same unit keeps it selected', () => {
    s().select('wall', 'w1');
    useStore.setState({ ...clearedSelection(), selectedWallId: 'w1' } as Partial<AppState>);
    expect(s().selection).toEqual({ kind: 'wall', id: 'w1' });
    expect(s().selectedWallId).toBe('w1');
  });
});

describe('selection table: Delete coverage', () => {
  it('every row says how Delete removes it; an own row carries remove', () => {
    for (const e of SELECTION_TABLE) {
      expect(['own', 'sweep', 'none'], e.kind).toContain(e.deleteBy);
      expect(!!e.remove, `${e.kind} remove`).toBe(e.deleteBy === 'own');
    }
  });

  it('the sweep rows are exactly the kinds deleteSelection sweeps', () => {
    const sweepRows = SELECTION_TABLE.filter((e) => e.deleteBy === 'sweep').map((e) => e.field);
    expect([...sweepRows].sort()).toEqual([...SWEEP_DELETE_FIELDS].sort());
  });
});
