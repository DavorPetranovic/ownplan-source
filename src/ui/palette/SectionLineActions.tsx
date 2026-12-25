/**
 * Actions for a selected **section-line marker** (v64): Move slides the marker
 * rigidly in plan (the shared base-point + delta gesture — the section re-cuts
 * from the new plane), Flip swaps the viewing side, Open shows the live
 * section in the 2D pane, Delete removes the marker together with its view.
 * While the move runs the palette swaps to the shared Move HUD (the
 * SelectionActions pattern).
 */
import { useStore } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';

export const SectionLineActions = ({ lineId }: { lineId: string }) => {
  const line = useStore((s) => s.model.sectionLines[lineId] ?? null);
  const move = useStore((s) => s.move);
  const startMoveSectionLine = useStore((s) => s.startMoveSectionLine);
  const flipSectionLineSide = useStore((s) => s.flipSectionLineSide);
  const setActiveView = useStore((s) => s.setActiveView);
  const deleteSectionLine = useStore((s) => s.deleteSectionLine);
  const closePalette = useStore((s) => s.closePalette);
  if (!line) return null;
  // Elevation markers (v84) act like sections under their own name.
  const noun = line.marker === 'interior' ? 'Interior elevation' : line.marker ? 'Elevation' : 'Section';

  // An active marker move takes over the palette with the shared HUD.
  if (move && move.target.kind === 'sectionLine') return <MoveControls label={line.name} />;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{line.marker ? line.name : `Section ${line.name}`}</span>
      </PalHead>
      <PalRow>
        <PalBtn
          icon="move"
          label="Move"
          title="Move the cut line (click a base point, then the destination); the section re-cuts"
          onClick={() => startMoveSectionLine(line.id)}
        />
        {line.marker !== 'elevation' && (
          <PalBtn icon="flipSwing" label="Flip viewing side" onClick={() => flipSectionLineSide(line.id)} />
        )}
        <PalBtn
          icon="open"
          label={`Open ${noun.toLowerCase()}`}
          title={`Open the ${noun.toLowerCase()} in the 2D pane (Escape returns to the plan)`}
          onClick={() => {
            closePalette();
            setActiveView(line.viewId);
          }}
        />
        <PalFill />
        <PalDelete label={`Delete ${noun.toLowerCase()}`} onClick={() => deleteSectionLine(line.id)} />
      </PalRow>
    </div>
  );
};
