// @vitest-environment jsdom
/**
 * The door / window tool's values: the first door and window have a head, a
 * catalog type sets the tool to its size, Make door / Make window takes the
 * target kind's values, and the tool leaves filtered-out walls alone.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { buildWallMesh, createWall, emptyModel, type Id } from '@core/index';
import { openingHostFrame } from '@core/openingObjects/hostFrame';
import { useStore } from '@state/store';
import { defineOpeningType, fitSize, type OpeningTypeSpec } from '@state/slices/openingCatalog/kit';
import { CATALOG_OPTION_PREFIX, setCatalogSource } from '@state/slices/openingCatalog/slice';
import { openingRangeWarning } from '@state/slices/openingTypes';
import { initialToolDefaults, toolDefaultsFromSaved } from '@state/slices/toolDefaults';
import { ToolProperties } from '@ui/panels/ToolProperties';
import { OpeningActions } from '@ui/palette/OpeningActions';
import fixedWindow from '@state/slices/openingCatalog/types/_example-fixed-window';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
/** The v118 tool fields a door or window carries when it places into a wall. */
const HOSTED = { standalone: false, thickness: 100 };

const sliderSpec: OpeningTypeSpec = {
  id: 'test-slider',
  name: 'Test - Patio Slider',
  kind: 'door',
  operation: 'sliding',
  nominal: { width: 2400, height: 2300, wallThickness: 110 },
  range: { width: [1700, 4000], height: [2000, 2700] },
  source: { page: 'test' },
  variables: [{ name: 'Frame', value: 40, min: 20, max: 100 }],
  materials: [{ key: 'frame', name: 'Frame', color: '#8a5a3c' }],
  parts: [
    { name: 'Jamb Left', material: 'frame', x: [0, 'Frame'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
    { name: 'Jamb Right', material: 'frame', x: ['Width - Frame', 'Width'], y: ['-WallThickness / 2', 'WallThickness / 2'], z: [0, 'Height'] },
  ],
};
const slider = defineOpeningType(sliderSpec);

let wallId: Id;
const setWall = (height: number) => {
  const m = emptyModel();
  wallId = createWall(m, [[0, 0], [12000, 0]], 'W', { thickness: 200 });
  m.walls[wallId].height = height;
  useStore.setState({ model: m, history: { past: [], future: [] }, notice: null });
};

beforeEach(() => {
  useStore.setState(INITIAL_STATE, true);
  setCatalogSource(() => [slider, fixedWindow]);
  setWall(3000);
});
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const placeDoor = (x: number): Id => {
  s().startOpeningTool('door');
  s().placeOpeningAt([x, 0]);
  return s().placeOpeningAt([x, 400])!;
};
const placeWindow = (x: number): Id => {
  s().startOpeningTool('window');
  return s().placeOpeningAt([x, 0])!;
};
const opening = (id: Id) => s().model.openings![id];

describe('the first door and window', () => {
  it('have a head at 2100, above the sill, with wall over them', () => {
    const door = opening(placeDoor(2000));
    const win = opening(placeWindow(6000));
    expect(door).toMatchObject({ width: 920, headHeight: 2100 });
    expect(door.sillHeight).toBeUndefined();
    expect(win).toMatchObject({ width: 1800, sillHeight: 900, headHeight: 2100 });
    const zs = new Set([...buildWallMesh(s().model, wallId)!.positions].filter((_, i) => i % 3 === 2));
    expect(zs.has(2100)).toBe(true);
  });

  it('follow a wall that is lower than the head', () => {
    setWall(1800);
    expect(opening(placeDoor(2000)).headHeight).toBeUndefined();
  });

  it('a blank head places to the wall top', () => {
    s().setToolDefaults('door', { headHeight: null });
    expect(opening(placeDoor(2000)).headHeight).toBeUndefined();
  });

  it('reach a project saved before: its blank head reads as 2100', () => {
    // Every save before the 2100 default wrote a blank head for both tools, so a
    // saved blank cannot be told from the old default.
    const back = toolDefaultsFromSaved(
      { door: { width: 920, headHeight: null }, window: { width: 1800, sillHeight: 900, headHeight: null } },
      s().model,
    );
    expect(back.door).toEqual({ width: 920, headHeight: 2100, ...HOSTED });
    expect(back.window).toEqual({ width: 1800, sillHeight: 900, headHeight: 2100, ...HOSTED });
  });

  it('a saved head at or below the saved sill reads as blank', () => {
    const back = toolDefaultsFromSaved({ window: { width: 1200, sillHeight: 2200 } }, s().model);
    expect(back.window).toEqual({ width: 1200, sillHeight: 2200, headHeight: null, ...HOSTED });
    expect(initialToolDefaults().openingType).toEqual({ door: null, window: null });
  });
});

describe('picking a catalog type on the tool card', () => {
  const pick = (kind: 'door' | 'window', value: string) => {
    s().startOpeningTool(kind);
    render(<ToolProperties />);
    fireEvent.change(screen.getByLabelText('Type'), { target: { value } });
  };

  it('a door takes the type size, inside its range', () => {
    pick('door', `${CATALOG_OPTION_PREFIX}${slider.id}`);
    expect(s().toolDefaults.door).toEqual({ width: 2400, headHeight: 2300, ...HOSTED });
    expect(s().openingTool).toMatchObject({ kind: 'door', width: 2400 });
    s().placeOpeningAt([4000, 0]);
    const id = s().placeOpeningAt([4000, 400])!;
    expect(opening(id)).toMatchObject({ width: 2400, headHeight: 2300, doorStyle: 'sliding' });
    const f = openingHostFrame(s().model, opening(id))!;
    expect(openingRangeWarning(s().model.openingTypes![opening(id).typeId!], f)).toBeNull();
  });

  it('a window takes the type width, sill and head', () => {
    pick('window', `${CATALOG_OPTION_PREFIX}${fixedWindow.id}`);
    const size = fitSize(fixedWindow, fixedWindow.nominal.width, fixedWindow.nominal.height);
    expect(s().toolDefaults.window).toEqual({ width: size.width, sillHeight: size.sill, headHeight: size.sill + size.height, ...HOSTED });
    expect(opening(placeWindow(4000))).toMatchObject({ width: size.width, sillHeight: size.sill, headHeight: size.sill + size.height });
  });

  it('a type already in the project does the same; None leaves the size', () => {
    const sid = s().addCatalogType(slider.id)!;
    pick('door', sid);
    expect(s().toolDefaults.door.width).toBe(2400);
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: '' } });
    expect(s().toolDefaults.openingType.door).toBeNull();
    expect(s().toolDefaults.door).toEqual({ width: 2400, headHeight: 2300, ...HOSTED });
  });

  it('a door waiting for its second click is dropped, so it never keeps the old size', () => {
    s().startOpeningTool('door');
    s().placeOpeningAt([4000, 0]);
    expect(s().openingTool?.pending).toBeTruthy();
    s().setToolOpeningType('door', s().addCatalogType(slider.id));
    expect(s().openingTool?.pending ?? null).toBeNull();
  });
});

