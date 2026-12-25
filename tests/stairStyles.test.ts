import './ui/indexedDBStub'; // must load before @state/store
/**
 * Stair styles (Resources > Stair Styles): the seeded default, the tolerant
 * read of a stored style, which style a stair draws with, on which storeys it
 * is drawn and where its break is taken, persistence without a migration, and
 * the store: style CRUD with reference cleanup, the stair's own `styleId`, and
 * the Stair tool's style.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  createStair,
  defaultStairStyle,
  deserializeModel,
  emptyModel,
  forEachStairStyleLine,
  normalizeStairStyle,
  resolveStairStroke,
  resolveStairStyle,
  serializeModel,
  stairArrivalLevelId,
  stairBreakCutZ,
  stairSideLines,
  stairSite,
  stairStoreyRole,
  DEFAULT_STAIR_STYLE_ID,
  FALLBACK_STAIR_STYLE,
  LEVEL_0_ID,
  SCHEMA_VERSION,
  type Id,
  type SceneModel,
  type Stair,
  type StairStyle,
} from '@core/index';
import { useStore } from '@state/store';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** Three storeys at 0 / 3000 / 6000 with one stair on `home` (null = a stair with no storey). */
const storeys = (home: Id | null = LEVEL_0_ID): { m: SceneModel; stair: Stair } => {
  const m = emptyModel();
  m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3_000 };
  m.levels['level-2'] = { id: 'level-2', name: 'Level 2', elevation: 6_000 };
  const id = createStair(m, { position: [0, 0], ...(home ? { levelId: home } : {}) });
  return { m, stair: m.stairs![id] };
};

/** A custom style: the default with `over` on top. */
const styleOf = (id: Id, over: Partial<StairStyle> = {}): StairStyle => ({ ...defaultStairStyle(), id, name: id, ...over });

