// @vitest-environment jsdom
/**
 * resolveViewSettings (v71, DM-72 / K-44 A): the one reader of a view's
 * display settings. Manual equals today's fields; View preset takes the
 * preset (the view keeps its own scale when the preset sets none); Inherit
 * takes the nearest folder preset up the parentId chain. Layer presets
 * resolve to a hidden set (grey draws as visible for now) and carry the layer
 * lock. A source scan fails on any direct read of the setting fields outside
 * the resolver.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyModel,
  resolveViewSettings,
  exceptionOf,
  inheritedPresetOf,
  folderOf,
  layerPresetStates,
  lockedLayerIds,
  selectionBlockedLayers,
  clearViewSettingRefs,
  createOpenPathProfile,
  type SceneModel,
  type View,
} from '../src/core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

/** Layers A..D, two works filters' worth of ids, two 3D styles, presets and folders. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  for (const id of ['A', 'B', 'C', 'D']) m.layers[id] = { id, name: `Layer ${id}` };
  m.styles3d.st = { id: 'st', name: 'Shaded' } as SceneModel['styles3d'][string];
  m.layerPresets.lpDA = { id: 'lpDA', name: 'DA', states: { A: 'hidden', B: 'grey' }, otherLayers: 'visible' };
  m.layerPresets.lpOnly = { id: 'lpOnly', name: 'Only A', states: { A: 'visible' }, otherLayers: 'hidden', locked: ['A'] };
  m.viewPresets.pDA = { id: 'pDA', name: 'DA plan', settings: { layerPresetId: 'lpDA', renovationFilterId: 'reno-proposed' } };
  m.viewPresets.pDemo = {
    id: 'pDemo', name: 'Demolition', settings: { hiddenLayers: ['D'], renovationFilterId: 'reno-demolition', scale: 200 },
  };
  // Plans (pDA) > Ground (no preset) ; Plans > Demo (pDemo, a new branch)
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: ['vIn'], viewPresetId: 'pDA' };
  m.viewFolders.ground = { id: 'ground', name: 'Ground', order: 0, parentId: 'plans', items: ['vDeep', 'vManual'] };
  m.viewFolders.demo = { id: 'demo', name: 'Demo', order: 1, parentId: 'plans', items: ['vDemo'], viewPresetId: 'pDemo' };
  m.viewFolders.loose = { id: 'loose', name: 'Loose', order: 2, items: ['vLoose'] };
  const plan = (id: string, extra: Partial<View> = {}): View => ({ id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, ...extra });
  m.views.vManual = plan('vManual', { hiddenLayers: ['C'], renovationFilterId: 'reno-existing', style3dId: 'st' });
  m.views.vIn = plan('vIn', { settingsMode: 'inherit', hiddenLayers: ['C'] });
  m.views.vDeep = plan('vDeep', { settingsMode: 'inherit', scale: 50 });
  m.views.vDemo = plan('vDemo', { settingsMode: 'inherit' });
  m.views.vLoose = plan('vLoose', { settingsMode: 'inherit', hiddenLayers: ['B'] });
  m.views.vPreset = plan('vPreset', { settingsMode: 'preset', viewPresetId: 'pDemo', scale: 75 });
  m.views.vDangling = plan('vDangling', { settingsMode: 'preset', viewPresetId: 'gone', hiddenLayers: ['D'] });
  return m;
};

describe('resolveViewSettings', () => {
  it('manual (absent mode) equals the view\'s own fields', () => {
    const m = fixture();
    const r = resolveViewSettings(m.views.vManual, m);
    expect(r).toMatchObject({
      mode: 'manual', viewPresetId: null, folderId: null, layerPresetId: null,
      hiddenLayers: ['C'], renovationFilterId: 'reno-existing', style3dId: 'st', scale: 100,
    });
    // Absent fields mean none.
    const bare = resolveViewSettings({ id: 'x', name: 'x', kind: 'plan', scale: 50 }, m);
    expect(bare).toMatchObject({ hiddenLayers: [], renovationFilterId: null, style3dId: null, scale: 50 });
  });

  it('preset: the preset\'s values, and the view\'s scale unless the preset sets one', () => {
    const m = fixture();
    const r = resolveViewSettings(m.views.vPreset, m);
    expect(r).toMatchObject({ mode: 'preset', viewPresetId: 'pDemo', hiddenLayers: ['D'], renovationFilterId: 'reno-demolition', scale: 200 });
    m.views.vPreset.viewPresetId = 'pDA';
    const r2 = resolveViewSettings(m.views.vPreset, m);
    expect(r2.scale).toBe(75);
    expect(r2.layerPresetId).toBe('lpDA');
    expect(r2.hiddenLayers).toEqual(['A']);
    expect(r2.greyLayers).toEqual(['B']); // stored grey, drawn as visible for now
    expect(r2.style3dId).toBeNull(); // the preset sets none: none, never the view's own
  });

  it('a dangling preset falls back to the view\'s own fields', () => {
    const m = fixture();
    expect(resolveViewSettings(m.views.vDangling, m)).toMatchObject({ viewPresetId: null, hiddenLayers: ['D'] });
  });

  it('inherit: nearest folder preset up the chain; a subfolder preset starts a new branch', () => {
    const m = fixture();
    expect(resolveViewSettings(m.views.vIn, m)).toMatchObject({ viewPresetId: 'pDA', folderId: 'plans', hiddenLayers: ['A'] });
    // Ground carries no preset: Plans' applies, and the view keeps its own scale.
    expect(resolveViewSettings(m.views.vDeep, m)).toMatchObject({ viewPresetId: 'pDA', folderId: 'plans', scale: 50 });
    expect(resolveViewSettings(m.views.vDemo, m)).toMatchObject({ viewPresetId: 'pDemo', folderId: 'demo', scale: 200 });
    // Nothing to inherit: the view's own fields.
    expect(resolveViewSettings(m.views.vLoose, m)).toMatchObject({ viewPresetId: null, hiddenLayers: ['B'] });
    expect(inheritedPresetOf(m, 'ground')).toEqual({ presetId: 'pDA', folderId: 'plans' });
    expect(folderOf(m, 'vDeep')?.id).toBe('ground');
  });

  it('a parentId cycle does not hang', () => {
    const m = fixture();
    m.viewFolders.plans.parentId = 'ground';
    delete m.viewFolders.plans.viewPresetId;
    expect(resolveViewSettings(m.views.vDeep, m).viewPresetId).toBeNull();
  });

  it('exceptionOf marks views that do not take their folder\'s preset', () => {
    const m = fixture();
    expect(exceptionOf(m, m.views.vManual)).toBe('manual');
    expect(exceptionOf(m, m.views.vDeep)).toBeNull();
    expect(exceptionOf(m, m.views.vLoose)).toBeNull();
    m.views.vDeep = { ...m.views.vDeep, settingsMode: 'preset', viewPresetId: 'pDemo' };
    expect(exceptionOf(m, m.views.vDeep)).toBe('preset');
    m.views.vDeep.viewPresetId = 'pDA';
    expect(exceptionOf(m, m.views.vDeep)).toBeNull();
  });
});

describe('layer presets', () => {
  it('states resolve to hidden / grey sets; otherLayers covers unnamed and later layers', () => {
    const m = fixture();
    expect(layerPresetStates(m, m.layerPresets.lpOnly)).toEqual({ hidden: ['B', 'C', 'D'], grey: [], locked: ['A'] });
    m.layers.E = { id: 'E', name: 'Created later' };
    expect(layerPresetStates(m, m.layerPresets.lpOnly).hidden).toContain('E');
    expect(layerPresetStates(m, m.layerPresets.lpDA).hidden).toEqual(['A']);
  });

  it('a manual view may show through a layer preset; a missing one falls back to the inline set', () => {
    const m = fixture();
    m.views.vManual.layerPresetId = 'lpOnly';
    expect(resolveViewSettings(m.views.vManual, m)).toMatchObject({ layerPresetId: 'lpOnly', hiddenLayers: ['B', 'C', 'D'], lockedLayers: ['A'] });
    delete m.layerPresets.lpOnly;
    expect(resolveViewSettings(m.views.vManual, m)).toMatchObject({ layerPresetId: null, hiddenLayers: ['C'] });
  });

  it('lock: per layer, by preset, and for layers a preset does not name', () => {
    const m = fixture();
    m.layers.D.locked = true;
    expect(lockedLayerIds(m)).toEqual({ D: true });
    m.layerPresets.lpDA.otherLayersLocked = true;
    m.views.vManual.layerPresetId = 'lpDA';
    expect(resolveViewSettings(m.views.vManual, m).lockedLayers.sort()).toEqual(['C', 'D']);
    expect(selectionBlockedLayers(m, { A: true }, 'vManual')).toEqual({ A: true, C: true, D: true });
    const none = emptyModel();
    const hidden = { X: true };
    expect(selectionBlockedLayers(none, hidden, null)).toBe(hidden);
  });

  it('a locked layer\'s elements are skipped by hover pick', () => {
    const m = emptyModel();
    m.layers.L = { id: 'L', name: 'Locked', locked: true };
    const pid = createOpenPathProfile(m, [[0, 0], [1000, 0]], 'Path', 'level-0');
    m.profiles[pid].layerId = 'L';
    const hoverAtPath = (model: SceneModel) => {
      useStore.setState({ model, activeLevelId: 'level-0', hover: null });
      useStore.getState().updateHoverAt([500, 0], 50, [0, 0]);
      return useStore.getState().hover;
    };
    expect(hoverAtPath(m)).toBeNull();
    const unlocked = structuredClone(m);
    unlocked.layers.L.locked = false;
    expect(hoverAtPath(unlocked)).not.toBeNull();
  });
});

describe('deleting a resource clears it from views and view presets', () => {
  it('clearViewSettingRefs', () => {
    const m = fixture();
    clearViewSettingRefs(m, 'renovationFilterId', 'reno-demolition');
    expect(m.viewPresets.pDemo.settings.renovationFilterId).toBeUndefined();
    clearViewSettingRefs(m, 'style3dId', 'st');
    expect(resolveViewSettings(m.views.vManual, m).style3dId).toBeNull();
  });
});

describe('activation goes through the resolver', () => {
  it('setActiveView on a preset view applies the preset\'s layers and filter', () => {
    useStore.setState({ model: fixture() });
    useStore.getState().setActiveView('vIn');
    const st = useStore.getState();
    expect(st.hiddenLayerIds).toEqual({ A: true });
    expect(st.activeRenovationFilterId).toBe('reno-proposed');
    // A 3D view opened puts its resolved settings on every tile (S7, M9 B).
    useStore.getState().setActiveView3d('vPreset');
    expect(useStore.getState().hiddenLayerIds).toEqual({ D: true });
    expect(useStore.getState().activeRenovationFilterId).toBe('reno-demolition');
    expect(useStore.getState().settingsViewId).toBe('vPreset');
  });
});

// --- K-44 A source scan ------------------------------------------------------

const SRC = join(__dirname, '..', 'src');
const FIELDS = 'hiddenLayers|renovationFilterId|style3dId';

/** Files allowed to read the fields directly: the resolver itself and the loader. */
const ALLOWED_FILES = new Set(['core/doc/viewSettings.ts', 'core/persistence/serialize.ts']);

