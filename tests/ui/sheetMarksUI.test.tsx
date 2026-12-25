// @vitest-environment jsdom
/**
 * Sheets and print UI (gap G20): a drawing's Properties switch its scale bar
 * and north point (the north point only on plan drawings), and Project
 * Information sets the true north angle, committed on Enter.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { DrawingRail } from '@ui/panels/DocRail';
import { ProjectInfoWindow } from '@ui/panels/ProjectInfoWindow';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const fixture = (): SceneModel => {
  const m = emptyModel();
  const levelId = Object.keys(m.levels)[0];
  m.views.plan = { id: 'plan', name: 'Ground floor', kind: 'plan', levelId, scale: 100 };
  m.views.sec = { id: 'sec', name: 'Section', kind: 'section', scale: 50 };
  m.sheets.s1 = {
    id: 's1',
    name: 'Plans',
    size: 'A1',
    number: 'A-101',
    viewports: {
      p: { id: 'p', viewId: 'plan', number: '1', sheetRect: { x: 20, y: 60, w: 300, h: 200 } },
      x: { id: 'x', viewId: 'sec', number: '2', sheetRect: { x: 400, y: 60, w: 300, h: 200 } },
    },
  };
  m.sheetOrder = ['s1'];
  return m;
};

describe('drawing marks in Properties', () => {
  it('a plan drawing shows both switches on; turning the scale bar off stores it', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] } });
    render(<DrawingRail sheetId="s1" viewportId="p" />);
    const bar = screen.getByLabelText('Scale bar') as HTMLInputElement;
    const north = screen.getByLabelText('North point') as HTMLInputElement;
    expect(bar).toBeChecked();
    expect(north).toBeChecked();
    fireEvent.click(bar);
    expect(s().model.sheets.s1.viewports.p.scaleBar).toBe(false);
    expect(screen.getByLabelText('Scale bar')).not.toBeChecked();
    fireEvent.click(screen.getByLabelText('North point'));
    expect(s().model.sheets.s1.viewports.p.northPoint).toBe(false);
  });

  it('a section drawing offers a scale bar, off, and no north point', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] } });
    render(<DrawingRail sheetId="s1" viewportId="x" />);
    const bar = screen.getByLabelText('Scale bar') as HTMLInputElement;
    expect(bar).not.toBeChecked();
    expect(screen.queryByLabelText('North point')).toBeNull();
    fireEvent.click(bar);
    expect(s().model.sheets.s1.viewports.x.scaleBar).toBe(true);
  });
});

describe('true north in Project Information', () => {
  it('commits the angle on Enter, folded into one turn, and clears it when emptied', () => {
    useStore.setState({ model: fixture(), history: { past: [], future: [] } });
    render(<ProjectInfoWindow onClose={() => {}} />);
    const input = screen.getByLabelText('True north °') as HTMLInputElement;
    expect(input).toHaveValue(0);
    fireEvent.change(input, { target: { value: '37' } });
    // Nothing commits while typing.
    expect(s().model.docSettings.trueNorth).toBeUndefined();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(s().model.docSettings.trueNorth).toBe(37);
    fireEvent.change(input, { target: { value: '400' } });
    fireEvent.blur(input);
    expect(s().model.docSettings.trueNorth).toBe(40);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect('trueNorth' in s().model.docSettings).toBe(false);
  });
});