describe('stair styles: the default and the tolerant read', () => {
  it('every new model seeds the default style', () => {
    const m = emptyModel();
    expect(Object.keys(m.stairStyles)).toEqual([DEFAULT_STAIR_STYLE_ID]);
    expect(m.stairStyles[DEFAULT_STAIR_STYLE_ID]).toEqual({
      id: 'stair-default',
      name: 'Default',
      home: {
        breakLine: true,
        whole: { penId: 'pen-medium' },
        lower: { visible: true, penId: 'pen-medium' },
        upper: { visible: true, penId: 'pen-fine', lineTypeId: 'line-dashed' },
      },
      showAbove: false,
      above: {
        breakLine: true,
        whole: { penId: 'pen-medium' },
        lower: { visible: false, penId: 'pen-fine', lineTypeId: 'line-dashed' },
        upper: { visible: true, penId: 'pen-medium' },
      },
      breakStroke: { penId: 'pen-medium' },
      arrow: { visible: true, penId: 'pen-fine', head: 'open', headSize: 3, start: 'none' },
    });
    // The pens and the line type it names are seeds of the same model.
    forEachStairStyleLine(m.stairStyles[DEFAULT_STAIR_STYLE_ID], (line) => {
      if (line.penId) expect(m.pens[line.penId]).toBeDefined();
      if (line.lineTypeId) expect(m.lineTypes[line.lineTypeId]).toBeDefined();
    });
  });

  it('defaultStairStyle is a fresh object on every call', () => {
    const a = defaultStairStyle();
    const b = defaultStairStyle();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.home).not.toBe(b.home);
    expect(a.home.lower).not.toBe(b.home.lower);
    expect(a.arrow).not.toBe(b.arrow);
    expect(FALLBACK_STAIR_STYLE).toEqual(a);
  });

  it('normalizeStairStyle answers the default for anything that is no style', () => {
    for (const junk of [undefined, null, 7, 'stairs', true, [], [defaultStairStyle()]]) {
      expect(normalizeStairStyle(junk)).toEqual(defaultStairStyle());
    }
  });

  it('a missing or wrong-typed key takes the default value, key by key', () => {
    const st = normalizeStairStyle({
      id: 'st-x',
      name: 12,
      home: { breakLine: 'yes', lower: { visible: false }, upper: 'dashed' },
      showAbove: true,
      above: null,
      arrow: { visible: false, head: 'spear', start: 'tick', headSize: 'big' },
    });
    const def = defaultStairStyle();
    expect(st.id).toBe('st-x');
    expect(st.name).toBe('Default');
    expect(st.home.breakLine).toBe(true);
    expect(st.home.whole).toEqual(def.home.whole); // block missing: the default block
    expect(st.home.lower).toEqual({ visible: false }); // block present: an absent pen stays absent
    expect(st.home.upper).toEqual(def.home.upper);
    expect(st.showAbove).toBe(true);
    expect(st.above).toEqual(def.above);
    expect(st.breakStroke).toEqual(def.breakStroke);
    expect(st.arrow).toEqual({ visible: false, head: 'open', headSize: 3, start: 'tick' });
  });

  it('a pen or line type that is no id reads as absent', () => {
    const st = normalizeStairStyle({ breakStroke: { penId: 4, lineTypeId: '' }, home: { whole: { penId: 'P', lineTypeId: 'T' } } });
    expect(st.breakStroke).toEqual({});
    expect(st.home.whole).toEqual({ penId: 'P', lineTypeId: 'T' });
  });

  it('the head size is held to 1..10', () => {
    const head = (headSize: unknown) => normalizeStairStyle({ arrow: { headSize } }).arrow.headSize;
    expect(head(0)).toBe(1);
    expect(head(-5)).toBe(1);
    expect(head(2.5)).toBe(2.5);
    expect(head(40)).toBe(10);
    expect(head(Number.NaN)).toBe(3);
    expect(head(Infinity)).toBe(3);
  });

  it('the result shares nothing with what was read', () => {
    const raw = defaultStairStyle();
    const st = normalizeStairStyle(raw);
    expect(st).toEqual(raw);
    expect(st.home).not.toBe(raw.home);
    expect(st.home.upper).not.toBe(raw.home.upper);
    expect(st.breakStroke).not.toBe(raw.breakStroke);
    expect(st.arrow).not.toBe(raw.arrow);
  });

  it('stairSideLines: the strokes of one storey, hidden sides as null', () => {
    const st = defaultStairStyle();
    expect(stairSideLines(st, 'home')).toEqual({
      split: true,
      whole: { penId: 'pen-medium' },
      lower: { penId: 'pen-medium' },
      upper: { penId: 'pen-fine', lineTypeId: 'line-dashed' },
      breakLine: { penId: 'pen-medium' },
    });
    expect(stairSideLines(st, 'above')).toEqual({
      split: true,
      whole: { penId: 'pen-medium' },
      lower: null,
      upper: { penId: 'pen-medium' },
      breakLine: { penId: 'pen-medium' },
    });
    st.home.breakLine = false;
    expect(stairSideLines(st, 'home')).toMatchObject({ split: false, breakLine: null, whole: { penId: 'pen-medium' } });
  });

  it('forEachStairStyleLine visits the eight strokes, and passes over a missing block', () => {
    const seen: unknown[] = [];
    const st = defaultStairStyle();
    forEachStairStyleLine(st, (line) => seen.push(line));
    expect(seen).toEqual([st.home.whole, st.home.lower, st.home.upper, st.above.whole, st.above.lower, st.above.upper, st.breakStroke, st.arrow]);
    seen.forEach((line, i) => expect(line).toBe([st.home.whole, st.home.lower, st.home.upper, st.above.whole, st.above.lower, st.above.upper, st.breakStroke, st.arrow][i]));
    let n = 0;
    forEachStairStyleLine({ id: 'x', name: 'x', home: { whole: {} } } as unknown as StairStyle, () => n++);
    expect(n).toBe(1);
  });

  it('resolveStairStroke: the pen gives colour and weight, the line type the dashes', () => {
    const m = emptyModel();
    const fine = resolveStairStroke(m, { penId: 'pen-fine', lineTypeId: 'line-dashed' });
    expect(fine.weight).toBe(0.13);
    expect(fine.color).toBe(m.pens['pen-fine'].color);
    expect(fine.lineType.id).toBe('line-dashed');
    expect(fine.lineType.segments).toEqual([{ dash: 1.5, gap: 1 }]);
    expect(fine.hidden).toBe(false);
    // Absent pen = the pen-table default; absent line type = solid.
    const bare = resolveStairStroke(m, {});
    expect(bare.weight).toBe(0.25);
    expect(bare.lineType.segments).toEqual([]);
    // A dangling pen or line type resolves the same way.
    expect(resolveStairStroke(m, { penId: 'gone', lineTypeId: 'gone' })).toEqual(bare);
  });
});

