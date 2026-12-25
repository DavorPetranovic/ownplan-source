// @vitest-environment jsdom
/**
 * G28 DXF export commands: both sit in the File menu, the view export falls
 * back to a plan of the active storey, a 3D view has nothing to write, and the
 * sheet export needs an open sheet.
 */
import './indexedDBStub'; // must load before @state/store (the registry imports it)
import { describe, it, expect, beforeEach } from 'vitest';
import { commandsInMenu, getCommand } from '../../src/ui/commands';
import { dxfExportView } from '../../src/ui/commands/dxfCommands';
import { emptyModel } from '../../src/core/index';
import { useStore } from '../../src/state/store';

describe('DXF export commands', () => {
  beforeEach(() => useStore.setState({ activeSheetId: null }));

  it('are File menu commands next to the PDF export', () => {
    const file = commandsInMenu('file').map((c) => c.id);
    const pdf = file.indexOf('file.exportPdf');
    expect(file.slice(pdf, pdf + 3)).toEqual(['file.exportPdf', 'file.exportDxfView', 'file.exportDxfSheet']);
    expect(getCommand('file.exportDxfView')?.label).toBe('Export View as DXF');
    expect(getCommand('file.exportDxfSheet')?.label).toBe('Export Sheet as DXF');
  });

  it('the view export writes the open view, a storey plan without one, nothing for 3D', () => {
    const m = emptyModel();
    m.views.p = { id: 'p', name: 'Ground', kind: 'plan', levelId: 'level-0', scale: 50 };
    m.views.d = { id: 'd', name: '3D', kind: '3d', scale: 100 };
    expect(dxfExportView(m, 'p', 'level-0')).toBe(m.views.p);
    expect(dxfExportView(m, 'd', 'level-0')).toBeNull();
    const fallback = dxfExportView(m, null, 'level-0')!;
    expect(fallback.kind).toBe('plan');
    expect(fallback.levelId).toBe('level-0');
    expect(fallback.scale).toBe(100);
  });

  it('the sheet export is off without an open sheet', () => {
    expect(getCommand('file.exportDxfSheet')!.enabled!(useStore.getState())).toBe(false);
  });
});
