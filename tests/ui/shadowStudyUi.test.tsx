// @vitest-environment jsdom
/**
 * Shadow study in the app (gap G21): the commands are enabled, the council
 * set lands as three shadow plans on a new sheet with time labels, and the
 * Shadow Study window edits the site, true north and the overlay switch.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { projectSite, projectTrueNorth, viewShadowTime } from '@core/index';
import '@ui/commands/appCommands'; // side-effect: registers the commands
import { getCommand } from '@ui/commands/registry';
import { ShadowStudyWindow } from '@ui/panels/ShadowStudyWindow';
import { SHADOW_SHEET_NAME } from '@state/slices/solar';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

describe('shadow study commands (G21)', () => {
  it('View ▸ Shadow Study… is enabled and opens the window', () => {
    const cmd = getCommand('view.shadows')!;
    expect(cmd.enabled ? cmd.enabled(s()) : true).toBe(true);
    cmd.run(s());
    expect(s().resourceWindows.shadowStudy).toBe(true);
  });

  it('Shadow Diagrams makes three labelled shadow plans on one sheet', () => {
    const cmd = getCommand('document.shadowDiagrams')!;
    expect(cmd.enabled ? cmd.enabled(s()) : true).toBe(true);
    cmd.run(s());
    const views = Object.values(s().model.views).filter((v) => viewShadowTime(v));
    expect(views.map((v) => v.name).sort()).toEqual(['Shadows 21 June 12 noon', 'Shadows 21 June 3 pm', 'Shadows 21 June 9 am']);
    expect(views.map((v) => v.shadowStudy!.hour).sort((a, b) => a - b)).toEqual([9, 12, 15]);
    const sheet = Object.values(s().model.sheets).find((sh) => sh.name === SHADOW_SHEET_NAME)!;
    expect(sheet).toBeDefined();
    expect(Object.values(sheet.viewports).map((vp) => vp.viewId).sort()).toEqual(views.map((v) => v.id).sort());
  });
});

describe('Shadow Study window (G21)', () => {
  it('edits latitude and true north with undo, and switches the overlay', () => {
    render(<ShadowStudyWindow onClose={() => undefined} />);
    const lat = screen.getByLabelText('Latitude °');
    fireEvent.change(lat, { target: { value: '-37.81' } });
    fireEvent.keyDown(lat, { key: 'Enter' });
    expect(projectSite(s().model).lat).toBe(-37.81);
    const north = screen.getByLabelText('True north °');
    fireEvent.change(north, { target: { value: '15' } });
    fireEvent.keyDown(north, { key: 'Enter' });
    expect(projectTrueNorth(s().model)).toBe(15);
    s().undo();
    expect(projectTrueNorth(s().model)).toBe(0);
    fireEvent.click(screen.getByLabelText('Show on plan'));
    expect(s().solar.showShadows).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Make 21 June diagrams' }));
    expect(Object.values(s().model.views).filter((v) => viewShadowTime(v)).length).toBe(3);
  });
});