describe('stair styles: which style a stair draws with', () => {
  it('no styleId: the default; an explicit one: that style; a dangling one: the default', () => {
    const { m, stair } = storeys();
    expect(resolveStairStyle(m, stair).id).toBe(DEFAULT_STAIR_STYLE_ID);

    m.stairStyles['st-site'] = styleOf('st-site', { showAbove: true });
    stair.styleId = 'st-site';
    expect(resolveStairStyle(m, stair)).toEqual(m.stairStyles['st-site']);

    stair.styleId = 'st-gone';
    expect(resolveStairStyle(m, stair).id).toBe(DEFAULT_STAIR_STYLE_ID);
  });

  it('an edit of the default style reaches every stair without a style of its own', () => {
    const { m, stair } = storeys();
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].home.breakLine = false;
    expect(resolveStairStyle(m, stair).home.breakLine).toBe(false);
  });

  it('survives a model with no stair style table, and one without the default', () => {
    const { m, stair } = storeys();
    delete (m as Partial<SceneModel>).stairStyles;
    expect(resolveStairStyle(m, stair)).toEqual(defaultStairStyle());
    m.stairStyles = { 'st-only': styleOf('st-only') };
    expect(resolveStairStyle(m, stair)).toEqual(defaultStairStyle());
  });

  it('a partial stored record comes back complete', () => {
    const { m, stair } = storeys();
    m.stairStyles['st-old'] = { id: 'st-old', name: 'Old', showAbove: true } as unknown as StairStyle;
    stair.styleId = 'st-old';
    expect(resolveStairStyle(m, stair)).toEqual({ ...defaultStairStyle(), id: 'st-old', name: 'Old', showAbove: true });
  });

  it('hands out a fresh object: editing the answer leaves the model alone', () => {
    const { m, stair } = storeys();
    const st = resolveStairStyle(m, stair);
    st.home.lower.visible = false;
    delete st.breakStroke.penId;
    expect(m.stairStyles[DEFAULT_STAIR_STYLE_ID]).toEqual(defaultStairStyle());
    delete (m as Partial<SceneModel>).stairStyles;
    resolveStairStyle(m, stair).arrow.visible = false;
    expect(FALLBACK_STAIR_STYLE).toEqual(defaultStairStyle());
  });
});

