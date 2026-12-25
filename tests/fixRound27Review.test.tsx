// @vitest-environment jsdom
/**
 * Browser-test round 27 review:
 * 1. The draw HUD takes its compact one-row strip in a short tile too (a wide
 *    but short tile in a 2x2 grid), so it no longer covers half the tile.
 * 2. The model-drawing tools go off while a sheet tile is focused, with the
 *    reason on the button.
 * 3. The text hints say a {{Field}} is project info or a sheet field.
 * 4. Plan wheel zoom keeps the point under the cursor; a plan camera still
 *    round-trips through applyPlanCamera after a cursor zoom.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import * as THREE from 'three';
import { MapControls } from 'three-stdlib';
import { hostModel, useStore } from '@state/store';
import { CommandButton, getCommand, isEnabled } from '@ui/commands';
import { PLAN_DRAW_REASON, PLAN_DRAW_TOOLS } from '@ui/commands/appCommands';
import { NOTE_FIELD_HINT, TextControls } from '@ui/TextControls';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { PLAN_CONTROLS, applyPlanCamera } from '../src/render/cameraBridge';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. the draw HUD is a compact strip in a short tile', () => {
  const css = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8').replace(/\r\n/g, '\n');
  it('the tile is a size container, so its height can be queried', () => {
    expect(css).toMatch(/\.vt-tile\s*\{\s*container-type:\s*size;\s*container-name:\s*vt;/);
  });
  it('the compact strip applies to a narrow OR a short tile', () => {
    const at = css.indexOf('.vt-tile .draw-hud {\n    left: 8px;');
    expect(at).toBeGreaterThan(0);
    const query = css.slice(css.lastIndexOf('@container', at), at);
    expect(query).toMatch(/\(max-width:\s*360px\)\s*or\s*\(max-height:\s*460px\)/);
  });
});

describe('2. model-drawing tools need a focused model tile', () => {
  const focusSheet = () => {
    loadDemo();
    s().setViewportLayout('2d');
    const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    const b = s().splitTile(plan, 'right')!;
    // A new sheet opens in the focused tile: show the plan there again after.
    const sheet = Object.keys(hostModel(s()).sheets)[0] ?? s().addSheet();
    expect(sheet).toBeTruthy();
    s().showInTile(plan, { kind: 'plan', refId: null, levelId: s().activeLevelId });
    s().showInTile(b, { kind: 'sheet', refId: sheet });
    s().focusTile(b);
    expect(s().tiles.tiles[b].item.kind).toBe('sheet');
    expect(s().tiles.tiles[plan].item.kind).toBe('plan');
    expect(s().tiles.focusedTileId).toBe(b);
    return { plan, b };
  };

  it('Wall, Region, Fill region, Mesh, Place and Section go off on a sheet tile', () => {
    const { plan } = focusSheet();
    for (const id of ['draw.wall', 'draw.polygon', 'draw.fillRegion', 'draw.terrain', 'insert.place', 'draw.section']) {
      expect(PLAN_DRAW_TOOLS).toContain(id);
      const cmd = getCommand(id)!;
      expect(isEnabled(cmd, s()), id).toBe(false);
      expect(cmd.disabledReason?.(s()), id).toBe(PLAN_DRAW_REASON);
    }
    s().focusTile(plan);
    for (const id of ['draw.wall', 'draw.polygon', 'draw.fillRegion', 'draw.terrain', 'insert.place', 'draw.section']) {
      const cmd = getCommand(id)!;
      expect(isEnabled(cmd, s()), id).toBe(true);
      expect(cmd.disabledReason?.(s()), id).toBeUndefined();
    }
  });

  it('the toolbox button shows the reason while it is off', () => {
    focusSheet();
    render(<CommandButton commandId="draw.wall" className="toolbox-btn" />);
    const btn = screen.getByRole('button', { name: /wall/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', 'Focus a plan tile to draw');
  });
});

describe('3. text hints name sheet fields', () => {
  it('the Text tool placeholder says project info or a sheet field', () => {
    s().startTextTool();
    const { container } = render(<TextControls />);
    const area = container.querySelector<HTMLElement>('.note-editor')!;
    expect(area.getAttribute('data-placeholder')).toBe('Note text, {{Field}}: project info or a sheet field');
    expect(NOTE_FIELD_HINT).toMatch(/sheet field/);
  });

  it('the selected note text field carries the same hint', () => {
    loadDemo();
    const id = s().addText([0, 0], 'Hello', undefined, undefined);
    s().selectAnnotation(id);
    const { container } = render(<SelectionSettingsPanel />);
    const input = container.querySelector('input[type="text"][title*="{{Field}}"]');
    expect(input).not.toBeNull();
    expect(input!.getAttribute('title')).toBe(NOTE_FIELD_HINT);
  });
});

describe('4. plan wheel zoom keeps the point under the cursor', () => {
  const W = 800;
  const H = 600;
  const setup = () => {
    const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, 0.1, 1000);
    camera.position.set(100, 50, 100);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const el = document.createElement('div');
    el.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: W, bottom: H, width: W, height: H, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(el);
    const controls = new MapControls(camera, el);
    Object.assign(controls, PLAN_CONTROLS);
    controls.target.set(100, 50, 0);
    controls.update();
    return { camera, el, controls };
  };
  // The plan point under a client pixel.
  const worldAt = (camera: THREE.OrthographicCamera, cx: number, cy: number) => {
    camera.updateMatrixWorld();
    return new THREE.Vector3((cx / W) * 2 - 1, -(cy / H) * 2 + 1, 0).unproject(camera);
  };

  it('a wheel zoom at the tile corner keeps that point under the cursor', () => {
    const { camera, el, controls } = setup();
    const cx = 40;
    const cy = 30;
    const before = worldAt(camera, cx, cy);
    const zoom0 = camera.zoom;
    for (let i = 0; i < 3; i++) {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: cx, clientY: cy, cancelable: true }));
    }
    expect(camera.zoom).toBeGreaterThan(zoom0);
    const after = worldAt(camera, cx, cy);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    // The pan target follows the camera (still straight down at the plan).
    expect(controls.target.x).toBeCloseTo(camera.position.x, 6);
    expect(controls.target.y).toBeCloseTo(camera.position.y, 6);
    expect(controls.target.z).toBeCloseTo(0, 6);
    controls.dispose();
  });

  it('a saved camera still restores exactly after a cursor zoom', () => {
    const { camera, el, controls } = setup();
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 10, clientY: 590, cancelable: true }));
    applyPlanCamera(camera, controls, { x: 7, y: -3, zoom: 0.5 });
    expect(camera.position.x).toBeCloseTo(7, 9);
    expect(camera.position.y).toBeCloseTo(-3, 9);
    expect(camera.zoom).toBe(0.5);
    expect(controls.target.x).toBeCloseTo(7, 9);
    expect(controls.target.y).toBeCloseTo(-3, 9);
    controls.dispose();
  });
});
