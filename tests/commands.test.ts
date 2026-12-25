// @vitest-environment jsdom
/**
 * Command registry arrangement (src/ui/commands): the menu map, the shortcut
 * set and the toolbox-facing commands. Guards the familiar-arrangement pass
 * (a familiar desktop-CAD arrangement):
 * menu order File → Help, Design / Document / Options homes, the BIM-default
 * shortcut bindings, and "no key bound twice" (the Help sheet flags collisions
 * from the same function).
 */
import './ui/indexedDBStub'; // must load before @state/store (the registry imports it)
import { describe, it, expect } from 'vitest';
import { MENU_ORDER, MENU_LABELS, commandsInMenu, getCommand } from '../src/ui/commands';
import { shortcutCollisions } from '../src/ui/commands/shortcuts';

describe('menu map', () => {
  it('runs File, Edit, View, Design, Document, Options, Window, Help', () => {
    expect(MENU_ORDER.map((id) => MENU_LABELS[id])).toEqual([
      'File',
      'Edit',
      'View',
      'Design',
      'Document',
      'Options',
      'Window',
      'Help',
    ]);
  });

  it('homes the modelling tools in Design and the annotation tools in Document', () => {
    const design = commandsInMenu('design').map((c) => c.id);
    for (const id of ['draw.wall', 'draw.polygon', 'draw.terrain', 'model.stair', 'model.beam', 'model.column', 'insert.place', 'draw.section', 'model.group'])
      expect(design).toContain(id);
    const document = commandsInMenu('document').map((c) => c.id);
    // Fill is a 2D documentation element (Dev Note 2026-11-10), right after Area label.
    for (const id of ['draw.dimension', 'draw.text', 'draw.areaLabel', 'draw.fillRegion', 'draw.polyline', 'draw.referenceLine'])
      expect(document).toContain(id);
    expect(document.indexOf('draw.fillRegion')).toBe(document.indexOf('draw.areaLabel') + 1);
    expect(design).not.toContain('draw.fillRegion');
  });

  it('groups the attribute windows under Resources in Options', () => {
    const options = commandsInMenu('options');
    const attributes = options.filter((c) => c.group === 'Resources').map((c) => c.id);
    for (const id of ['resources.layers', 'resources.pens', 'resources.lines', 'resources.fills', 'resources.materials', 'resources.textStyles', 'resources.dimStyles', 'resources.stairStyles', 'resources.sectionProfiles', 'resources.wallTypes', 'resources.renovation', 'resources.styles3d'])
      expect(attributes).toContain(id);
    // Group headers render once per run, so every grouped run must be contiguous.
    const groups = options.map((c) => c.group ?? '');
    const runs = groups.filter((g, i) => i === 0 || g !== groups[i - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });
});

describe('shortcuts', () => {
  it('binds the BIM-default keys', () => {
    const expected: Record<string, string> = {
      'edit.drag': 'Ctrl+D',
      'edit.rotate': 'Ctrl+E',
      'edit.mirror': 'Ctrl+M',
      'file.exportPdf': 'Ctrl+Shift+E',
      'window.viewport2d': 'F2',
      'window.viewport3d': 'F3',
      'window.settingsPanel': 'Ctrl+T',
      'resources.layers': 'Ctrl+L',
      'view.fit': "Ctrl+'",
      'model.group': 'Ctrl+G',
    };
    for (const [id, key] of Object.entries(expected)) expect(getCommand(id)?.shortcut, id).toBe(key);
  });

  it('binds no key twice', () => {
    expect([...shortcutCollisions().keys()]).toEqual([]);
  });

  it('every toolbox command exists and carries an icon + label', () => {
    for (const id of [
      'select.arrow',
      'draw.wall',
      'draw.polygon',
      'draw.fillRegion',
      'draw.region',
      'draw.terrain',
      'model.stair',
      'model.beam',
      'model.column',
      'model.room',
      'model.railing',
      'model.freeform',
      'model.plant',
      'model.freeformPushPull',
      'model.freeformPushPullDistance',
      'model.freeformMoveEdge',
      'insert.place',
      'draw.section',
      'draw.contour',
      'draw.spot',
      'solid.placeRevolve',
      'draw.dimension',
      'draw.text',
      'draw.areaLabel',
      'draw.polyline',
      'draw.referenceLine',
      'view.measure',
    ]) {
      const cmd = getCommand(id);
      expect(cmd, id).toBeDefined();
      expect(cmd?.icon, id).toBeTruthy();
      expect(cmd?.label.length, id).toBeGreaterThan(0);
    }
  });
});