describe('stair styles: the storeys a stair is drawn on', () => {
  const showAbove = (m: SceneModel): void => {
    m.stairStyles[DEFAULT_STAIR_STYLE_ID].showAbove = true;
  };

  it('the arrival storey is the lowest level above the home level', () => {
    const { m, stair } = storeys();
    expect(stairArrivalLevelId(m, stair)).toBe('level-1');
    expect(stairArrivalLevelId(m, { levelId: 'level-1' })).toBe('level-2');
    expect(stairArrivalLevelId(m, { levelId: 'level-2' })).toBeNull();
    expect(stairArrivalLevelId(m, {})).toBe('level-1'); // no levelId: level 0 is home
    expect(stairArrivalLevelId(m, { levelId: 'ghost' })).toBe('level-1'); // as stairSite reads it
    m.levels['mezz'] = { id: 'mezz', name: 'Mezzanine', elevation: 1_500 };
    expect(stairArrivalLevelId(m, stair)).toBe('mezz');
    expect(stairArrivalLevelId({ levels: {} }, stair)).toBeNull();
  });

  it('home on its own storey, whatever the style says', () => {
    const { m, stair } = storeys();
    expect(stairStoreyRole(m, stair, LEVEL_0_ID)).toBe('home');
    showAbove(m);
    expect(stairStoreyRole(m, stair, LEVEL_0_ID)).toBe('home');
  });

  it('above on the arrival storey only while the style shows it there', () => {
    const { m, stair } = storeys();
    expect(stairStoreyRole(m, stair, 'level-1')).toBeNull();
    showAbove(m);
    expect(stairStoreyRole(m, stair, 'level-1')).toBe('above');
    // The stair's own style decides, not the default.
    m.stairStyles['st-home'] = styleOf('st-home', { showAbove: false });
    stair.styleId = 'st-home';
    expect(stairStoreyRole(m, stair, 'level-1')).toBeNull();
  });

  it('never two storeys up, and never below', () => {
    const { m, stair } = storeys('level-1');
    showAbove(m);
    expect(stairStoreyRole(m, stair, 'level-2')).toBe('above');
    expect(stairStoreyRole(m, stair, LEVEL_0_ID)).toBeNull();
    const ground = storeys();
    showAbove(ground.m);
    expect(stairStoreyRole(ground.m, ground.stair, 'level-2')).toBeNull();
  });

  it('no level above: home only', () => {
    const { m, stair } = storeys('level-2');
    showAbove(m);
    expect(stairStoreyRole(m, stair, 'level-2')).toBe('home');
    expect(stairStoreyRole(m, stair, 'level-1')).toBeNull();
    expect(stairStoreyRole(m, stair, 'ghost')).toBeNull();
  });

  it('a stair with no storey is at home on every plan', () => {
    const { m, stair } = storeys(null);
    expect(stair.levelId).toBeUndefined();
    showAbove(m);
    for (const level of [LEVEL_0_ID, 'level-1', 'level-2', 'ghost']) expect(stairStoreyRole(m, stair, level)).toBe('home');
  });

  it('a stair whose storey is gone is at home on the ground level, where its site puts it', () => {
    const { m, stair } = storeys('level-2');
    delete m.levels['level-2'];
    // The site, the arrival storey and the break height all read the ground level.
    expect(stairSite(m, stair).baseZ).toBe(0);
    expect(stairArrivalLevelId(m, stair)).toBe('level-1');
    expect(stairStoreyRole(m, stair, LEVEL_0_ID)).toBe('home');
    expect(stairStoreyRole(m, stair, 'level-1')).toBeNull();
    showAbove(m);
    expect(stairStoreyRole(m, stair, LEVEL_0_ID)).toBe('home');
    expect(stairStoreyRole(m, stair, 'level-1')).toBe('above');
    // No ground level either: there is no storey to put it on, so every plan shows it.
    delete m.levels[LEVEL_0_ID];
    expect(stairStoreyRole(m, stair, 'level-1')).toBe('home');
  });

  it('deleting a storey moves its stairs to the storey its other elements go to', () => {
    const upper = s().addLevel('Upper', 3_000);
    const top = s().addLevel('Top', 6_000);
    s().setActiveLevel(top);
    const id = s().addStair({ position: [0, 0] })!;
    expect(s().model.stairs![id].levelId).toBe(top);
    s().deleteLevel(top);
    expect(s().model.stairs![id].levelId).toBe(upper);
    expect(stairStoreyRole(s().model, s().model.stairs![id], upper)).toBe('home');
    // The Levels window's batch apply does the same.
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== upper));
    expect(s().model.stairs![id].levelId).toBe(LEVEL_0_ID);
    expect(stairStoreyRole(s().model, s().model.stairs![id], LEVEL_0_ID)).toBe('home');
  });
});

