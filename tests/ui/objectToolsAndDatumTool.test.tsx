// @vitest-environment jsdom
/**
 * Dev Notes 2026-11-13:
 *  - "In object editor, tools bar should change from the standard tools to
 *    object specific tools": the toolbox swaps to an Object group.
 *  - "Datums should be drawable - like you draw reference planes in Revit":
 *    `datumFromLine` (pure) and the Datum tool in the store.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { datumFromLine } from '@core/index';
import { useStore } from '@state/store';
import { getCommand, isEnabled } from '@ui/commands';
import { Toolbox } from '@ui/Toolbox';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const planes = () => Object.values(s().model.referencePlanes ?? {});
const toolNames = () => screen.getAllByRole('button').map((b) => b.textContent?.trim());

describe('object editor tools bar', () => {
  it('a building space keeps the standard tools and has no Datum tool', () => {
    render(<Toolbox />);
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(toolNames()).toContain('Wall');
    expect(toolNames()).not.toContain('Datum');
  });

  it('an object editor shows object tools under an Object header, without the building tools', () => {
    s().addObjectSpace();
    render(<Toolbox />);
    expect(screen.getByText('Object')).toBeInTheDocument();
    expect(screen.queryByText('Design')).not.toBeInTheDocument();
    const names = toolNames();
    for (const t of ['Slab', 'Polyline', 'Reference line', 'Datum', 'Revolve', 'Sweep', 'Loft', 'Dimension', 'Measure'])
      expect(names).toContain(t);
    for (const t of ['Wall', 'Door', 'Window', 'Mesh', 'Stair', 'Object', 'Section', 'Text', 'Fill', 'Area label'])
      expect(names).not.toContain(t);
  });

  it('the Datum command is enabled only in an object editor', () => {
    const cmd = getCommand('model.datum')!;
    expect(isEnabled(cmd, s())).toBe(false);
    s().addObjectSpace();
    expect(isEnabled(cmd, s())).toBe(true);
  });
});

describe('datumFromLine', () => {
  it('Top: a line along X is a Y datum at its y; a line along Y is an X datum at its x', () => {
    expect(datumFromLine('top', [100, 250], [900, 260])).toEqual({ normal: 'y', offset: 250 });
    expect(datumFromLine('top', [100, 250], [110, 900])).toEqual({ normal: 'x', offset: 100 });
  });

  it('elevations: a level line is a Z datum at its height', () => {
    expect(datumFromLine('front', [0, 720], [500, 730])).toEqual({ normal: 'z', offset: 720 });
    expect(datumFromLine('left', [0, 720], [-500, 700])).toEqual({ normal: 'z', offset: 720 });
  });

  it('elevations: a plumb line is a datum on the view horizontal axis, in world coordinates', () => {
    expect(datumFromLine('front', [300, 0], [310, 900])).toEqual({ normal: 'x', offset: 300 });
    expect(datumFromLine('side', [300, 0], [300, 900])).toEqual({ normal: 'y', offset: 300 });
    // Left looks from -X, so its horizontal runs along -Y.
    expect(datumFromLine('left', [300, 0], [300, 900])).toEqual({ normal: 'y', offset: -300 });
  });

  it('takes the position from the first point and rounds to the millimetre', () => {
    expect(datumFromLine('top', [0, 12.4], [500, 80])).toEqual({ normal: 'y', offset: 12 });
    expect(datumFromLine('front', [0, -0.2], [500, 0])).toEqual({ normal: 'z', offset: 0 });
  });
});

describe('Datum tool in the store', () => {
  it('does not arm outside an object editor', () => {
    s().startDatumTool();
    expect(s().datumTool).toBeNull();
  });

  it('two clicks in the Front view add a height datum and the tool stays armed', () => {
    s().addObjectSpace();
    s().startDatumTool();
    expect(s().datumTool).toEqual({ a: null, cursor: null, plane: null });
    expect(s().datumToolClick([0, 720], 'front')).toBeNull();
    expect(planes()).toHaveLength(0);
    const id = s().datumToolClick([600, 725], 'front');
    expect(id).not.toBeNull();
    expect(planes()).toHaveLength(1);
    expect(planes()[0]).toMatchObject({ normal: 'z', offset: 720 });
    expect(s().datumTool).toMatchObject({ a: null, plane: 'front' });
  });

  it('two clicks in the Top view add an X or Y datum by the direction drawn', () => {
    s().addObjectSpace();
    s().startDatumTool();
    s().datumToolClick([400, 0], 'top');
    s().datumToolClick([400, 900], 'top');
    s().datumToolClick([0, 150], 'top');
    s().datumToolClick([900, 150], 'top');
    expect(planes().map((p) => [p.normal, p.offset])).toEqual([
      ['x', 400],
      ['y', 150],
    ]);
  });

  it('a second click in another tile restarts the line there', () => {
    s().addObjectSpace();
    s().startDatumTool();
    s().datumToolClick([0, 720], 'front');
    expect(s().datumToolClick([50, 50], 'top')).toBeNull();
    expect(planes()).toHaveLength(0);
    expect(s().datumTool).toMatchObject({ a: [50, 50], plane: 'top' });
  });

  it('the cursor follows only the tile the line started in', () => {
    s().addObjectSpace();
    s().startDatumTool();
    s().datumToolClick([0, 720], 'front');
    s().setDatumToolCursor([10, 10], 'top');
    expect(s().datumTool?.cursor).toEqual([0, 720]);
    s().setDatumToolCursor([300, 700], 'front');
    expect(s().datumTool?.cursor).toEqual([300, 700]);
  });

  it('one undo removes the drawn datum; cancel disarms', () => {
    s().addObjectSpace();
    s().startDatumTool();
    s().datumToolClick([0, 720], 'front');
    s().datumToolClick([600, 720], 'front');
    s().undo();
    expect(planes()).toHaveLength(0);
    s().cancelDatumTool();
    expect(s().datumTool).toBeNull();
    expect(s().datumToolClick([0, 0], 'top')).toBeNull();
  });
});