/**
 * Receivers that are NOT views and legitimately carry fields of the same name:
 * the 3D pane bundle, the saved session block, a resolved-settings result and
 * the own-fields accessor. A call result (`resolveViewSettings(...).x`) is
 * allowed by the `)` receiver.
 *
 * Known limit: the allowlist is by NAME, so a view bound to one of these names
 * (or a destructure spread over several lines, or a destructured parameter)
 * gets past the scan. It is a tripwire for the common shapes; a type-level
 * guard would close it.
 */
const NON_VIEW_RECEIVERS = new Set(['pane3d', 'session', 'resolved', 'own', ')']);

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });

/** Drop comments (block and line) but keep line numbers. */
const stripComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** Direct READS of a view setting field: `x.field` / `x?.field`, not `x.field = ...` / `delete x.field`. */
export const directSettingReads = (file: string, src: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(`(delete\\s+)?([\\w$\\]\\)]+)\\??\\.(${FIELDS})\\b(?!\\s*=[^=])`, 'g');
  stripComments(src)
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(re)) {
        if (m[1]) continue; // delete x.field is a write
        const recv = m[2].endsWith(')') ? ')' : m[2].endsWith(']') ? ']' : m[2];
        if (NON_VIEW_RECEIVERS.has(recv)) continue;
        out.push(`${file}:${i + 1}: ${line.trim()}`);
      }
      // One-line destructuring reads: `const { hiddenLayers } = view`.
      for (const m of line.matchAll(destructureRe)) {
        if (!new RegExp(`(^|[{,\\s])(${FIELDS})\\b(?!\\s*\\()`).test(m[1])) continue;
        const src = m[2].replace(/[?!;]+$/, '');
        const recv = src.endsWith(')') ? ')' : src.split(/\??\./).pop()!;
        if (NON_VIEW_RECEIVERS.has(recv)) continue;
        out.push(`${file}:${i + 1}: ${line.trim()}`);
      }
    });
  return out;
};