describe('stair styles: the height the break is taken at', () => {
  it('home storey: the cut of the plan looked at, the view override first', () => {
    const { m, stair } = storeys();
    expect(stairBreakCutZ(m, stair, 'home', LEVEL_0_ID)).toBe(1_200);
    m.levels[LEVEL_0_ID].cutHeight = 1_000;
    expect(stairBreakCutZ(m, stair, 'home', LEVEL_0_ID)).toBe(1_000);
    expect(stairBreakCutZ(m, stair, 'home', LEVEL_0_ID, 1_500)).toBe(1_500);
    const upper = storeys('level-1');
    expect(stairBreakCutZ(upper.m, upper.stair, 'home', 'level-1')).toBe(4_200);
    expect(stairBreakCutZ(upper.m, upper.stair, 'home', 'level-1', 900)).toBe(3_900);
  });

  it("storey above: the home level's own cut, no view override", () => {
    const { m, stair } = storeys();
    expect(stairBreakCutZ(m, stair, 'above', 'level-1')).toBe(1_200);
    // The cut of the plan looked at (level 1) and its view override do not move the break.
    m.levels['level-1'].cutHeight = 900;
    expect(stairBreakCutZ(m, stair, 'above', 'level-1', 1_500)).toBe(1_200);
    m.levels[LEVEL_0_ID].cutHeight = 1_000;
    expect(stairBreakCutZ(m, stair, 'above', 'level-1', 1_500)).toBe(1_000);
    const upper = storeys('level-1');
    expect(stairBreakCutZ(upper.m, upper.stair, 'above', 'level-2')).toBe(4_200);
    // A missing home level reads as level 0, as the stair's base does.
    expect(stairBreakCutZ(m, { levelId: 'ghost' }, 'above', 'level-1')).toBe(1_000);
    expect(stairBreakCutZ(m, {}, 'above', 'level-1')).toBe(1_000);
  });
});

describe('stair styles: persistence (schema 79, no migration)', () => {
  it('the schema version did not move', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
  });

  it('a save without stair styles loads with the default, and its stairs resolve to it', () => {
    const { m, stair } = storeys();
    const raw = JSON.parse(serializeModel(m));
    expect(raw.stairStyles).toBeDefined();
    delete raw.stairStyles;
    const loaded = deserializeModel(JSON.stringify(raw));
    expect(loaded.stairStyles).toEqual({ [DEFAULT_STAIR_STYLE_ID]: defaultStairStyle() });
    expect(resolveStairStyle(loaded, loaded.stairs![stair.id])).toEqual(defaultStairStyle());
    // An empty table reseeds too.
    raw.stairStyles = {};
    expect(deserializeModel(JSON.stringify(raw)).stairStyles[DEFAULT_STAIR_STYLE_ID]).toEqual(defaultStairStyle());
  });

  it('a custom style and its assignment round-trip', () => {
    const { m, stair } = storeys();
    const custom = styleOf('st-site', {
      showAbove: true,
      home: { breakLine: false, whole: { penId: 'pen-heavy' }, lower: { visible: false }, upper: { visible: true, lineTypeId: 'line-hidden' } },
      arrow: { visible: true, head: 'filled', headSize: 4.5, start: 'circle' },
    });
    m.stairStyles['st-site'] = custom;
    stair.styleId = 'st-site';
    const loaded = deserializeModel(serializeModel(m));
    expect(loaded.stairStyles['st-site']).toEqual(custom);
    expect(loaded.stairStyles[DEFAULT_STAIR_STYLE_ID]).toEqual(defaultStairStyle());
    expect(loaded.stairs![stair.id].styleId).toBe('st-site');
    expect(resolveStairStyle(loaded, loaded.stairs![stair.id])).toEqual(custom);
  });

  it('a stair without a style serialises without the key', () => {
    const { m, stair } = storeys();
    const raw = JSON.parse(serializeModel(m));
    expect('styleId' in raw.stairs[stair.id]).toBe(false);
    expect('styleId' in deserializeModel(serializeModel(m)).stairs![stair.id]).toBe(false);
  });

  it('createStair writes a given style last and nothing when there is none', () => {
    const m = emptyModel();
    const plain = createStair(m, { position: [0, 0] });
    expect(Object.keys(m.stairs![plain])).toEqual(['id', 'name', 'position', 'rotation', 'builder', 'params']);
    const styled = createStair(m, { position: [0, 0], levelId: LEVEL_0_ID, layerId: 'L1', styleId: 'st-site' });
    expect(Object.keys(m.stairs![styled])).toEqual(['id', 'name', 'position', 'rotation', 'builder', 'params', 'levelId', 'layerId', 'styleId']);
    expect(m.stairs![styled].styleId).toBe('st-site');
  });
});

