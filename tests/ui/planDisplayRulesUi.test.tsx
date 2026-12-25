// @vitest-environment jsdom
/**
 * Plan display by storey in Properties (v108, Dev Note 54795db2): Advanced…
 * on the Plan display field opens the rule list; each edit writes at once as
 * one undo step and the card shows the rules as one line.
 */
import '../ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { PlanDisplayField } from '../../src/ui/panels/kinds/shared';
import { useStore } from '@state/store';
import { createPolygonProfile, createRevolve, emptyModel, serializeModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

describe('Plan display > Advanced…', () => {
  it('adds, edits, reorders and removes storey rules; the card shows them in one line', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    const p = createPolygonProfile(m, [[0, 0], [100, 0], [100, 2000], [0, 2000]], 'p');
    const id = createRevolve(m, [{ profileId: p }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    s().loadJson(serializeModel(m));
    render(<PlanDisplayField ids={[id]} />);
    expect(screen.queryByText('By storey')).toBeNull();

    fireEvent.change(screen.getByLabelText('Plan display'), { target: { value: '__advanced__' } });
    // The plain value is untouched by opening the list.
    expect(s().model.revolves[id].planDisplay).toBeUndefined();
    expect(screen.getByRole('dialog', { name: 'Plan display by storey' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '+ Rule' }));
    expect(s().model.revolves[id].planDisplayRules).toEqual([{ fromLevelId: 'level-0', display: 'projection' }]);
    fireEvent.change(screen.getByLabelText('Rule 1 to storey'), { target: { value: 'level-1' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Rule' }));
    fireEvent.change(screen.getByLabelText('Rule 2 display'), { target: { value: 'cut' } });
    fireEvent.click(screen.getAllByTitle('Move up')[1]);
    expect(s().model.revolves[id].planDisplayRules).toEqual([
      { fromLevelId: 'level-0', display: 'cut' },
      { fromLevelId: 'level-0', toLevelId: 'level-1', display: 'projection' },
    ]);
    expect(screen.getByText('Level 0: Cut; Level 0 to Level 1: Projection')).toBeInTheDocument();

    fireEvent.click(screen.getAllByTitle('Remove rule')[0]);
    expect(s().model.revolves[id].planDisplayRules).toHaveLength(1);
    s().undo();
    expect(s().model.revolves[id].planDisplayRules).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Edit rules… opens the list again, as Edit reach… does for Storeys.
    fireEvent.click(screen.getByText('Edit rules…'));
    expect(screen.getByRole('dialog', { name: 'Plan display by storey' })).toBeInTheDocument();
  });

  it('edits several elements at once; values that differ read Mixed', () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'Level 1', elevation: 3000 };
    const p = createPolygonProfile(m, [[0, 0], [100, 0], [100, 2000], [0, 2000]], 'p');
    const a = createRevolve(m, [{ profileId: p }], { axisOrigin: [0, 0], axisDir: [0, 1], upright: true });
    const b = createRevolve(m, [{ profileId: p }], { axisOrigin: [500, 0], axisDir: [0, 1], upright: true });
    m.revolves[a].planDisplay = 'cut';
    m.revolves[b].planDisplayRules = [{ fromLevelId: 'level-1', display: 'cut' }];
    s().loadJson(serializeModel(m));
    render(<PlanDisplayField ids={[a, b]} />);
    expect(screen.getByLabelText('Plan display')).toHaveValue('__mixed__');
    expect(screen.getByText('Mixed')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Plan display'), { target: { value: 'projection' } });
    expect(s().model.revolves[a].planDisplay).toBe('projection');
    expect(s().model.revolves[b].planDisplay).toBe('projection');
    fireEvent.click(screen.getByText('Edit rules…'));
    fireEvent.click(screen.getByRole('button', { name: '+ Rule' }));
    expect(s().model.revolves[a].planDisplayRules).toEqual(s().model.revolves[b].planDisplayRules);
    // One undo step each: the rules, then the value.
    s().undo();
    expect(s().model.revolves[b].planDisplayRules).toEqual([{ fromLevelId: 'level-1', display: 'cut' }]);
    s().undo();
    expect(s().model.revolves[a].planDisplay).toBe('cut');
    expect(s().model.revolves[b].planDisplay).toBeUndefined();
  });
});
