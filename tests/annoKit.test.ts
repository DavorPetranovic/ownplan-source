/**
 * The annotation kit (v97, gaps G17 and G18) in core: element tag text per
 * kind from its template, the Tag tool's hit test and "Tag all", leaders,
 * keynotes and the keynote legend, legends, revision clouds, the load rules,
 * and print parity: SVG and PDF draw the same primitives on plans and in
 * section views.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  makeId,
  insertAnnoKitDemo,
  createRoof,
  createStructuralMember,
  elementTagText,
  fillTagTemplate,
  tagTargetAt,
  tagAllTargets,
  tagTemplateOf,
  openingMarks,
  openingDocRows,
  keynoteLegendRows,
  nextKeynoteCode,
  autoLegendEntries,
  legendRows,
  revisionCloudPath,
  revisionTagPoint,
  registerRevisions,
  kitAnnoPrintSet,
  pushLeaders,
  annotationPrintSet,
  sectionAnnotationPrintSet,
  serializeModel,
  deserializeModel,
  sheetToSvg,
  sheetsToPdf,
  roomsOf,
  resolveSectionProfile,
  entitiesInRect,
  pruneOrphanElementTags,
  LEVEL_0_ID,
  DEFAULT_TAG_TEMPLATES,
  type AnnoPrintSet,
  type ElementTagAnno,
  type Id,
  type KeynoteAnno,
  type LegendAnno,
  type RevisionCloudAnno,
  type SceneModel,
  type TextAnno,
} from '../src/core/index';
import { precomputeSectionBeyond } from '../src/render/projection/sectionExport';

type Vec2 = [number, number];

const demo = () => {
  const m = emptyModel();
  const { viewId } = insertAnnoKitDemo(m);
  return { m, viewId };
};

const empty = (): AnnoPrintSet => ({ lines: [], texts: [], fills: [] });

const tagsOf = (m: SceneModel): ElementTagAnno[] => Object.values(m.annotations).filter((a): a is ElementTagAnno => a.kind === 'elementTag');

const planSheet = (m: SceneModel): Id => {
  const viewId = makeId('view');
  m.views[viewId] = { id: viewId, name: 'Plan', kind: 'plan', levelId: LEVEL_0_ID, scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = { id: sheetId, name: 'A-101', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } } };
  return sheetId;
};

describe('element tags per kind (G17)', () => {
  it('wall: the type mark reads the material, else the thickness', () => {
    const { m } = demo();
    const wallId = Object.keys(m.walls)[0];
    expect(elementTagText(m, { kind: 'wall', id: wallId })).toBe('200');
    const mat = Object.values(m.materials)[0];
    m.walls[wallId].materialId = mat.id;
    expect(elementTagText(m, { kind: 'wall', id: wallId })).toBe(mat.name);
  });

  it('door and window: the schedule mark', () => {
    const { m } = demo();
    const marks = openingMarks(m);
    const rows = openingDocRows(m).map((r) => r.mark);
    for (const o of Object.values(m.openings ?? {})) {
      const text = elementTagText(m, { kind: 'opening', id: o.id });
      expect(text).toBe(marks[o.id]);
      expect(rows).toContain(text);
    }
    // Two windows of one size share W1, the wider one is W2, the door D1.
    expect(Object.values(marks).sort()).toEqual(['D1', 'W1', 'W1', 'W2']);
  });

  it('room: number and name', () => {
    const { m } = demo();
    const r = roomsOf(m)[0];
    expect(elementTagText(m, { kind: 'room', id: r.id })).toBe(`${r.number} ${r.name}`);
  });

  it('roof: the pitch in degrees', () => {
    const m = emptyModel();
    const id = createRoof(m, { footprint: [[0, 0], [8000, 0], [8000, 6000], [0, 6000]], pitch: (25 * Math.PI) / 180 });
    expect(elementTagText(m, { kind: 'roof', id })).toBe('25°');
  });

  it('stair: the riser count', () => {
    const { m } = demo();
    const id = Object.keys(m.stairs ?? {})[0];
    expect(elementTagText(m, { kind: 'stair', id })).toBe('16 R');
  });

  it('beam and column: the profile name', () => {
    const m = emptyModel();
    const id = createStructuralMember(m, { kind: 'column', position: [0, 0] });
    expect(elementTagText(m, { kind: 'structural', id })).toBe(resolveSectionProfile(m, undefined).name);
  });

  it('templates: per kind, tokens filled, unknown tokens kept, a gone element has no text', () => {
    const { m } = demo();
    const wallId = Object.keys(m.walls)[0];
    expect(tagTemplateOf(m, 'wall')).toBe(DEFAULT_TAG_TEMPLATES.wall);
    m.tagTemplates = { wall: 'WT {thickness} {nope}' };
    expect(elementTagText(m, { kind: 'wall', id: wallId })).toBe('WT 200 {nope}');
    expect(fillTagTemplate('{a}-{b}', { a: '1', b: '2' })).toBe('1-2');
    expect(elementTagText(m, { kind: 'wall', id: 'gone' })).toBeNull();
  });
});

describe('Tag tool hit test and Tag all (G17)', () => {
  it('a click names the element under it, an opening before its wall', () => {
    const { m } = demo();
    const window = Object.values(m.openings ?? {}).find((o) => o.kind === 'window')!;
    expect(tagTargetAt(m, [1800, 0], LEVEL_0_ID)).toEqual({ kind: 'opening', id: window.id });
    expect(tagTargetAt(m, [5000, 0], LEVEL_0_ID)?.kind).toBe('wall');
    expect(tagTargetAt(m, [3000, 2000], LEVEL_0_ID)?.kind).toBe('room');
    const stairId = Object.keys(m.stairs ?? {})[0];
    const foot = m.stairs![stairId].position;
    expect(tagTargetAt(m, [foot[0] - 300, foot[1] + 600], LEVEL_0_ID)).toEqual({ kind: 'stair', id: stairId });
    const col = createStructuralMember(m, { kind: 'column', position: [3000, 3000] });
    expect(tagTargetAt(m, [3000, 3000], LEVEL_0_ID)).toEqual({ kind: 'structural', id: col });
    expect(tagTargetAt(m, [30000, 30000], LEVEL_0_ID)).toBeNull();
  });

  it('a roof is hit inside its plan outline', () => {
    const m = emptyModel();
    const id = createRoof(m, { footprint: [[0, 0], [8000, 0], [8000, 6000], [0, 6000]] });
    expect(tagTargetAt(m, [4000, 3000], LEVEL_0_ID)).toEqual({ kind: 'roof', id });
  });

  it('"Tag all" covers every opening of the storey, no room', () => {
    const { m } = demo();
    const targets = tagAllTargets(m, LEVEL_0_ID);
    expect(targets.filter((t) => t.kind === 'opening')).toHaveLength(4);
    expect(targets).toHaveLength(4);
    const tagged = new Set(tagsOf(m).map((t) => `${t.target.kind}:${t.target.id}`));
    for (const t of targets) expect(tagged.has(`${t.kind}:${t.id}`)).toBe(true);
  });
});

describe('leaders, keynotes, legends and clouds (G18)', () => {
  it('a leader starts at the side of its label and ends in an arrow, a dot or nothing', () => {
    const out = empty();
    pushLeaders([{ points: [[-2000, 0]] }], [0, 0], [500, 200], 100, '#000', out);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0].a).toEqual([-500, 0]);
    expect(out.lines[0].b).toEqual([-2000, 0]);
    expect(out.fills).toHaveLength(1);
    expect(out.fills[0].ring[0]).toEqual([-2000, 0]); // the arrow tip
    const dot = empty();
    pushLeaders([{ points: [[0, 3000], [800, 3000]], end: 'dot' }], [0, 0], [500, 200], 100, '#000', dot);
    expect(dot.lines[0].a).toEqual([0, 200]); // the first point is over the label: start on top
    expect(dot.lines).toHaveLength(2);
    expect(dot.fills[0].ring.length).toBe(12);
    const none = empty();
    pushLeaders([{ points: [[2000, 0]], end: 'none' }], [0, 0], [500, 200], 100, '#000', none);
    expect(none.fills).toHaveLength(0);
  });

  it('a keynote tag shows its code in a box; the legend lists the used keynotes by code', () => {
    const { m } = demo();
    const tag = Object.values(m.annotations).find((a): a is KeynoteAnno => a.kind === 'keynote' && !a.hostViewId)!;
    const set = kitAnnoPrintSet(m, tag, 100);
    expect(set.texts.map((t) => t.text)).toEqual([m.keynotes![tag.keynoteId].code]);
    expect(set.lines.length).toBeGreaterThanOrEqual(4 + (tag.leaders?.[0].points.length ?? 0));
    expect(keynoteLegendRows(m).map((k) => k.code)).toEqual(['1', '2']);
    expect(nextKeynoteCode(m)).toBe('4');
  });

  it('a legend lists the fills and line types the storey uses, or the picked rows with labels', () => {
    const { m } = demo();
    const auto = autoLegendEntries(m, LEVEL_0_ID);
    expect(auto.map((e) => e.kind)).toEqual(['fill', 'lineType']);
    const legend = Object.values(m.annotations).find((a): a is LegendAnno => a.kind === 'legend')!;
    const rows = legendRows(m, legend);
    expect(rows.map((r) => r.label)).toEqual([m.fills[auto[0].ref].name, m.lineTypes[auto[1].ref].name]);
    legend.entries = [{ kind: 'hatch', ref: 'brick', label: 'Brick veneer' }, { kind: 'fill', ref: 'gone' }];
    expect(legendRows(m, legend).map((r) => r.label)).toEqual(['Brick veneer']);
    const set = kitAnnoPrintSet(m, legend, 100);
    expect(set.texts.map((t) => t.text)).toEqual(['Legend', 'Brick veneer']);
    expect(set.lines.length).toBeGreaterThan(6); // rules, the swatch box and its hatch
  });

  it('a revision cloud is a chain of outward arcs with a revision triangle', () => {
    const ring: Vec2[] = [[0, 0], [4000, 0], [4000, 2000], [0, 2000]];
    const path = revisionCloudPath(ring, 800);
    // 5 + 3 + 5 + 3 scallops of 6 segments each, closed back at the start.
    expect(path.length).toBe(1 + 16 * 6);
    expect(path[path.length - 1][0]).toBeCloseTo(0, 6);
    expect(path[path.length - 1][1]).toBeCloseTo(0, 6);
    // Every arc bulges out: no point inside the ring.
    expect(path.every(([x, y]) => !(x > 1 && x < 3999 && y > 1 && y < 1999))).toBe(true);
    // The same cloud clockwise bulges out too.
    const cw = revisionCloudPath([...ring].reverse(), 800);
    expect(cw.every(([x, y]) => !(x > 1 && x < 3999 && y > 1 && y < 1999))).toBe(true);
    expect(revisionTagPoint(ring, 100)).toEqual([4600, 2600]);
    const m = emptyModel();
    const cloud: RevisionCloudAnno = { id: 'c', kind: 'revisionCloud', points: ring, revision: 'C', position: [4600, 2600] };
    const set = kitAnnoPrintSet(m, cloud, 100);
    expect(set.texts.map((t) => t.text)).toEqual(['C']);
    expect(set.lines.length).toBe(path.length - 1 + 3);
    expect(registerRevisions([{ seq: 2, revision: 'B' }, { seq: 1, revision: 'A' }, { seq: 3, revision: 'B' }])).toEqual(['A', 'B']);
  });
});

describe('save and load (v97)', () => {
  it('keeps the kit, and drops what can no longer draw', () => {
    const { m } = demo();
    const before = Object.keys(m.annotations).length;
    const back = deserializeModel(serializeModel(m));
    expect(Object.keys(back.annotations)).toHaveLength(before);
    expect(back.keynotes).toEqual(m.keynotes);
    const note = Object.values(back.annotations).find((a): a is TextAnno => a.kind === 'text')!;
    expect(note.leaders?.[0].points).toEqual([[3000, -900], [2400, 0]]);

    const broken = structuredClone(m);
    broken.tagTemplates = { wall: 'X {name}', bogus: 'y' } as SceneModel['tagTemplates'];
    const kn = Object.values(broken.annotations).find((a): a is KeynoteAnno => a.kind === 'keynote')!;
    delete broken.keynotes![kn.keynoteId];
    const tag = tagsOf(broken)[0];
    delete broken.walls[tag.target.id];
    delete broken.openings?.[tag.target.id];
    delete broken.rooms?.[tag.target.id];
    delete broken.stairs?.[tag.target.id];
    broken.annotations.bad = { id: 'bad', kind: 'revisionCloud', points: [[0, 0], [1, 1]], revision: 'A', position: [0, 0] };
    (broken.annotations[note.id] as TextAnno).leaders = [{ points: [] }, { points: [[1, 2]], end: 'odd' as 'dot' }];
    const loaded = deserializeModel(serializeModel(broken));
    expect(loaded.tagTemplates).toEqual({ wall: 'X {name}' });
    expect(Object.values(loaded.annotations).some((a) => a.kind === 'keynote' && a.keynoteId === kn.keynoteId)).toBe(false);
    expect(loaded.annotations[tag.id]).toBeUndefined();
    expect(loaded.annotations.bad).toBeUndefined();
    expect((loaded.annotations[note.id] as TextAnno).leaders).toEqual([{ points: [[1, 2]] }]);
  });
});

describe('print parity (SVG and PDF)', () => {
  it('a plan prints every kit annotation and the note leaders in both emitters', () => {
    const { m } = demo();
    const sheetId = planSheet(m);
    const view = Object.values(m.views).find((v) => v.kind === 'plan')!;
    const set = annotationPrintSet(m, view, LEVEL_0_ID);
    const texts = set.texts.map((t) => t.text);
    for (const t of ['1', '2', 'W1', 'W2', 'D1', '16 R', 'Legend', 'B', 'Keynotes', 'Paint finish to plasterboard', 'Existing slab retained'])
      expect(texts).toContain(t);
    // The note's leader and the keynote leaders end in arrow and dot fills.
    expect(set.fills.length).toBeGreaterThanOrEqual(3);
    const svg = sheetToSvg(m, sheetId);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));
    for (const t of ['W2', 'D1', '16 R', 'Legend', 'Keynotes', 'Paint finish to plasterboard']) {
      expect(svg).toContain(`>${t}</text>`);
      expect(pdf).toContain(`(${t}) Tj`);
    }
  });

  it('a section prints its hosted keynote and cloud, the plan does not', () => {
    const { m, viewId } = demo();
    const set = sectionAnnotationPrintSet(m, m.views[viewId]);
    expect(set.texts.map((t) => t.text).sort()).toEqual(['1', 'B']);
    const sheetId = makeId('sheet');
    m.sheets[sheetId] = { id: sheetId, name: 'A-301', size: 'A1', viewports: { vp1: { id: 'vp1', viewId, sheetRect: { x: 20, y: 60, w: 600, h: 400 } } } };
    const beyond = precomputeSectionBeyond(m, [sheetId]);
    const svg = sheetToSvg(m, sheetId, undefined, beyond);
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId], undefined, beyond));
    expect(svg).toContain('>B</text>');
    expect(pdf).toContain('(B) Tj');
    const view = { id: 'p', name: 'P', kind: 'plan' as const, levelId: LEVEL_0_ID, scale: 100 };
    const planTexts = annotationPrintSet(m, view, LEVEL_0_ID).texts;
    // The plan cloud is tagged B too; the hosted one adds no second B on the plan.
    expect(planTexts.filter((t) => t.text === 'B')).toHaveLength(1);
  });
});

describe('review fixes (PR #92)', () => {
  const kitIds = (m: SceneModel): Id[] =>
    Object.values(m.annotations)
      .filter((a) => (a.kind === 'keynote' || a.kind === 'legend' || a.kind === 'revisionCloud' || a.kind === 'elementTag') && !a.hostViewId)
      .map((a) => a.id);

  it('box selection keeps to the active storey and skips kit annotations on a hidden layer', () => {
    const { m } = demo();
    m.levels['lv-up'] = { id: 'lv-up', name: 'Up', elevation: 3000 };
    const big: [Vec2, Vec2] = [[-50000, -50000], [50000, 50000]];
    const kit = kitIds(m);
    expect(kit.length).toBeGreaterThan(4);
    const onL0 = entitiesInRect(m, big[0], big[1], 'window', null, LEVEL_0_ID).annotationIds;
    for (const id of kit) expect(onL0).toContain(id);
    const onUp = entitiesInRect(m, big[0], big[1], 'window', null, 'lv-up').annotationIds;
    for (const id of kit) expect(onUp).not.toContain(id);
    const kn = Object.values(m.annotations).find((a): a is KeynoteAnno => a.kind === 'keynote' && !a.hostViewId)!;
    kn.layerId = 'layer-x';
    const hidden = entitiesInRect(m, big[0], big[1], 'window', null, LEVEL_0_ID, { 'layer-x': true }).annotationIds;
    expect(hidden).not.toContain(kn.id);
    expect(hidden).toContain(kit.find((id) => id !== kn.id));
  });

  it('a kit annotation naming a storey that is gone loads on level-0', () => {
    const { m } = demo();
    const legend = Object.values(m.annotations).find((a): a is LegendAnno => a.kind === 'legend')!;
    legend.levelId = 'lv-gone';
    const back = deserializeModel(serializeModel(m));
    expect((back.annotations[legend.id] as LegendAnno).levelId).toBe(LEVEL_0_ID);
  });

  it('pruneOrphanElementTags drops tags whose element is gone and keeps the rest', () => {
    const { m } = demo();
    const tag = tagsOf(m).find((t) => t.target.kind === 'wall')!;
    const others = tagsOf(m).filter((t) => t.id !== tag.id).map((t) => t.id);
    delete m.walls[tag.target.id];
    pruneOrphanElementTags(m);
    expect(m.annotations[tag.id]).toBeUndefined();
    for (const id of others) expect(m.annotations[id]).toBeDefined();
  });

  it('a section print set with a leader carries its arrowhead fill', () => {
    const { m, viewId } = demo();
    expect(sectionAnnotationPrintSet(m, m.views[viewId]).fills.length).toBeGreaterThan(0);
  });
});