describe('stair styles: store CRUD and reference cleanup', () => {
  const start = (m: SceneModel = emptyModel()): void => useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
  const styles = () => s().model.stairStyles;

  it('addStairStyle starts from the default look, named in sequence or as given', () => {
    start();
    const a = s().addStairStyle();
    const b = s().addStairStyle('  Site stairs ');
    expect(a).not.toBe(b);
    expect(a.startsWith('stair-style')).toBe(true);
    expect(styles()[a]).toEqual({ ...defaultStairStyle(), id: a, name: 'Stair Style 2' });
    expect(styles()[b]).toEqual({ ...defaultStairStyle(), id: b, name: 'Site stairs' });
    expect(styles()[a].home).not.toBe(styles()[b].home);
  });

  it('updateStairStyle patches the style; its id cannot change', () => {
    start();
    const id = s().addStairStyle('A');
    s().updateStairStyle(id, { name: 'B', showAbove: true, id: 'nope' } as Partial<StairStyle>);
    expect(styles()[id]).toMatchObject({ id, name: 'B', showAbove: true });
    expect(styles().nope).toBeUndefined();
    // A nested block is replaced whole: the caller spreads it.
    const st = styles()[id];
    s().updateStairStyle(id, { home: { ...st.home, breakLine: false, upper: { ...st.home.upper, visible: false } } });
    expect(styles()[id].home).toEqual({ ...st.home, breakLine: false, upper: { visible: false, penId: 'pen-fine', lineTypeId: 'line-dashed' } });
    expect(styles()[id].above).toEqual(st.above);
    s().updateStairStyle('st-gone', { name: 'X' });
    expect(styles()['st-gone']).toBeUndefined();
  });

  it('updateStairStyle stores a complete, clamped style whatever the patch holds', () => {
    start();
    const id = s().addStairStyle();
    s().updateStairStyle(id, { arrow: { visible: true, head: 'filled', headSize: 99, start: 'tick' } });
    expect(styles()[id].arrow).toEqual({ visible: true, head: 'filled', headSize: 10, start: 'tick' });
    s().updateStairStyle(id, { home: { breakLine: false } } as unknown as Partial<StairStyle>);
    expect(styles()[id].home).toEqual({ ...defaultStairStyle().home, breakLine: false });
    s().updateStairStyle(id, { breakStroke: {} });
    expect(styles()[id].breakStroke).toEqual({}); // default pen, solid
  });

  it('each style edit is one undo step', () => {
    start();
    const id = s().addStairStyle('A');
    const steps = s().history.past.length;
    s().updateStairStyle(id, { showAbove: true });
    expect(s().history.past.length).toBe(steps + 1);
    s().undo();
    expect(styles()[id].showAbove).toBe(false);
    s().undo();
    expect(styles()[id]).toBeUndefined();
  });

  it('duplicateStairStyle makes a deep copy under a new id', () => {
    start();
    const id = s().addStairStyle('Site');
    s().updateStairStyle(id, { showAbove: true, arrow: { ...styles()[id].arrow, head: 'closed' } });
    const copy = s().duplicateStairStyle(id);
    expect(copy).not.toBe(id);
    expect(styles()[copy]).toEqual({ ...styles()[id], id: copy, name: 'Site copy' });
    expect(styles()[copy].home).not.toBe(styles()[id].home);
    expect(styles()[copy].home.lower).not.toBe(styles()[id].home.lower);
    // Editing the copy leaves the source alone.
    s().updateStairStyle(copy, { home: { ...styles()[copy].home, breakLine: false } });
    expect(styles()[id].home.breakLine).toBe(true);
    expect(s().duplicateStairStyle('st-gone')).toBe('');
    expect(s().duplicateStairStyle(DEFAULT_STAIR_STYLE_ID)).not.toBe('');
  });

  it('deleteStairStyle removes it and clears the stairs using it; the default is protected', () => {
    start();
    const id = s().addStairStyle();
    const other = s().addStairStyle();
    const a = s().addStair({ position: [0, 0], styleId: id });
    const b = s().addStair({ position: [5_000, 0], styleId: other });
    s().deleteStairStyle(id);
    expect(styles()[id]).toBeUndefined();
    expect('styleId' in s().model.stairs![a]).toBe(false);
    expect(s().model.stairs![b].styleId).toBe(other);

    s().deleteStairStyle(DEFAULT_STAIR_STYLE_ID);
    expect(styles()[DEFAULT_STAIR_STYLE_ID]).toEqual(defaultStairStyle());
  });

  it('deletePen clears the pen in every block of every stair style', () => {
    start();
    const id = s().addStairStyle();
    s().deletePen('pen-medium');
    for (const st of [styles()[DEFAULT_STAIR_STYLE_ID], styles()[id]]) {
      expect(st.home.whole).toEqual({});
      expect(st.home.lower).toEqual({ visible: true });
      expect(st.above.whole).toEqual({});
      expect(st.above.upper).toEqual({ visible: true });
      expect(st.breakStroke).toEqual({});
      // The other pen stays.
      expect(st.home.upper.penId).toBe('pen-fine');
      expect(st.above.lower.penId).toBe('pen-fine');
      expect(st.arrow.penId).toBe('pen-fine');
    }
    s().deletePen('pen-fine');
    for (const st of [styles()[DEFAULT_STAIR_STYLE_ID], styles()[id]]) {
      forEachStairStyleLine(st, (line) => expect(line.penId).toBeUndefined());
      expect(st.arrow).toEqual({ visible: true, head: 'open', headSize: 3, start: 'none' });
    }
  });

  it('deleteLineType clears the line type in every block of every stair style', () => {
    start();
    const id = s().addStairStyle();
    const st0 = styles()[id];
    s().updateStairStyle(id, {
      home: { ...st0.home, whole: { ...st0.home.whole, lineTypeId: 'line-dashed' } },
      breakStroke: { ...st0.breakStroke, lineTypeId: 'line-dashed' },
      arrow: { ...st0.arrow, lineTypeId: 'line-dashed' },
    });
    s().deleteLineType('line-dashed');
    for (const st of [styles()[DEFAULT_STAIR_STYLE_ID], styles()[id]]) {
      forEachStairStyleLine(st, (line) => expect(line.lineTypeId).toBeUndefined());
      expect(st.home.upper).toEqual({ visible: true, penId: 'pen-fine' });
      expect(st.above.lower).toEqual({ visible: false, penId: 'pen-fine' });
    }
  });

  it('the cleanup passes over a damaged stored style', () => {
    const m = emptyModel();
    m.stairStyles['st-old'] = { id: 'st-old', name: 'Old', breakStroke: { penId: 'pen-medium' } } as unknown as StairStyle;
    start(m);
    expect(() => s().deletePen('pen-medium')).not.toThrow();
    expect(styles()['st-old'].breakStroke).toEqual({});
    expect(() => s().deleteLineType('line-dashed')).not.toThrow();
  });
});

