/**
 * Dev-note feature: text notes carry the standard storey-visibility fields
 * (home level / relative span / all storeys) like other placeables.
 * - `isTextOnLevel` is the single rule: a LEGACY note (none of the fields set)
 *   keeps the old behaviour and shows on every storey; a scoped note follows
 *   `isShownOnLevel` exactly like solids/walls/polylines.
 * - Marquee selection (`entitiesInRect`) must not grab an off-storey note.
 * - Text participates in the placeable machinery (resolvePlaceableRefs), so
 *   the Level/Storeys settings controls apply to it.
 */

import { describe, it, expect } from 'vitest';
import {
  emptyModel,
  buildLevelIndex,
  isTextOnLevel,
  entitiesInRect,
  resolvePlaceableRefs,
  placeableLevelEls,
  LEVEL_0_ID,
  type SceneModel,
  type TextAnno,
} from '../src/core/index';

/** Ground + one upper storey, one text note at (50,50) with the given fields. */
const scene = (fields: Partial<TextAnno> = {}): SceneModel => {
  const m = emptyModel();
  m.levels['L1'] = { id: 'L1', name: 'First', elevation: 3000 };
  m.annotations['t'] = { id: 't', kind: 'text', position: [50, 50], text: 'note', ...fields };
  return m;
};

describe('isTextOnLevel', () => {
  it('a legacy note (no storey fields) shows on every storey', () => {
    const m = scene();
    const idx = buildLevelIndex(m);
    const anno = m.annotations['t'] as TextAnno;
    expect(isTextOnLevel(anno, LEVEL_0_ID, idx)).toBe(true);
    expect(isTextOnLevel(anno, 'L1', idx)).toBe(true);
  });

  it('a homed note shows on its storey only; allLevels shows everywhere', () => {
    const m = scene({ levelId: LEVEL_0_ID });
    const idx = buildLevelIndex(m);
    const anno = m.annotations['t'] as TextAnno;
    expect(isTextOnLevel(anno, LEVEL_0_ID, idx)).toBe(true);
    expect(isTextOnLevel(anno, 'L1', idx)).toBe(false);

    const all = scene({ levelId: LEVEL_0_ID, allLevels: true }).annotations['t'] as TextAnno;
    expect(isTextOnLevel(all, 'L1', idx)).toBe(true);
  });

  it('a span reaches the storeys above home like other elements', () => {
    const m = scene({ levelId: LEVEL_0_ID, levelSpan: { above: 1, below: 0 } });
    const idx = buildLevelIndex(m);
    const anno = m.annotations['t'] as TextAnno;
    expect(isTextOnLevel(anno, 'L1', idx)).toBe(true);
  });
});

describe('marquee respects text storey visibility', () => {
  it('an off-storey note is not box-selectable; on-storey and legacy are', () => {
    const m = scene({ levelId: LEVEL_0_ID });
    const box: [[number, number], [number, number]] = [[0, 0], [100, 100]];
    expect(entitiesInRect(m, box[0], box[1], 'window', null, LEVEL_0_ID).annotationIds).toEqual(['t']);
    expect(entitiesInRect(m, box[0], box[1], 'window', null, 'L1').annotationIds).toEqual([]);

    const legacy = scene();
    expect(entitiesInRect(legacy, box[0], box[1], 'window', null, 'L1').annotationIds).toEqual(['t']);
  });
});

describe('text joins the placeable selection machinery', () => {
  it('a selected text note resolves to a placeable and yields its LevelVisible record', () => {
    const m = scene({ levelId: LEVEL_0_ID });
    const refs = resolvePlaceableRefs(m, { edgeIds: [], annotationId: 't' });
    expect(refs.textIds).toEqual(['t']);
    const els = placeableLevelEls(m, refs);
    expect(els).toHaveLength(1);
    expect(els[0]).toBe(m.annotations['t']);
  });

  it('non-text annotations are not placeables', () => {
    const m = scene();
    m.annotations['s'] = { id: 's', kind: 'schedule', position: [0, 0] };
    const refs = resolvePlaceableRefs(m, { edgeIds: [], annotationId: 's' });
    expect(refs.textIds).toEqual([]);
  });
});