describe('Make door / Make window', () => {
  const press = (id: Id, name: RegExp) => {
    render(<OpeningActions openingId={id} />);
    fireEvent.click(screen.getByRole('button', { name }));
    cleanup();
  };

  it('a window made a door sits on the floor', () => {
    const id = placeWindow(6000);
    press(id, /Make door/);
    expect(opening(id)).toMatchObject({ kind: 'door', width: 1800, headHeight: 2100 });
    expect(opening(id).sillHeight).toBeUndefined();
    // No wall under it: no level at 900 left in the body.
    const zs = new Set([...buildWallMesh(s().model, wallId)!.positions].filter((_, i) => i % 3 === 2));
    expect(zs.has(900)).toBe(false);
  });

  it('a door made a window takes the window sill and head, and no door hand', () => {
    const id = placeDoor(2000);
    s().flipOpening(id, 'hinge');
    s().flipOpening(id, 'swing');
    s().setOpeningScheduleData(id, { remarks: 'keep' });
    press(id, /Make window/);
    expect(opening(id)).toMatchObject({ kind: 'window', width: 920, sillHeight: 900, headHeight: 2100, remarks: 'keep' });
    expect(opening(id).flipHinge).toBeUndefined();
    expect(opening(id).flipSwing).toBeUndefined();
  });

  it('the old type goes, with its values and style, and the tool type of the new kind comes', () => {
    const doorType = s().addCatalogType(slider.id)!;
    const winType = s().addCatalogType(fixedWindow.id)!;
    const id = s().addOpening({ wallId, segIndex: 0, distance: 1000, width: 2400, kind: 'door', headHeight: 2300 })!;
    s().setOpeningType(id, doorType);
    s().setOpeningKind(id, 'window');
    expect(opening(id).typeId).toBeUndefined();
    expect(opening(id).doorStyle).toBeUndefined();
    expect(s().model.openingTypes?.[doorType]).toBeUndefined();
    // With a type set on the tool.
    s().setToolDefaults('openingType', { door: doorType, window: winType });
    s().setOpeningKind(id, 'door');
    expect(opening(id)).toMatchObject({ kind: 'door', typeId: doorType, doorStyle: 'sliding' });
    s().setOpeningKind(id, 'window');
    expect(opening(id)).toMatchObject({ kind: 'window', typeId: winType });
    expect(opening(id).doorStyle).toBeUndefined();
  });

  it('is one undo step', () => {
    const id = placeWindow(6000);
    const before = opening(id);
    const steps = s().history.past.length;
    press(id, /Make door/);
    expect(s().history.past).toHaveLength(steps + 1);
    s().undo();
    expect(opening(id)).toEqual(before);
  });
});

describe('walls the plan does not show', () => {
  const hideProposed = () => {
    const fid = s().addRenovationFilter('No new work');
    s().updateRenovationFilter(fid, { perStatus: { existing: 'show', demolition: 'show', proposed: 'hide' } });
    const m = s().model;
    useStore.setState({ model: { ...m, walls: { ...m.walls, [wallId]: { ...m.walls[wallId], renovation: 'proposed' } } } });
    return fid;
  };

  it('the tool ignores a wall the renovation filter hides', () => {
    const fid = hideProposed();
    expect(placeWindow(6000)).not.toBeNull();
    s().setActiveRenovationFilter(fid);
    expect(placeWindow(3000)).toBeNull();
    s().startOpeningTool('door');
    s().placeOpeningAt([3000, 0]);
    expect(s().openingTool?.pending ?? null).toBeNull();
    // The filter stands down while a group is open.
    useStore.setState({ activeGroupId: 'g' });
    s().placeOpeningAt([3000, 0]);
    expect(s().openingTool?.pending).toBeTruthy();
  });

  it('the tool ignores a wall the eye hides', () => {
    useStore.setState({ hiddenElementIds: { [wallId]: true } });
    expect(placeWindow(3000)).toBeNull();
  });
});
