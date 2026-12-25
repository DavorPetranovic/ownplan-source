// @vitest-environment jsdom
/**
 * Turned stairs in Properties (gap G06): the Type select moves a placed stair
 * to another builder (one undo step, shared values kept) and sets the Stair
 * tool's builder; the L and U panels write their own keys; a winder going
 * outside the NCC range shows as a warning on the card; the stair editor draws
 * a turned stair and its Build group has no nosing or concrete joints.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { StairProperties, ToolProperties } from '../../src/ui/panels/ToolProperties';
import { StairEditorView } from '@ui/stairs/StairEditorView';
import { useStore } from '@state/store';
import { createStair } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

const seed = (builder?: string, params?: Record<string, unknown>): string => {
  const model = structuredClone(s().model);
  const id = createStair(model, { position: [0, 0], ...(builder ? { builder } : {}), ...(params ? { params } : {}) });
  useStore.setState({ model });
  return id;
};

const typeSelect = () => screen.getByRole('combobox', { name: 'Stair type' });

describe('turned stairs in Properties', () => {
  it('Type moves a straight stair to an L, keeping its width and going, as one undo step', () => {
    const id = seed('basic', { width: 1000, going: 260 });
    render(<StairProperties stairId={id} />);
    expect(typeSelect()).toHaveValue('basic');
    fireEvent.change(typeSelect(), { target: { value: 'quarter' } });
    const st = s().model.stairs![id];
    expect(st.builder).toBe('quarter');
    expect(st.params).toMatchObject({ width: 1000, going: 260, turnType: 'landing', direction: 'left' });
    s().undo();
    expect(s().model.stairs![id].builder).toBe('basic');
  });

  it('the L panel switches the corner to winders and the turn to the right', () => {
    const id = seed('quarter');
    render(<StairProperties stairId={id} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Corner' }), { target: { value: 'winders' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Turn' }), { target: { value: 'right' } });
    expect(s().model.stairs![id].params).toMatchObject({ turnType: 'winders', direction: 'right' });
    expect(screen.getByRole('spinbutton', { name: 'Winders' })).toBeInTheDocument();
  });

  it('the U panel writes the landing depth and the gap', () => {
    const id = seed('half');
    render(<StairProperties stairId={id} />);
    const depth = screen.getByRole('spinbutton', { name: 'Landing' });
    fireEvent.change(depth, { target: { value: '1100' } });
    fireEvent.blur(depth);
    const gap = screen.getByRole('spinbutton', { name: 'Gap' });
    fireEvent.change(gap, { target: { value: '0' } });
    fireEvent.blur(gap);
    expect(s().model.stairs![id].params).toMatchObject({ landingDepth: 1100, gap: 0 });
  });

  it('a winder going outside the NCC range is a warning on the card', () => {
    const wide = seed('quarter', { turnType: 'winders', winders: 4, width: 1200 });
    render(<StairProperties stairId={wide} />);
    expect(document.querySelector('.palette-note.warn')?.textContent).toContain('NCC range is 240 to 355 mm');
    cleanup();
    // A Winders count the turn cannot take says how many are built.
    const raised = seed('quarter', { turnType: 'winders', winders: 3, width: 1200 });
    render(<StairProperties stairId={raised} />);
    expect(document.querySelector('.palette-note.warn')?.textContent).toContain('4 are built in place of 3');
    cleanup();
    const fine = seed('quarter', { turnType: 'winders' });
    render(<StairProperties stairId={fine} />);
    expect(document.querySelector('.palette-note.warn')).toBeNull();
  });

  it('the stair editor draws a turned stair; its Build group has a landing row and no nosing', () => {
    const id = seed('half');
    s().openStairEditor(id);
    render(<StairEditorView stairId={id} />);
    expect(screen.queryByText('Nothing to draw for these settings')).toBeNull();
    render(<StairProperties stairId={id} />);
    expect(screen.getByRole('spinbutton', { name: 'Landing thickness', hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'Nosing', hidden: true })).toBeNull();
  });

  it('the stairs demo places a straight, two L and a U stair under a storey above', () => {
    s().insertStairsDemo();
    const stairs = Object.values(s().model.stairs ?? {});
    expect(stairs.map((x) => x.builder)).toEqual(['basic', 'quarter', 'quarter', 'half']);
    expect(Object.values(s().model.levels).length).toBeGreaterThanOrEqual(2);
    expect(stairs.every((x) => x.params.risers === 17)).toBe(true);
  });

  it("Type on the Stair tool's card sets the builder of the next stair", () => {
    s().startStairTool();
    render(<ToolProperties />);
    fireEvent.change(typeSelect(), { target: { value: 'half' } });
    expect(s().toolDefaults.stair.builder).toBe('half');
    expect(screen.getByRole('spinbutton', { name: 'Gap' })).toBeInTheDocument();
  });
});
