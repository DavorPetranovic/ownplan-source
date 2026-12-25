// @vitest-environment jsdom
/**
 * The revolve editor's dedicated-UI mode. Inside a revolve Space the app should
 * *feel* like a purpose-built editor: BIM tools (wall / mesh / group / the
 * selection solid verbs) gray out, the toolbar swaps to the profile tool set +
 * Place Revolve, and the side panel swaps the project Navigator for the revolve
 * skin (rename · sections list · angle / target · place / leave / delete).
 * Outside one, revolve editors are hidden from the Spaces list and re-entered
 * via the Navigator's "Editors" group; trace references can't target them.
 *
 * Uses the REAL store (the ContextPalette pattern): regions are drawn through
 * the actual draw pipeline, then components render against the live state.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import { getCommand, isEnabled } from '@ui/commands';
import { Toolbox } from '@ui/Toolbox';
import { SidePanel } from '@ui/SidePanel';
import { ItemBar } from '@ui/ContextBar';
import { DocNavigator } from '@ui/navigator/DocNavigator';
import { useDisplayPrefs } from '@state/displayPrefs';
import { TileChrome } from '@ui/tiles/TileChrome';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import type { VariableOwner } from '@state/slices/variables';

/** Types a value into a number field and leaves it: the field commits on blur. */
const commitNum = (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  fireEvent.blur(el);
};

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

/** Draw a closed region through the real draw pipeline; returns its extrusion id. */
const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const added = Object.keys(s().model.extrusions).filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  return added[0];
};

const enabled = (id: string) => {
  const cmd = getCommand(id);
  expect(cmd, `command ${id} must exist`).toBeTruthy();
  return isEnabled(cmd!, s());
};

describe('tool gating in a revolve space', () => {
  it('grays the BIM tools and keeps the profile tools', () => {
    // Baseline in a normal space.
    expect(enabled('draw.wall')).toBe(true);
    expect(enabled('draw.terrain')).toBe(true);
    expect(enabled('space.newRevolve')).toBe(true);

    s().addRevolveSpace();

    for (const id of ['draw.wall', 'draw.terrain', 'space.newRevolve']) {
      expect(enabled(id), `${id} should be disabled`).toBe(false);
    }
    for (const id of ['draw.polygon', 'draw.polyline', 'draw.fillRegion', 'draw.dimension', 'view.measure']) {
      expect(enabled(id), `${id} should stay enabled`).toBe(true);
    }
  });

  it('grays the selection-based solid verbs + group + area label even with a selection', () => {
    s().addRevolveSpace();
    const exId = drawRegion([[500, 0], [1500, 0], [1500, 1000], [500, 1000]]);
    useStore.setState({ selectedExtrusionId: exId });
    for (const id of ['solid.revolve', 'model.group', 'draw.areaLabel']) {
      expect(enabled(id), `${id} should be disabled`).toBe(false);
    }
  });
});

describe('toolbox mode swap', () => {
  it('normal space: full tool set under a Design header, no revolve group', () => {
    render(<Toolbox />);
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Wall/ })).toBeInTheDocument();
    expect(screen.queryByText('Revolve')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Place Revolve/ })).not.toBeInTheDocument();
  });

  it('revolve space: profile tools + Place Revolve under a Revolve header, no BIM tools', () => {
    s().addRevolveSpace();
    render(<Toolbox />);
    // The context group's header names the editing context (replaces the chip).
    expect(screen.getByText('Revolve')).toBeInTheDocument();
    expect(screen.queryByText('Design')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Region/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Polyline/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Place Revolve/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Wall/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mesh/ })).not.toBeInTheDocument();
    // Nothing drawn yet → Place is disabled.
    expect(screen.getByRole('button', { name: /Place Revolve/ })).toBeDisabled();
  });
});

describe('navigator: revolve editors live under "Objects" (one-model lens)', () => {
  it('lists a revolve editor once, under Contents > Objects, and enters it on double-click (OQ-19 A)', async () => {
    const source = s().activeSpaceId;
    const rid = s().addRevolveSpace();
    s().switchSpace(source);
    useDisplayPrefs.getState().setNavTab('project');

    render(<DocNavigator />);
    // Contents is collapsed by default; open it.
    if (!screen.queryByText('Objects')) await userEvent.click(screen.getByText('Contents'));
    expect(screen.getByText('Objects')).toBeInTheDocument();
    const editorRow = screen.getByTitle('Revolve 1');
    // Exactly one row for it: definitions are not listed as models.
    expect(screen.getAllByTitle('Revolve 1')).toHaveLength(1);
    // The model's sources are still listed.
    expect(screen.getByText('Storeys')).toBeInTheDocument();

    // A model row selects on one click (OQ-19 A); double-click enters it.
    await userEvent.click(editorRow);
    expect(s().activeSpaceId).toBe(source);
    await userEvent.dblClick(editorRow);
    expect(s().activeSpaceId).toBe(rid);
  });

  it('the trace picker cannot target a revolve editor', async () => {
    s().addRevolveSpace();
    s().switchSpace(INITIAL_STATE.activeSpaceId);
    s().setViewportLayout('2d');
    const tile = Object.values(s().tiles.tiles)[0]!;
    render(
      <>
        <div data-tile={tile.id}>
          <TileChrome tile={tile} full={false} last={false} menuOpen={false} onMenu={() => {}} />
        </div>
        <ViewSettingsCard />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: /^View settings/ }));
    await userEvent.click(screen.getByRole('button', { name: /^Trace: / }));
    const options = screen.getAllByRole('menuitem').map((o) => o.textContent);
    expect(options.length).toBeGreaterThan(0);
    expect(options.some((t) => t?.includes('Revolve 1'))).toBe(false);
  });
});

