// @vitest-environment jsdom
/**
 * Wall types (v96) in the app: the store actions (assign, flip, edit, delete,
 * a typed thickness detaching the type, the Wall tool drawing a typed wall),
 * the Wall Types window, the wall's Type field in Properties and the wall
 * type schedule command.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { getCommand } from '@ui/commands';
import { createWall, emptyModel, wallThickness, LEVEL_0_ID, type SceneModel } from '@core/index';
import { WallTypesWindow } from '@ui/panels/WallTypesWindow';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const seed = (): string => {
  const m: SceneModel = emptyModel();
  const id = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200, wallId: 'w1' });
  useStore.setState({ model: m, activeLevelId: LEVEL_0_ID, selectedWallId: id });
  return id;
};
const wall = () => s().model.walls.w1;

describe('wall type store actions', () => {
  it('add, assign, flip, edit and delete', () => {
    seed();
    const t = s().addWallType(); // brick veneer, 250
    expect(s().model.wallTypes![t].mark).toBe('WT1');
    s().setWallType('w1', t);
    expect(wall().wallTypeId).toBe(t);
    expect(wallThickness(s().model, wall())).toBe(250);
    s().setWallTypeFlipped('w1', true);
    expect(wall().typeFlipped).toBe(true);
    // An edit that could not draw is refused.
    s().updateWallType(t, { skins: [] });
    expect(s().model.wallTypes![t].skins).toHaveLength(4);
    s().updateWallType(t, { skins: [{ name: 'Block', thickness: 190, function: 'structure' }] });
    expect(wallThickness(s().model, wall())).toBe(190);
    // Deleting the type leaves a plain wall of the same thickness.
    s().deleteWallType(t);
    expect(wall().wallTypeId).toBeUndefined();
    expect(wall().typeFlipped).toBeUndefined();
    expect(wallThickness(s().model, wall())).toBe(190);
  });

  it('deleting a material clears it from the wall type skins', () => {
    seed();
    const t = s().addWallType();
    const matId = s().addMaterial('Brick');
    s().updateWallType(t, { skins: s().model.wallTypes![t].skins.map((k, i) => (i === 0 ? { ...k, materialId: matId } : k)) });
    expect(s().model.wallTypes![t].skins[0].materialId).toBe(matId);
    s().deleteMaterial(matId);
    expect(s().model.wallTypes![t].skins[0].materialId).toBeUndefined();
  });

  it('removing the type keeps the size; a fixed thickness from the store detaches it', () => {
    seed();
    const t = s().addWallType(2); // stud partition, 116
    s().setWallType('w1', t);
    s().setWallType('w1', null);
    expect(wallThickness(s().model, wall())).toBe(116);
    s().setWallType('w1', t);
    s().setWallThickness('w1', 300);
    expect(wall().wallTypeId).toBeUndefined();
    expect(wallThickness(s().model, wall())).toBe(300);
  });

  it('the Wall tool draws walls of its type', () => {
    seed();
    const t = s().addWallType();
    s().setToolDefaults('wall', { wallTypeId: t });
    s().startDrawWall();
    s().setDrawShape('rectangle');
    s().addDrawPoint([0, 5000]);
    s().setDrawDelta('x', 4000);
    s().setDrawDelta('y', 3000);
    s().commitDrawShape();
    const drawn = Object.values(s().model.walls).filter((w) => w.id !== 'w1');
    expect(drawn).toHaveLength(4);
    for (const w of drawn) {
      expect(w.wallTypeId).toBe(t);
      expect(wallThickness(s().model, w)).toBe(250);
    }
  });

  it('Wall Type Schedule places a wall type schedule', () => {
    seed();
    getCommand('document.wallTypeSchedule')!.run(s());
    expect(Object.values(s().model.annotations).some((a) => a.kind === 'schedule' && a.table === 'wallTypes')).toBe(true);
  });
});

describe('multi-selection thickness', () => {
  it('a bulk thickness edit leaves typed walls on their type and is disabled when every wall is typed', () => {
    const m: SceneModel = emptyModel();
    createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200, wallId: 'w1' });
    createWall(m, [[0, 1000], [4000, 1000]], 'W2', { thickness: 200, wallId: 'w2' });
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const t = s().addWallType();
    s().setWallType('w1', t);
    useStore.setState({ selectedWallId: null, multiSelection: [{ kind: 'wall', id: 'w1' }, { kind: 'wall', id: 'w2' }] });
    render(<SelectionSettingsPanel />);
    if (!screen.queryByLabelText('Thickness')) fireEvent.click(screen.getByRole('button', { name: /Walls/ }));
    const th = screen.getByLabelText('Thickness') as HTMLInputElement;
    expect(th).not.toBeDisabled();
    fireEvent.change(th, { target: { value: '300' } });
    fireEvent.keyDown(th, { key: 'Enter' });
    expect(wall().wallTypeId).toBe(t);
    expect(wallThickness(s().model, wall())).toBe(250);
    expect(wallThickness(s().model, s().model.walls.w2)).toBe(300);
    cleanup();
    s().setWallType('w2', t);
    render(<SelectionSettingsPanel />);
    if (!screen.queryByLabelText('Thickness')) fireEvent.click(screen.getByRole('button', { name: /Walls/ }));
    expect(screen.getByLabelText('Thickness')).toBeDisabled();
  });
});

describe('Wall Types window', () => {
  it('New from a preset adds a type; the strip and skins show it; skins edit in place', () => {
    seed();
    render(<WallTypesWindow onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('New wall type'), { target: { value: '1' } }); // cavity brick
    const types = Object.values(s().model.wallTypes ?? {});
    expect(types).toHaveLength(1);
    expect(document.querySelector(`[data-wall-type="${types[0].id}"]`)).toHaveClass('active');
    expect(document.querySelectorAll('.wt-strip rect[data-skin]')).toHaveLength(3);
    expect(document.querySelector('[data-total]')!.getAttribute('data-total')).toBe('270');
    // Thickness edits commit on Enter.
    const th = screen.getByLabelText('Skin 2 thickness') as HTMLInputElement;
    fireEvent.change(th, { target: { value: '60' } });
    fireEvent.keyDown(th, { key: 'Enter' });
    expect(s().model.wallTypes![types[0].id].skins[1].thickness).toBe(60);
    // Add skin, then remove it.
    fireEvent.click(screen.getByRole('button', { name: 'Add skin' }));
    expect(s().model.wallTypes![types[0].id].skins).toHaveLength(4);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove skin' })[3]);
    expect(s().model.wallTypes![types[0].id].skins).toHaveLength(3);
  });
});

describe('wall Properties: Type', () => {
  it('picks a type, locks the thickness and offers Flip', () => {
    seed();
    const t = s().addWallType();
    render(<SelectionSettingsPanel />);
    fireEvent.change(screen.getByLabelText('Wall type'), { target: { value: t } });
    expect(wall().wallTypeId).toBe(t);
    expect(screen.getByLabelText('Thickness')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Flip skins' }));
    expect(wall().typeFlipped).toBe(true);
    fireEvent.change(screen.getByLabelText('Wall type'), { target: { value: '' } });
    expect(wall().wallTypeId).toBeUndefined();
    expect(screen.getByLabelText('Thickness')).not.toBeDisabled();
  });
});
