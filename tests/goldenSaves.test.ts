/**
 * Golden saves: every save fixture (`tests/fixtures/save-vNN.json`, schema v5
 * through the current one) still loads, comes out stamped with the current
 * schema, and re-loads to the same project after a save (migrations are
 * idempotent). Plus the version-gated project migration that used to be dead:
 * the v47 → v48 revolve-editor variable hoist read the version AFTER
 * normalizeModel had stamped SCHEMA_VERSION (BIMCraft adoption scan item 4).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deserializeModel,
  deserializeProject,
  emptyModel,
  serializeProject,
  SCHEMA_VERSION,
  type LoadedProject,
} from '../src/core/index';

const DIR = join(__dirname, 'fixtures');
const SAVES = readdirSync(DIR).filter((f) => /^save-v\d+\.json$/.test(f)).sort();

/** A revolve-editor project whose region carries a pre-v48 variable. */
const v47EditorProject = (modelVersion: number | undefined) => {
  const model: Record<string, unknown> = { ...emptyModel() };
  if (modelVersion === undefined) delete model.version;
  else model.version = modelVersion;
  model.extrusions = {
    ex_region: {
      id: 'ex_region', name: 'Region', type: 'extrudeRegion', outerProfileId: 'p', holeProfileIds: [],
      height: 0, levelId: 'level_0',
      variables: {
        var_r: { id: 'var_r', name: 'R', value: 300, unit: 'mm', bindings: [{ target: 'sectionRadius', sectionIndex: 0 }] },
      },
    },
  };
  return JSON.stringify({
    format: 'cad-d-project',
    version: 47,
    activeSpaceId: 'space_editor',
    spaceOrder: ['space_editor'],
    spaces: { space_editor: { id: 'space_editor', name: 'Editor', kind: '2d3d', revolve: { sourceId: 'x' } } },
    models: { space_editor: model },
  });
};

describe('v47 → v48 revolve-editor variable hoist', () => {
  it('runs for a v47 editor model', () => {
    const out = deserializeProject(v47EditorProject(47))!;
    const m = out.models.space_editor;
    expect(m.extrusions.ex_region.variables).toBeUndefined();
    expect(m.variables?.var_r?.bindings).toEqual([{ target: 'regionRadius', regionId: 'ex_region' }]);
    expect(m.version).toBe(SCHEMA_VERSION);
  });

  it('treats a model with no version as the oldest schema', () => {
    const out = deserializeProject(v47EditorProject(undefined))!;
    expect(out.models.space_editor.variables?.var_r).toBeDefined();
    expect(out.models.space_editor.extrusions.ex_region.variables).toBeUndefined();
  });

  it('leaves a v48 editor model alone', () => {
    const out = deserializeProject(v47EditorProject(48))!;
    expect(out.models.space_editor.extrusions.ex_region.variables?.var_r).toBeDefined();
  });
});

describe('golden save fixtures', () => {
  it('finds the save fixtures', () => {
    expect(SAVES.length).toBeGreaterThanOrEqual(4);
  });

  it.each(SAVES)('%s loads, is stamped current, and re-loads identically', (file) => {
    const json = readFileSync(join(DIR, file), 'utf8');
    const project = deserializeProject(json);
    if (!project) {
      // Legacy single-model file.
      const m = deserializeModel(json);
      expect(m.version).toBe(SCHEMA_VERSION);
      return;
    }
    for (const m of Object.values(project.models)) expect(m.version).toBe(SCHEMA_VERSION);
    const again: LoadedProject = deserializeProject(serializeProject(project))!;
    expect(again).toEqual(project);
  });
});