describe('editor variables: Values vs Calculated groups (v55)', () => {
  it('splits plain and calculated variables under group headers; calc is read-only', () => {
    s().addRevolveSpace();
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const owner: VariableOwner = { kind: 'model' };
    const base = s().addVariable(owner, null, 'Base')!;
    s().setVariableValue(owner, base, 1000);
    const twice = s().addVariable(owner, null, 'Twice')!;
    s().setVariableExpr(owner, twice, 'Base * 2');

    render(<SidePanel />);
    // Plain vars sit under the panel's "Variables" header; the calculated group
    // gets its own divider.
    expect(screen.getByText('Calculated variables')).toBeInTheDocument();
    // Both variable names render as static text (not always-open inputs).
    expect(screen.getByText('Base')).toBeInTheDocument();
    expect(screen.getByText('Twice')).toBeInTheDocument();
    // The plain var is an editable number; the calculated var shows its live
    // computed value (1000 × 2) read-only.
    expect(screen.getByDisplayValue('1000')).not.toHaveAttribute('readonly');
    const calcValue = screen.getByDisplayValue('2000');
    expect(calcValue).toHaveAttribute('readonly');
    // Every row carries a visibility toggle (the hide-from-placed control).
    expect(screen.getAllByTitle(/click to hide/).length).toBeGreaterThanOrEqual(2);
    // Names are edit-on-demand: a Rename pencil per row, not an open input.
    expect(screen.getAllByTitle('Rename variable').length).toBeGreaterThanOrEqual(2);
  });
});

// The way back is the item bar's back crumb (M7 A, S3): one back control per
// screen, so the editors' own "← <target>" buttons are gone.
describe('editor exit: one back crumb, in the item bar (M7 A)', () => {
  it('revolve editor: the panel carries no back button; the item bar crumb leads back', async () => {
    const source = s().activeSpaceId;
    s().addRevolveSpace();
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);

    render(
      <>
        <ItemBar />
        <SidePanel />
      </>,
    );
    expect(screen.queryByRole('button', { name: /^←/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^‹/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: '‹ Model' }));
    expect(s().activeSpaceId).toBe(source);
  });

  it('object editor: the panel carries no back button; the item bar crumb leads back', async () => {
    const source = s().activeSpaceId;
    s().addObjectSpace();

    render(
      <>
        <ItemBar />
        <SidePanel />
      </>,
    );
    expect(screen.queryByRole('button', { name: /^←/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^‹/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: '‹ Model' }));
    expect(s().activeSpaceId).toBe(source);
  });
});

describe('side panel: the revolve skin replaces the project panels', () => {
  it('shows sections / settings / actions and hides Navigator + References', async () => {
    const source = s().activeSpaceId;
    const rid = s().addRevolveSpace();

    // Two sections through the real pipeline, the second with its own material.
    drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const exB = drawRegion([[2000, 0], [2600, 0], [2600, 800], [2000, 800]]);
    const matId = s().addMaterial('Steel');
    s().setExtrusionMaterial(exB, matId);

    render(<SidePanel />);
    expect(screen.getByText('Revolve Editor')).toBeInTheDocument();
    expect(screen.queryByText('Navigator')).not.toBeInTheDocument();
    expect(document.querySelector('.side-lower')).toBeNull();

    // One row per drawn section, the material name on its row; click = select.
    const [exA_, exB_] = Object.values(s().model.extrusions);
    expect(screen.getByTitle(exA_.name)).toBeInTheDocument();
    const rowB = screen.getByTitle(`${exB_.name} · Steel`);
    await userEvent.click(rowB);
    expect(s().multiSelection).toContainEqual({ kind: 'extrusion', id: exB });

    // Angle writes through to the space's revolve settings when the field is left.
    const angle = screen.getByRole('spinbutton');
    commitNum(angle, '270');
    expect(s().spaces[rid].revolve?.sweepAngleDeg).toBe(270);

    // With sections drawn, Place is live.
    expect(screen.getByRole('button', { name: /Place Revolve/ })).toBeEnabled();

    // Leave without placing (the item bar's back crumb) → back in the source, sections kept.
    s().closeItem();
    expect(s().activeSpaceId).toBe(source);
    expect(Object.keys(s().inactiveSpaceData[rid].model.extrusions)).toHaveLength(2);
  });
});