describe("stair styles: a stair's own style goes through updateStair", () => {
  const start = (): { stair: Id; style: Id } => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const style = s().addStairStyle('Site');
    const stair = s().addStair({ position: [0, 0] });
    return { stair, style };
  };
  const stairOf = (id: Id): Stair => s().model.stairs![id];

  it('sets a style the model has, and clears it', () => {
    const { stair, style } = start();
    expect('styleId' in stairOf(stair)).toBe(false);
    s().updateStair(stair, { styleId: style });
    expect(stairOf(stair).styleId).toBe(style);
    s().updateStair(stair, { styleId: undefined });
    expect('styleId' in stairOf(stair)).toBe(false);
  });

  it('stores the default style as absent', () => {
    const { stair, style } = start();
    s().updateStair(stair, { styleId: style });
    s().updateStair(stair, { styleId: DEFAULT_STAIR_STYLE_ID });
    expect('styleId' in stairOf(stair)).toBe(false);
  });

  it('refuses a style the model does not have', () => {
    const { stair, style } = start();
    s().updateStair(stair, { styleId: 'st-gone' });
    expect('styleId' in stairOf(stair)).toBe(false);
    s().updateStair(stair, { styleId: style });
    for (const bad of ['st-gone', '', 7, null, {}]) {
      s().updateStair(stair, { styleId: style });
      s().updateStair(stair, { styleId: bad as unknown as Id });
      expect('styleId' in stairOf(stair)).toBe(false);
    }
  });

  it('a patch that does not name the style leaves it alone', () => {
    const { stair, style } = start();
    s().updateStair(stair, { styleId: style });
    s().updateStair(stair, { name: 'Main stair', rotation: 1 });
    expect(stairOf(stair)).toMatchObject({ name: 'Main stair', rotation: 1, styleId: style });
  });
});

