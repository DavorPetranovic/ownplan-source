// @vitest-environment jsdom
/**
 * Beam and Column cards (v82): the armed tool's card writes `toolDefaults`,
 * a placed member's card writes the member, and the profile picker offers the
 * model's profiles.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { ToolProperties, StructuralProperties, activeCreateTool } from '@ui/panels/ToolProperties';
import { getCommand } from '@ui/commands';

/** Types a value into a number field and leaves it: the field commits on blur. */
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('Beam and Column tool cards', () => {
  it('the Beam command arms the tool and its card writes the tool values', () => {
    act(() => getCommand('model.beam')!.run(s()));
    expect(s().structuralTool?.kind).toBe('beam');
    expect(activeCreateTool(s())).toBe('beam');
    render(<ToolProperties />);
    expect(screen.getByText('New beam')).toBeInTheDocument();

    commitNum(screen.getByLabelText('Start height'), '3000');
    expect(s().toolDefaults.beam.startZ).toBe(3000);
    fireEvent.click(screen.getByRole('button', { name: 'Top left' }));
    expect(s().toolDefaults.beam.anchor).toBe(7);
    fireEvent.click(screen.getByLabelText('Centroid'));
    expect(s().toolDefaults.beam.anchor).toBe(10);
    commitNum(screen.getByLabelText('Roll'), '90');
    expect(s().toolDefaults.beam.roll).toBeCloseTo(Math.PI / 2, 9);

    // The picker lists the profiles; picking one sets the tool's profile.
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    fireEvent.click(screen.getByRole('option', { name: /200UB25\.4/ }));
    expect(s().toolDefaults.beam.sectionProfileId).toBe('sp-200ub25');
  });

  it('the Column command swaps the beam tool for the column tool', () => {
    act(() => getCommand('model.beam')!.run(s()));
    act(() => getCommand('model.column')!.run(s()));
    expect(s().structuralTool?.kind).toBe('column');
    render(<ToolProperties />);
    expect(screen.getByText('New column')).toBeInTheDocument();
    commitNum(screen.getByLabelText('Base offset'), '150');
    expect(s().toolDefaults.column.baseOffset).toBe(150);
    // Running it again ends the tool (a toggle).
    act(() => getCommand('model.column')!.run(s()));
    expect(s().structuralTool).toBeNull();
  });
});

describe('placed member Properties', () => {
  it('edits a column through updateStructural', () => {
    let id = '';
    act(() => {
      id = s().addStructural({ kind: 'column', position: [0, 0], rotation: 0 });
    });
    expect(id).toBeTruthy();
    render(<StructuralProperties structuralId={id} />);
    commitNum(screen.getByLabelText('Rotation'), '45');
    const c = s().model.structuralMembers![id];
    expect(c.kind === 'column' && c.rotation).toBeCloseTo(Math.PI / 4, 9);
    fireEvent.click(screen.getByLabelText('Mirrored'));
    expect(s().model.structuralMembers![id].mirrored).toBe(true);
  });
});
