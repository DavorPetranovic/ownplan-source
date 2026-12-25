// @vitest-environment jsdom
/**
 * "Region" reads "Slab" (Dev Note 2026-11-10): the draw tool, its default names,
 * and its toolbar label, except inside a revolve editor, where the same tool
 * draws a lathe section and keeps the Region name.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { getCommand } from '../src/ui/commands';

const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

const drawSquare = (): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  for (const p of [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] as [number, number][]) s().addDrawPoint(p);
  s().closeDraw();
  const added = Object.keys(s().model.extrusions).filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  return added[0];
};

describe('Slab naming', () => {
  it('the draw command is Slab; its toolbar label reads Region in a revolve editor', () => {
    const cmd = getCommand('draw.polygon')!;
    expect(cmd.label).toBe('Slab');
    expect(cmd.contextLabel?.(s())).toBeUndefined();
    s().addRevolveSpace();
    expect(cmd.contextLabel?.(s())).toBe('Region');
  });

  it('a slab drawn in the model is named Slab N, outline included', () => {
    const id = drawSquare();
    const ex = s().model.extrusions[id];
    expect(ex.name).toMatch(/^Slab \d+$/);
    expect(s().model.profiles[ex.outerProfileId].name).toMatch(/^Slab \d+$/);
  });

  it('a shape drawn in a revolve editor keeps the Region / Solid names', () => {
    s().addRevolveSpace();
    const id = drawSquare();
    const ex = s().model.extrusions[id];
    expect(ex.name).toMatch(/^Solid \d+$/);
    expect(s().model.profiles[ex.outerProfileId].name).toMatch(/^Region \d+$/);
  });
});
