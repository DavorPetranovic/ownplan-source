// @vitest-environment jsdom
/**
 * Sheet template margins (Dev Note 4bd17c41): `SpaceMaster.margins` resolves
 * through `masterMargins` (10 mm a side when unset, clamped, bad values
 * dropped), `setMasterMargins` stores them, the template card edits them
 * (Uniform margins: one field or four), the page guide draws them, and the
 * page outline and margin are snap sources only while a template is open.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MASTER_MARGIN,
  PAPER_SIZES_MM,
  clampMasterMargins,
  marginsUniform,
  masterMargins,
  masterPageRects,
  masterPageSnapEdges,
  uniformMarginLimit,
  type SnapEdge,
} from '../src/core/index';
import { useStore } from '@state/store';

const three = { camera: { zoom: 1 } };
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { TemplateRail } = await import('@ui/panels/DocRail');
const { usePlanSnap, useReferenceSnapCandidates, usePageSnapEdges } = await import('../src/render/scene2d/planSnap');
const { rectSegments } = await import('../src/render/scene2d/MasterPage2D');

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const A3 = PAPER_SIZES_MM.A3; // 420 x 297
const hasPoint = (edges: SnapEdge[], p: [number, number]) =>
  edges.some((e) => (e.start[0] === p[0] && e.start[1] === p[1]) || (e.end[0] === p[0] && e.end[1] === p[1]));

describe('masterMargins', () => {
  it('is 10 mm a side when unset', () => {
    expect(DEFAULT_MASTER_MARGIN).toBe(10);
    expect(masterMargins({ size: 'A3' })).toEqual({ top: 10, right: 10, bottom: 10, left: 10 });
    expect(masterMargins(null)).toEqual({ top: 10, right: 10, bottom: 10, left: 10 });
  });

  it('keeps stored values and clamps to >= 0 and under half the page', () => {
    expect(masterMargins({ size: 'A3', margins: { top: 5, right: 12, bottom: 20, left: 0 } })).toEqual({
      top: 5,
      right: 12,
      bottom: 20,
      left: 0,
    });
    const m = masterMargins({ size: 'A3', margins: { top: -4, right: 999, bottom: 500, left: 3 } });
    expect(m.top).toBe(0);
    expect(m.right).toBeLessThan(A3.width / 2);
    expect(m.bottom).toBeLessThan(A3.height / 2);
    expect(m.left).toBe(3);
  });

  it('drops values that are not numbers (a bad saved file)', () => {
    const bad = { size: 'A3' as const, margins: { top: 'x', right: null, bottom: Number.NaN, left: 7 } };
    expect(masterMargins(bad)).toEqual({ top: 10, right: 10, bottom: 10, left: 7 });
    expect(masterMargins({ size: 'A3', margins: 'wide' })).toEqual({ top: 10, right: 10, bottom: 10, left: 10 });
    expect(clampMasterMargins('A3', { top: 'x' }, { top: 4, right: 4, bottom: 4, left: 4 }).top).toBe(4);
  });

  it('uniform when all four sides match', () => {
    expect(marginsUniform({ top: 5, right: 5, bottom: 5, left: 5 })).toBe(true);
    expect(marginsUniform({ top: 5, right: 5, bottom: 6, left: 5 })).toBe(false);
  });
});

describe('setMasterMargins', () => {
  it('stores clamped margins on the template and round-trips through a save', () => {
    const id = s().addMasterSpace('A3');
    expect(s().spaces[id].master!.margins).toBeUndefined();
    s().setMasterMargins(id, { top: 15, right: 8, bottom: -2, left: 1000 });
    const m = s().spaces[id].master!.margins!;
    expect(m.top).toBe(15);
    expect(m.right).toBe(8);
    expect(m.bottom).toBe(0);
    expect(m.left).toBeLessThan(A3.width / 2);
    const json = s().exportJson();
    useStore.setState(INITIAL_STATE, true);
    s().loadJson(json);
    expect(s().spaces[id].master!.margins).toEqual(m);
  });

  it('does nothing on a Space that is not a template, or when nothing changes', () => {
    const before = s().spaces;
    s().setMasterMargins(s().activeSpaceId, { top: 1, right: 1, bottom: 1, left: 1 });
    expect(s().spaces).toBe(before);
    const id = s().addMasterSpace('A3');
    const spaces = s().spaces;
    s().setMasterMargins(id, { top: 10, right: 10, bottom: 10, left: 10 });
    expect(s().spaces).toBe(spaces);
  });
});

describe('the template card edits the margins', () => {
  it('Uniform margins on: one field that writes all four sides', () => {
    const id = s().addMasterSpace('A3');
    render(<TemplateRail templateId={id} />);
    expect(screen.getByLabelText('Uniform margins')).toBeChecked();
    expect(screen.queryByLabelText('Top')).toBeNull();
    const field = screen.getByLabelText('Margins');
    fireEvent.change(field, { target: { value: '12' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(s().spaces[id].master!.margins).toEqual({ top: 12, right: 12, bottom: 12, left: 12 });
  });

  it('Uniform margins off: Top, Right, Bottom and Left, each its own side', () => {
    const id = s().addMasterSpace('A3');
    render(<TemplateRail templateId={id} />);
    fireEvent.click(screen.getByLabelText('Uniform margins'));
    expect(screen.queryByLabelText('Margins')).toBeNull();
    for (const l of ['Top', 'Right', 'Bottom', 'Left']) expect(screen.getByLabelText(l)).toBeInTheDocument();
    const left = screen.getByLabelText('Left');
    fireEvent.change(left, { target: { value: '25' } });
    fireEvent.keyDown(left, { key: 'Enter' });
    expect(s().spaces[id].master!.margins).toEqual({ top: 10, right: 10, bottom: 10, left: 25 });
  });

  it('opens unchecked for unequal sides; checking it evens them out', () => {
    const id = s().addMasterSpace('A3');
    s().setMasterMargins(id, { top: 5, right: 10, bottom: 15, left: 20 });
    render(<TemplateRail templateId={id} />);
    const box = screen.getByLabelText('Uniform margins');
    expect(box).not.toBeChecked();
    expect(screen.getByLabelText('Bottom')).toHaveValue(15);
    fireEvent.click(box);
    expect(s().spaces[id].master!.margins).toEqual({ top: 5, right: 5, bottom: 5, left: 5 });
    expect(screen.getByLabelText('Margins')).toHaveValue(5);
  });

  it('an over-limit uniform value keeps all four sides equal (A4 caps at 104 mm)', () => {
    expect(uniformMarginLimit('A4')).toBe(104);
    const id = s().addMasterSpace('A4');
    render(<TemplateRail templateId={id} />);
    const field = screen.getByLabelText('Margins');
    fireEvent.change(field, { target: { value: '120' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(s().spaces[id].master!.margins).toEqual({ top: 104, right: 104, bottom: 104, left: 104 });
    expect(screen.getByLabelText('Uniform margins')).toBeChecked();
    expect(screen.getByLabelText('Margins')).toHaveValue(104);
  });

  it('on a landscape page too (A3 caps at 147.5 mm)', () => {
    const id = s().addMasterSpace('A3');
    render(<TemplateRail templateId={id} />);
    const field = screen.getByLabelText('Margins');
    fireEvent.change(field, { target: { value: '200' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(marginsUniform(s().spaces[id].master!.margins!)).toBe(true);
    expect(s().spaces[id].master!.margins!.left).toBe(147.5);
  });

  it('a page-size change that clamps a uniform margin apart shows the four fields', () => {
    const id = s().addMasterSpace('A1');
    s().setMasterMargins(id, { top: 200, right: 200, bottom: 200, left: 200 });
    render(<TemplateRail templateId={id} />);
    expect(screen.getByLabelText('Uniform margins')).toBeChecked();
    act(() => s().setMasterSize(id, 'A4'));
    expect(screen.getByLabelText('Uniform margins')).not.toBeChecked();
    expect(screen.queryByLabelText('Margins')).toBeNull();
    expect(screen.getByLabelText('Top')).toHaveValue(104);
    expect(screen.getByLabelText('Left')).toHaveValue(147.5);
  });
});

describe('the page guide draws the stored margin', () => {
  it('margin rectangle follows the value', () => {
    const r = masterPageRects({ size: 'A3', margins: { top: 20, right: 15, bottom: 5, left: 30 } })!;
    expect(r.page).toEqual({ x0: 0, y0: 0, x1: A3.width, y1: A3.height });
    expect(r.margin).toEqual({ x0: 30, y0: 5, x1: A3.width - 15, y1: A3.height - 20 });
    const seg = rectSegments(r.margin);
    expect(seg.slice(0, 6)).toEqual([30, 5, 0, A3.width - 15, 5, 0]);
    expect(masterPageRects({ size: 'A3' })!.margin).toEqual({ x0: 10, y0: 10, x1: A3.width - 10, y1: A3.height - 10 });
    expect(masterPageRects(null)).toBeNull();
  });
});

describe('page and margin are snap sources in a template only', () => {
  it('the candidate list holds page and margin corners and edge midpoints', () => {
    const edges = masterPageSnapEdges({ size: 'A3' });
    for (const p of [
      [0, 0],
      [A3.width, A3.height],
      [A3.width / 2, 0],
      [0, A3.height / 2],
      [10, 10],
      [A3.width - 10, A3.height - 10],
      [A3.width / 2, A3.height - 10],
    ] as [number, number][])
      expect(hasPoint(edges, p)).toBe(true);
    expect(masterPageSnapEdges(null)).toEqual([]);
  });

  it('Move / Split / Push-Pull candidates include them only while a template is open', () => {
    s().setSnapTolerance(5);
    const outside = renderHook(() => useReferenceSnapCandidates());
    expect(hasPoint(outside.result.current([0, 0]), [0, 0])).toBe(false);
    expect(renderHook(() => usePageSnapEdges()).result.current).toEqual([]);
    act(() => {
      s().addMasterSpace('A3');
    });
    const inside = renderHook(() => useReferenceSnapCandidates());
    const c = inside.result.current([0, 0]);
    expect(hasPoint(c, [0, 0])).toBe(true);
    expect(hasPoint(c, [10, 10])).toBe(true);
    expect(hasPoint(c, [A3.width / 2, A3.height])).toBe(true);
  });

  it('the drawing tools snap to a corner, a midpoint and a side', () => {
    s().setSnapTolerance(5);
    const before = renderHook(() => usePlanSnap());
    expect(before.result.current.resolve([11.5, 12]).snapped).toBe(false);
    act(() => {
      s().addMasterSpace('A3');
    });
    const { result } = renderHook(() => usePlanSnap());
    expect(result.current.resolve([11.5, 12])).toMatchObject({ active: [10, 10], kind: 'end', snapped: true });
    expect(result.current.resolve([A3.width / 2 + 1, A3.height - 9])).toMatchObject({
      active: [A3.width / 2, A3.height - 10],
      kind: 'mid',
    });
    const side = result.current.resolve([100, 11]);
    expect(side.kind).toBe('line');
    expect(side.active).toEqual([100, 10]);
  });

  it('a margin edit moves the snap points', () => {
    s().setSnapTolerance(5);
    let id = '';
    act(() => {
      id = s().addMasterSpace('A3');
      s().setMasterMargins(id, { top: 20, right: 20, bottom: 20, left: 20 });
    });
    const { result } = renderHook(() => usePlanSnap());
    expect(result.current.resolve([21, 22]).active).toEqual([20, 20]);
  });
});
