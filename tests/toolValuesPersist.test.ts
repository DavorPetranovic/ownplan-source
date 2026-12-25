// @vitest-environment jsdom
import './ui/indexedDBStub'; // must load before @state/store
/**
 * Tool values persist with the project (owner decision 2026-11-16): the save's
 * session carries `toolValues`, every path that replaces the project sets them
 * (validated against the loaded model), and a file without them opens on the
 * initial values instead of the previous file's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultStairStyle,
  emptyModel,
  serializeModel,
  serializeProject,
  LEVEL_0_ID,
  type LoadedProject,
  type SceneModel,
  type SessionSnapshot,
  type Space,
  type StairBuilder,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { initialToolDefaults, toolDefaultsFromSaved, toolValuesFromSaved } from '@state/slices/toolDefaults';
import { _registerStairBuilderForTests } from '../src/core/stairs/registry';
import { fullBasic } from './helpers/basicParams';

const INITIAL_STATE = useStore.getState();
let unregister: (() => void) | null = null;
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  unregister?.();
  unregister = null;
});
const s = () => useStore.getState();

/** A model with one extra layer, pen, line type, fill, dimension style and text style to pick. */
const stocked = (): SceneModel => {
  const m = emptyModel();
  m.layers.L1 = { ...Object.values(m.layers)[0], id: 'L1', name: 'Structure' };
  m.pens.P1 = { ...Object.values(m.pens)[0], id: 'P1', name: 'Heavy' };
  m.lineTypes.T1 = { ...Object.values(m.lineTypes)[0], id: 'T1', name: 'Dashed' };
  m.fills.F1 = { ...Object.values(m.fills)[0], id: 'F1', name: 'Concrete' };
  m.dimStyles.D1 = { ...Object.values(m.dimStyles)[0], id: 'D1', name: 'Site' };
  m.textStyles.S1 = { ...Object.values(m.textStyles)[0], id: 'S1', name: 'Titles' };
  m.stairStyles.ST1 = { ...defaultStairStyle(), id: 'ST1', name: 'Site stairs' };
  return m;
};

const MODEL_SPACE: Space = { id: 'space_model', name: 'Model', kind: '2d3d' };
const projectJson = (model: SceneModel = emptyModel(), session?: SessionSnapshot): string => {
  const project: LoadedProject = {
    activeSpaceId: 'space_model',
    spaceOrder: ['space_model'],
    spaces: { space_model: MODEL_SPACE },
    models: { space_model: model },
    ...(session ? { session } : {}),
  };
  return serializeProject(project);
};

/** A second stair builder: a square of side `radius`. */
const twinBuilder: StairBuilder<{ radius: number }> = {
  id: 'test-twin',
  label: 'Test twin',
  rev: 1,
  defaults: () => ({ radius: 900 }),
  parse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const radius = (raw as { radius?: unknown }).radius;
    if (radius === undefined) return { radius: 900 };
    return typeof radius === 'number' ? { radius } : null;
  },
  valid: (p) => p.radius > 0,
  summary: (p) => `twin ${p.radius}`,
  resolve(p) {
    const ring: Vec2[] = [[0, 0], [p.radius, 0], [p.radius, p.radius], [0, p.radius]];
    return {
      plan: { outlines: [ring], treads: [], arrow: [], footprint: [ring] },
      body: () => [],
      breakAt: () => null,
      metrics: { risers: 0, rise: 0, riserHeight: 0, runLength: p.radius },
    };
  },
};

/** Every tool key set away from its initial value. */
const setEveryToolValue = (): void => {
  s().setToolDefaults('common', { layerId: 'L1' });
  s().setToolDefaults('polyline', { penId: 'P1', lineTypeId: 'T1' });
  s().setToolDefaults('fill', { fillId: 'F1' });
  s().setToolDefaults('dimension', { styleId: 'D1', textStyleId: 'S1' });
  s().setToolDefaults('text', { height: 350, styleId: 'S1' });
  s().setToolDefaults('wall', { thickness: 110, justification: 'left', height: 2400, baseOffset: -50 });
  s().setToolDefaults('slab', { height: 250, baseOffset: 120 });
  s().setToolDefaults('door', { width: 820, headHeight: 2040 });
  s().setToolDefaults('window', { width: 1200, sillHeight: 1000, headHeight: 2100 });
  s().setToolDefaults('stair', { params: { width: 1000, risers: 15 } });
  s().setToolDefaults('stairDisplay', { styleId: 'ST1' });
  s().setWorkingRenovationStatus('proposed');
};

