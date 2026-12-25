/**
 * Renders whichever menu-toggled floating windows are currently open — the
 * **Resources** editors plus **Window ▸ Dev Notes**. Each is a standalone
 * draggable/resizable window; open state lives in the store
 * (`resourceWindows`), so the menu command and these windows share one source
 * of truth.
 */
import { useStore } from '@state/store';
import { PensWindow } from './PensWindow';
import { LinesWindow } from './LinesWindow';
import { MaterialsWindow } from './MaterialsWindow';
import { FillsWindow } from './FillsWindow';
import { PatternsWindow } from './PatternsWindow';
import { ParametersWindow } from './ParametersWindow';
import { LinksWindow } from './LinksWindow';
import { LayersWindow } from './LayersWindow';
import { TextStylesWindow } from './TextStylesWindow';
import { DimStylesWindow } from './DimStylesWindow';
import { StairStylesWindow } from './StairStylesWindow';
import { SectionProfilesWindow } from './SectionProfilesWindow';
import { WallTypesWindow } from './WallTypesWindow';
import { SlabTypesWindow } from './SlabTypesWindow';
import { ShadowStudyWindow } from './ShadowStudyWindow';
import { RenovationWindow } from './RenovationWindow';
import { DevNotesWindow } from './DevNotesWindow';
import { CorrectionsWindow, NewCorrectionForm, ReviewToolKeys } from '@ui/review/CorrectionsWindow';
import { requestsVisible, signedInVisible } from './devNotesModel';
import { Styles3DWindow } from './Styles3DWindow';
import { SheetsWindow } from './SheetsWindow';
import { ModelLibraryWindow } from './ModelLibraryWindow';

export const ResourceWindows = () => {
  const open = useStore((s) => s.resourceWindows);
  const close = useStore((s) => s.closeResourceWindow);
  // Requests is for an account granted it, Corrections for any signed-in one: signing out takes the windows away.
  const requests = useStore((s) => requestsVisible(s, import.meta.env.DEV));
  const signedIn = useStore((s) => signedInVisible(s, import.meta.env.DEV));
  // The sheet settings window lists the model's sheets while an item is open
  // too (it edits them on the model only). View settings live in the card each
  // tile's link badge opens (S7).

  return (
    <>
      {open.pens && <PensWindow onClose={() => close('pens')} />}
      {open.lines && <LinesWindow onClose={() => close('lines')} />}
      {open.materials && <MaterialsWindow onClose={() => close('materials')} />}
      {open.fills && <FillsWindow onClose={() => close('fills')} />}
      {open.hatchPatterns && <PatternsWindow onClose={() => close('hatchPatterns')} />}
      {open.parameters && <ParametersWindow onClose={() => close('parameters')} />}
      {open.links && <LinksWindow onClose={() => close('links')} />}
      {open.layers && <LayersWindow onClose={() => close('layers')} />}
      {open.textStyles && <TextStylesWindow onClose={() => close('textStyles')} />}
      {open.dimStyles && <DimStylesWindow onClose={() => close('dimStyles')} />}
      {open.stairStyles && <StairStylesWindow onClose={() => close('stairStyles')} />}
      {open.sectionProfiles && <SectionProfilesWindow onClose={() => close('sectionProfiles')} />}
      {open.wallTypes && <WallTypesWindow onClose={() => close('wallTypes')} />}
      {open.slabTypes && <SlabTypesWindow onClose={() => close('slabTypes')} />}
      {open.shadowStudy && <ShadowStudyWindow onClose={() => close('shadowStudy')} />}
      {open.renovation && <RenovationWindow onClose={() => close('renovation')} />}
      {open.devNotes && requests && <DevNotesWindow onClose={() => close('devNotes')} />}
      {/* Corrections (G37) are a signed-in reviewer's. */}
      {open.corrections && signedIn && <CorrectionsWindow onClose={() => close('corrections')} />}
      {signedIn && <NewCorrectionForm />}
      <ReviewToolKeys />
      {open.styles3d && <Styles3DWindow onClose={() => close('styles3d')} />}
      {open.sheetSettings && <SheetsWindow onClose={() => close('sheetSettings')} />}
      {open.modelLibrary && <ModelLibraryWindow onClose={() => close('modelLibrary')} />}
    </>
  );
};
