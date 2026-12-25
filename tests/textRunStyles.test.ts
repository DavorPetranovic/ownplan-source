/**
 * Text styles used by the runs of a note (Dev Note c99c9f83, review fixes): an
 * edit of a style only a run uses marks the note dirty, and deleting the style
 * clears it from the runs (one undo step brings it back).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { emptyModel, type SceneModel, type TextAnno } from '@core/index';
import { derivedDirty } from '@core/deps/derivedDirty';
import { identityChangeSet } from '@core/changeSet';
import { ANNOTATIONS_BY_STYLE, styleKey } from '@core/deps/relations';
import { buildRelation } from '@core/deps/depsIndex';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();
const note = (id: string) => s().model.annotations[id] as TextAnno;

describe('a style used by a run only', () => {
  const model = (height: number): SceneModel => {
    const m = emptyModel();
    m.textStyles.run = { id: 'run', name: 'Run', height, color: '#000000' };
    m.annotations.n = { id: 'n', kind: 'text', position: [0, 0], text: 'ab', runs: [{ text: 'a' }, { text: 'b', styleId: 'run' }] } as TextAnno;
    m.annotations.plain = { id: 'plain', kind: 'text', position: [0, 0], text: 'x' } as TextAnno;
    return m;
  };

  it('indexes the note under its run style, once per style', () => {
    const m = model(300);
    (m.annotations.n as TextAnno).runs!.push({ text: 'c', styleId: 'run', bold: true });
    const rel = buildRelation(ANNOTATIONS_BY_STYLE, m.annotations as never);
    expect(rel.get(styleKey('text', 'run'))).toEqual(['n']);
    expect(rel.get(styleKey('text', undefined))).toEqual(['n', 'plain']);
  });

  it('an edit of the style marks the note dirty, not the plain one', () => {
    const prev = model(300);
    const next = { ...prev, textStyles: { ...prev.textStyles, run: { ...prev.textStyles.run, height: 500 } } };
    const dirty = derivedDirty(prev, next, identityChangeSet(prev, next)).tables.get('annotations');
    expect(dirty?.has('n')).toBe(true);
    expect(dirty?.has('plain') ?? false).toBe(false);
  });
});

describe('deleteTextStyle and runs', () => {
  it('clears the style from runs, drops runs left unstyled, keeps the text; undo restores', () => {
    const id = s().addTextStyle('Run style');
    const a = s().addText([0, 0], 'ignored', undefined, undefined, null, undefined, [{ text: 'one ' }, { text: 'two', styleId: id }]);
    const b = s().addText([0, 0], 'ignored', undefined, undefined, null, undefined, [
      { text: 'x', styleId: id, bold: true },
      { text: 'y', styleId: id },
      { text: 'z', italic: true },
    ]);
    s().deleteTextStyle(id);
    expect(s().model.textStyles[id]).toBeUndefined();
    expect(note(a).runs).toBeUndefined();
    expect(note(a).text).toBe('one two');
    expect(note(b).runs).toEqual([{ text: 'x', bold: true }, { text: 'y' }, { text: 'z', italic: true }]);
    expect(note(b).text).toBe('xyz');
    s().undo();
    expect(s().model.textStyles[id]?.name).toBe('Run style');
    expect(note(a).runs).toEqual([{ text: 'one ' }, { text: 'two', styleId: id }]);
    expect(note(b).runs?.[0]).toEqual({ text: 'x', styleId: id, bold: true });
  });
});