const destructureRe = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([\w$.?[\]()!]+)/g;

describe('K-44 A: no direct reads of view setting fields', () => {
  it('the scan tells reads from writes', () => {
    const sample = [
      'const a = view.hiddenLayers ?? [];',
      'v.hiddenLayers = hidden;',
      'delete v.style3dId;',
      'if (v.style3dId === id) x();',
      'const r = resolveViewSettings(view, m).renovationFilterId;',
      'const p = pane3d ? pane3d.style3dId : null;',
      '// view.hiddenLayers in a comment',
      'm.views[id]?.renovationFilterId',
      'const { hiddenLayers, scale } = view;',
      'const { style3dId: st } = m.views[id];',
      'const { hiddenLayers } = s.pane3d;',
      'const { scale } = view;',
    ].join('\n');
    expect(directSettingReads('x.ts', sample)).toEqual([
      'x.ts:1: const a = view.hiddenLayers ?? [];',
      'x.ts:4: if (v.style3dId === id) x();',
      'x.ts:8: m.views[id]?.renovationFilterId',
      'x.ts:9: const { hiddenLayers, scale } = view;',
      'x.ts:10: const { style3dId: st } = m.views[id];',
    ]);
  });

  it('every reader outside the resolver goes through resolveViewSettings', () => {
    const offenders = walk(SRC).flatMap((p) => {
      const rel = relative(SRC, p).replace(/\\/g, '/');
      if (ALLOWED_FILES.has(rel)) return [];
      return directSettingReads(rel, readFileSync(p, 'utf8'));
    });
    expect(offenders).toEqual([]);
  });
});

