/**
 * `RenovationStyle.fillBackground`: an overridden status can colour a fill's hatch and its background
 * apart (Archicad's separate fill foreground / background pen overrides), e.g. a demolished paving hatch
 * in red lines over white. Without it the tint colours both, as before.
 */
import { describe, expect, it } from 'vitest';
import { collectFillRegions, fillPaintOf } from '../src/core/appearance/fillRegions';
import { createFilledRegion, emptyModel } from '../src/core/model';
import { renoContext } from '../src/core/renovation';

const setup = (style: Record<string, string>) => {
  const m = emptyModel();
  m.hatchPatterns.hp = { id: 'hp', name: 'diag', families: [{ angle: 45, spacing: 200 }] };
  m.fills.f = { id: 'f', name: 'Paving', pattern: 'hp', color: '#000000', background: '#eeeeee' } as any;
  const id = createFilledRegion(m, [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 'Paving', { fillId: 'f' });
  m.filledRegions[id].renovation = 'demolition';
  m.renovationFilters.rf = { id: 'rf', name: 'Demo', perStatus: { existing: 'show', demolition: 'override', proposed: 'hide' } };
  m.renovationStyles = { ...m.renovationStyles, demolition: style } as any;
  const [fr] = collectFillRegions(m, m.filledRegions[id].levelId ?? 'level-0', renoContext(m, 'rf'), {});
  return fillPaintOf(m, fr);
};

describe('renovation fill background', () => {
  it('paints the hatch in the tint and the background in its own colour', () => {
    const paint = setup({ fillColor: '#ff0000', fillBackground: '#ffffff' });
    expect(paint.hatchColor).toBe('#ff0000');
    expect(paint.bgColor).toBe('#ffffff');
    expect(paint.hatch.length).toBeGreaterThan(0);
  });

  it('without a background the tint colours both', () => {
    const paint = setup({ fillColor: '#ff0000' });
    expect(paint.hatchColor).toBe('#ff0000');
    expect(paint.bgColor).toBe('#ff0000');
  });
});
