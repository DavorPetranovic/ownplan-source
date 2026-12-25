// @vitest-environment jsdom
/**
 * Roof parts in the store and in Properties (v90, gap G04):
 *  - the downpipe and skylight picks add parts as undo steps;
 *  - a skylight in a project without a skylight type adopts the starter
 *    catalog type (types/skylight-flat-glazed.ts, built through the kit), whose
 *    parts sit round the hole and above the roof;
 *  - the type snapshot follows the roof openings (pruned when the last goes);
 *  - the Eave parts rows switch the fascia, gutter and lining.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@state/store';
import '@state/slices/openingCatalog'; // registers the catalog with the store
import { STARTER_SKYLIGHT_ID } from '@state/slices/roofs';
import { undoProject } from '@state/slices/spaces';
import { resolveRoof, roofAccessoryParts, type MeshData } from '../src/core/index';
import { RoofPartsRows } from '../src/ui/panels/RoofPartsRows';
import def from '@state/slices/openingCatalog/types/skylight-flat-glazed';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();

const hipRoof = (): string =>
  s().createRoof({
    footprint: [
      [0, 0],
      [10000, 0],
      [10000, 6000],
      [0, 6000],
    ],
    baseOffset: 2700,
    pitch: (25 * Math.PI) / 180,
    overhang: 450,
    thickness: 250,
  });

const zRange = (mesh: MeshData): [number, number] => {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) {
    lo = Math.min(lo, mesh.positions[i]);
    hi = Math.max(hi, mesh.positions[i]);
  }
  return [lo, hi];
};

describe('roof part actions', () => {
  it('adds and removes downpipes as undo steps', () => {
    const id = hipRoof();
    const dp = s().addRoofDownpipe(id, [5000, -450])!;
    expect(s().model.roofs![id].downpipes).toEqual([{ id: dp, at: [5000, -450] }]);
    s().removeRoofPart(id, 'downpipe', dp);
    expect(s().model.roofs![id].downpipes).toBeUndefined();
    s().undo();
    expect(s().model.roofs![id].downpipes).toHaveLength(1);
  });

  it('arms the part pick on the roof, and Escape-style end clears it', () => {
    const id = hipRoof();
    s().startRoofGablePick(id, 'skylight');
    expect(s().roofGablePick).toEqual({ roofId: id, mode: 'skylight' });
    s().endRoofGablePick();
    expect(s().roofGablePick).toBeNull();
  });

  it('places the starter skylight type on a face, cuts its hole and draws its parts', () => {
    expect(def.kind).toBe('skylight');
    const id = hipRoof();
    expect(s().addRoofSkylight(id, [-5000, -5000])).toBeNull(); // on no face
    const sk = s().addRoofSkylight(id, [5000, 1200])!;
    expect(sk).toBeTruthy();
    const r = s().model.roofs![id];
    const o = r.openings![0];
    expect(o).toMatchObject({ id: sk, at: [5000, 1200], width: 780, length: 980 });
    const type = s().model.openingTypes![o.typeId!];
    expect(type.kind).toBe('skylight');
    expect(type.catalog?.id).toBe(STARTER_SKYLIGHT_ID);
    expect(s().spaces[o.typeId!].object?.host).toBe('skylight');

    const res = resolveRoof(s().model, r);
    if (res.status !== 'solved') throw new Error('unsolved');
    expect(res.openings).toHaveLength(1);
    const parts = roofAccessoryParts(s().model, r, res).filter((p) => p.kind === 'opening');
    expect(parts.length).toBe(9);
    // The kerb reaches the roof's underside and stands above its top; the pane is glass.
    const top = res.heightAt([5000, 1200])!;
    const all = parts.map((p) => zRange(p.mesh));
    expect(Math.max(...all.map((z) => z[1]))).toBeGreaterThan(top + 50);
    expect(Math.min(...all.map((z) => z[0]))).toBeLessThan(top - 250);
    expect(parts.some((p) => p.opacity < 1)).toBe(true);

    // Resizing keeps the type; removing the last skylight drops the snapshot.
    s().updateRoofOpening(id, sk, { width: 1000 });
    expect(s().model.roofs![id].openings![0].width).toBe(1000);
    s().updateRoofOpening(id, sk, { typeId: null });
    expect(s().model.roofs![id].openings![0].typeId).toBeUndefined();
    expect(s().model.openingTypes?.[o.typeId!]).toBeUndefined();
    s().updateRoofOpening(id, sk, { typeId: o.typeId });
    expect(s().model.openingTypes?.[o.typeId!]?.kind).toBe('skylight');
    s().removeRoofPart(id, 'opening', sk);
    expect(s().model.openingTypes?.[o.typeId!]).toBeUndefined();
  });

  it('the first skylight and its adopted type are one undo step, and the type is an opening (R6 review)', () => {
    const id = hipRoof();
    const steps = s().history.past.length;
    const spaces = Object.keys(s().spaces).length;
    const sk = s().addRoofSkylight(id, [5000, 1200])!;
    expect(s().history.past.length).toBe(steps + 1);
    expect(Object.keys(s().spaces).length).toBe(spaces + 1);
    const typeId = s().model.roofs![id].openings![0].typeId!;
    expect(s().spaces[typeId].object?.category).toBe('opening');
    expect(s().model.roofs![id].openings!.map((o) => o.id)).toEqual([sk]);
    undoProject(useStore.getState, useStore.setState);
    expect(s().model.roofs![id].openings).toBeUndefined();
    expect(s().spaces[typeId]).toBeUndefined();
    expect(Object.keys(s().spaces).length).toBe(spaces);
  });
});

describe('Eave parts rows', () => {
  it('switch the fascia, gutter and lining on and size them', () => {
    const id = hipRoof();
    const view = render(<RoofPartsRows roof={s().model.roofs![id]} />);
    fireEvent.click(screen.getByLabelText('Gutter'));
    expect(s().model.roofs![id].gutter).toEqual({ profile: 'quad', size: 125 });
    view.rerender(<RoofPartsRows roof={s().model.roofs![id]} />);
    fireEvent.change(screen.getByLabelText('Gutter profile'), { target: { value: 'half-round' } });
    expect(s().model.roofs![id].gutter?.profile).toBe('half-round');
    fireEvent.click(screen.getByLabelText('Fascia'));
    fireEvent.click(screen.getByLabelText('Lining'));
    expect(s().model.roofs![id].fascia).toEqual({ depth: 200, thickness: 25 });
    expect(s().model.roofs![id].soffit).toEqual({ thickness: 9 });
    view.rerender(<RoofPartsRows roof={s().model.roofs![id]} />);
    fireEvent.click(screen.getByLabelText('Gutter'));
    expect(s().model.roofs![id].gutter).toBeUndefined();
  });

  it('a zero size is ignored and the part keeps its settings (R6 review)', () => {
    const id = hipRoof();
    s().updateRoof(id, { fascia: { depth: 200, thickness: 25 }, gutter: { profile: 'half-round', size: 150, fall: 300 }, soffit: { thickness: 9 } });
    render(<RoofPartsRows roof={s().model.roofs![id]} />);
    for (const label of ['Fascia depth', 'Fascia thickness', 'Gutter width', 'Lining thickness']) {
      const el = screen.getByLabelText(label);
      fireEvent.change(el, { target: { value: '0' } });
      fireEvent.blur(el);
    }
    const r = s().model.roofs![id];
    expect(r.fascia).toEqual({ depth: 200, thickness: 25 });
    expect(r.gutter).toEqual({ profile: 'half-round', size: 150, fall: 300 });
    expect(r.soffit).toEqual({ thickness: 9 });
  });
});
