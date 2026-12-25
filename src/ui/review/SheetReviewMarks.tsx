/**
 * Reviewer correction markers on a sheet (G37), drawn in the sheet's SVG page
 * group. Markers are stored in paper mm with y up; the page draws y down, so
 * each point flips against the page height. Open markers are red, resolved
 * ones grey, the focused one heavier; the marker tool's preview follows the
 * cursor while it is armed on this sheet.
 */
import { useMemo } from 'react';
import { correctionThreads, markPolylines, threadsOnSurface } from '@core/review/corrections';
import type { CorrectionMark } from '@core/review/types';
import { useStore } from '@state/store';
import { MARK_OPEN, MARK_RESOLVED } from '@render/scene2d/ReviewMarks2D';

/** Paper size of a marker's scale (mm). */
const SIZE = 5;

const pathOf = (mark: CorrectionMark, pageH: number): string[] =>
  markPolylines(mark, SIZE).map((pl) => pl.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${(pageH - p[1]).toFixed(2)}`).join(' '));

export const SheetReviewMarks = ({ sheetId, pageHeight }: { sheetId: string; pageHeight: number }) => {
  const records = useStore((s) => s.corrections);
  const focus = useStore((s) => s.correctionFocus);
  const tool = useStore((s) => s.reviewTool);
  const threads = useMemo(() => threadsOnSurface(correctionThreads(records), { sheetId }), [records, sheetId]);

  const onThis = !tool?.pts.length || tool.surface?.sheetId === sheetId;
  const preview: CorrectionMark | null =
    tool && tool.cursor && onThis && (tool.surface?.sheetId === sheetId || !tool.pts.length)
      ? tool.shape === 'point' || !tool.pts.length
        ? { shape: 'point', pts: [tool.cursor] }
        : { shape: tool.shape, pts: [tool.pts[0], tool.cursor] }
      : null;

  return (
    <g pointerEvents="none" data-testid="sheet-review-marks">
      {threads.map((t) =>
        pathOf(t.root.anchor.mark!, pageHeight).map((d, i) => (
          <path
            key={`${t.root.id}-${i}`}
            data-correction={t.root.id}
            d={d}
            fill="none"
            stroke={t.status === 'open' ? MARK_OPEN : MARK_RESOLVED}
            strokeWidth={t.root.id === focus ? 0.7 : 0.4}
          />
        )),
      )}
      {preview &&
        pathOf(preview, pageHeight).map((d, i) => <path key={`pv-${i}`} d={d} fill="none" stroke={MARK_OPEN} strokeWidth={0.4} />)}
    </g>
  );
};