// --- Scale: the same rule for View.scale (round 16 retest) --------------------

/**
 * `scale` is a common field name (placements, presets, working copies), so
 * this scan looks only at receivers that hold a View by convention: `view`,
 * `v`, `hv`, `firstView` and `views[...]`. Store-side `view` in state/store.ts
 * is the pane's working state, not a View.
 */
const SCALE_ALLOWED_FILES = new Set([...ALLOWED_FILES, 'state/store.ts']);

export const directViewScaleReads = (file: string, src: string): string[] => {
  const out: string[] = [];
  // `views[...]` may nest brackets (`m.views[s.viewports[id]?.viewId]`): lazy match to the `].scale`.
  const re = /(delete\s+)?\b(view|v|hv|firstView|views\[.*?\])\??\.scale\b(?!\s*=[^=])/g;
  stripComments(src)
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(re)) if (!m[1]) out.push(`${file}:${i + 1}: ${line.trim()}`);
      for (const m of line.matchAll(destructureRe)) {
        if (!/(^|[{,\s])scale\b(?!\s*\()/.test(m[1])) continue;
        if (/^(view|v|hv|firstView)$|views\[/.test(m[2].replace(/[?!;]+$/, ''))) out.push(`${file}:${i + 1}: ${line.trim()}`);
      }
    });
  return out;
};

describe('K-44 A: no direct reads of View.scale', () => {
  it('the scan tells reads from writes', () => {
    const sample = [
      'const s = view.scale;',
      'v.scale = 50;',
      'moved.scale = hv.scale;',
      'const k = m.views[id]?.scale ?? null;',
      'const p = placement.scale;',
      'const { scale } = view;',
      'if (v.scale === 100) x();',
      "const t = m.views[s.viewports[id]?.viewId ?? '']?.scale;",
    ].join('\n');
    expect(directViewScaleReads('x.ts', sample)).toEqual([
      'x.ts:1: const s = view.scale;',
      'x.ts:3: moved.scale = hv.scale;',
      'x.ts:4: const k = m.views[id]?.scale ?? null;',
      'x.ts:6: const { scale } = view;',
      'x.ts:7: if (v.scale === 100) x();',
      "x.ts:8: const t = m.views[s.viewports[id]?.viewId ?? '']?.scale;",
    ]);
  });

  it('every sheet, export and placement path reads the resolved scale', () => {
    const offenders = walk(SRC).flatMap((p) => {
      const rel = relative(SRC, p).replace(/\\/g, '/');
      if (SCALE_ALLOWED_FILES.has(rel)) return [];
      return directViewScaleReads(rel, readFileSync(p, 'utf8'));
    });
    expect(offenders).toEqual([]);
  });
});