describe('exportJson writes the tool values', () => {
  it('carries the whole toolDefaults object and the renovation status', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    const saved = JSON.parse(s().exportJson());
    expect(saved.session.toolValues.defaults).toEqual(s().toolDefaults);
    expect(saved.session.toolValues.renovationStatus).toBe('proposed');
  });

  it('writes them with an untouched store too', () => {
    const saved = JSON.parse(s().exportJson());
    expect(saved.session.toolValues).toEqual({ defaults: initialToolDefaults(), renovationStatus: 'existing' });
  });
});

describe('loadJson restores the tool values', () => {
  it('round-trips every tool key, a stair seed and the renovation status', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    const before = s().toolDefaults;
    expect(before.stair.params).toMatchObject({ width: 1000, risers: 15 });
    expect(before.stairDisplay).toEqual({ styleId: 'ST1' });
    const saved = s().exportJson();

    useStore.setState({ toolDefaults: initialToolDefaults(), workingRenovationStatus: 'existing' });
    s().loadJson(saved);
    expect(s().toolDefaults).toEqual(before);
    expect(s().toolDefaults).not.toEqual(initialToolDefaults());
    expect(s().toolDefaults.stairDisplay.styleId).toBe('ST1');
    expect(s().workingRenovationStatus).toBe('proposed');
  });

  it('round-trips a seed of another builder, keeping a params key of a newer build', () => {
    unregister = _registerStairBuilderForTests(twinBuilder);
    const session: SessionSnapshot = {
      toolValues: { defaults: { stair: { builder: 'test-twin', params: { radius: 1200, note: 'x' } } } },
    };
    s().loadJson(projectJson(emptyModel(), session));
    expect(s().toolDefaults.stair).toEqual({ builder: 'test-twin', params: { radius: 1200, note: 'x' } });
    s().loadJson(s().exportJson());
    expect(s().toolDefaults.stair).toEqual({ builder: 'test-twin', params: { radius: 1200, note: 'x' } });
  });

  it('creates no undo step, arms no tool and leaves the model alone', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    const saved = s().exportJson();
    s().loadJson(saved);
    expect(s().history).toEqual({ past: [], future: [] });
    expect(s().openingTool).toBeNull();
    expect(s().stairTool).toBeNull();
    expect(s().textTool).toBeNull();
    expect(s().draw).toBeNull();
    expect(JSON.parse(s().exportJson()).models).toEqual(JSON.parse(saved).models);
  });

  it('resets values left over from the previous file when the file has no tool values', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    // A session without the key (a save of an older build).
    s().loadJson(projectJson(stocked(), { layout: '2d' }));
    expect(s().toolDefaults).toEqual(initialToolDefaults());
    expect(s().workingRenovationStatus).toBe('existing');

    setEveryToolValue();
    // No session at all (the bundled demo).
    s().loadJson(projectJson(stocked()));
    expect(s().toolDefaults).toEqual(initialToolDefaults());
    expect(s().workingRenovationStatus).toBe('existing');
  });

  it('resets them on a legacy single-model file', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    s().loadJson(serializeModel(stocked()));
    expect(s().toolDefaults).toEqual(initialToolDefaults());
    expect(s().workingRenovationStatus).toBe('existing');
  });

  it('resets them on resetToSample', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    s().resetToSample();
    expect(s().toolDefaults).toEqual(initialToolDefaults());
    expect(s().workingRenovationStatus).toBe('existing');
  });

  it('keeps them on the reduced session of a file saved inside an item', () => {
    const drawing: Space = { id: 'space_drawing', name: 'Detail', kind: '2d' };
    const project: LoadedProject = {
      activeSpaceId: 'space_drawing',
      spaceOrder: ['space_model', 'space_drawing'],
      spaces: { space_model: MODEL_SPACE, space_drawing: drawing },
      models: { space_model: stocked(), space_drawing: emptyModel() },
      session: {
        levelId: 'ghost-level',
        toolValues: { defaults: { common: { layerId: 'L1' }, wall: { thickness: 90 } }, renovationStatus: 'demolition' },
      },
    };
    s().loadJson(serializeProject(project));
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().toolDefaults.common.layerId).toBe('L1');
    expect(s().toolDefaults.wall.thickness).toBe(90);
    expect(s().workingRenovationStatus).toBe('demolition');
  });

  it('keeps ids picked inside an item when the file reopens in it', () => {
    const drawing: Space = { id: 'space_drawing', name: 'Detail', kind: '2d' };
    const project: LoadedProject = {
      activeSpaceId: 'space_model',
      spaceOrder: ['space_model', 'space_drawing'],
      spaces: { space_model: MODEL_SPACE, space_drawing: drawing },
      models: { space_model: emptyModel(), space_drawing: stocked() },
    };
    s().loadJson(serializeProject(project));
    expect(s().openItem({ id: 'space_drawing' })).toBe(true);
    s().setToolDefaults('common', { layerId: 'L1' });
    s().setToolDefaults('text', { styleId: 'S1' });
    // An id no Space of the project has.
    s().setToolDefaults('fill', { fillId: 'ghost' });
    const saved = s().exportJson();

    useStore.setState({ toolDefaults: initialToolDefaults() });
    s().loadJson(saved);
    expect(s().activeSpaceId).toBe('space_drawing');
    expect(s().model.layers.L1).toBeDefined();
    expect(s().toolDefaults.common.layerId).toBe('L1');
    expect(s().toolDefaults.text.styleId).toBe('S1');
    expect(s().toolDefaults.fill.fillId).toBeNull();
  });

  it('nulls ids the loaded model does not have', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    setEveryToolValue();
    const saved = JSON.parse(s().exportJson());
    // The same save, opened over a model without the picked resources.
    saved.models = JSON.parse(projectJson()).models;
    s().loadJson(JSON.stringify(saved));
    const d = s().toolDefaults;
    expect(d.common.layerId).toBeNull();
    expect(d.polyline).toEqual({ penId: null, lineTypeId: null });
    expect(d.fill.fillId).toBeNull();
    expect(d.dimension).toEqual({ styleId: null, textStyleId: null });
    expect(d.text).toEqual({ height: 350, styleId: null });
    expect(d.stairDisplay).toEqual({ styleId: null });
    // The stair seed names nothing in the model: it stays, apart from the style slot.
    expect(d.stair.params).toMatchObject({ width: 1000, risers: 15 });
    // The values that name nothing in the model stay.
    expect(d.wall.thickness).toBe(110);
    expect(s().workingRenovationStatus).toBe('proposed');
  });

  it('loads a save of an older shape (no text style, a tool missing)', () => {
    const session: SessionSnapshot = {
      toolValues: { defaults: { text: { height: 500 }, door: { width: 870 } }, renovationStatus: 'proposed' },
    };
    s().loadJson(projectJson(emptyModel(), session));
    const init = initialToolDefaults();
    expect(s().toolDefaults).toEqual({ ...init, text: { height: 500, styleId: null }, door: { ...init.door, width: 870 } });
    expect(s().workingRenovationStatus).toBe('proposed');
  });
});