describe('stair styles: the Stair tool places its style', () => {
  const place = (): Stair => {
    s().startStairTool();
    s().clickStairTool([0, 0]);
    const id = s().clickStairTool([1_000, 0])!;
    return s().model.stairs![id];
  };

  it('a new stair has no style until the tool names one', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    expect(s().toolDefaults.stairDisplay).toEqual({ styleId: null });
    expect('styleId' in place()).toBe(false);
  });

  it('stamps the style of the tool while the model has it', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const style = s().addStairStyle('Site');
    s().setToolDefaults('stairDisplay', { styleId: style });
    expect(s().toolDefaults.stairDisplay.styleId).toBe(style);
    expect(place().styleId).toBe(style);
    // The seed of the tool is untouched by the style slot.
    expect(s().toolDefaults.stair).toEqual(INITIAL_STATE.toolDefaults.stair);
  });

  it('places the default once the style is deleted, or was never there', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const style = s().addStairStyle('Site');
    s().setToolDefaults('stairDisplay', { styleId: style });
    s().deleteStairStyle(style);
    expect('styleId' in place()).toBe(false);
    s().setToolDefaults('stairDisplay', { styleId: 'st-gone' });
    expect('styleId' in place()).toBe(false);
    s().setToolDefaults('stairDisplay', { styleId: DEFAULT_STAIR_STYLE_ID });
    expect('styleId' in place()).toBe(false);
    s().setToolDefaults('stairDisplay', { styleId: null });
    expect(s().toolDefaults.stairDisplay.styleId).toBeNull();
    expect('styleId' in place()).toBe(false);
  });

  it('the Stair Styles window flag starts closed and toggles', () => {
    expect(s().resourceWindows.stairStyles).toBe(false);
    s().toggleResourceWindow('stairStyles');
    expect(s().resourceWindows.stairStyles).toBe(true);
    s().closeResourceWindow('stairStyles');
    expect(s().resourceWindows.stairStyles).toBe(false);
  });
});
