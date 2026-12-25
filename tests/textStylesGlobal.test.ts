/**
 * Text styles are project-wide (Dev Note 2bba999f, 2026-12-06): one table every Space
 * shares, as parameters do. Older files carry one table per Space; the load merge keeps
 * every look, and edits, deletes, undo and save keep the Spaces in step.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { DEFAULT_TEXT_STYLE_ID, emptyModel, type SceneModel, type TextAnno } from '@core/index';
import { mergeGlobalTextStyles } from '../src/core/persistence/textStylesGlobal';
import { undoProject } from '@state/slices/spaces';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const note = (id: string, styleId?: string): TextAnno => ({ id, kind: 'text', position: [0, 0], text: id, ...(styleId ? { styleId } : {}) });

describe('merging per-Space tables on load', () => {
  it('shares one table; a style edited differently in a later Space keeps its look under its own name', () => {
    const host = emptyModel();
    const sheet = emptyModel();
    sheet.textStyles[DEFAULT_TEXT_STYLE_ID] = { ...sheet.textStyles[DEFAULT_TEXT_STYLE_ID], height: 350 };
    sheet.annotations.n1 = note('n1');
    sheet.annotations.n2 = note('n2', 'mine');
    sheet.textStyles.mine = { id: 'mine', name: 'Title', height: 500, color: '#000000' };
    sheet.dimStyles.ds = { ...Object.values(sheet.dimStyles)[0], id: 'ds', textStyleId: DEFAULT_TEXT_STYLE_ID };
    host.textStyles.other = { id: 'other', name: 'Title', height: 200, color: '#111111' };
    const models: Record<string, SceneModel> = { h: host, t: sheet };
    mergeGlobalTextStyles(models, ['h', 't'], (id) => (id === 't' ? 'Sheet template' : 'Model'));

    expect(host.textStyles).toBe(sheet.textStyles);
    const table = host.textStyles;
    // The host's Default wins the id; the template's edited Default is kept as its own style.
    expect(table[DEFAULT_TEXT_STYLE_ID].height).toBe(250);
    const kept = table[`${DEFAULT_TEXT_STYLE_ID}-t`];
    expect(kept).toMatchObject({ name: 'Default (Sheet template)', height: 350 });
    // The template's notes and dimension style point at it, so nothing there changes look.
    expect((sheet.annotations.n1 as TextAnno).styleId).toBe(kept.id);
    expect(sheet.dimStyles.ds.textStyleId).toBe(kept.id);
    expect((sheet.annotations.n2 as TextAnno).styleId).toBe('mine');
    // Two styles named Title stay two styles.
    expect(table.other.name).toBe('Title');
    expect(table.mine.name).toBe('Title (2)');
  });

  it('changes nothing once the Spaces agree', () => {
    const a = emptyModel();
    const b = emptyModel();
    b.annotations.n1 = note('n1');
    mergeGlobalTextStyles({ a, b }, ['a', 'b']);
    const once = JSON.stringify(a.textStyles);
    mergeGlobalTextStyles({ a, b }, ['a', 'b']);
    expect(JSON.stringify(a.textStyles)).toBe(once);
    expect(Object.keys(a.textStyles)).toEqual([DEFAULT_TEXT_STYLE_ID]);
    expect((b.annotations.n1 as TextAnno).styleId).toBeUndefined();
  });

  it('a differing copy nothing uses is dropped, and an unset flag matches an off one', () => {
    const a = emptyModel();
    const b = emptyModel();
    b.textStyles[DEFAULT_TEXT_STYLE_ID] = { ...b.textStyles[DEFAULT_TEXT_STYLE_ID], height: 999 };
    a.textStyles.t = { id: 't', name: 'T', height: 300, color: '#000000' };
    b.textStyles.t = { id: 't', name: 'T', height: 300, color: '#000000', bold: false };
    b.annotations.n1 = note('n1', 't');
    mergeGlobalTextStyles({ a, b }, ['a', 'b']);
    expect(Object.keys(a.textStyles).sort()).toEqual(['t', DEFAULT_TEXT_STYLE_ID]);
    expect((b.annotations.n1 as TextAnno).styleId).toBe('t');
  });
});

describe('one table across Spaces', () => {
  it('a style added in one Space shows in every other, parked ones included, and survives save + load', () => {
    const home = s().activeSpaceId;
    const other = s().addSpace('Other', '2d3d');
    const id = s().addTextStyle('Heading');
    // The parked host already has it (a sheet template or drawing there draws with it).
    expect(s().inactiveSpaceData[home]!.model.textStyles[id]?.name).toBe('Heading');
    s().switchSpace(home);
    expect(s().model.textStyles[id]?.name).toBe('Heading');
    s().updateTextStyle(id, { height: 600 });
    expect(s().inactiveSpaceData[other]!.model.textStyles[id].height).toBe(600);

    const json = s().exportJson();
    useStore.setState(INITIAL_STATE, true);
    s().loadJson(json);
    expect(s().model.textStyles[id].height).toBe(600);
    const parked = Object.values(s().inactiveSpaceData)[0]!.model;
    expect(parked.textStyles).toBe(s().model.textStyles);
  });

  it('an undo in another Space does not bring an older table back', () => {
    const home = s().activeSpaceId;
    s().addDimStyle('Before');
    s().addSpace('Other', '2d3d');
    const id = s().addTextStyle('Made elsewhere');
    s().switchSpace(home);
    s().undo(); // undoes the dim style added here, nothing else
    expect(s().model.textStyles[id]?.name).toBe('Made elsewhere');
  });

  it('a style deleted in one Space is gone from the others; undoing the delete brings it back', () => {
    const home = s().activeSpaceId;
    const id = s().addTextStyle('Gone soon');
    useStore.setState({ model: { ...s().model, annotations: { ...s().model.annotations, n1: note('n1', id) } } });
    s().addSpace('Other', '2d3d');
    s().deleteTextStyle(id);
    const parked = s().inactiveSpaceData[home]!.model;
    expect(parked.textStyles[id]).toBeUndefined();
    // The note keeps its reference (it draws with the Default meanwhile).
    expect((parked.annotations.n1 as TextAnno).styleId).toBe(id);
    s().undo();
    expect(s().inactiveSpaceData[home]!.model.textStyles[id]?.name).toBe('Gone soon');
  });

  it('a style edit elsewhere leaves an item creation undoable', () => {
    const home = s().activeSpaceId;
    const item = s().addItem('drawing-2d');
    expect(s().activeSpaceId).toBe(item);
    s().addTextStyle('While drawing');
    s().switchSpace(home);
    undoProject(useStore.getState, useStore.setState);
    expect(s().spaces[item]).toBeUndefined();
    expect(Object.values(s().model.textStyles).some((t) => t.name === 'While drawing')).toBe(true);
  });
});