describe('toolDefaultsFromSaved', () => {
  const init = initialToolDefaults();

  it('answers the initial values for garbage', () => {
    for (const junk of [undefined, null, 'walls', 7, true, [], [{ wall: { thickness: 90 } }]]) {
      expect(toolDefaultsFromSaved(junk, emptyModel())).toEqual(init);
    }
    expect(toolValuesFromSaved('junk', emptyModel())).toEqual({ toolDefaults: init, workingRenovationStatus: 'existing' });
    expect(toolValuesFromSaved({ defaults: [], renovationStatus: 'ruined' }, emptyModel())).toEqual({
      toolDefaults: init,
      workingRenovationStatus: 'existing',
    });
    expect(toolValuesFromSaved({ renovationStatus: 3 }, emptyModel()).workingRenovationStatus).toBe('existing');
  });

  it('drops unknown tools, unknown keys and refused values, field by field', () => {
    const out = toolDefaultsFromSaved(
      {
        roof: { pitch: 30 },
        wall: { thickness: -5, justification: 'diagonal', height: 'tall', baseOffset: 75, colour: 'red', pitch: 30 },
        slab: { height: null, baseOffset: Number.NaN, slope: 2 },
        door: 'wide',
        window: { width: 0, sillHeight: -1, headHeight: 2100 },
        text: { height: 0 },
        common: null,
      },
      emptyModel(),
    );
    expect(Object.keys(out).sort()).toEqual(Object.keys(init).sort());
    expect(out.wall).toEqual({ ...init.wall, baseOffset: 75 });
    expect(out.slab).toEqual(init.slab);
    expect(out.door).toEqual(init.door);
    expect(out.window).toEqual({ ...init.window, headHeight: 2100 });
    expect(out.text).toEqual(init.text);
    expect(out.common).toEqual(init.common);
    expect(out.wall).not.toHaveProperty('pitch');
  });

  it('drops keys and ids named like Object.prototype members', () => {
    const saved = JSON.parse(
      '{"wall":{"toString":5,"constructor":7,"valueOf":1,"hasOwnProperty":2},' +
        '"common":{"layerId":"__proto__"},"polyline":{"penId":"constructor","lineTypeId":"toString"},' +
        '"fill":{"fillId":"valueOf"},"dimension":{"styleId":"hasOwnProperty","textStyleId":"constructor"},' +
        '"text":{"styleId":"constructor"}}',
    );
    const out = toolDefaultsFromSaved(saved, stocked());
    expect(Object.keys(out.wall)).toEqual(Object.keys(init.wall));
    expect(String(out.wall)).toBe('[object Object]');
    expect(out).toEqual(init);
  });

  it('keeps an id any of the given models has', () => {
    const saved = { common: { layerId: 'L1' }, text: { styleId: 'S1' }, fill: { fillId: 'ghost' } };
    const out = toolDefaultsFromSaved(saved, [emptyModel(), stocked()]);
    expect(out.common.layerId).toBe('L1');
    expect(out.text.styleId).toBe('S1');
    expect(out.fill.fillId).toBeNull();
    expect(toolDefaultsFromSaved(saved, []).common.layerId).toBeNull();
  });

  it('keeps an id the model has and nulls one of the wrong type', () => {
    const out = toolDefaultsFromSaved(
      { common: { layerId: 'L1' }, polyline: { penId: 12, lineTypeId: 'T1' }, dimension: { styleId: 'S1' }, text: { styleId: 'S1' } },
      stocked(),
    );
    expect(out.common.layerId).toBe('L1');
    expect(out.polyline).toEqual({ penId: null, lineTypeId: 'T1' });
    // S1 is a text style: it is no dimension style.
    expect(out.dimension.styleId).toBeNull();
    expect(out.text.styleId).toBe('S1');
  });

  it('keeps the stair style of the Stair tool while a model has it, apart from the seed', () => {
    const out = toolDefaultsFromSaved({ stairDisplay: { styleId: 'ST1' }, stair: { builder: 'basic', params: { width: 1000 } } }, stocked());
    expect(out.stairDisplay).toEqual({ styleId: 'ST1' });
    expect(out.stair.params).toMatchObject({ width: 1000 });
    // No model has it; an id of another table; a wrong type; an unknown key.
    expect(toolDefaultsFromSaved({ stairDisplay: { styleId: 'ST1' } }, emptyModel()).stairDisplay).toEqual({ styleId: null });
    expect(toolDefaultsFromSaved({ stairDisplay: { styleId: 'D1' } }, stocked()).stairDisplay).toEqual({ styleId: null });
    expect(toolDefaultsFromSaved({ stairDisplay: { styleId: 7, showAbove: true } }, stocked()).stairDisplay).toEqual({ styleId: null });
    expect(toolDefaultsFromSaved({ stairDisplay: { styleId: 'constructor' } }, stocked()).stairDisplay).toEqual({ styleId: null });
    // The seeded default style is a style every model has.
    expect(toolDefaultsFromSaved({ stairDisplay: { styleId: 'stair-default' } }, emptyModel()).stairDisplay).toEqual({ styleId: 'stair-default' });
    // A save of a build before stair styles has no slot: the initial value.
    expect(toolDefaultsFromSaved({ wall: { thickness: 90 } }, stocked()).stairDisplay).toEqual(init.stairDisplay);
  });

  it('falls back to the default seed for a stair builder this build does not have', () => {
    const out = toolDefaultsFromSaved({ stair: { builder: 'spiral', params: { radius: 900 } } }, emptyModel());
    expect(out.stair).toEqual(init.stair);
    for (const stair of [null, 'basic', [], {}, { builder: 7 }, { params: { width: 1000 } }]) {
      expect(toolDefaultsFromSaved({ stair }, emptyModel()).stair).toEqual(init.stair);
    }
  });

  it('falls back to the builder defaults for refused stair params', () => {
    expect(toolDefaultsFromSaved({ stair: { builder: 'basic', params: { width: 0 } } }, emptyModel()).stair).toEqual(init.stair);
    expect(toolDefaultsFromSaved({ stair: { builder: 'basic', params: 'steep' } }, emptyModel()).stair).toEqual(init.stair);
    unregister = _registerStairBuilderForTests(twinBuilder);
    expect(toolDefaultsFromSaved({ stair: { builder: 'test-twin', params: { radius: -1 } } }, emptyModel()).stair).toEqual({
      builder: 'test-twin',
      params: { radius: 900 },
    });
  });

  it('does not share objects with the saved value', () => {
    const saved = { wall: { thickness: 90 }, stair: { builder: 'basic', params: { width: 1000, going: 250, risers: 17 } } };
    const out = toolDefaultsFromSaved(saved, emptyModel());
    // A seed saved before v79 holds the trio only: the part keys load at their defaults.
    // ...and a tool seed saved before v80 counts its risers (the next stair is a new one).
    expect(out.stair).toEqual({ builder: 'basic', params: fullBasic({ width: 1000, risersAuto: true }) });
    expect(out.stair.params).not.toBe(saved.stair.params);
  });
});

