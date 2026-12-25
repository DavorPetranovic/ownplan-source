// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Every top-level key of the saved model survives a save and a load with its
 * content (weekly review 2026-11-21, action 1). The keys are read from
 * `interface SceneModel` itself, so a key added without a sample in
 * helpers/fullModel.ts fails here, and so does one the load forgets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deserializeModel,
  deserializeProject,
  deserializeSaveObject,
  emptyModel,
  projectSaveRoot,
  SCHEMA_VERSION,
  serializeModel,
  serializeProject,
  type LoadedProject,
} from '@core/index';
import { assembleFrame, decodeEntries, encodeSaveFrame, readFrame, splitSave } from '@core/persistence/saveParts';
import { useStore } from '@state/store';
import { sceneModelMembers, TYPES_FILE } from '../scripts/health/schema-bump-check.mjs';
import { fullModel } from './helpers/fullModel';

const KEYS = [...sceneModelMembers(fs.readFileSync(path.join(__dirname, '..', TYPES_FILE), 'utf8'))!.keys()];
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

type Bag = Record<string, unknown>;
const SAMPLE = fullModel() as unknown as Bag;
/** The keys whose content differs from the sample's, or that came or went. */
const lost = (m: unknown): string[] =>
  [...new Set([...KEYS, ...Object.keys(m as Bag)])].filter((k) => {
    try {
      expect((m as Bag)[k]).toEqual(SAMPLE[k]);
      return (k in (m as Bag)) !== (k in SAMPLE);
    } catch {
      return true;
    }
  });
const project = (): LoadedProject => ({
  activeSpaceId: 'space_model',
  spaceOrder: ['space_model', 'space_template'],
  spaces: {
    space_model: { id: 'space_model', name: 'Model', kind: '2d3d' },
    space_template: { id: 'space_template', name: 'A3 template', kind: '2d', master: { size: 'A3' } },
  },
  models: { space_model: fullModel(), space_template: { ...emptyModel(), parameters: fullModel().parameters } },
});

describe('the sample', () => {
  it('has every key of SceneModel, and no other', () => {
    expect(Object.keys(SAMPLE).sort()).toEqual([...KEYS].sort());
  });

  it('holds content of its own in every key: none is on the default a new model has', () => {
    const base = emptyModel() as unknown as Bag;
    const same = KEYS.filter((k) => k !== 'version' && JSON.stringify(SAMPLE[k]) === JSON.stringify(base[k]));
    expect(same).toEqual([]);
    const empty = KEYS.filter((k) => typeof SAMPLE[k] === 'object' && Object.keys(SAMPLE[k] as object).length === 0);
    expect(empty).toEqual([]);
    expect(SAMPLE.version).toBe(SCHEMA_VERSION);
  });
});

describe('nothing is lost', () => {
  it('in a single-model save', () => {
    expect(lost(deserializeModel(serializeModel(fullModel())))).toEqual([]);
  });

  it('in a project save', () => {
    expect(lost(deserializeProject(serializeProject(project()))!.models.space_model)).toEqual([]);
  });

  it('in a parts save', async () => {
    const root = assembleFrame(await decodeEntries(readFrame(await encodeSaveFrame(await splitSave(projectSaveRoot(project())))), true));
    const out = deserializeSaveObject(root);
    expect('project' in out && lost(out.project.models.space_model)).toEqual([]);
  });

  it('opened in the app and saved', () => {
    useStore.getState().loadJson(serializeProject(project()));
    const saved = useStore.getState().exportSaveObject().models as Bag;
    expect(lost(saved.space_model)).toEqual([]);
  });

  it('through an edit, undo and redo in the app', () => {
    const s = () => useStore.getState();
    s().loadJson(serializeProject(project()));
    const layer = s().addLayer('One more');
    const { [layer]: _new, ...layers } = s().model.layers;
    expect(lost({ ...s().model, layers })).toEqual([]);
    s().undo();
    expect(lost(s().model)).toEqual([]);
    s().redo();
    expect(lost({ ...s().model, layers })).toEqual([]);
  });
});
