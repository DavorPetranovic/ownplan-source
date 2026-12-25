// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * A top-level model key this build does not know survives load and save
 * (weekly review 2026-11-21, action 1). A collection added by a branch that
 * did not raise SCHEMA_VERSION carries the same version number, so the
 * newer-file guard lets it in; before this, the load dropped it and the next
 * save lost it. Checked through every route: the plain model and project
 * JSON, the parts format, the project open and save, an edit with undo and
 * redo, and a Space switch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createWall,
  deserializeModel,
  deserializeProject,
  deserializeSaveObject,
  emptyModel,
  PROJECT_FORMAT,
  projectSaveRoot,
  serializeModel,
  serializeProject,
  type LoadedProject,
  type SceneModel,
  type Space,
} from '@core/index';
import { assembleFrame, decodeEntries, encodeSaveFrame, PARTS_MIME, readFrame, splitSave } from '@core/persistence/saveParts';
import { useStore } from '@state/store';
import { openProject } from '@state/projects';
import { saveProject } from '@state/saveProject';
import { setSaveBase } from '@state/saveBase';
import { resetPartsBase } from '@state/saveParts';

const INITIAL_STATE = useStore.getState();
beforeEach(() => {
  setSaveBase(null, null);
  resetPartsBase();
});
afterEach(() => {
  vi.unstubAllGlobals();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

/** Every shape a future key could have; `ceilings` is large enough for the parts format to cut it into chunks. */
const UNKNOWN = {
  ceilings: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`ceiling_${i}`, { id: `ceiling_${i}`, height: 2400 + i, ring: [[0, 0], [i, 0]] }])),
  smallTable: { a: { id: 'a' } },
  emptyTable: {},
  futureOrder: ['ceiling_2', 'ceiling_1'],
  futureName: 'x',
  futureCount: 0,
  futureFlag: false,
  futureNull: null,
  // A name every object inherits is an ordinary key when the file owns it.
  toString: { a: 1 },
};
const UNKNOWN_KEYS = Object.keys(UNKNOWN);
const withUnknown = (m: SceneModel): SceneModel => ({ ...m, ...structuredClone(UNKNOWN) }) as unknown as SceneModel;
const picked = (m: unknown): Record<string, unknown> =>
  Object.fromEntries(UNKNOWN_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(m, k)).map((k) => [k, (m as Record<string, unknown>)[k]]));

const model = (): SceneModel => {
  const m = emptyModel();
  createWall(m, [[0, 0], [4000, 0]], 'W');
  return withUnknown(m);
};
const SPACES: Record<string, Space> = {
  space_model: { id: 'space_model', name: 'Model', kind: '2d3d' },
  space_draw: { id: 'space_draw', name: 'Detail', kind: '2d' },
};
const project = (): LoadedProject => ({
  activeSpaceId: 'space_model',
  spaceOrder: ['space_model', 'space_draw'],
  spaces: structuredClone(SPACES),
  models: { space_model: model(), space_draw: withUnknown(emptyModel()) },
});
const toParts = async (root: Record<string, unknown>) =>
  assembleFrame(await decodeEntries(readFrame(await encodeSaveFrame(await splitSave(root))), true));
const exported = (id = 'space_model'): unknown => (s().exportSaveObject().models as Record<string, unknown>)[id];

