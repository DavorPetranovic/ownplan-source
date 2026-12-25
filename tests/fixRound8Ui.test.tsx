// @vitest-environment jsdom
/**
 * Round 8, UI group: the status bar's storey and works status pickers show
 * only on the model, rail
 * breadcrumbs skip a storey that repeats the view name, rail fields carry
 * their label as the accessible name, the Export SVG hint asks for a focused
 * sheet tile, and a legacy single-model file opens as a one-model project.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, serializeModel, type SceneModel, type View } from '../src/core/index';
import { useStore } from '@state/store';
import { hostSpaceIdOf } from '../src/core/index';
import { StatusBar } from '@ui/StatusBar';
import { ViewRail, viewSourceCrumb } from '@ui/panels/DocRail';
import { SVG_EXPORT_NEEDS_SHEET } from '@ui/panels/SheetsWindow';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const ROOT = join(__dirname, '..');

describe('1. status bar pickers follow the model', () => {
  it('shows Storey and Renovation on the model only', () => {
    const hostId = hostSpaceIdOf(s());
    const other = s().spaceOrder.find((id) => id !== hostId)!;
    expect(other).toBeTruthy();
    const { rerender } = render(<StatusBar />);
    expect(screen.queryByText(/Storey/)).toBeInTheDocument();
    expect(screen.queryByText(/^Renovation/)).toBeInTheDocument();
    // Another item open: s.model is that item's own model.
    useStore.setState({ activeSpaceId: other });
    rerender(<StatusBar />);
    expect(screen.queryByText(/Storey/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Renovation/)).not.toBeInTheDocument();
  });
});

// 2. The Purge confirm placement moved inline in round 9: tests/fixRound9Ui.test.tsx.

describe('3. rail breadcrumbs and field names', () => {
  const fixture = (): SceneModel => {
    const m = emptyModel();
    const levelId = Object.keys(m.levels)[0];
    m.levels[levelId] = { ...m.levels[levelId], name: 'GROUND FLOOR' };
    const view: View = { id: 'vg', name: 'Ground floor', kind: 'plan', levelId, scale: 100 };
    m.views.vg = view;
    m.views.vo = { ...view, id: 'vo', name: 'Furniture' };
    return m;
  };

  it('skips the storey crumb when it reads as the view name', () => {
    const m = fixture();
    expect(viewSourceCrumb(m, m.views.vg)).toBeUndefined();
    expect(viewSourceCrumb(m, m.views.vo)).toBe('GROUND FLOOR');
  });

  it('the view rail shows the name once and labels its inputs', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] } });
    const { container } = render(<ViewRail viewId="vg" />);
    const crumbs = container.querySelector('.rail-crumbs');
    expect(crumbs).not.toBeNull();
    expect(crumbs!.textContent!.toLowerCase().split('ground floor').length - 1).toBe(1);
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ground floor');
  });
});

describe('4. Export SVG hint', () => {
  it('asks for a focused sheet tile', () => {
    expect(SVG_EXPORT_NEEDS_SHEET).toBe('Focus a sheet tile to export it');
  });
});

describe('5. legacy single-model file', () => {
  it('opens as a one-model project, dropping the previous items', () => {
    s().addSpace('Detail', '2d');
    expect(s().spaceOrder.length).toBeGreaterThan(2);
    const m = emptyModel();
    m.views.legacy = { id: 'legacy', name: 'Legacy', kind: 'plan', scale: 100 } as View;
    s().loadJson(serializeModel(m));
    const hostId = s().spaceOrder[0];
    expect(s().spaceOrder).toEqual([hostId]);
    expect(s().activeSpaceId).toBe(hostId);
    expect(Object.keys(s().spaces)).toEqual([hostId]);
    expect(s().inactiveSpaceData).toEqual({});
    expect(s().workingCopies).toEqual({});
    expect(s().itemTrail).toEqual([]);
    expect(s().model.views.legacy).toBeTruthy();
  });

  it('the demo, a project file, keeps its Reference drawing', () => {
    s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
    expect(s().spaceOrder).toEqual(['space_model', 'space_reference']);
  });
});
