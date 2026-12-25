// @vitest-environment jsdom
/**
 * A stair's values live in Properties (PR #47), on the seed model (v78): the
 * card of a selected stair and the card of the armed Stair tool both show the
 * seed through its builder's panel (`ui/stairs/panels.ts`).
 *  - a placed 'basic' stair: folded groups (Height, Flight, Materials, Display), each
 *    opening on its own with a one-line summary on its fold; the flight
 *    (Going / Risers / Width) writes `params` through `updateStairParams`; the
 *    name writes the common fields. No Direction. A head button opens the
 *    stair editor, or closes it while it is open;
 *  - while the editor is open on the stair, a Build group follows Flight: each
 *    part's switch in front of its size, the nosing, the concrete joints,
 *    tested here with the same limits the card used to apply;
 *  - the armed tool: the flight rows write the tool's seed;
 *  - a stair of a builder this build does not have, or with settings it cannot
 *    read: a line saying the settings are kept, no seed fields.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { StairNameInput, StairProperties, ToolProperties } from '../../src/ui/panels/ToolProperties';
import { StairEditorView } from '@ui/stairs/StairEditorView';
import { useStore } from '@state/store';
import {
  basicStairBuilder,
  basicStairEditor,
  basicStairEndLimits,
  basicStairLimits,
  createStair,
  stairSite,
  type Stair,
} from '@core/index';
import { freshBasic, fullBasic } from '../helpers/basicParams';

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

const seedBasic = (): string => {
  const model = structuredClone(s().model);
  const id = createStair(model, { position: [0, 0] });
  useStore.setState({ model });
  return id;
};

const seedRecord = (record: Record<string, unknown>): string => {
  const model = structuredClone(s().model);
  model.stairs = { ...(model.stairs ?? {}), [record.id as string]: record as unknown as Stair };
  useStore.setState({ model });
  return record.id as string;
};

const field = (name: string) => screen.getByRole('spinbutton', { name, hidden: true });
const maybeField = (name: string) => screen.queryByRole('spinbutton', { name, hidden: true });
const check = (name: string) => screen.getByRole('checkbox', { name });
/** The card's Build group (shown while the stair editor is open on the stair). */
const panel = () => {
  const group = [...document.querySelectorAll<HTMLElement>('details.sp-grp')].find(
    (d) => d.querySelector('summary .sp-grp-t')?.textContent === 'Build',
  );
  if (!group) throw new Error('no Build group');
  return within(group);
};
/** The stair editor open on a stair: its drawing, and the stair's card with the Build group. */
const renderBuild = (id: string) => {
  s().openStairEditor(id);
  render(<StairEditorView stairId={id} />);
  return render(<StairProperties stairId={id} />);
};
/** The Build group's size fields, in order (a part switched off keeps its field, disabled). */
const panelSizes = () => panel().getAllByRole('spinbutton').map((el) => el.getAttribute('aria-label'));
/** The Run read-out (the card has other kv rows: the riser read-out, a linked height). */
const runRow = (c: HTMLElement) => [...c.querySelectorAll('.kv')].find((el) => el.textContent?.startsWith('Run')) ?? null;
const spinLabels = () =>
  screen.getAllByRole('spinbutton', { hidden: true }).map((el) => el.getAttribute('aria-label'));