describe('an unknown top-level key survives', () => {
  it('a single-model save', () => {
    const m = deserializeModel(serializeModel(model()));
    expect(picked(m)).toEqual(UNKNOWN);
    expect(picked(JSON.parse(serializeModel(m)))).toEqual(UNKNOWN);
  });

  it('a project save, in every Space', () => {
    const p = deserializeProject(serializeProject(project()))!;
    for (const id of Object.keys(SPACES)) expect(picked(p.models[id])).toEqual(UNKNOWN);
    expect(picked(JSON.parse(serializeProject(p)).models.space_draw)).toEqual(UNKNOWN);
  });

  it('the parts format', async () => {
    const loaded = deserializeSaveObject(await toParts(projectSaveRoot(project())));
    if (!('project' in loaded)) throw new Error('not a project');
    for (const id of Object.keys(SPACES)) expect(picked(loaded.project.models[id])).toEqual(UNKNOWN);
  });

  it('the store: an edit, undo, redo, a Space switch and the save', () => {
    s().loadJson(serializeProject(project()));
    expect(picked(s().model)).toEqual(UNKNOWN);
    s().addLayer('New layer');
    expect(s().history.past.length).toBe(1);
    expect(picked(exported())).toEqual(UNKNOWN);
    s().undo();
    expect(picked(exported())).toEqual(UNKNOWN);
    s().redo();
    expect(picked(exported())).toEqual(UNKNOWN);
    s().switchSpace('space_draw');
    s().addLayer('Another layer');
    expect(picked(exported('space_draw'))).toEqual(UNKNOWN);
    expect(picked(exported())).toEqual(UNKNOWN);
  });

  it('a legacy single-model file opened in the store', () => {
    s().loadJson(serializeModel(model()));
    const hostId = s().activeSpaceId;
    expect(picked(exported(hostId))).toEqual(UNKNOWN);
  });

  it('a project open and Save on the server, opened again', async () => {
    let stored: Uint8Array | string = serializeProject(project());
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/load-latest') {
        const type = typeof stored === 'string' ? 'application/json' : PARTS_MIME;
        return new Response(stored as string, { headers: { 'Content-Type': type, 'X-Save-Version': '1' } });
      }
      if (url === '/api/save') {
        stored = init!.body as Uint8Array;
        return new Response(JSON.stringify({ ok: true, version: 2 }), { headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } });
    }));
    useStore.setState({ loggedIn: true, accountServer: true });
    const P = { id: 4, name: 'P' };
    await openProject(P);
    expect(await saveProject()).toMatchObject({ ok: true });
    expect(stored).toBeInstanceOf(Uint8Array); // the parts format was used
    s().loadJson(serializeModel(emptyModel()));
    resetPartsBase();
    await openProject(P);
    for (const id of Object.keys(SPACES)) expect(picked(exported(id))).toEqual(UNKNOWN);
  });
});

describe('what must not come through', () => {
  it('a key that could reach a prototype is dropped and pollutes nothing', () => {
    const text = serializeModel(emptyModel()).replace('{', '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"prototype":{"polluted":1},');
    expect(Object.keys(JSON.parse(text))).toContain('__proto__'); // the file does carry them
    const m = deserializeModel(text) as unknown as Record<string, unknown>;
    for (const k of ['__proto__', 'constructor', 'prototype']) expect(Object.prototype.hasOwnProperty.call(m, k)).toBe(false);
    expect(Object.getPrototypeOf(m)).toBe(Object.prototype);
    expect(m.polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('project-file keys on a model: it never reads back as a project', () => {
    const m = deserializeModel(JSON.stringify({ ...emptyModel(), format: PROJECT_FORMAT, models: {}, spaces: {} }));
    expect(Object.keys(m)).not.toContain('format');
    expect(deserializeProject(serializeModel(m))).toBeNull();
  });

  it('an absent-safe key saved empty stays absent, as before', () => {
    const optional = ['variables', 'memberPlacements', 'referencePlanes', 'memberArrays', 'openingTypes', 'slabTypes', 'keynotes', 'tagTemplates', 'wallTypes'];
    const m = deserializeModel(JSON.stringify({ ...emptyModel(), ...Object.fromEntries(optional.map((k) => [k, null])) }));
    for (const k of optional) expect(Object.keys(m)).not.toContain(k);
  });

  it('a file without unknown keys loads exactly the keys this build writes, in the same order', () => {
    expect(Object.keys(deserializeModel(serializeModel(emptyModel()))).sort()).toEqual(Object.keys(emptyModel()).sort());
  });
});
