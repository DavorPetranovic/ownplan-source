// @vitest-environment jsdom
/**
 * Fix round 19, Navigator group: Purge never pre-ticks a view a tile shows; the
 * Unused lens's empty text holds with a section line's view on no sheet; Ctrl+Z in a
 * rename that opened on its own goes to the app undo; History rows show a purpose
 * that repeats the set name once.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import '@ui/commands';
import { purgePick, unusedLensNodes } from '@ui/navigator/treeLenses';
import { issueNavData } from '@ui/navigator/IssuesTab';
import { issuesNodes, issueLabel, type NavNode } from '@ui/navigator/navModel';
import { historyKeyOf, RenameInput } from '@ui/navigator/NavRowDoc';
import { duplicateTarget } from '@ui/navigator/navActions';
import { emptyModel, type Issue } from '@core/index';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const find = (nodes: NavNode[], key: string): NavNode | undefined => {
  for (const n of nodes) {
    if (n.key === key) return n;
    const below = n.children ? find(n.children, key) : undefined;
    if (below) return below;
  }
  return undefined;
};

describe('Purge never pre-ticks a view open in a tile', () => {
  const model = () => {
    const m = emptyModel();
    m.views.gf = { id: 'gf', name: 'GROUND FLOOR', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.views.ff = { id: 'ff', name: 'FIRST FLOOR', kind: 'plan', levelId: 'level-0', scale: 100 };
    return m;
  };

  it('lists the open view unticked, marked in a tile; the others stay ticked', () => {
    const nodes = unusedLensNodes(model(), new Set(['ff']));
    const ff = find(nodes, 'view:ff')!;
    expect(ff.tick).toBe(false);
    expect(ff.datum).toMatch(/in a tile$/);
    expect(find(nodes, 'view:gf')!.tick).toBe(true);
    expect(purgePick(nodes, (n) => !!n.tick).viewIds).toEqual(['gf']);
  });
});

describe('Unused lens empty text with a section line view on no sheet', () => {
  it('reads "Section views stay with their section lines" when the only view off a sheet is a section line\'s own view', () => {
    const m = emptyModel();
    m.views.s1 = { id: 's1', name: 'S-01', kind: 'section', scale: 100, sectionLineId: 'l1' } as never;
    m.sectionLines = { l1: { id: 'l1', name: 'S-01', viewId: 's1' } } as never;
    const box = unusedLensNodes(m).find((n) => n.key === 'U:views')!;
    expect(box.children ?? []).toHaveLength(0);
    expect(box.empty).toBe('Section views stay with their section lines');
  });
});

describe('Ctrl+Z in a rename that opened on its own', () => {
  it('maps the undo and redo keys, Cmd variants included', () => {
    const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }>) =>
      historyKeyOf({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });
    expect(k('z', { ctrlKey: true })).toBe('edit.undo');
    expect(k('z', { metaKey: true })).toBe('edit.undo');
    expect(k('Z', { ctrlKey: true, shiftKey: true })).toBe('edit.redo');
    expect(k('y', { ctrlKey: true })).toBe('edit.redo');
    expect(k('z', {})).toBeNull();
    expect(k('a', { ctrlKey: true })).toBeNull();
  });

  it('cancels the rename and undoes the Duplicate when the text is unchanged', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    const key = duplicateTarget({ t: 'view', id: 'v1' });
    expect(key).toBeTruthy();
    expect(Object.keys(s().model.views)).toHaveLength(2);
    const onDone = vi.fn();
    const name = s().model.views[key!.slice('view:'.length)].name;
    render(<RenameInput initial={name} onDone={onDone} />);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'z', ctrlKey: true });
    expect(onDone).toHaveBeenCalledWith(null, 'key');
    expect(Object.keys(s().model.views)).toEqual(['v1']);
  });

  it('leaves Ctrl+Z to the field once the text changed', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    duplicateTarget({ t: 'view', id: 'v1' });
    const onDone = vi.fn();
    render(<RenameInput initial="Plan copy" onDone={onDone} />);
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'Plan copyX' } });
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(onDone).not.toHaveBeenCalled();
    expect(Object.keys(s().model.views)).toHaveLength(2);
  });

  it('leaves Ctrl+Z to the field after typing, even when typed back to the start', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    duplicateTarget({ t: 'view', id: 'v1' });
    const onDone = vi.fn();
    render(<RenameInput initial="Plan copy" onDone={onDone} />);
    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: 'Plan copyX' } });
    fireEvent.change(input, { target: { value: 'Plan copy' } });
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(onDone).not.toHaveBeenCalled();
    expect(Object.keys(s().model.views)).toHaveLength(2);
  });

  it('keeps the rename open when the app has nothing to redo', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    useStore.setState({ model: m, history: { past: [], future: [] } });
    duplicateTarget({ t: 'view', id: 'v1' });
    const onDone = vi.fn();
    render(<RenameInput initial="Plan copy" onDone={onDone} />);
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'y', ctrlKey: true });
    expect(onDone).not.toHaveBeenCalled();
    expect(Object.keys(s().model.views)).toHaveLength(2);
  });
});

describe('Issue History rows when the purpose repeats the set name', () => {
  it('shows the purpose once', () => {
    expect(issueLabel('DA lodgement', 'DA lodgement')).toBe('DA lodgement');
    expect(issueLabel('DA set', 'DA lodgement')).toBe('DA set: DA lodgement');
    const issues = [
      { id: 'i1', seq: 1, revision: 'A', purpose: 'DA lodgement', date: '2026-10-31', issueSet: { name: 'DA lodgement' }, sheets: [], files: [] },
    ] as unknown as Issue[];
    const input = {
      host: emptyModel(),
      items: { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] },
      itemModel: () => null,
      templateSizes: {},
      ...issueNavData(issues),
    };
    const [, history] = issuesNodes(input as never);
    expect(history.children!.map((n) => n.label)).toEqual(['DA lodgement']);
  });
});