describe('StairProperties: builder basic', () => {
  it('shows the flight fields and the run; no part switches, sizes or Direction', () => {
    const id = seedBasic();
    const { container } = render(<StairProperties stairId={id} />);
    expect(field('Width')).toHaveValue(900);
    expect(field('Width')).toHaveAttribute('step', '50');
    expect(field('Going')).toHaveValue(250);
    expect(field('Going')).toHaveAttribute('step', '5');
    expect(field('Risers')).toHaveValue(17);
    expect(field('Risers')).toHaveAttribute('step', '1');
    expect(runRow(container)).toHaveTextContent('Run4000 mm');
    // The card: its title, the Open stair editor button, then Height and
    // Flight open, Materials and Display folded; no Build group while the editor is shut.
    const card = container.querySelector('.prop-card')!;
    expect([...card.children].map((c) => c.className)).toEqual([
      'prop-card-title',
      'settings-subaction sp-edit',
      'sp-grp',
      'sp-grp',
      'sp-grp',
      'sp-grp',
    ]);
    const groups = [...card.querySelectorAll<HTMLDetailsElement>('details.sp-grp')];
    expect(groups.map((g) => g.querySelector('.sp-grp-t')!.textContent)).toEqual(['Height', 'Flight', 'Materials', 'Display']);
    expect(groups.map((g) => g.open)).toEqual([true, true, false, false]);
    // Each fold carries its summary: no storey above, so not linked; 17 risers of 175 over a run of 4000.
    expect(groups[0].querySelector('.sp-grp-s')).toHaveTextContent(/→ not linked/);
    expect(groups[1].querySelector('.sp-grp-s')).toHaveTextContent('17 × 175 · run 4000');
    expect(groups[2].querySelector('.sp-grp-s')).toHaveTextContent('Part colour');
    expect(groups[3].querySelector('.sp-grp-s')).toHaveTextContent('Default · Existing');
    expect(screen.getByRole('button', { name: 'Open stair editor' })).toBeEnabled();
    expect(spinLabels()).toEqual(['Base offset', 'Height', 'Going', 'Risers', 'Width']);
    expect(screen.queryAllByRole('checkbox').map((el) => el.getAttribute('aria-label'))).toEqual(['Stairwell', 'Auto risers']);
    expect(maybeField('Direction')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Foot joint' })).toBeNull();
  });

  it('a Width change lands in params.width; Going and Risers likewise', () => {
    const id = seedBasic();
    const { container } = render(<StairProperties stairId={id} />);
    commitNum(field('Width'), '1100');
    expect(s().model.stairs![id].params).toEqual(freshBasic({ width: 1_100 }));
    expect(field('Width')).toHaveValue(1_100);
    commitNum(field('Going'), '240');
    commitNum(field('Risers'), '15.6');
    expect(s().model.stairs![id].params).toEqual(fullBasic({ width: 1_100, going: 240, risers: 16 }));
    expect(s().model.stairs![id]).not.toHaveProperty('width');
    expect(s().model.stairs![id]).not.toHaveProperty('going');
    expect(s().model.stairs![id]).not.toHaveProperty('risers');
    expect(runRow(container)).toHaveTextContent('Run3600 mm');
  });

  it('invalid entries are ignored', () => {
    const id = seedBasic();
    render(<StairProperties stairId={id} />);
    commitNum(field('Width'), '0');
    commitNum(field('Going'), '-5');
    commitNum(field('Risers'), '1');
    commitNum(field('Risers'), '');
    expect(s().model.stairs![id].params).toEqual(freshBasic());
  });

  it('an edit keeps a params key the builder does not know, and a cured blob', () => {
    const id = seedBasic();
    const model = structuredClone(s().model);
    model.stairs![id].params.note = 'x';
    model.stairs![id].cured = { format: 1, origin: 'edited', seedRev: 'abc', geometry: { k: 1 } };
    useStore.setState({ model });
    render(<StairProperties stairId={id} />);
    commitNum(field('Risers'), '12');
    commitNum(field('Width'), '1000');
    const st = s().model.stairs![id];
    expect(st.params).toEqual(fullBasic({ risers: 12, width: 1_000, note: 'x' }));
    expect(st.cured).toEqual({ format: 1, origin: 'edited', seedRev: 'abc', geometry: { k: 1 } });
  });

  it('the name field renames and leaves the seed alone', () => {
    const id = seedBasic();
    render(<StairNameInput stairId={id} />);
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Main stair' } });
    fireEvent.blur(name);
    expect(s().model.stairs![id]).toMatchObject({
      name: 'Main stair',
      builder: 'basic',
      params: { width: 900, going: 250, risers: 17 },
    });
  });
});

describe('StairProperties in the stair editor: parts and plate sizes of builder basic', () => {
  it('each part has its switch in front of its size; all on, with their stored sizes', () => {
    const id = seedBasic();
    renderBuild(id);
    expect(panelSizes()).toEqual(['Tread thickness', 'Nosing', 'Riser thickness', 'Waist']);
    for (const name of ['Tread', 'Riser', 'Concrete']) expect(panel().getByRole('checkbox', { name })).toBeChecked();
    expect(field('Tread thickness')).toHaveValue(40);
    expect(field('Riser thickness')).toHaveValue(20);
    expect(field('Waist')).toHaveValue(150);
    expect(field('Nosing')).toHaveValue(0);
  });

  it('a switch writes its key in one step; the part keeps its size, greyed; the nosing goes with the tread', () => {
    const id = seedBasic();
    renderBuild(id);
    const before = s().history.past.length;
    fireEvent.click(panel().getByRole('checkbox', { name: 'Tread' }));
    expect(s().model.stairs![id].params).toEqual(freshBasic({ treadOn: false }));
    expect(s().history.past.length).toBe(before + 1);
    expect(panel().getByRole('checkbox', { name: 'Tread' })).not.toBeChecked();
    expect(field('Tread thickness')).toBeDisabled();
    expect(field('Tread thickness')).toHaveValue(40);
    expect(maybeField('Nosing')).toBeNull();
    fireEvent.click(panel().getByRole('checkbox', { name: 'Riser' }));
    fireEvent.click(panel().getByRole('checkbox', { name: 'Concrete' }));
    expect(s().model.stairs![id].params).toEqual(freshBasic({ treadOn: false, riserOn: false, concreteOn: false }));
    expect(panelSizes()).toEqual(['Tread thickness', 'Riser thickness', 'Waist']);
    fireEvent.click(panel().getByRole('checkbox', { name: 'Riser' }));
    expect(s().model.stairs![id].params).toEqual(freshBasic({ treadOn: false, concreteOn: false }));
    expect(field('Riser thickness')).toBeEnabled();
  });

  it('the sizes write their keys; unusable ones are ignored', () => {
    const id = seedBasic();
    renderBuild(id);
    commitNum(field('Tread thickness'), '32');
    commitNum(field('Riser thickness'), '18');
    commitNum(field('Waist'), '175');
    commitNum(field('Nosing'), '25');
    const set = { treadThickness: 32, riserThickness: 18, waist: 175, nosing: 25 };
    expect(s().model.stairs![id].params).toEqual(freshBasic(set));
    expect(field('Waist')).toHaveValue(175);

    commitNum(field('Tread thickness'), '0');
    commitNum(field('Riser thickness'), '250'); // as deep as the going
    commitNum(field('Waist'), '-10');
    commitNum(field('Nosing'), '-1');
    commitNum(field('Nosing'), '250');
    commitNum(field('Waist'), '');
    expect(s().model.stairs![id].params).toEqual(freshBasic(set));
    expect(field('Nosing')).toHaveValue(25);
  });

  it('a plate size the body would draw smaller is not taken', () => {
    const id = seedBasic();
    const stair = s().model.stairs![id];
    const site = stairSite(s().model, stair);
    const lim = basicStairLimits(basicStairBuilder.parse(stair.params)!, site);
    expect(lim.riserThickness).toBe(125);
    expect(lim.nosing).toBe(125);
    renderBuild(id);

    // Between the draw limit and the builder's gate: refused.
    commitNum(field('Tread thickness'), '500');
    commitNum(field('Tread thickness'), String(Math.floor(lim.treadThickness) + 1));
    commitNum(field('Riser thickness'), '200');
    commitNum(field('Riser thickness'), '126');
    commitNum(field('Nosing'), '200');
    expect(s().model.stairs![id].params).toEqual(freshBasic());
    expect(field('Tread thickness')).toHaveValue(40);
    expect(field('Riser thickness')).toHaveValue(20);

    // At the limit it is taken, and the drawing has the sizes the panel shows.
    const tread = Math.floor(lim.treadThickness);
    commitNum(field('Tread thickness'), String(tread));
    commitNum(field('Riser thickness'), '125');
    commitNum(field('Nosing'), '125');
    const set = { treadThickness: tread, riserThickness: 125, nosing: 125 };
    expect(s().model.stairs![id].params).toEqual(freshBasic(set));
    const scene = basicStairEditor.scene(s().model.stairs![id].params, site)!;
    const drawn = (dim: string) => scene.dims.find((d) => d.id === dim)!.value;
    expect(drawn('treadThickness')).toBe(tread);
    expect(drawn('riserThickness')).toBe(125);
    expect(drawn('nosing')).toBe(125);
  });

  it('a stored plate size over its limit can still come down, never up', () => {
    // Stored by a file or a script (the builder's gate allows it); drawn at 125.
    const id = seedBasic();
    const model = structuredClone(s().model);
    model.stairs![id].params.riserThickness = 200;
    useStore.setState({ model });
    renderBuild(id);
    commitNum(field('Riser thickness'), '205');
    expect(s().model.stairs![id].params.riserThickness).toBe(200);
    commitNum(field('Riser thickness'), '195');
    expect(s().model.stairs![id].params.riserThickness).toBe(195);
    commitNum(field('Riser thickness'), '120');
    expect(s().model.stairs![id].params.riserThickness).toBe(120);
    commitNum(field('Riser thickness'), '130');
    expect(s().model.stairs![id].params.riserThickness).toBe(120);
  });
});

describe('StairProperties in the stair editor: concrete joints of builder basic', () => {
  const pick = (name: string) => screen.getByRole('combobox', { name, hidden: true });
  const maybePick = (name: string) => screen.queryByRole('combobox', { name, hidden: true });
  const options = (name: string) => [...pick(name).querySelectorAll('option')].map((o) => o.textContent);
  const params = (id: string) => s().model.stairs![id].params;
  const limits = (id: string) => {
    const stair = s().model.stairs![id];
    return basicStairEndLimits(basicStairBuilder.parse(stair.params)!, stairSite(s().model, stair))!;
  };

  it('the two joint rows sit under Concrete; the sizes follow the picked type', () => {
    const id = seedBasic();
    renderBuild(id);
    const group = [...document.querySelectorAll<HTMLElement>('details.sp-grp')].find((d) => d.querySelector('.sp-grp-t')?.textContent === 'Build')!;
    const order = () =>
      [...group.querySelectorAll('.se-size input, .settings-field select, .settings-field input[type="number"]')]
        .map((el) => el.getAttribute('aria-label'))
        .filter((n, i, all) => all.indexOf(n) === i);
    expect(options('Foot joint')).toEqual(['On floor', 'Set down']);
    expect(options('Top joint')).toEqual(['To edge', 'Into slab', 'Taper to slab']);
    expect(pick('Foot joint')).toHaveValue('floor');
    expect(pick('Top joint')).toHaveValue('edge');
    // The default types have no sizes.
    expect(order()).toEqual(['Tread', 'Tread thickness', 'Nosing', 'Riser', 'Riser thickness', 'Concrete', 'Waist', 'Foot joint', 'Top joint']);

    fireEvent.change(pick('Foot joint'), { target: { value: 'recess' } });
    expect(params(id)).toEqual(freshBasic({ bottomType: 'recess' }));
    expect(pick('Foot joint')).toHaveValue('recess');
    expect(field('Set-down depth')).toHaveValue(50);
    expect(maybeField('Slab length')).toBeNull();

    fireEvent.change(pick('Top joint'), { target: { value: 'slab' } });
    expect(params(id)).toEqual(freshBasic({ bottomType: 'recess', topType: 'slab' }));
    expect(field('Slab length')).toHaveValue(400);
    expect(field('Slab thickness')).toHaveValue(200);
    expect(field('Slab drop')).toHaveValue(0);
    expect(order()).toEqual([
      'Tread',
      'Tread thickness',
      'Nosing',
      'Riser',
      'Riser thickness',
      'Concrete',
      'Waist',
      'Foot joint',
      'Set-down depth',
      'Top joint',
      'Slab length',
      'Slab thickness',
      'Slab drop',
    ]);

    fireEvent.change(pick('Foot joint'), { target: { value: 'floor' } });
    expect(maybeField('Set-down depth')).toBeNull();
    expect(field('Slab length')).toHaveValue(400);
    fireEvent.change(pick('Top joint'), { target: { value: 'edge' } });
    expect(params(id)).toEqual(freshBasic());
    expect(panelSizes()).toEqual(['Tread thickness', 'Nosing', 'Riser thickness', 'Waist']);
  });

  it('the rows go with Concrete and come back with their picks', () => {
    const id = seedBasic();
    renderBuild(id);
    fireEvent.change(pick('Foot joint'), { target: { value: 'recess' } });
    fireEvent.change(pick('Top joint'), { target: { value: 'slab' } });
    fireEvent.click(check('Concrete'));
    expect(maybePick('Foot joint')).toBeNull();
    expect(maybePick('Top joint')).toBeNull();
    expect(panelSizes()).toEqual(['Tread thickness', 'Nosing', 'Riser thickness', 'Waist']);
    expect(params(id)).toEqual(freshBasic({ concreteOn: false, bottomType: 'recess', topType: 'slab' }));
    fireEvent.click(check('Concrete'));
    expect(pick('Foot joint')).toHaveValue('recess');
    expect(field('Slab length')).toHaveValue(400);
  });

  it('the sizes write their keys, and the sizes of the other type survive a switch', () => {
    const id = seedBasic();
    renderBuild(id);
    fireEvent.change(pick('Foot joint'), { target: { value: 'recess' } });
    commitNum(field('Set-down depth'), '80');
    fireEvent.change(pick('Top joint'), { target: { value: 'slab' } });
    commitNum(field('Slab length'), '600');
    commitNum(field('Slab thickness'), '250');
    commitNum(field('Slab drop'), '30');
    const set = { bottomDrop: 80, topLength: 600, topThickness: 250, topDrop: 30 };
    expect(params(id)).toEqual(freshBasic({ bottomType: 'recess', topType: 'slab', ...set }));

    fireEvent.change(pick('Foot joint'), { target: { value: 'floor' } });
    fireEvent.change(pick('Top joint'), { target: { value: 'edge' } });
    expect(params(id)).toEqual(freshBasic(set));
    fireEvent.change(pick('Top joint'), { target: { value: 'slab' } });
    fireEvent.change(pick('Foot joint'), { target: { value: 'recess' } });
    expect(field('Set-down depth')).toHaveValue(80);
    expect(field('Slab length')).toHaveValue(600);
    expect(field('Slab thickness')).toHaveValue(250);
    expect(field('Slab drop')).toHaveValue(30);
  });

  it('a size the body would draw at another value is not taken', () => {
    const id = seedBasic();
    const model = structuredClone(s().model);
    Object.assign(model.stairs![id].params, { bottomType: 'recess', topType: 'slab' });
    useStore.setState({ model });
    const start = freshBasic({ bottomType: 'recess', topType: 'slab' });
    const lim = limits(id);
    expect(lim.topLengthMin).toBe(70); // riser plate 20 + 50
    expect(lim.topThicknessMin).toBeGreaterThan(100);
    expect(lim.topThicknessMin).toBeLessThan(200);
    renderBuild(id);

    commitNum(field('Set-down depth'), String(Math.floor(lim.bottomDrop) + 1));
    commitNum(field('Set-down depth'), '-5');
    commitNum(field('Slab drop'), String(Math.floor(lim.topDrop) + 1));
    commitNum(field('Slab drop'), '-1');
    commitNum(field('Slab length'), '65');
    commitNum(field('Slab length'), '0');
    commitNum(field('Slab thickness'), String(Math.ceil(lim.topThicknessMin) - 1));
    commitNum(field('Slab thickness'), '0');
    expect(params(id)).toEqual(start);
    expect(field('Set-down depth')).toHaveValue(50);
    expect(field('Slab thickness')).toHaveValue(200);

    // At the limit it is taken, and the flight has the size the panel shows.
    const set = {
      bottomDrop: Math.floor(lim.bottomDrop),
      topDrop: Math.floor(lim.topDrop),
      topThickness: Math.ceil(lim.topThicknessMin),
    };
    commitNum(field('Set-down depth'), String(set.bottomDrop));
    commitNum(field('Slab thickness'), String(set.topThickness));
    commitNum(field('Slab length'), '70');
    commitNum(field('Slab length'), '400');
    commitNum(field('Slab drop'), '0');
    expect(params(id)).toEqual({ ...start, bottomDrop: set.bottomDrop, topThickness: set.topThickness });
    // The slab drop last: it lowers the slab top, and with it the smallest thickness.
    commitNum(field('Slab drop'), String(set.topDrop));
    expect(params(id)).toEqual({ ...start, ...set });
    expect(basicStairBuilder.resolve(basicStairBuilder.parse(params(id))!, stairSite(s().model, s().model.stairs![id])).diagnostics).toBeUndefined();
  });

  it('a stored size past its limit can still move toward it, never away', () => {
    // Stored by a file or a script (the builder's gate allows it); drawn at the limit.
    const id = seedBasic();
    const model = structuredClone(s().model);
    Object.assign(model.stairs![id].params, {
      bottomType: 'recess',
      topType: 'slab',
      bottomDrop: 900,
      topLength: 30,
      topThickness: 20,
      topDrop: 900,
    });
    useStore.setState({ model });
    renderBuild(id);
    commitNum(field('Set-down depth'), '905');
    commitNum(field('Slab drop'), '905');
    commitNum(field('Slab length'), '25');
    commitNum(field('Slab thickness'), '15');
    expect(params(id)).toMatchObject({ bottomDrop: 900, topLength: 30, topThickness: 20, topDrop: 900 });
    commitNum(field('Set-down depth'), '895');
    commitNum(field('Slab drop'), '895');
    commitNum(field('Slab length'), '35');
    commitNum(field('Slab thickness'), '25');
    expect(params(id)).toMatchObject({ bottomDrop: 895, topLength: 35, topThickness: 25, topDrop: 895 });
  });

  it('the armed tool has no build rows: they are set in the editor once the stair is placed', () => {
    s().startStairTool();
    render(<ToolProperties />);
    expect(maybePick('Foot joint')).toBeNull();
    expect(maybePick('Top joint')).toBeNull();
    expect(maybeField('Waist')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Concrete' })).toBeNull();
  });
});

describe('StairProperties: a seed this build cannot read', () => {
  const FUTURE = {
    id: 'stair_future_1',
    name: 'Spiral stair',
    position: [0, 0],
    rotation: 0,
    builder: 'spiral',
    params: { radius: 900 },
  };

  it('an unknown builder shows the kept-settings line and no seed fields', () => {
    const id = seedRecord({ ...FUTURE });
    const { container } = render(<StairProperties stairId={id} />);
    expect(container).toHaveTextContent(
      'Made with stair builder "spiral", which this version does not have. Its settings are kept.',
    );
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(container.querySelector('.kv')).toBeNull(); // no run it could state
    expect(s().model.stairs![id]).toMatchObject({ builder: 'spiral', params: { radius: 900 } });
  });

  it('a known builder with unreadable params says so and shows no seed fields', () => {
    const id = seedRecord({ ...FUTURE, builder: 'basic', params: { width: 'wide' } });
    const { container } = render(<StairProperties stairId={id} />);
    expect(container).toHaveTextContent("This version cannot read this stair's settings. They are kept.");
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(s().model.stairs![id].params).toEqual({ width: 'wide' });
  });
});

describe('ToolProperties: the armed Stair tool', () => {
  it('shows the seed the next stair is made with, and edits it before the first click', () => {
    s().startStairTool();
    const { container } = render(<ToolProperties />);
    expect(container.querySelector('.prop-card')).toHaveAttribute('aria-label', 'New stair');
    expect(field('Width')).toHaveValue(900);
    expect(field('Going')).toHaveValue(250);
    expect(field('Risers')).toHaveValue(17);
    // No Direction (the second click sets it) and no build rows (set in the editor).
    expect(spinLabels()).toEqual(['Base offset', 'Height', 'Going', 'Risers', 'Width']);

    commitNum(field('Width'), '1000');
    commitNum(field('Risers'), '12.4');
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: fullBasic({ width: 1_000, risers: 12 }) });
    expect(field('Width')).toHaveValue(1_000);

    // A second flight value lands in the same seed.
    commitNum(field('Going'), '260');
    const seed = fullBasic({ width: 1_000, risers: 12, going: 260 });
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: seed });

    // Unusable values are ignored.
    commitNum(field('Width'), '0');
    commitNum(field('Going'), '-5');
    commitNum(field('Risers'), '1');
    commitNum(field('Risers'), '');
    expect(s().toolDefaults.stair).toEqual({ builder: 'basic', params: seed });

    // The two clicks place exactly that seed.
    s().clickStairTool([0, 0]);
    const id = s().clickStairTool([1_000, 0])!;
    expect(s().model.stairs![id].builder).toBe('basic');
    expect(s().model.stairs![id].params).toEqual(seed);
  });
});
