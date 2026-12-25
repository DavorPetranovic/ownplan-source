// @vitest-environment jsdom
/**
 * The annotation kit (v97, gaps G17 and G18) through the store and the UI:
 * the Tag tool tags the clicked element or the one selected when it started,
 * Tag all, the Leader tool on a note, the Keynote tool and the keynote list,
 * revision clouds and their revision, legends, hosting on a section view,
 * the keys, the HUD and the Properties cards.
 */
import './indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { useStore } from '@state/store';
import {
  emptyModel,
  insertAnnoKitDemo,
  LEVEL_0_ID,
  sectionAnnotationPrintSet,
  type ElementTagAnno,
  type KeynoteAnno,
  type LegendAnno,
  type RevisionCloudAnno,
  type SceneModel,
  type TextAnno,
} from '@core/index';
import { handleGlobalKey } from '@ui/globalKeys';
import { AnnoKitControls } from '@ui/AnnoKitControls';
import { HostedAnnoSvg } from '@ui/HostedAnnoSvg';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();

/** The demo plan without its annotations. */
const bare = (): { m: SceneModel; viewId: string } => {
  const m = emptyModel();
  const { viewId } = insertAnnoKitDemo(m);
  for (const id of Object.keys(m.annotations)) if (m.annotations[id].kind !== 'schedule') delete m.annotations[id];
  return { m, viewId };
};

const annos = <K extends string>(kind: K) => Object.values(s().model.annotations).filter((a) => a.kind === kind);

