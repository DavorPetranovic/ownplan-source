// @vitest-environment jsdom
/**
 * Site content in Properties (v104, gap G38): the armed Site tool's card
 * (which mark, its size, grade or grid labels), a selected site mark's card
 * (label, size, grade and fall, a gradient's end RLs and reading), and the
 * Site row of a wall's Size card (fence, retaining wall, fit to terrain).
 */
import '../ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { ToolProperties } from '../../src/ui/panels/ToolProperties';
import { SiteMarkHead } from '../../src/ui/panels/kinds/SiteMarkPanel';
import { WallSizeFields } from '../../src/ui/panels/WallProperties';
import { useStore } from '@state/store';
import { createWall, emptyModel, serializeModel, type SiteMarkAnno } from '@core/index';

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

describe('the Site tool card', () => {
  it('switches the mark and edits the pipe grade and size the next click takes', () => {
    s().loadJson(serializeModel(emptyModel()));
    s().startSiteTool('pit');
    render(<ToolProperties />);
    expect(screen.getByText('New site mark')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Mark'), { target: { value: 'pipe' } });
    expect(s().siteTool?.mark).toBe('pipe');
    commitNum(screen.getByLabelText('Grade'), '2.5');
    commitNum(screen.getByLabelText('Diameter'), '150');
    expect(s().siteTool).toMatchObject({ grade: 2.5, pipeSize: 150 });
    s().clickSiteTool([0, 0]);
    s().clickSiteTool([3000, 0]);
    const pipe = Object.values(s().model.annotations).find((a): a is SiteMarkAnno => a.kind === 'siteMark')!;
    expect(pipe).toMatchObject({ mark: 'pipe', grade: 2.5, size: 150 });
  });

  it('a grid line card picks the label family', () => {
    s().loadJson(serializeModel(emptyModel()));
    s().startSiteTool('grid');
    render(<ToolProperties />);
    expect(screen.getByText('New grid line')).toBeInTheDocument();
    expect(screen.queryByLabelText('Mark')).toBeNull();
    fireEvent.change(screen.getByLabelText('Labels'), { target: { value: 'number' } });
    s().clickSiteTool([0, 0]);
    s().clickSiteTool([0, 5000]);
    const grid = Object.values(s().model.annotations).find((a): a is SiteMarkAnno => a.kind === 'siteMark')!;
    expect(grid.label).toBe('1');
  });
});

describe('a selected site mark', () => {
  it('a pipe shows its fall and takes a new grade', () => {
    s().loadJson(serializeModel(emptyModel()));
    const id = s().addSiteMark({ mark: 'pipe', points: [[0, 0], [10000, 0]], grade: 1 });
    const { rerender } = render(<SiteMarkHead anno={s().model.annotations[id] as SiteMarkAnno} />);
    expect(screen.getByText('100 mm')).toBeInTheDocument();
    commitNum(screen.getByLabelText('Grade'), '2');
    rerender(<SiteMarkHead anno={s().model.annotations[id] as SiteMarkAnno} />);
    expect(screen.getByText('200 mm')).toBeInTheDocument();
  });

  it('a gradient takes typed RLs and shows its reading', () => {
    s().loadJson(serializeModel(emptyModel()));
    const id = s().addSiteMark({ mark: 'gradient', points: [[0, 0], [8000, 0]] });
    const { rerender } = render(<SiteMarkHead anno={s().model.annotations[id] as SiteMarkAnno} />);
    expect(screen.getByText('No ground under an end')).toBeInTheDocument();
    commitNum(screen.getByLabelText('Start RL'), '2000');
    commitNum(screen.getByLabelText('End RL'), '1000');
    rerender(<SiteMarkHead anno={s().model.annotations[id] as SiteMarkAnno} />);
    expect(screen.getByText('12.5% (1:8), RL 2.000 to RL 1.000')).toBeInTheDocument();
  });

  it('a pit label commits on blur', () => {
    s().loadJson(serializeModel(emptyModel()));
    const id = s().addSiteMark({ mark: 'pit', points: [[0, 0]] });
    render(<SiteMarkHead anno={s().model.annotations[id] as SiteMarkAnno} />);
    const input = screen.getByLabelText('Label');
    fireEvent.change(input, { target: { value: 'SWP4' } });
    fireEvent.blur(input);
    expect((s().model.annotations[id] as SiteMarkAnno).label).toBe('SWP4');
  });
});

describe('a wall as a fence or retaining wall', () => {
  it('the Site row sets the kind; a retaining wall shows its RLs', () => {
    const m = emptyModel();
    const wid = createWall(m, [[0, 0], [4000, 0]], 'W', { thickness: 200 });
    m.walls[wid].height = 1000;
    s().loadJson(serializeModel(m));
    const { rerender } = render(<WallSizeFields wallId={wid} />);
    fireEvent.change(screen.getByLabelText('Site wall'), { target: { value: 'retaining' } });
    expect(s().model.walls[wid].siteKind).toBe('retaining');
    rerender(<WallSizeFields wallId={wid} />);
    expect(screen.getByText('TW RL 1.000, BW RL 0.000')).toBeInTheDocument();
    expect(screen.getByText('Fit to terrain')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Site wall'), { target: { value: '' } });
    expect(s().model.walls[wid].siteKind).toBeUndefined();
  });
});