describe('the text tool style is a tool value', () => {
  it('arms on the style picked for new notes and saves it', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().startTextTool();
    const automatic = s().textTool?.styleId;
    expect(automatic).not.toBe('S1');
    s().setTextToolStyle('S1');
    s().cancelTextTool();
    s().startTextTool();
    expect(s().textTool?.styleId).toBe('S1');

    const saved = s().exportJson();
    useStore.setState({ toolDefaults: initialToolDefaults() });
    s().loadJson(saved);
    s().startTextTool();
    expect(s().textTool?.styleId).toBe('S1');

    // A model without that style arms on the automatic one.
    s().loadJson(projectJson(emptyModel(), JSON.parse(saved).session));
    s().startTextTool();
    expect(s().textTool?.styleId).toBe(automatic);
  });

  it('restyling an existing note leaves the value for the next notes', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().addText([0, 0], 'note');
    const id = Object.keys(s().model.annotations)[0];
    const before = s().toolDefaults.text.styleId;
    s().startEditText(id);
    expect(s().textTool?.editingId).toBe(id);
    s().setTextToolStyle('S1');
    expect(s().textTool?.styleId).toBe('S1');
    expect(s().toolDefaults.text.styleId).toBe(before);
  });

  it('arms on the automatic style once the picked one is deleted', () => {
    useStore.setState({ model: stocked(), activeLevelId: LEVEL_0_ID });
    s().startTextTool();
    const automatic = s().textTool?.styleId;
    s().setTextToolStyle('S1');
    s().cancelTextTool();
    s().deleteTextStyle('S1');
    expect(s().toolDefaults.text.styleId).toBe('S1');
    s().startTextTool();
    expect(s().textTool?.styleId).toBe(automatic);
  });
});