const key = (k: string) => {
  const e = new KeyboardEvent('keydown', { key: k, cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

describe('Tag tool (G17)', () => {
  it('a click on an element tags it at the click, on the active storey', () => {
    const { m } = bare();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().startAnnoTool('tag');
    expect(s().annoTool).toMatchObject({ mode: 'tag', target: null });
    s().annoToolClick([1800, 0]); // a window
    s().annoToolClick([5000, 50]); // the south wall
    s().annoToolClick([30000, 30000]); // nothing there, nothing selected: no tag
    const tags = annos('elementTag') as ElementTagAnno[];
    expect(tags.map((t) => t.target.kind)).toEqual(['opening', 'wall']);
    expect(tags[0].position).toEqual([1800, 0]);
    expect(tags[0].levelId).toBe(LEVEL_0_ID);
  });

  it('started on a selected element, a click anywhere tags that element', () => {
    const { m } = bare();
    const roofless = Object.keys(m.stairs ?? {})[0];
    useStore.setState({ model: m, selectedStairId: roofless });
    s().startAnnoTool('tag');
    expect(s().annoTool?.target).toEqual({ kind: 'stair', id: roofless });
    s().annoToolClick([20000, 0]);
    expect((annos('elementTag') as ElementTagAnno[])[0].target).toEqual({ kind: 'stair', id: roofless });
  });

  it('Tag all tags each opening once (a room has its own label)', () => {
    const { m } = bare();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const n = s().tagAllInView();
    expect(n).toBe(4);
    expect(annos('elementTag')).toHaveLength(n);
    expect(s().tagAllInView()).toBe(0);
  });

  it('the HUD edits the per-kind templates and runs Tag all', () => {
    const { m } = bare();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().startAnnoTool('tag');
    render(<AnnoKitControls />);
    const input = screen.getByRole('textbox', { name: 'Door / window tag template' });
    fireEvent.change(input, { target: { value: 'M-{mark}' } });
    fireEvent.blur(input);
    expect(s().model.tagTemplates).toEqual({ opening: 'M-{mark}' });
    fireEvent.click(screen.getByRole('button', { name: 'Tag all openings' }));
    expect(annos('elementTag').length).toBeGreaterThan(0);
  });
});

describe('Leader tool (G18)', () => {
  it('adds a leader with its bends to the selected note; Enter finishes, Escape ends', () => {
    const m = emptyModel();
    m.annotations.n = { id: 'n', kind: 'text', text: 'NOTE', position: [0, 0], levelId: LEVEL_0_ID };
    useStore.setState({ model: m, selectedAnnotationId: 'n' });
    s().startAnnoTool('leader');
    expect(s().annoTool).toMatchObject({ mode: 'leader', annoId: 'n' });
    s().setAnnoTool({ leaderEnd: 'dot' });
    s().annoToolClick([1000, 500]);
    s().annoToolClick([1000, 500]); // the double-click's second click
    s().annoToolClick([2000, 500]);
    expect(key('Enter').defaultPrevented).toBe(true);
    expect(s().annoTool).toBeNull();
    expect((s().model.annotations.n as TextAnno).leaders).toEqual([{ points: [[1000, 500], [2000, 500]], end: 'dot' }]);
    s().startAnnoTool('leader');
    key('Escape');
    expect(s().annoTool).toBeNull();
    s().clearLeaders('n');
    expect((s().model.annotations.n as TextAnno).leaders).toBeUndefined();
  });

  it('needs a note, keynote or tag selected', () => {
    useStore.setState({ model: emptyModel(), selectedAnnotationId: null });
    s().startAnnoTool('leader');
    expect(s().annoTool).toBeNull();
  });
});

describe('Keynote tool (G18)', () => {
  it('the HUD list adds keynotes; a click places a tag; deleting a keynote removes its tags', () => {
    useStore.setState({ model: emptyModel() });
    s().startAnnoTool('keynote');
    render(<AnnoKitControls />);
    fireEvent.click(screen.getByRole('button', { name: '+ Keynote' }));
    const [k] = Object.values(s().model.keynotes ?? {});
    expect(k.code).toBe('1');
    const text = screen.getByRole('textbox', { name: 'Keynote text' });
    fireEvent.change(text, { target: { value: 'Sealant joint' } });
    fireEvent.blur(text);
    expect(s().model.keynotes?.[k.id].text).toBe('Sealant joint');
    fireEvent.change(screen.getByRole('combobox', { name: 'Keynote to place' }), { target: { value: k.id } });
    s().annoToolClick([100, 200]);
    const tag = annos('keynote')[0] as KeynoteAnno;
    expect(tag).toMatchObject({ keynoteId: k.id, position: [100, 200] });
    s().deleteKeynote(k.id);
    expect(annos('keynote')).toHaveLength(0);
  });
});

describe('Revision clouds (G18)', () => {
  it('clicks the corners, Enter closes it with the next revision; Escape drops the corners first', () => {
    useStore.setState({ model: emptyModel(), issues: [] });
    s().startAnnoTool('cloud');
    expect(s().annoTool?.revision).toBe('A');
    s().annoToolClick([0, 0]);
    s().annoToolClick([3000, 0]);
    key('Escape');
    expect(s().annoTool).toMatchObject({ mode: 'cloud', points: [] });
    for (const p of [[0, 0], [3000, 0], [3000, 2000]] as [number, number][]) s().annoToolClick(p);
    key('Enter');
    const cloud = annos('revisionCloud')[0] as RevisionCloudAnno;
    expect(cloud).toMatchObject({ revision: 'A', points: [[0, 0], [3000, 0], [3000, 2000]] });
    expect(s().annoTool).toMatchObject({ mode: 'cloud', points: [] });
    key('Escape');
    expect(s().annoTool).toBeNull();
  });

  it('the Properties card sets the revision', () => {
    const m = emptyModel();
    m.annotations.c = { id: 'c', kind: 'revisionCloud', points: [[0, 0], [1000, 0], [1000, 1000]], revision: 'A', position: [1600, 1600] };
    useStore.setState({ model: m, selectedAnnotationId: 'c' });
    render(<SelectionSettingsPanel />);
    const input = within(screen.getByRole('region', { name: 'Revision cloud' })).getByRole('combobox', { name: 'Cloud revision' });
    fireEvent.change(input, { target: { value: 'B' } });
    fireEvent.blur(input);
    expect((s().model.annotations.c as RevisionCloudAnno).revision).toBe('B');
  });
});

describe('Legends (G18)', () => {
  it('a click places a legend and the tool stays armed; the card switches it to picked rows', () => {
    const { m } = bare();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    s().startAnnoTool('legend');
    s().annoToolClick([12000, 3000]);
    expect(s().annoTool?.mode).toBe('legend');
    const legend = annos('legend')[0] as LegendAnno;
    expect(legend).toMatchObject({ position: [12000, 3000], levelId: LEVEL_0_ID });
    useStore.setState({ annoTool: null });
    s().selectAnnotation(legend.id);
    render(<SelectionSettingsPanel />);
    const card = screen.getByRole('region', { name: 'Legend' });
    fireEvent.change(within(card).getByRole('combobox', { name: 'Legend rows' }), { target: { value: 'picked' } });
    const picked = (s().model.annotations[legend.id] as LegendAnno).entries;
    expect(picked?.map((e) => e.kind)).toEqual(['fill', 'lineType']);
    fireEvent.change(within(screen.getByRole('region', { name: 'Legend' })).getByRole('combobox', { name: 'Add legend row' }), {
      target: { value: 'hatch:brick' },
    });
    expect((s().model.annotations[legend.id] as LegendAnno).entries?.at(-1)).toEqual({ kind: 'hatch', ref: 'brick' });
  });
});

describe('section and elevation views', () => {
  it('a click in a section tile hosts the annotation on that view', () => {
    const { m, viewId } = bare();
    useStore.setState({ model: m });
    const k = s().addKeynote('7', 'Flashing');
    s().startAnnoTool('keynote');
    s().setAnnoTool({ keynoteId: k });
    s().annoToolClick([2000, 1500], viewId);
    const tag = annos('keynote')[0] as KeynoteAnno;
    expect(tag.hostViewId).toBe(viewId);
    expect(tag.levelId).toBeUndefined();
    // A leader on it stays in the view: plan clicks are ignored.
    useStore.setState({ selectedAnnotationId: tag.id });
    s().startAnnoTool('leader');
    s().annoToolClick([0, 0]);
    s().annoToolClick([1000, 800], viewId);
    s().finishAnnoTool();
    expect((s().model.annotations[tag.id] as KeynoteAnno).leaders).toEqual([{ points: [[1000, 800]] }]);
  });
});

describe('review fixes (PR #92)', () => {
  it('deleting a storey moves its kit annotations to the fallback storey', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const up = s().addLevel('Up', 3000);
    useStore.setState({ activeLevelId: up });
    const legend = s().addLegend([1000, 1000]);
    const cloud = s().addRevisionCloud([[0, 0], [1000, 0], [1000, 1000]], 'A')!;
    expect((s().model.annotations[legend] as LegendAnno).levelId).toBe(up);
    s().deleteLevel(up);
    expect((s().model.annotations[legend] as LegendAnno).levelId).toBe(LEVEL_0_ID);
    expect((s().model.annotations[cloud] as RevisionCloudAnno).levelId).toBe(LEVEL_0_ID);
  });

  it('removing a storey in the Levels batch moves its kit annotations too', () => {
    useStore.setState({ model: emptyModel(), activeLevelId: LEVEL_0_ID });
    const up = s().addLevel('Up', 3000);
    useStore.setState({ activeLevelId: up });
    const legend = s().addLegend([1000, 1000]);
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== up));
    expect((s().model.annotations[legend] as LegendAnno).levelId).toBe(LEVEL_0_ID);
  });

  it('deleting a tagged wall removes its tag in the same undo step', () => {
    const { m } = bare();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const wallId = Object.keys(m.walls)[0];
    const tag = s().addElementTag({ kind: 'wall', id: wallId }, [500, 500])!;
    s().deleteWall(wallId);
    expect(s().model.walls[wallId]).toBeUndefined();
    expect(s().model.annotations[tag]).toBeUndefined();
    s().undo();
    expect(s().model.walls[wallId]).toBeDefined();
    expect(s().model.annotations[tag]).toBeDefined();
  });

  it('the keynote text input shows the undone value, and a blur does not write it back', () => {
    useStore.setState({ model: emptyModel() });
    const k = s().addKeynote('1', 'A');
    s().startAnnoTool('keynote');
    render(<AnnoKitControls />);
    const text = screen.getByRole('textbox', { name: 'Keynote text' });
    fireEvent.change(text, { target: { value: 'B' } });
    fireEvent.blur(text);
    expect(s().model.keynotes?.[k].text).toBe('B');
    act(() => s().undo());
    expect(s().model.keynotes?.[k].text).toBe('A');
    const after = screen.getByRole('textbox', { name: 'Keynote text' });
    expect(after).toHaveValue('A');
    fireEvent.blur(after);
    expect(s().model.keynotes?.[k].text).toBe('A');
  });

  it('a legend row label shows the undone value', () => {
    const { m } = bare();
    useStore.setState({ model: m, activeLevelId: LEVEL_0_ID });
    const id = s().addLegend([12000, 3000]);
    s().setLegendEntries(id, [{ kind: 'hatch', ref: 'brick' }]);
    useStore.setState({ selectedAnnotationId: id });
    render(<SelectionSettingsPanel />);
    const label = within(screen.getByRole('region', { name: 'Legend' })).getByRole('textbox', { name: 'Row label' });
    fireEvent.change(label, { target: { value: 'Brick' } });
    fireEvent.blur(label);
    expect((s().model.annotations[id] as LegendAnno).entries?.[0].label).toBe('Brick');
    act(() => s().undo());
    const after = within(screen.getByRole('region', { name: 'Legend' })).getByRole('textbox', { name: 'Row label' });
    expect(after).toHaveValue('');
    fireEvent.blur(after);
    expect((s().model.annotations[id] as LegendAnno).entries?.[0].label).toBeUndefined();
  });

  it('the sheet tile draws the fills of section-hosted annotations (leader arrowheads)', () => {
    const { m, viewId } = bare();
    const set = sectionAnnotationPrintSet(m, m.views[viewId]);
    const k = Object.keys(m.keynotes ?? {})[0] ?? 'k';
    m.keynotes = { ...(m.keynotes ?? {}), [k]: { id: k, code: '1', text: 'x' } };
    m.annotations.kn = { id: 'kn', kind: 'keynote', keynoteId: k, position: [3500, 3600], hostViewId: viewId, leaders: [{ points: [[2400, 2000]] }] };
    const withLeader = sectionAnnotationPrintSet(m, m.views[viewId]);
    expect(withLeader.fills.length).toBeGreaterThan(set.fills.length);
    const { container } = render(
      <svg>
        <HostedAnnoSvg annos={withLeader} place={(p) => [p[0] / 100, -p[1] / 100]} />
      </svg>,
    );
    expect(container.querySelectorAll('path')).toHaveLength(withLeader.fills.length);
  });
});
