/**
 * Placing a PDF (Dev Note 29b1670f): how the page goes in, as lines or as a
 * picture, and which page. Opens for every PDF while `askPdfPage` waits; the
 * last choice of lines or picture is offered first. Each page lists its paper
 * size and a click places it; Enter places a one-page file. Escape or a click
 * outside cancels and nothing is placed.
 */
import { useEffect } from 'react';
import { usePdfPagePick, type PdfPlaceAs } from '@state/referenceImport';
import { pageSizeLabel } from '@state/pdfReference';

const PLACE_AS: { key: PdfPlaceAs; label: string; title: string }[] = [
  { key: 'lines', label: 'Lines', title: 'Paths and text become line work you can snap to; pictures show under them.' },
  { key: 'picture', label: 'Picture', title: 'The page as an image, as it prints.' },
];

export const PdfPageDialog = () => {
  const pick = usePdfPagePick((s) => s.pick);
  const as = usePdfPagePick((s) => s.as);
  useEffect(() => {
    if (!pick) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') pick.resolve(null);
      else if (e.key === 'Enter' && pick.pages.length === 1) {
        e.preventDefault();
        pick.resolve({ page: pick.pages[0].page, as: usePdfPagePick.getState().as });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pick]);
  if (!pick) return null;
  return (
    <div className="cmd-palette-backdrop" onPointerDown={() => pick.resolve(null)}>
      <div
        className="shortcuts-sheet pdf-page-pick"
        role="dialog"
        aria-label="Place PDF page"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="shortcuts-head">{pick.fileName}</div>
        <div className="seg pdf-place-as" role="group" aria-label="Place as">
          {PLACE_AS.map((o) => (
            <button
              key={o.key}
              type="button"
              className={`seg-btn${as === o.key ? ' active' : ''}`}
              title={o.title}
              aria-pressed={as === o.key}
              onClick={() => usePdfPagePick.setState({ as: o.key })}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="pdf-page-list" role="listbox" aria-label="Pages">
          {pick.pages.map((p) => (
            <button
              key={p.page}
              type="button"
              role="option"
              aria-selected={false}
              className="pdf-page-row"
              onClick={() => pick.resolve({ page: p.page, as })}
            >
              <span>Page {p.page}</span>
              <span className="muted small">{pageSizeLabel(p)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
