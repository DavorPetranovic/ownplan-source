/**
 * App command definitions (PU-T1). Every current global action is registered
 * here as a {@link Command}, homed in its menu, tagged with a shortcut, and
 * given an icon from the shared vocabulary (PU-T9). The toolbar, menu bar,
 * command palette, and shortcut map all read from this set.
 *
 * Side-effectful commands that need component-local state + IO (Save / Load —
 * dev-server fetch + a hidden file input) stay bespoke in the Toolbar; this
 * registry covers the pure store-dispatch actions.
 */
import type { AppState } from '@state/store';
import { canShow3D, effectiveViewportLayout, hostModel, useStore } from '@state/store';
import { IMPORT_ACCEPT } from '@state/import3d/importers';
import { draftIssueContexts, exportIfcModel, ifcFileName, ifcLeftOutNotice, isEmptySelection, itemKindOfSpace, sheetsInBookOrder, sheetsToPdf, type PaperSize } from '@core/index';
import { placeFileInDrawing } from '../navigator/navActions';
import { PLACE_FILE_LABEL } from '../navigator/navModel';
import { precomputeSectionBeyond } from '@render/projection/sectionExport';
import { planPrintOptionsFor, warmPlanProjections } from '@render/projection/planExport';
import { UNDERLAY_LOADING_NOTICE, itemsForRenderReady } from '@state/itemDrawings';
import { requestFit } from '@render/fitRequest';
import { useDisplayPrefs } from '@state/displayPrefs';
import { MAX_TILES, canSplitPx, canvasOf, tileCount, tileOrder } from '@state/tileLayout';
import { registerCommands, type Command } from './registry';
import { cancelActiveCommand, commandRunning, focus3dTile, gatePlanDrawTools, PLAN_DRAW_TOOLS } from './planTools';
export { PLAN_DRAW_REASON, PLAN_DRAW_TOOLS, focusShowsModel } from './planTools';
import { splitTitle } from '@ui/tiles/TileChrome';
import { canUndoProject, redoProject, undoProject } from '@state/slices/spaces';
import { chooseEditStorey } from '@state/slices/levels';
import { stairEditable } from '@state/slices/stairEdit';
import { hasStackSelection } from '@state/slices/stackSelection';
import { canPlaceModel } from '@state/slices/importedModels';
import { landscapeObjects } from '@state/slices/planting';
import { requestsVisible, signedInVisible } from '@ui/panels/devNotesModel';
import { downloadFile } from '@state/download';
import { confirmLeave, openDemo } from '@state/projects';
import { usePublishDemo } from '@state/publishDemo';
import './docCommands'; // side-effect: register the document.* commands
import './dxfCommands'; // side-effect: register the DXF export commands

/**
 * Last pointer position in client coords. The keyboard-driven selection
 * gestures (Drag / Rotate / Mirror on Ctrl+D / E / M) open the selection
 * palette here when none is open, so its HUD (typed distance / angle, Enter /
 * Esc) appears at the cursor exactly as it does after clicking an element.
 */
const lastPointer = { x: 320, y: 200 };
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointermove',
    (e) => {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
    },
    { passive: true },
  );
}

/** Something is selected that the rigid-body Move / Rotate / Mirror can act on. */
/**
 * Whether the focused tile is large enough on screen to split on `side`
 * (both halves keep `MIN_TILE_PX`, as the tile's own split icons require).
 * A tile not on screen (no DOM, or not mounted) can split.
 */
const focusedTileFits = (s: AppState, side: 'right' | 'down'): boolean => {
  if (typeof document === 'undefined') return true;
  const el = document.querySelector(`[data-tile="${s.tiles.focusedTileId}"]`);
  if (!el) return true;
  const r = el.getBoundingClientRect();
  return canSplitPx(side === 'right' ? r.width : r.height);
};

/**
 * Why Split Tile Right / Down is off for the focused tile, in the words the
 * tile's own split icon uses; undefined while it is on.
 */
export const splitDisabledReason = (s: AppState, side: 'right' | 'down'): string | undefined => {
  const full = tileCount(s.tiles) >= MAX_TILES;
  const narrow = !focusedTileFits(s, side);
  return full || narrow ? splitTitle(side, full, narrow) : undefined;
};

const hasTransformableSelection =(s: AppState): boolean => !isEmptySelection(s.currentSelectionRefs());

/**
 * Arm a selection gesture (move / rotate / mirror) from the keyboard or a menu.
 * The store entry points reuse an open palette for their HUD; with none open
 * (the usual case for a shortcut) the selection palette is opened at the
 * cursor first so the gesture gets the same HUD it has from the palette.
 */
const armSelectionGesture = (s: AppState, start: () => void): void => {
  if (!s.palette) s.openSelectionPalette(lastPointer.x, lastPointer.y);
  start();
};

/**
 * Open a native file picker for a 3D model and import the chosen file into the
 * active Space (v61). A transient programmatic input — the command registry has
 * no component to host a hidden one. Import + placement run through the store;
 * failures surface as a notice.
 */
const pickModelFile = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = IMPORT_ACCEPT;
  // A model can span several files (.obj + .mtl + textures) — pick them
  // together, or pick one zip of the export folder.
  input.multiple = true;
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    if (files.length > 0) void useStore.getState().importModelFromFiles(files);
  };
  input.click();
};

/** Why a panel for signed-in accounts (Corrections, AI Assistant) is off. */
const SIGNED_IN_REASON = 'Log in to use';

/** Default name of the next saved window layout (stored as a viewspace). */
export const defaultLayoutName = (savedCount: number): string => `Layout ${savedCount + 1}`;

/** Levels of the active model ordered ground → up (for level-step commands). */
const orderedByElevation = (s: AppState) =>
  Object.values(s.model.levels).sort((a, b) => a.elevation - b.elevation || a.id.localeCompare(b.id));

/**
 * True while the active Space is a revolve editor (`Space.revolve` set). Inside
 * one, only the profile tools apply — regions/polylines are the lathe sections —
 * so BIM tools (wall, terrain, groups) and the selection-based solid verbs gray
 * out. `enabled` covers the toolbar, menus, palette and keyboard in one place.
 */
const inRevolveSpace = (s: AppState) => !!s.spaces[s.activeSpaceId]?.revolve;

/**
 * True while the active Space is an object editor (`Space.object` set). Unlike a
 * revolve editor, an object editor is a full modelling space (regions extrude,
 * revolves lathe, all plan tools work) — so it does NOT gate the model verbs; it
 * only enables "Place Object" and blocks nesting a new editor inside it.
 */
const inObjectSpace = (s: AppState) => !!s.spaces[s.activeSpaceId]?.object;
/** The model is in hand at top level (no terrain, group, revolve or object editor). */
const hostEditable = (s: AppState) =>
  s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s);

/**
 * True while an Object Editor member is focused (v60). Focus is
 * an honest mode: you shape the isolated member's own profile, nothing else —
 * so verbs that create a new top-level member or place the whole object gray
 * out (mirrors `inRevolveSpace`'s "only the profile tools apply" carve-out).
 */
const memberFocused = (s: AppState) => !!s.objectMemberFocus;

/**
 * True while an object or revolve editor is open: a definition has no
 * storeys of its own (Dev Notes 5beb54bf), so the storey verbs gray out.
 */
const inDefinition = (s: AppState) => inObjectSpace(s) || inRevolveSpace(s);

/** Top level of a model space: no terrain, group, revolve or object editor open (the Site tools). */
const topLevelModel = (s: AppState): boolean =>
  s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s);

/**
 * The tools of the toolbox: one is armed at a time. Starting one stands every
 * other running command down first (Dev Note 33840ea1: Object, Section and
 * Text stayed highlighted beside the tool picked after them, because each
 * tool's start cleared its own list of the others).
 */
export const EXCLUSIVE_TOOLS = [
  'draw.wall',
  'draw.polygon',
  'draw.fillRegion',
  'draw.polyline',
  'draw.referenceLine',
  'draw.terrain',
  'draw.contour',
  'draw.spot',
  'draw.region',
  'draw.section',
  'draw.interiorElevation',
  'draw.dimension',
  'draw.text',
  'draw.textBox',
  'view.measure',
  'insert.place',
  'model.door',
  'model.window',
  'model.stair',
  'model.beam',
  'model.column',
  'model.site',
  'model.plant',
  'model.plantingArea',
  'model.lamp',
  'model.grid',
  'draw.fence',
  'draw.retainingWall',
  'model.roof',
  'model.roofOverWalls',
  'model.datum',
  'model.freeform',
  'model.freeformPushPull',
  'model.freeformPushPullDistance',
  'model.freeformMoveEdge',
  'draw.levelMarker',
  'draw.spotLevel',
  'draw.angleDim',
  'draw.levelDim',
];

/** Make the toolbox tools stand each other down (see {@link EXCLUSIVE_TOOLS}). */
const exclusiveTools = (cmds: Command[]): Command[] =>
  cmds.map((c) => {
    if (!EXCLUSIVE_TOOLS.includes(c.id)) return c;
    const run = c.run;
    return {
      ...c,
      // `s` is the snapshot from before the stand-down, which is what a toggle
      // tool reads to know it was on; the start actions read the live state.
      run: (s) => {
        cancelActiveCommand(s);
        run(s);
      },
    };
  });

/** Why the other creating tools are off while a free form is open for editing. */
export const FREEFORM_EDIT_REASON = 'Leave the free form first';

/** The creating tools that stay on inside a free form: its own three, and Measure (it creates nothing). */
const FREEFORM_EDIT_TOOLS: readonly string[] = ['model.freeform', 'model.freeformPushPull', 'model.freeformPushPullDistance', 'model.freeformMoveEdge', 'view.measure'];

/**
 * A free form in edit owns the model, as a focused object member does
 * ({@link memberFocused}): the rest is ghosted and picks nothing, so every
 * other creating tool ({@link PLAN_DRAW_TOOLS}) is off until it is left.
 */
const gateFreeformEdit = (cmds: Command[]): Command[] =>
  cmds.map((c) => {
    if (!PLAN_DRAW_TOOLS.includes(c.id) || FREEFORM_EDIT_TOOLS.includes(c.id)) return c;
    const base = c.enabled;
    const baseReason = c.disabledReason;
    return {
      ...c,
      enabled: (s) => s.freeformEditId === null && (base ? base(s) : true),
      disabledReason: (s) => (s.freeformEditId !== null ? FREEFORM_EDIT_REASON : baseReason?.(s)),
    };
  });

/** The closed profile of the currently-selected region/solid, or null. */
const selectedSectionProfile = (s: AppState): string | null =>
  (s.selectedExtrusionId && s.model.extrusions[s.selectedExtrusionId]?.outerProfileId) ||
  (s.selectedFilledRegionId && s.model.filledRegions[s.selectedFilledRegionId]?.outerProfileId) ||
  null;

/**
 * A section + rail pair for the Sweep verb: the selected region's closed profile
 * (section) plus a single open-path profile owning all selected edges (rail).
 * Null unless both resolve.
 */
const selectedSectionAndRail = (s: AppState): { section: string; rail: string } | null => {
  const section = selectedSectionProfile(s);
  if (!section) return null;
  const pids = new Set(s.selectedEdgeIds.map((id) => s.model.edges[id]?.profileId).filter(Boolean));
  if (pids.size !== 1) return null;
  const rail = [...pids][0] as string;
  if (rail === section || s.model.profiles[rail]?.type !== 'openPath') return null;
  return { section, rail };
};

/** ≥2 closed section profiles from the multi-selected regions/solids (for Loft), or null. */
const selectedLoftSections = (s: AppState): string[] | null => {
  const profs: string[] = [];
  for (const ref of s.multiSelection) {
    if (ref.kind === 'extrusion') {
      const p = s.model.extrusions[ref.id]?.outerProfileId;
      if (p) profs.push(p);
    } else if (ref.kind === 'filledRegion') {
      const p = s.model.filledRegions[ref.id]?.outerProfileId;
      if (p) profs.push(p);
    }
  }
  return profs.length >= 2 ? profs : null;
};

/**
 * A Panes item is checked only when the tiles are exactly that layout: one
 * tile for 2D only / 3D only, two tiles for the plan-and-3D splits. The
 * classic name alone (`viewportLayout`) also covers bigger tile trees, so a
 * four-tile layout holding 2D and 3D would otherwise check 'Plan above 3D'.
 */
const panesActive = (s: AppState, layout: ReturnType<typeof effectiveViewportLayout>): boolean =>
  effectiveViewportLayout(s) === layout && tileCount(s.tiles) === (layout === '2d' || layout === '3d' ? 1 : 2);

registerCommands(exclusiveTools(gateFreeformEdit(gatePlanDrawTools([
  // --- Select ---
  {
    id: 'select.arrow',
    label: 'Arrow',
    icon: 'arrow',
    description: 'Selection mode: end the running tool and pick elements with the cursor.',
    active: (s) => !commandRunning(s),
    run: (s) => cancelActiveCommand(s),
  },

  // --- Design: modelling tools ---
  {
    id: 'draw.polygon',
    // "Slab" (Dev Note 2026-11-10): users draw poly-shaped slab extrusions. In a
    // revolve editor the same tool draws a lathe section, so it stays "Region".
    label: 'Slab',
    contextLabel: (s) => (inRevolveSpace(s) ? 'Region' : undefined),
    icon: 'slab',
    contextIcon: (s) => (inRevolveSpace(s) ? 'polygon' : undefined),
    menu: 'design',
    order: 11,
    shortcut: 'P',
    // Rectangle + rotated-rectangle are no longer separate commands: they're
    // geometry methods chosen from the draw HUD's method switch once the tool is
    // armed (point-to-point is the default).
    description:
      'Draw a slab — pick the method (point-to-point / rectangle / rotated) in the HUD. In a revolve editor it draws a section.',
    enabled: (s) => s.activeTerrainId === null && !memberFocused(s),
    active: (s) => s.draw?.mode === 'region',
    run: (s) => s.startDrawRegion('polygon'),
  },
  {
    id: 'draw.fillRegion',
    // "Fill", a 2D documentation element (Dev Note 2026-11-10): Document menu,
    // after Area label.
    label: 'Fill',
    icon: 'fill',
    menu: 'document',
    group: 'Annotation',
    order: 3.5,
    description: 'Draw a 2D fill (poché area) — boolean-editable with Add / Subtract area.',
    enabled: (s) => s.activeTerrainId === null && !memberFocused(s),
    active: (s) => s.draw?.mode === 'filledRegion',
    run: (s) => s.startDrawFilledRegion('polygon'),
  },
  {
    id: 'draw.polyline',
    label: 'Polyline',
    icon: 'polyline',
    menu: 'document',
    group: 'Annotation',
    order: 4,
    shortcut: 'L',
    description: 'Draw an open polyline (2D linework): click each point; Enter on the last point or Finish ends it.',
    // Available at top level *and* inside an open group — an open path is a valid
    // group member (its edges resolve via `memberEdgeIds`), and the overlay places
    // points in the active frame, so authoring linework in-group works like a region
    // solid does. Still blocked inside a terrain (its only linework is the boundary).
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.draw?.mode === 'polyline' && !s.draw?.construction,
    run: (s) => s.startDrawPolyline(),
  },
  {
    id: 'draw.referenceLine',
    label: 'Reference line',
    icon: 'refLine',
    menu: 'document',
    group: 'Annotation',
    order: 5,
    description:
      'Draw a reference / construction line (a dashed datum): a polyline that edges can link to. In an object editor it carries onto placed objects, so linked geometry stays driven (e.g. a top that grows from its centre line).',
    enabled: (s) => s.activeTerrainId === null && !memberFocused(s),
    active: (s) => s.draw?.mode === 'polyline' && !!s.draw?.construction,
    run: (s) => s.startDrawReferenceLine(),
  },
  {
    id: 'draw.wall',
    label: 'Wall',
    icon: 'wall',
    menu: 'design',
    order: 10,
    shortcut: 'W',
    description: 'Draw a wall: click each corner; Enter on the last corner or Finish ends it.',
    // Top-level only: unlike a polyline, a Wall is its own `m.walls` object rendered
    // in world coords by level (not via `memberEdgeIds`), so it can't yet be a group
    // member. (Enabling in-group would misplace the body — see ARCHITECTURE notes.)
    enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s),
    active: (s) => s.draw?.mode === 'wall' && !s.draw.siteKind,
    run: (s) => s.startDrawWall(),
  },
  {
    id: 'space.newRevolve',
    label: 'New Revolve Object',
    icon: 'mesh',
    menu: 'design',
    group: 'Editors',
    order: 60,
    description:
      'Open a revolve editor: a new object definition whose drawn regions revolve around the vertical axis at x = 0 (x = radius, y = height) instead of extruding. All plan tools work as usual.',
    enabled: (s) => !inRevolveSpace(s) && !memberFocused(s), // no editors from inside an editor, or while focused
    run: (s) => s.addRevolveSpace(),
  },
  {
    id: 'solid.placeRevolve',
    label: 'Place Revolve',
    icon: 'place',
    menu: 'design',
    group: 'Editors',
    order: 61,
    description:
      "Copy this revolve editor's regions into the model as one multi-section upright revolve solid.",
    enabled: (s) => !!s.spaces[s.activeSpaceId]?.revolve && Object.keys(s.model.extrusions).length > 0,
    run: (s) => s.placeRevolve(),
  },
  {
    id: 'space.newObject',
    label: 'New Object',
    icon: 'mesh',
    menu: 'design',
    group: 'Editors',
    order: 62,
    description:
      'Open an object editor: a new object definition where you compose several primitives (slabs, placed revolves, fills) into one placeable, variable-driven object (e.g. a table). All plan tools work as usual.',
    enabled: (s) => !inRevolveSpace(s) && !inObjectSpace(s), // no editors nested inside an editor
    run: (s) => s.addObjectSpace(),
  },
  {
    id: 'solid.placeObject',
    label: 'Place Object',
    icon: 'place',
    menu: 'design',
    group: 'Editors',
    order: 63,
    description:
      "Copy this object editor's members into the model as one component instance (a placed object).",
    enabled: (s) =>
      !!s.spaces[s.activeSpaceId]?.object &&
      !memberFocused(s) &&
      (Object.keys(s.model.extrusions).length > 0 ||
        Object.keys(s.model.revolves).length > 0 ||
        Object.keys(s.model.filledRegions).length > 0),
    run: (s) => s.placeObject(),
  },
  {
    id: 'insert.place',
    // Shown as "Object" (Dev Note 4d4b3726); the id stays 'insert.place' so
    // shortcuts and saved state keep working.
    label: 'Object',
    icon: 'place',
    menu: 'design',
    order: 15,
    description:
      'Place an object, plain or revolve: pick one in Properties and it hangs on the cursor; click in the plan to drop it. Escape ends the tool.',
    // Placement lands in the ACTIVE space, so not from inside an editor.
    enabled: (s) => !inRevolveSpace(s) && !inObjectSpace(s) && s.activeTerrainId === null,
    active: (s) => s.placePanelOpen,
    // A toggle: the stand-down has already ended the tool when it was on.
    run: (s) => {
      if (!s.placePanelOpen) useStore.getState().togglePlacePanel();
    },
  },
  {
    id: 'solid.revolve',
    label: 'Revolve',
    icon: 'mesh',
    menu: 'design',
    group: 'Solids',
    order: 40,
    description: 'Revolve the selected slab into a lathe solid (full turn; edit axis / sweep after).',
    enabled: (s) => selectedSectionProfile(s) !== null && !inRevolveSpace(s),
    run: (s) => {
      const pid = selectedSectionProfile(s);
      if (pid) s.revolveProfile(pid);
    },
  },
  {
    id: 'solid.sweep',
    label: 'Sweep',
    icon: 'mesh',
    menu: 'design',
    group: 'Solids',
    order: 41,
    description: 'Sweep the selected slab cross-section along a selected open polyline rail.',
    enabled: (s) => selectedSectionAndRail(s) !== null && !inRevolveSpace(s),
    run: (s) => {
      const sr = selectedSectionAndRail(s);
      if (sr) s.sweepProfile(sr.section, sr.rail);
    },
  },
  {
    id: 'solid.loft',
    label: 'Loft',
    icon: 'mesh',
    menu: 'design',
    group: 'Solids',
    order: 42,
    description: 'Loft a ruled solid through 2+ selected slabs, stacked bottom → top.',
    enabled: (s) => selectedLoftSections(s) !== null && !inRevolveSpace(s),
    run: (s) => {
      const secs = selectedLoftSections(s);
      if (secs) s.loftProfiles(secs);
    },
  },
  {
    id: 'draw.terrain',
    label: 'Mesh',
    icon: 'mesh',
    menu: 'design',
    order: 13,
    description: 'Site mesh: draw a terrain boundary, then open it to add contours and spot heights.',
    enabled: (s) => s.activeTerrainId === null && !inRevolveSpace(s),
    active: (s) => s.draw?.mode === 'terrain',
    run: (s) => s.startDrawTerrain('polygon'),
  },
  {
    id: 'draw.contour',
    label: 'Contour',
    icon: 'contour',
    menu: 'design',
    group: 'Terrain',
    order: 30,
    description: 'Draw an iso-elevation contour on the open terrain (set its height in the HUD).',
    enabled: (s) => s.activeTerrainId !== null,
    active: (s) => s.contour !== null,
    run: (s) => s.startContour(),
  },
  {
    id: 'draw.spot',
    label: 'Spot height',
    icon: 'spot',
    menu: 'design',
    group: 'Terrain',
    order: 31,
    description: 'Place spot heights on the open terrain (set each elevation in the HUD).',
    enabled: (s) => s.activeTerrainId !== null,
    active: (s) => s.spot !== null,
    run: (s) => s.startSpotPoints(),
  },
  {
    id: 'draw.region',
    label: 'Material region',
    icon: 'region',
    menu: 'design',
    group: 'Terrain',
    order: 32,
    description: 'Draw a closed area on the open terrain to split its surface and assign a material.',
    enabled: (s) => s.activeTerrainId !== null,
    active: (s) => s.region !== null,
    run: (s) => s.startRegion(),
  },

  // --- Document: annotation tools ---
  {
    id: 'draw.dimension',
    label: 'Dimension',
    icon: 'dimension',
    menu: 'document',
    group: 'Annotation',
    order: 1,
    shortcut: 'D',
    description: 'Place an associative dimension between two corners.',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.annoDim !== null,
    run: (s) => s.startDimension(),
  },
  // Levels on drawings (v94).
  {
    id: 'draw.levelMarker',
    label: 'Level marker',
    icon: 'datum',
    menu: 'document',
    group: 'Annotation',
    order: 1.1,
    description: 'Place a level marker with its RL in a section or elevation. On a storey line it follows the storey.',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.levelTool?.kind === 'levelMarker',
    run: (s) => s.startLevelTool('levelMarker'),
  },
  {
    id: 'draw.spotLevel',
    label: 'Spot level',
    icon: 'spot',
    menu: 'document',
    group: 'Annotation',
    order: 1.2,
    description: 'Place a spot level on the plan. It shows the RL of the terrain, slab, roof or stair under it.',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.levelTool?.kind === 'spotLevel',
    run: (s) => s.startLevelTool('spotLevel'),
  },
  {
    id: 'draw.angleDim',
    label: 'Angular dimension',
    icon: 'dimension',
    menu: 'document',
    group: 'Annotation',
    order: 1.3,
    description: 'Dimension an angle in a section or elevation: click the vertex, then a point on each arm.',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.levelTool?.kind === 'angleDim',
    run: (s) => s.startLevelTool('angleDim'),
  },
  {
    id: 'draw.levelDim',
    label: 'Level dimension',
    icon: 'dimension',
    menu: 'document',
    group: 'Annotation',
    order: 1.4,
    description: 'Chain RLs up a section or elevation: click the bottom and the top. The storeys between join the chain.',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.levelTool?.kind === 'levelDim',
    run: (s) => s.startLevelTool('levelDim'),
  },
  {
    id: 'draw.section',
    label: 'Section',
    icon: 'section',
    menu: 'design',
    order: 16,
    description:
      'Place a section line: two clicks in the plan cut a vertical plane; the marker drives a section view (viewing side auto-faces the model — flip it on the selected marker).',
    // Top-level model spaces only: section lines are world-frame markers (not
    // group members), and sectioning an editor's sketch has no meaning yet.
    enabled: (s) =>
      s.activeTerrainId === null &&
      s.activeGroupId === null &&
      !inRevolveSpace(s) &&
      !inObjectSpace(s),
    active: (s) => s.sectionTool !== null && s.sectionTool.mode !== 'interior',
    run: (s) => s.startSectionLine(),
  },
  {
    id: 'draw.elevations',
    label: 'Elevations',
    icon: 'elevation',
    menu: 'design',
    order: 16.1,
    description: 'Create North, East, South and West elevations around the building in one step.',
    enabled: (s) =>
      s.activeTerrainId === null &&
      s.activeGroupId === null &&
      !inRevolveSpace(s) &&
      !inObjectSpace(s),
    run: (s) => {
      s.createElevations();
    },
  },
  {
    id: 'draw.interiorElevation',
    label: 'Interior elevation',
    icon: 'elevation',
    menu: 'design',
    order: 16.2,
    description: 'Place an interior elevation: click inside the room, then toward the wall to look at.',
    enabled: (s) =>
      s.activeTerrainId === null &&
      s.activeGroupId === null &&
      !inRevolveSpace(s) &&
      !inObjectSpace(s),
    active: (s) => s.sectionTool?.mode === 'interior',
    run: (s) => s.startInteriorElevation(),
  },
  {
    id: 'draw.text',
    label: 'Text',
    icon: 'text',
    menu: 'document',
    group: 'Annotation',
    order: 2,
    shortcut: 'T',
    description: 'Place a text note (with a text style; supports {{project info}} autotext).',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.textTool !== null && !s.textTool.boundary,
    run: (s) => s.startTextTool(),
  },
  {
    id: 'draw.textBox',
    label: 'Text box',
    icon: 'textBox',
    menu: 'document',
    group: 'Annotation',
    order: 2.5,
    description: 'Draw a box (rectangle or outline), then type: the words wrap inside it.',
    enabled: (s) => s.activeTerrainId === null,
    active: (s) => s.draw?.mode === 'textBox' || !!s.textTool?.boundary,
    run: (s) => s.startDrawTextBox(),
  },
  {
    id: 'draw.areaLabel',
    label: 'Area label',
    icon: 'areaLabel',
    menu: 'document',
    group: 'Annotation',
    order: 3,
    description: 'Add a room/area label to the selected solid (updates on reshape).',
    enabled: (s) => s.selectedExtrusionId !== null && !inRevolveSpace(s),
    run: (s) => {
      if (s.selectedExtrusionId) s.addAreaLabel(s.selectedExtrusionId);
    },
  },
  // --- The annotation kit (v97, G17 + G18) ---
  {
    id: 'draw.leader',
    label: 'Leader',
    menu: 'document',
    group: 'Annotation',
    order: 4,
    description: 'Add a leader to the selected note, keynote or tag: click the bends and the end point, then Enter.',
    enabled: (s) => {
      const k = s.selectedAnnotationId ? s.model.annotations[s.selectedAnnotationId]?.kind : undefined;
      return k === 'text' || k === 'keynote' || k === 'elementTag';
    },
    active: (s) => s.annoTool?.mode === 'leader',
    run: (s) => s.startAnnoTool('leader'),
  },
  {
    id: 'draw.keynote',
    label: 'Keynote',
    menu: 'document',
    group: 'Annotation',
    order: 5,
    description: 'Place keynote tags from the project keynote list.',
    enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null,
    active: (s) => s.annoTool?.mode === 'keynote',
    run: (s) => s.startAnnoTool('keynote'),
  },
  {
    id: 'draw.revisionCloud',
    label: 'Revision Cloud',
    menu: 'document',
    group: 'Annotation',
    order: 6,
    description: 'Draw a revision cloud: click its corners, then Enter. Its tag shows the revision.',
    enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null,
    active: (s) => s.annoTool?.mode === 'cloud',
    run: (s) => s.startAnnoTool('cloud'),
  },
  {
    id: 'draw.legend',
    label: 'Legend',
    menu: 'document',
    group: 'Annotation',
    order: 7,
    description: 'Place a legend of the fills and line types the storey uses (or rows you pick).',
    enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null,
    active: (s) => s.annoTool?.mode === 'legend',
    run: (s) => s.startAnnoTool('legend'),
  },
  {
    id: 'draw.tag',
    label: 'Tag',
    menu: 'document',
    group: 'Annotation',
    order: 8,
    description: 'Tag walls, doors, windows, rooms, roofs, stairs, beams and columns: click an element.',
    enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.annoTool?.mode === 'tag',
    run: (s) => s.startAnnoTool('tag'),
  },
  {
    id: 'draw.tagAll',
    label: 'Tag All Openings',
    menu: 'document',
    group: 'Annotation',
    order: 9,
    description: 'Tag every door and window of the active storey that has no tag yet.',
    enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    run: (s) => {
      s.tagAllInView();
    },
  },

  // --- Design: model structure ---
  {
    id: 'model.group',
    label: 'Group',
    icon: 'group',
    menu: 'design',
    group: 'Model',
    order: 50,
    shortcut: 'Ctrl+G',
    description: 'Group the selected objects (solids and/or polylines) into one (double-click to open).',
    enabled: (s) => (s.selectedEdgeIds.length > 0 || s.selectedExtrusionId !== null) && !inRevolveSpace(s),
    run: (s) => s.createGroupFromSelection(),
  },
  {
    id: 'model.addLevel',
    label: 'Add Storey',
    menu: 'design',
    group: 'Model',
    order: 51,
    description: 'Add a storey directly above the top storey.',
    enabled: (s) => !inDefinition(s),
    run: (s) => s.addLevel(),
  },

  // --- View: fit ---
  {
    id: 'view.fit',
    label: 'Fit in Window',
    icon: 'fit',
    menu: 'view',
    order: 10,
    shortcut: "Ctrl+'",
    description: 'Frame the whole drawing (plan, sheet) or model (3D) in the tile under the cursor.',
    // The hovered tile wins; with the cursor off the tiles, the focused tile.
    run: (s) => {
      const id = s.hoveredTileId && s.tiles.tiles[s.hoveredTileId] ? s.hoveredTileId : s.tiles.focusedTileId;
      const t = s.tiles.tiles[id];
      if (!t) return requestFit(s.hoveredViewport ?? (effectiveViewportLayout(s) === '3d' ? '3d' : '2d'));
      requestFit(canvasOf(t.item.kind) === '3d' ? '3d' : '2d', id);
    },
  },

  // --- View: plan cut (v73) ---
  {
    id: 'view.planCut',
    label: 'Plan Cut',
    menu: 'view',
    order: 30,
    description:
      'Draw plans as a real cut at the storey cut height (poché + heavy outline) plus the projection below it.',
    active: () => useDisplayPrefs.getState().planCut,
    run: () => {
      const p = useDisplayPrefs.getState();
      p.setPlanCut(!p.planCut);
    },
  },

  {
    id: 'view.planRegion',
    label: 'Plan Region',
    menu: 'view',
    order: 31,
    description:
      'Draw an area of this storey plan with its own cut height (split levels, high windows). Set the height in Storey settings.',
    enabled: (s) => s.activeGroupId === null && s.activeTerrainId === null && !inDefinition(s),
    active: (s) => s.draw?.mode === 'planRegion',
    run: (s) => s.startDrawPlanRegion('polygon'),
  },

  // --- View: line weights ---
  {
    id: 'view.trueLineWeight',
    label: 'True Line Weight',
    menu: 'view',
    order: 32,
    description: 'Draw lines at their pen width at the current zoom, including the line weights of placed PDF pages.',
    active: () => useDisplayPrefs.getState().lineWeightMode === 'true',
    run: () => useDisplayPrefs.getState().toggleLineWeightMode(),
  },

  // --- View: active level (storey) navigation ---
  {
    id: 'view.levelUp',
    label: 'Storey Up',
    menu: 'view',
    order: 40,
    shortcut: 'Ctrl+ArrowUp',
    description: 'Make the next storey up the active storey (plan filter).',
    enabled: (s) => {
      if (inDefinition(s)) return false;
      const ordered = orderedByElevation(s);
      const i = ordered.findIndex((l) => l.id === s.activeLevelId);
      return i >= 0 && i < ordered.length - 1;
    },
    run: (s) => {
      const ordered = orderedByElevation(s);
      const i = ordered.findIndex((l) => l.id === s.activeLevelId);
      if (i >= 0 && i < ordered.length - 1) chooseEditStorey(s, ordered[i + 1].id);
    },
  },
  {
    id: 'view.levelDown',
    label: 'Storey Down',
    menu: 'view',
    order: 41,
    shortcut: 'Ctrl+ArrowDown',
    description: 'Make the next storey down the active storey (plan filter).',
    enabled: (s) => {
      if (inDefinition(s)) return false;
      const ordered = orderedByElevation(s);
      const i = ordered.findIndex((l) => l.id === s.activeLevelId);
      return i > 0;
    },
    run: (s) => {
      const ordered = orderedByElevation(s);
      const i = ordered.findIndex((l) => l.id === s.activeLevelId);
      if (i > 0) chooseEditStorey(s, ordered[i - 1].id);
    },
  },
  // --- View ---
  // (Dev-note cleanup: "Cycle Renovation Filter" and "Link Labels" removed —
  // the first was unused, the second toggled link distance labels which now
  // simply stay on (`showLinkLabels` defaults true). Measure keeps its toolbar
  // button + `M` shortcut but no longer duplicates them in the View menu.)
  {
    id: 'view.measure',
    label: 'Measure',
    icon: 'measure',
    shortcut: 'M',
    description:
      'Measure: click points to read the running distance along the path (and enclosed area once it closes a loop).',
    active: (s) => s.measure !== null,
    run: (s) => s.startMeasure(),
  },

  // --- Edit ---
  {
    id: 'edit.undo',
    label: 'Undo',
    icon: 'undo',
    menu: 'edit',
    order: 10,
    shortcut: 'Ctrl+Z',
    // A new 2D drawing or sheet template is one undo step on the model (spaces.ts).
    enabled: (s) => canUndoProject(s),
    run: () => undoProject(useStore.getState, useStore.setState),
  },
  {
    id: 'edit.redo',
    label: 'Redo',
    icon: 'redo',
    menu: 'edit',
    order: 11,
    shortcut: 'Ctrl+Shift+Z',
    enabled: (s) => s.history.future.length > 0,
    run: () => redoProject(useStore.getState, useStore.setState),
  },
  // Rigid-body gestures on the whole selection (the same commands the selection
  // palette's Move / Rotate / Mirror buttons run), reachable from the keyboard.
  {
    id: 'edit.drag',
    label: 'Drag',
    icon: 'move',
    menu: 'edit',
    order: 15,
    shortcut: 'Ctrl+D',
    description: 'Move the selection: click a base point, then the destination (type a distance in the HUD).',
    enabled: (s) => hasTransformableSelection(s),
    active: (s) => s.move?.target.kind === 'selection',
    run: (s) => armSelectionGesture(s, () => s.startSelectionMove()),
  },
  {
    id: 'edit.rotate',
    label: 'Rotate',
    icon: 'rotate',
    menu: 'edit',
    order: 16,
    shortcut: 'Ctrl+E',
    description: 'Rotate the selection: click the pivot, a start line, then the angle (type it in the HUD).',
    enabled: (s) => hasTransformableSelection(s),
    active: (s) => s.rotate !== null,
    run: (s) => armSelectionGesture(s, () => s.startSelectionRotate()),
  },
  {
    id: 'edit.mirror',
    label: 'Mirror',
    icon: 'mirror',
    menu: 'edit',
    order: 17,
    shortcut: 'Ctrl+M',
    description: 'Mirror the selection across an axis: click its two points.',
    enabled: (s) => hasTransformableSelection(s),
    active: (s) => s.mirror !== null,
    run: (s) => armSelectionGesture(s, () => s.startSelectionMirror()),
  },
  {
    id: 'edit.delete',
    label: 'Delete',
    icon: 'delete',
    menu: 'edit',
    order: 20,
    shortcut: 'Delete',
    description: 'Delete the current selection.',
    enabled: (s) =>
      s.selectedEdgeIds.length > 0 ||
      s.selectedLinkId !== null ||
      s.selectedGroupId !== null ||
      s.selectedExtrusionId !== null ||
      s.selectedTerrainId !== null ||
      s.selectedWallId !== null ||
      s.selectedAnnotationId !== null ||
      s.multiSelection.length > 0,
    run: (s) => s.deleteSelection(),
  },
  {
    id: 'edit.selectConnected',
    label: 'Select Connected Walls',
    icon: 'wall',
    menu: 'edit',
    order: 25,
    description: 'Select every wall joined end to end with the selected wall (the chain or room it belongs to). Right-click a wall does the same.',
    enabled: (s) => s.selectedWallId !== null || s.multiSelection.some((r) => r.kind === 'wall'),
    run: (s) => s.selectConnectedWalls(),
  },
  // Display order (v106, Dev Note 78e75d34): polylines, filled regions, text
  // and dimensions in front of or behind the other graphics, walls included.
  ...(
    [
      ['edit.bringToFront', 'Bring to Front', 'toFront', 'Ctrl+Shift+]', 'front', 'Draw the selected lines, fills, text and dimensions over everything else, the walls included.'],
      ['edit.bringForward', 'Bring Forward', 'forward', 'Ctrl+]', 'forward', 'Move the selected lines, fills, text and dimensions one step up, over the next thing they overlap.'],
      ['edit.sendBackward', 'Send Backward', 'backward', 'Ctrl+[', 'backward', 'Move the selected lines, fills, text and dimensions one step down, under the next thing they overlap.'],
      ['edit.sendToBack', 'Send to Back', 'toBack', 'Ctrl+Shift+[', 'back', 'Draw the selected lines, fills, text and dimensions under everything else, behind the walls.'],
    ] as const
  ).map(
    ([id, label, icon, shortcut, op, description], i): Command => ({
      id,
      label,
      icon,
      menu: 'edit',
      group: 'Display Order',
      order: 26 + i * 0.1,
      shortcut,
      description,
      enabled: (s) => hasStackSelection(s),
      run: (s) => s.reorderSelection(op),
    }),
  ),
  {
    id: 'edit.cut',
    label: 'Cut',
    menu: 'edit',
    order: 29,
    shortcut: 'Ctrl+X',
    description: 'Copy the selected items to the clipboard, then delete the originals.',
    enabled: (s) =>
      s.selectedEdgeIds.length > 0 ||
      s.selectedGroupId !== null ||
      s.selectedExtrusionId !== null ||
      s.selectedTerrainId !== null ||
      s.selectedWallId !== null ||
      s.selectedAnnotationId !== null ||
      s.multiSelection.length > 0,
    run: (s) => s.cutSelection(),
  },
  {
    id: 'edit.copy',
    label: 'Copy',
    menu: 'edit',
    order: 30,
    shortcut: 'Ctrl+C',
    description: 'Copy the selected items to the clipboard.',
    enabled: (s) =>
      s.selectedEdgeIds.length > 0 ||
      s.selectedGroupId !== null ||
      s.selectedExtrusionId !== null ||
      s.selectedTerrainId !== null ||
      s.selectedWallId !== null ||
      s.selectedAnnotationId !== null ||
      s.multiSelection.length > 0,
    run: (s) => s.copySelection(),
  },
  // Freeze and Bake links (incremental scale stage 13, decision 3): on the
  // selection's edges, solids and objects, or on the whole Space when nothing
  // is selected. Each is one undoable step.
  {
    id: 'edit.freezeLinks',
    label: 'Freeze Links',
    menu: 'edit',
    group: 'Links',
    order: 40,
    description: 'Keep the links of the selection (or of the whole model when nothing is selected) but stop solving them: their edges stay where they are until you unfreeze them.',
    enabled: (s) => Object.keys(s.model.links).length > 0 || Object.keys(s.model.filletLinks ?? {}).length > 0,
    run: (s) => s.freezeLinks(linkSelectionScope(s), true),
  },
  {
    id: 'edit.unfreezeLinks',
    label: 'Unfreeze Links',
    menu: 'edit',
    group: 'Links',
    order: 41,
    description: 'Solve the frozen links of the selection (or of the whole model when nothing is selected) again.',
    enabled: (s) => Object.values(s.model.links).some((l) => l.frozen) || Object.values(s.model.filletLinks ?? {}).some((f) => f.frozen),
    run: (s) => s.freezeLinks(linkSelectionScope(s), false),
  },
  {
    id: 'edit.bakeLinks',
    label: 'Bake Links',
    menu: 'edit',
    group: 'Links',
    order: 42,
    description: 'Delete the links of the selection (or of the whole model when nothing is selected) and keep the geometry where it is.',
    enabled: (s) => Object.keys(s.model.links).length > 0 || Object.keys(s.model.filletLinks ?? {}).length > 0,
    run: (s) => s.bakeLinks(linkSelectionScope(s)),
  },
  {
    id: 'edit.paste',
    label: 'Paste',
    menu: 'edit',
    order: 31,
    shortcut: 'Ctrl+V',
    description: 'Paste the clipboard onto the active storey, in place.',
    enabled: (s) => s.clipboard !== null,
    run: (s) => s.pasteClipboard(),
  },

  // --- Document (paper-space) ---
  {
    id: 'document.addPlanView',
    label: 'New Plan View',
    menu: 'document',
    group: 'Views & Sheets',
    order: 10,
    description: 'Create a plan view of the active storey.',
    // Views belong to the model: an open item closes first (one-model lens).
    run: (s) => {
      s.ensureHostActive();
      return useStore.getState().addView('plan');
    },
  },
  {
    id: 'document.addRoofPlanView',
    label: 'Roof Plan',
    menu: 'document',
    group: 'Views & Sheets',
    order: 11,
    description:
      'Create a roof plan of the top storey and open it: eaves and verges solid, ridges, hips and valleys as lines, the walls dashed and a fall arrow with the pitch on each roof face.',
    run: (s) => {
      s.ensureHostActive();
      return useStore.getState().addRoofPlanView();
    },
  },
  {
    id: 'document.addCeilingPlanView',
    label: 'Reflected Ceiling Plan',
    menu: 'document',
    group: 'Views & Sheets',
    order: 12,
    description: 'Create a reflected ceiling plan of the active storey and open it: each ceiling with its height.',
    run: (s) => {
      s.ensureHostActive();
      return useStore.getState().addPartsPlanView('ceiling');
    },
  },
  {
    id: 'document.addFootingPlanView',
    label: 'Footing Plan',
    menu: 'document',
    group: 'Views & Sheets',
    order: 13,
    description: 'Create a footing plan of the active storey and open it: the footings with their sizes.',
    run: (s) => {
      s.ensureHostActive();
      return useStore.getState().addPartsPlanView('footing');
    },
  },
  {
    id: 'document.addSheet',
    label: 'New Sheet',
    menu: 'document',
    group: 'Views & Sheets',
    order: 20,
    description: 'Create a new paper sheet (A1 by default).',
    // Optional arguments (v71): the dev handle and the Navigator pass a size,
    // name, sheet group or number; the menu runs it bare.
    params: { 'size?': 'paper size (default A1)', 'name?': 'sheet name', 'groupId?': 'sheet group id', 'number?': 'sheet number' },
    run: (s, a) => {
      const args = (a ?? {}) as { size?: PaperSize; name?: string; groupId?: string; number?: string };
      s.ensureHostActive(); // sheets belong to the model (one-model lens)
      return s.addSheet(args.size ?? 'A1', args.name, { groupId: args.groupId, number: args.number });
    },
  },
  {
    id: 'document.closeSheet',
    label: 'Close Sheet',
    menu: 'document',
    group: 'Views & Sheets',
    order: 30,
    description: 'Return from the paper sheet to the model.',
    enabled: (s) => s.activeSheetId !== null,
    run: (s) => s.setActiveSheet(null),
  },
  {
    id: 'file.exportPdf',
    takesOut: true,
    label: 'Export draft PDF',
    menu: 'file',
    group: 'Export',
    order: 50,
    shortcut: 'Ctrl+Shift+E',
    // UI-93: a quick draft of every sheet; it records no issue (Publish does).
    description: 'Export every sheet as a draft PDF. It records no issue: publish an issue set for that.',
    // The model's sheets, read through the lens so export works with an item open (A1).
    enabled: (s) => Object.keys(hostModel(s).sheets).length > 0,
    run: async (s) => {
      const m = hostModel(s);
      // In book order (sheetOrder), with the 2D drawings placed on them (A4);
      // waits for their DXF underlays so the survey is never left out silently.
      const ids = sheetsInBookOrder(m).map((sh) => sh.id);
      if (!ids.length) return;
      const items = await itemsForRenderReady(useStore.getState, m, ids);
      if (!items) return useStore.getState().setNotice(UNDERLAY_LOADING_NOTICE);
      // Stage 17: heavy plan projections run in the HLR workers first, off the main thread.
      await warmPlanProjections(m, ids);
      // Each issued sheet prints the revision it last went out at ({{Revision}}).
      const issueBySheet = draftIssueContexts(useStore.getState().issues);
      downloadFile(
        'sheets-draft.pdf',
        sheetsToPdf(m, ids, s.mastersForRender(), precomputeSectionBeyond(m, ids), { items, issueBySheet, ...planPrintOptionsFor(m, ids) }),
        'application/pdf',
      );
    },
  },

  {
    id: 'file.exportIfc',
    takesOut: true,
    label: 'Export IFC',
    menu: 'file',
    group: 'Export',
    // After the DXF exports (51 view, 52 sheet; dxfCommands.ts).
    order: 53,
    description: 'Export the model as an IFC4 file: storeys, walls with their doors and windows, slabs, roofs, stairs, railings, beams, columns, footings, rooms and objects.',
    run: (s) => {
      const m = hostModel(s);
      const { text, leftOut } = exportIfcModel(m);
      downloadFile(ifcFileName(m), new TextEncoder().encode(text), 'application/x-step');
      const notice = ifcLeftOutNotice(leftOut);
      if (notice) useStore.getState().setNotice(notice);
    },
  },

  // --- File ---
  {
    id: 'file.import3d',
    label: 'Import 3D Model…',
    icon: 'mesh',
    menu: 'file',
    order: 60,
    description:
      'Import an external 3D model (GLB/glTF, FBX, OBJ, 3DS, STL — multi-select companion .mtl/textures or one zip) as a placeable solid — it hangs on the cursor; click in the plan to drop it.',
    // Lands in the ACTIVE model space, so not from inside an editor.
    enabled: canPlaceModel,
    run: () => pickModelFile(),
  },
  {
    id: 'file.placeUnderlay',
    label: PLACE_FILE_LABEL,
    icon: 'underlay',
    menu: 'file',
    // After Import 3D Model and Model Library (60, 61).
    order: 61.5,
    description:
      'Place a PDF page, an image or a DXF as an underlay in the open 2D drawing (the same as its Navigator row menu). A PDF asks for its page and whether it goes in as lines or a picture, and lands at its paper size.',
    // Underlays belong to a 2D drawing.
    enabled: (s) => itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'drawing-2d',
    run: (s) => placeFileInDrawing(s.activeSpaceId),
  },
  {
    id: 'file.modelLibrary',
    label: 'Model Library…',
    icon: 'mesh',
    menu: 'file',
    order: 61,
    description: 'Place a free 3D model from the online library: it hangs on the cursor like an import; click in the plan to drop it.',
    // Same rule as Import 3D Model (and the window's Place button).
    enabled: canPlaceModel,
    active: (s) => s.resourceWindows.modelLibrary,
    run: (s) => s.toggleResourceWindow('modelLibrary'),
  },
  {
    id: 'file.projectInfo',
    label: 'Project Information…',
    menu: 'file',
    order: 70,
    description: 'Edit project fields (name, client, address) referenceable from text.',
    active: (s) => s.showProjectInfo,
    run: (s) => s.toggleProjectInfo(),
  },
  {
    id: 'file.settings',
    label: 'Settings…',
    menu: 'file',
    order: 80,
    description: 'Open application settings (snap radius, units, 3D wheel zoom).',
    active: (s) => s.showSettingsWindow,
    run: (s) => s.toggleSettingsWindow(),
  },
  {
    id: 'file.projects',
    label: 'Projects…',
    menu: 'file',
    order: 5,
    description: 'Open the demo or one of your projects, start a new project, rename or archive one.',
    // Only where there is an account server to keep projects (not in dev).
    enabled: (s) => s.accountServer,
    run: (s) => s.toggleProjects(true),
  },
  {
    id: 'file.publishDemo',
    label: 'Publish as Public Demo…',
    menu: 'file',
    order: 85,
    description:
      'Replace the public demo every visitor opens with this model. Your Save stays private; this is the only way it reaches visitors.',
    // The server allows this to the owner only (worker/logic.ts `can`).
    enabled: (s) => s.loggedIn && s.role === 'owner',
    run: () => usePublishDemo.setState({ open: true }),
  },
  {
    id: 'file.reset',
    label: 'Reset Demo',
    icon: 'reset',
    menu: 'file',
    order: 90,
    description: 'Discard the model and reload the built-in demo scene.',
    // Live, the sample is the demo: open it as the demo, so Save never writes it
    // into the project that was open. Dev keeps the in-place reset.
    run: (s) => {
      if (!s.accountServer) return s.resetToSample();
      if (confirmLeave('Open the demo')) openDemo().catch((e: Error) => useStore.setState({ notice: e.message }));
    },
  },

  // --- Document: DA deliverables ---
  {
    id: 'document.areaSchedule',
    label: 'Area Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 40,
    description: 'Place a live GFA / site-coverage schedule table.',
    run: (s) => s.addSchedule([0, 0], 'Area schedule'),
  },
  {
    id: 'document.openingSchedule',
    label: 'Door + Window Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 41,
    description: 'Place a live door and window schedule: mark, type, sizes, glazing, area, facing and quantity.',
    run: (s) => s.addSchedule([0, 0], undefined, 'openings'),
  },
  {
    id: 'document.roomSchedule',
    label: 'Room Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 42,
    description: 'Place a live room schedule: number, name, level, area and finishes.',
    run: (s) => s.addSchedule([0, 0], 'Room schedule', 'rooms'),
  },
  {
    id: 'document.roofCatchmentSchedule',
    label: 'Roof Catchment Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 43,
    description: 'Place a live table of the plan area of each roof, for stormwater.',
    run: (s) => s.addSchedule([0, 0], 'Roof catchment', 'roofCatchment'),
  },
  {
    id: 'document.cutFillSchedule',
    label: 'Cut + Fill Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 44,
    description: 'Place a live table of cut, fill and net volume per pad against the existing terrain.',
    run: (s) => s.addSchedule([0, 0], 'Cut and fill', 'cutFill'),
  },
  {
    id: 'document.wallTypeSchedule',
    label: 'Wall Type Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 45,
    description: 'Place a live wall type schedule: mark, name, total thickness and skins.',
    run: (s) => s.addSchedule([0, 0], 'Wall type schedule', 'wallTypes'),
  },
  {
    id: 'document.keynoteLegend',
    label: 'Keynote Legend',
    menu: 'document',
    group: 'Schedules',
    order: 46,
    description: 'Place a live table of the keynotes the drawings use, by code.',
    run: (s) => s.addSchedule([0, 0], 'Keynotes', 'keynotes'),
  },
  {
    id: 'document.finishesSchedule',
    label: 'Finishes Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 47,
    description: 'Place a live table of the floor, wall and ceiling finish of each room.',
    run: (s) => s.addSchedule([0, 0], undefined, 'finishes'),
  },
  {
    id: 'document.drawingIndex',
    label: 'Drawing Index',
    menu: 'document',
    group: 'Schedules',
    order: 48,
    description: 'Place a live list of every sheet: number, name, revision and date.',
    run: (s) => s.addSchedule([0, 0], undefined, 'drawings'),
  },
  {
    id: 'document.plantingSchedule',
    label: 'Planting Schedule',
    menu: 'document',
    group: 'Schedules',
    order: 49,
    description: 'Place a live table of the planted terrain regions (deep soil and landscaped): name, material, count and area.',
    run: (s) => s.addSchedule([0, 0], undefined, 'planting'),
  },
  {
    id: 'document.materialsLegend',
    label: 'Materials Legend',
    menu: 'document',
    group: 'Schedules',
    order: 50,
    description: 'Place a live table of the materials with product data: manufacturer, product, colour and code.',
    run: (s) => s.addSchedule([0, 0], undefined, 'materials'),
  },
  {
    id: 'model.door',
    label: 'Door',
    icon: 'door',
    menu: 'design',
    order: 12,
    description:
      'Insert doors: click a wall. The door centres on the cursor and swings to the side you click from. With Host None in Properties it stands free: click its centre, then the side it opens to. Escape ends the tool.',
    // Openings live in the top level of a model space.
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.openingTool?.kind === 'door',
    contextLabel: (s) => (s.toolDefaults.door.standalone ? 'Door (free)' : undefined),
    run: (s) => {
      const on = s.openingTool?.kind === 'door';
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) s.startOpeningTool('door');
    },
  },
  {
    id: 'model.window',
    label: 'Window',
    icon: 'window',
    menu: 'design',
    order: 13,
    description:
      'Insert windows: click a wall. The window centres on the cursor. With Host None in Properties it stands free: click its centre, then its direction. Escape ends the tool.',
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.openingTool?.kind === 'window',
    contextLabel: (s) => (s.toolDefaults.window.standalone ? 'Window (free)' : undefined),
    run: (s) => {
      const on = s.openingTool?.kind === 'window';
      cancelActiveCommand(s);
      if (!on) s.startOpeningTool('window');
    },
  },
  // Free doors and windows (v118): the Door / Window tool with Host None. They
  // set the tool's Host and start it (the Door / Window button shows it on), so
  // they carry no toggle of their own; PLAN_DRAW_TOOLS greys them on a sheet and inside a free form.
  ...(['door', 'window'] as const).map(
    (kind): Command => ({
      id: `model.${kind}.free`,
      label: kind === 'door' ? 'Free Door' : 'Free Window',
      icon: kind,
      menu: 'design',
      order: kind === 'door' ? 12.1 : 13.1,
      description:
        kind === 'door'
          ? 'Place a door with no wall: click its centre, then the side it opens to. Escape ends the tool.'
          : 'Place a window with no wall: click its centre, then its direction. Escape ends the tool.',
      enabled: (s) => s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
      run: (s) => {
        cancelActiveCommand(s);
        s.setToolDefaults(kind, { standalone: true });
        s.startOpeningTool(kind);
      },
    }),
  ),
  {
    id: 'model.datum',
    label: 'Datum',
    icon: 'datum',
    menu: 'design',
    order: 17,
    description:
      'Draw a datum (reference plane) in the object editor: two clicks in the Top, Front or Left view. The first click sets where it is, the second which way it runs. Escape ends the tool.',
    enabled: (s) => inObjectSpace(s) && !memberFocused(s),
    disabledReason: () => 'Datums belong to an object: open an object editor',
    active: (s) => s.datumTool !== null,
    run: (s) => {
      const on = s.datumTool !== null;
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) s.startDatumTool();
    },
  },
  {
    id: 'model.stair',
    label: 'Stair',
    icon: 'stair',
    menu: 'design',
    order: 14,
    description:
      'Place a straight stair flight: click its base point, then a second point for the direction it climbs. Its size is set in Properties, before or after placing.',
    // Stairs live at the top level of a model space.
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.stairTool !== null,
    run: (s) => {
      const on = s.stairTool !== null;
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) s.startStairTool();
    },
  },
  {
    id: 'model.beam',
    label: 'Beam',
    icon: 'beam',
    menu: 'design',
    order: 14.2,
    description:
      'Place a beam: click its start, then its end (the next beam continues from there). Its profile, heights and reference point are set in Properties, before or after placing.',
    // Like stairs, members live at the top level of a model space.
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.structuralTool?.kind === 'beam',
    run: (s) => {
      const on = s.structuralTool?.kind === 'beam';
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) s.startBeamTool();
    },
  },
  // Plants (v124).
  {
    id: 'model.plant',
    label: 'Plant',
    icon: 'plant',
    menu: 'design',
    group: 'Site',
    order: 15.05,
    description: 'Place trees, shrubs and low plants: every click places one, standing on the slab or the terrain below. Species and size are set in Properties.',
    enabled: (s) => topLevelModel(s),
    active: (s) => !!s.plantTool,
    run: (s) => {
      const on = !!s.plantTool;
      cancelActiveCommand(s);
      if (!on) s.startPlantTool();
    },
  },
  {
    id: 'model.plantingArea',
    label: 'Planting Area',
    icon: 'plantingArea',
    menu: 'design',
    group: 'Site',
    order: 15.06,
    description: 'Draw the outline of a lawn, a meadow or a planted bed. Its kind, species and heights are set in Properties.',
    enabled: (s) => topLevelModel(s),
    active: (s) => s.draw?.mode === 'plantingArea',
    run: (s) => {
      const on = s.draw?.mode === 'plantingArea';
      cancelActiveCommand(s);
      if (!on) s.startDrawPlantingArea();
    },
  },
  {
    id: 'model.convertToPlants',
    label: 'Convert to Plants',
    icon: 'plant',
    menu: 'design',
    group: 'Site',
    order: 15.9,
    description: 'Turn the selected tree and shrub objects into plants, or every one that can be selected when none is.',
    enabled: (s) => topLevelModel(s) && landscapeObjects(s).ids.length > 0,
    run: (s) => s.convertToPlants(),
  },
  // Lamps (v126).
  {
    id: 'model.lamp',
    label: 'Lamp',
    icon: 'lamp',
    menu: 'design',
    order: 14.85,
    description: 'Place lamps: every click places one. Kind, height, output and colour temperature are set in Properties. They light a 3D view with realistic light.',
    enabled: (s) => topLevelModel(s),
    active: (s) => !!s.lampTool,
    run: (s) => {
      const on = !!s.lampTool;
      cancelActiveCommand(s);
      if (!on) s.startLampTool();
    },
  },
  // Site plan content (v104, gap G38).
  {
    id: 'model.site',
    label: 'Site',
    icon: 'site',
    menu: 'design',
    group: 'Site',
    order: 15.1,
    description:
      'Place site marks: stormwater pits, downpipes, pipe lines with their fall, and driveway gradient arrows read from the terrain. The mark is chosen in Properties.',
    enabled: (s) => topLevelModel(s),
    active: (s) => !!s.siteTool && s.siteTool.mark !== 'grid',
    run: (s) => {
      const on = !!s.siteTool && s.siteTool.mark !== 'grid';
      const last = s.siteTool?.mark;
      cancelActiveCommand(s);
      if (!on) s.startSiteTool(last && last !== 'grid' ? last : 'pit');
    },
  },
  {
    id: 'model.grid',
    label: 'Grid Line',
    icon: 'grid',
    menu: 'design',
    group: 'Site',
    order: 15.2,
    description: 'Draw structural grid lines: click both ends. Each line takes the next letter or number and shows in the sections and elevations it crosses.',
    enabled: (s) => topLevelModel(s),
    active: (s) => s.siteTool?.mark === 'grid',
    run: (s) => {
      const on = s.siteTool?.mark === 'grid';
      cancelActiveCommand(s);
      if (!on) s.startSiteTool('grid');
    },
  },
  {
    id: 'draw.fence',
    label: 'Fence',
    icon: 'fence',
    menu: 'design',
    group: 'Site',
    order: 15.3,
    description: 'Draw a fence as a slim wall 1800 high. It shows in plan, 3D and sections and its plan label gives its height.',
    enabled: (s) => topLevelModel(s),
    active: (s) => s.draw?.mode === 'wall' && s.draw.siteKind === 'fence',
    run: (s) => {
      const on = s.draw?.mode === 'wall' && s.draw.siteKind === 'fence';
      cancelActiveCommand(s);
      if (!on) s.startDrawWall('fence');
    },
  },
  {
    id: 'draw.retainingWall',
    label: 'Retaining Wall',
    icon: 'wall',
    menu: 'design',
    group: 'Site',
    order: 15.4,
    description: 'Draw a retaining wall. Over terrain it takes its base and top from the ground on each side, and its plan label gives the top and bottom RLs.',
    enabled: (s) => topLevelModel(s),
    active: (s) => s.draw?.mode === 'wall' && s.draw.siteKind === 'retaining',
    run: (s) => {
      const on = s.draw?.mode === 'wall' && s.draw.siteKind === 'retaining';
      cancelActiveCommand(s);
      if (!on) s.startDrawWall('retaining');
    },
  },
  {
    id: 'model.column',
    label: 'Column',
    icon: 'column',
    menu: 'design',
    order: 14.4,
    description:
      'Place columns: every click places one. Its profile, rotation and heights are set in Properties, before or after placing.',
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.structuralTool?.kind === 'column',
    run: (s) => {
      const on = s.structuralTool?.kind === 'column';
      cancelActiveCommand(s);
      if (!on) s.startColumnTool();
    },
  },
  {
    id: 'model.room',
    label: 'Room',
    icon: 'room',
    menu: 'design',
    order: 14.8,
    description:
      'Place rooms: click inside walls and the room takes the area the walls enclose there. Name, number and finishes are set in Properties.',
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.roomTool !== null,
    run: (s) => {
      const on = s.roomTool !== null;
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) s.startRoomTool();
    },
  },
  {
    id: 'model.freeform',
    label: 'Free Form',
    icon: 'freeform',
    menu: 'design',
    order: 14.95,
    description:
      'Pick a face or the floor in the 3D view, then draw a face on its plane: a rectangle by two clicks, or a polygon closed on its first point. Push/pull then gives it depth. Double-click a free form to edit it in place.',
    // Free forms live at the top level of a model space.
    enabled: (s) => topLevelModel(s),
    active: (s) => s.freeformTool !== null,
    run: (s) => {
      const on = s.freeformTool !== null;
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) {
        s.startFreeformTool();
        focus3dTile(s); // it draws in the 3D view only
      }
    },
  },
  {
    id: 'model.freeformPushPull',
    label: 'Push/Pull Face',
    icon: 'pushPull',
    menu: 'design',
    order: 14.96,
    description: 'In a free form being edited: click a face, move the mouse and click again (or type a distance) to push or pull it along its normal.',
    enabled: (s) => s.freeformEditId !== null,
    disabledReason: () => 'Double-click a free form to edit it first',
    active: (s) => s.freeformPushPullArmed && !s.freeformPushPullToDistance,
    run: (s) => {
      const on = s.freeformPushPullArmed && !s.freeformPushPullToDistance;
      cancelActiveCommand(s);
      if (!on) {
        s.startFreeformPushPull();
        focus3dTile(s);
      }
    },
  },
  {
    id: 'model.freeformPushPullDistance',
    label: 'To Distance',
    icon: 'pushPull',
    menu: 'design',
    order: 14.965,
    description: 'In a free form being edited: click a face, click a snap point to measure from, then type the distance from it and press Enter.',
    enabled: (s) => s.freeformEditId !== null,
    disabledReason: () => 'Double-click a free form to edit it first',
    active: (s) => s.freeformPushPullArmed && s.freeformPushPullToDistance,
    run: (s) => {
      const on = s.freeformPushPullArmed && s.freeformPushPullToDistance;
      cancelActiveCommand(s);
      if (!on) {
        s.startFreeformPushPull(true);
        focus3dTile(s);
      }
    },
  },
  {
    id: 'model.freeformMoveEdge',
    label: 'Move Edge',
    icon: 'move',
    menu: 'design',
    order: 14.97,
    description: 'In a free form being edited: click an edge, move the mouse and click again (or type a distance) to move it. The move keeps the faces beside the edge flat.',
    enabled: (s) => s.freeformEditId !== null,
    disabledReason: () => 'Double-click a free form to edit it first',
    active: (s) => s.freeformEdgeMoveArmed,
    run: (s) => {
      const on = s.freeformEdgeMoveArmed;
      cancelActiveCommand(s);
      if (!on) {
        s.startFreeformEdgeMove();
        focus3dTile(s);
      }
    },
  },
  {
    id: 'model.railing',
    label: 'Railing',
    icon: 'railing',
    menu: 'design',
    order: 14.55,
    description:
      'Draw a railing along a path: click each point; Enter on the last point or Finish ends it. Height, type and baluster spacing are set in the palette and Properties.',
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.draw?.mode === 'railing',
    run: (s) => {
      const on = s.draw?.mode === 'railing';
      cancelActiveCommand(s);
      if (!on) s.startDrawRailing();
    },
  },
  {
    id: 'model.railingOnStair',
    label: 'Railing on Stair',
    icon: 'railing',
    menu: 'design',
    order: 14.56,
    description: 'Railings on both sides of the selected stair, 865 mm above the pitch line. They follow the stair.',
    enabled: (s) => !!s.selectedStairId && !!s.model.stairs?.[s.selectedStairId],
    run: (s) => {
      if (s.selectedStairId) s.addRailingsOnStair(s.selectedStairId, 'both');
    },
  },
  {
    id: 'model.railingOnStairLeft',
    label: 'Railing on Stair, Left Side',
    icon: 'railing',
    menu: 'design',
    order: 14.57,
    description: 'A railing on the left side of the selected stair, looking up the flight.',
    enabled: (s) => !!s.selectedStairId && !!s.model.stairs?.[s.selectedStairId],
    run: (s) => {
      if (s.selectedStairId) s.addRailingsOnStair(s.selectedStairId, 'left');
    },
  },
  {
    id: 'model.railingOnStairRight',
    label: 'Railing on Stair, Right Side',
    icon: 'railing',
    menu: 'design',
    order: 14.58,
    description: 'A railing on the right side of the selected stair, looking up the flight.',
    enabled: (s) => !!s.selectedStairId && !!s.model.stairs?.[s.selectedStairId],
    run: (s) => {
      if (s.selectedStairId) s.addRailingsOnStair(s.selectedStairId, 'right');
    },
  },
  {
    id: 'model.railingOnSlab',
    label: 'Railing on Slab Edge',
    icon: 'railing',
    menu: 'design',
    order: 14.59,
    description: 'A railing around the edge of the selected slab, on its top. It follows the slab.',
    enabled: (s) => !!s.selectedExtrusionId && !!s.model.extrusions[s.selectedExtrusionId] && s.activeGroupId === null,
    run: (s) => {
      if (s.selectedExtrusionId) s.addRailingOnSlab(s.selectedExtrusionId);
    },
  },
  {
    id: 'model.roomOutline',
    label: 'Room by Outline',
    icon: 'polygon',
    menu: 'design',
    order: 14.9,
    description: 'Draw a room outline point by point, for a room the walls do not enclose.',
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.draw?.mode === 'room',
    run: (s) => {
      cancelActiveCommand(s);
      s.startDrawRoom('polygon');
    },
  },
  // Building parts (v99, gap G11): ceilings, ramps, footings, curtain wall.
  {
    id: 'model.ceilingsFromRooms',
    label: 'Ceilings from Rooms',
    menu: 'design',
    group: 'Parts',
    order: 14.91,
    description:
      'Add a ceiling over the selected room, or over every room of the storey that has none. Its height is set in Properties; a reflected ceiling plan shows it.',
    enabled: (s) => hostEditable(s) && Object.keys(s.model.rooms ?? {}).length > 0,
    disabledReason: (s) => (hostEditable(s) ? 'Place a room first' : undefined),
    run: (s) => {
      s.addCeilingsFromRooms(s.selectedRoomId ? [s.selectedRoomId] : undefined);
    },
  },
  {
    id: 'model.makeCeiling',
    label: 'Make Ceiling',
    menu: 'design',
    group: 'Parts',
    order: 14.92,
    description: 'Turn the selected slab into a ceiling, hung below the storey above.',
    enabled: (s) => hostEditable(s) && !!s.selectedExtrusionId && !s.model.extrusions[s.selectedExtrusionId]?.part,
    disabledReason: () => 'Select a slab',
    run: (s) => {
      if (s.selectedExtrusionId) s.setExtrusionPart(s.selectedExtrusionId, 'ceiling');
    },
  },
  {
    id: 'model.makeRamp',
    label: 'Make Ramp',
    menu: 'design',
    group: 'Parts',
    order: 14.93,
    description: 'Turn the selected slab into a ramp along its longest side at 1:14. Heights and direction are set in Properties.',
    enabled: (s) => hostEditable(s) && !!s.selectedExtrusionId && !s.model.extrusions[s.selectedExtrusionId]?.part,
    disabledReason: () => 'Select a slab',
    run: (s) => {
      if (s.selectedExtrusionId) s.setExtrusionPart(s.selectedExtrusionId, 'ramp');
    },
  },
  {
    id: 'model.generateFootings',
    label: 'Generate Footings',
    menu: 'design',
    group: 'Parts',
    order: 14.94,
    description:
      'Put a strip footing under every wall and a pad footing under every column of the storey. Footings already there follow their walls and columns again.',
    enabled: (s) => hostEditable(s),
    run: (s) => {
      s.generateFootings();
    },
  },
  {
    id: 'model.curtainWall',
    label: 'Curtain Wall',
    menu: 'design',
    group: 'Parts',
    order: 14.95,
    description: 'Fill the selected wall with a curtain wall: mullions, transoms and glass panels sized to its length and height.',
    enabled: (s) => hostEditable(s) && !!s.selectedWallId,
    disabledReason: () => 'Select a wall',
    run: (s) => {
      if (s.selectedWallId) s.addCurtainWall(s.selectedWallId);
    },
  },
  {
    id: 'model.roof',
    label: 'Roof',
    icon: 'roof',
    menu: 'design',
    order: 14.6,
    description:
      'Draw a roof: two corners give a rectangle; a second click along an axis starts an outline of square corners that closes on its first point or on a double-click. Pitch, overhangs and plate height are set in Properties, before or after placing.',
    // Like stairs, roofs live at the top level of a model space.
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.roofTool?.mode === 'outline',
    run: (s) => {
      const on = s.roofTool?.mode === 'outline';
      cancelActiveCommand(s); // also ends this tool when it was on (a toggle)
      if (!on) s.startRoofTool('outline');
    },
  },
  {
    id: 'model.roofOverWalls',
    label: 'Roof over walls',
    icon: 'roof',
    menu: 'design',
    order: 14.7,
    description: 'Place a roof on the outer face of a closed loop of walls: click inside the loop.',
    enabled: (s) =>
      s.activeTerrainId === null && s.activeGroupId === null && !inRevolveSpace(s) && !inObjectSpace(s),
    active: (s) => s.roofTool?.mode === 'walls',
    run: (s) => {
      const on = s.roofTool?.mode === 'walls';
      cancelActiveCommand(s);
      if (!on) s.startRoofTool('walls');
    },
  },
  {
    // No menu entry: the stair's palette and a double-click on the stair are its surfaces.
    id: 'stair.edit',
    label: 'Edit Stair',
    icon: 'stair',
    description:
      'Open the stair editor on the selected stair: its plan, section and step detail in a tile beside the plan. Double-clicking a stair does the same.',
    enabled: (s) => stairEditable(s.model, s.selectedStairId),
    disabledReason: (s) => (s.selectedStairId ? 'This stair is edited in Properties' : 'Select a stair'),
    run: (s) => {
      if (s.selectedStairId) s.openStairEditor(s.selectedStairId);
    },
  },
  {
    id: 'view.shadows',
    label: 'Shadow Study…',
    menu: 'view',
    order: 50,
    description: 'Set the site location, true north and date, show the shadows on the plan, and make the 21 June diagrams.',
    active: (s) => s.resourceWindows.shadowStudy,
    run: (s) => s.toggleResourceWindow('shadowStudy'),
  },
  {
    id: 'document.shadowDiagrams',
    label: 'Shadow Diagrams (21 June)',
    menu: 'document',
    group: 'Views & Sheets',
    order: 12,
    description: 'Make three shadow plans, 21 June at 9 am, 12 noon and 3 pm, and place them on a new sheet.',
    enabled: (s) => Object.keys(s.model.levels).length > 0,
    run: (s) => {
      s.makeShadowDiagrams();
    },
  },

  // --- Window: layout presets ---
  // Layouts that rebuild the tiles as a plan and a 3D tile. The three 3D-bearing
  // layouts grey out while a 2D drawing is open (no 3D view); `active` reflects
  // the *effective* layout, which is forced to 2D there.
  {
    id: 'window.viewport2d',
    label: 'Plan only',
    menu: 'window',
    group: 'Panes',
    order: 10,
    shortcut: 'F2',
    description: 'Rebuild the tiles as one 2D tile filling the work area.',
    active: (s) => panesActive(s, '2d'),
    run: (s) => s.setViewportLayout('2d'),
  },
  {
    id: 'window.viewport3d',
    label: '3D only',
    menu: 'window',
    group: 'Panes',
    order: 11,
    shortcut: 'F3',
    description: 'Rebuild the tiles as one 3D tile filling the work area.',
    enabled: (s) => canShow3D(s),
    active: (s) => panesActive(s, '3d'),
    run: (s) => s.setViewportLayout('3d'),
  },
  {
    id: 'window.viewportSplitH',
    label: 'Plan above 3D',
    menu: 'window',
    group: 'Panes',
    order: 12,
    description: 'Rebuild the tiles as a 2D tile above a 3D tile.',
    enabled: (s) => canShow3D(s),
    active: (s) => panesActive(s, 'split-h'),
    run: (s) => s.setViewportLayout('split-h'),
  },
  {
    id: 'window.viewportSplitV',
    label: 'Plan beside 3D',
    menu: 'window',
    group: 'Panes',
    order: 13,
    description: 'Rebuild the tiles as a 2D tile beside a 3D tile.',
    enabled: (s) => canShow3D(s),
    active: (s) => panesActive(s, 'split-v'),
    run: (s) => s.setViewportLayout('split-v'),
  },
  // --- Window: view tiles (S5, M9 B) ---
  // The same actions as the icons floating on each tile, for the focused tile.
  {
    id: 'window.splitTileRight',
    label: 'Split Tile Right',
    menu: 'window',
    group: 'Tiles',
    order: 14,
    description: 'Add a tile to the right of the focused tile, showing the same item; pick its viewpoint from its title.',
    enabled: (s) => tileCount(s.tiles) < MAX_TILES && focusedTileFits(s, 'right'),
    disabledReason: (s) => splitDisabledReason(s, 'right'),
    run: (s) => s.splitTile(s.tiles.focusedTileId, 'right'),
  },
  {
    id: 'window.splitTileDown',
    label: 'Split Tile Down',
    menu: 'window',
    group: 'Tiles',
    order: 14.1,
    description: 'Add a tile under the focused tile, showing the same item; pick its viewpoint from its title.',
    enabled: (s) => tileCount(s.tiles) < MAX_TILES && focusedTileFits(s, 'down'),
    disabledReason: (s) => splitDisabledReason(s, 'down'),
    run: (s) => s.splitTile(s.tiles.focusedTileId, 'down'),
  },
  {
    id: 'window.nextTile',
    label: 'Next Tile',
    menu: 'window',
    group: 'Tiles',
    order: 14.2,
    description: 'Move focus to the next tile (left to right, top to bottom).',
    enabled: (s) => tileCount(s.tiles) > 1,
    run: (s) => {
      const order = tileOrder(s.tiles.tree);
      const i = order.indexOf(s.tiles.focusedTileId);
      s.focusTile(order[(i + 1) % order.length]);
    },
  },
  {
    id: 'window.closeTile',
    label: 'Close Tile',
    menu: 'window',
    group: 'Tiles',
    order: 14.3,
    description: 'Close the focused tile; the tile beside it takes its place.',
    enabled: (s) => tileCount(s.tiles) > 1,
    run: (s) => s.closeTile(s.tiles.focusedTileId),
  },
  {
    id: 'window.closeOtherTiles',
    label: 'Close Other Tiles',
    menu: 'window',
    group: 'Tiles',
    order: 14.4,
    description: 'Keep only the focused tile, filling the work area.',
    enabled: (s) => tileCount(s.tiles) > 1,
    run: (s) => s.closeOtherTiles(),
  },
  // --- Window: saved layouts (internally 'viewspaces') ---
  // A saved layout is a named snapshot of the *window arrangement*: viewport
  // layout (2D / 3D / split) + divider position, the Properties panel on/off,
  // and which Resources windows are open. Save captures it; the manager palette
  // re-applies / renames / deletes saved ones.
  {
    id: 'window.saveViewspace',
    label: 'Save Current Window Layout',
    menu: 'window',
    group: 'Window layouts',
    order: 15,
    description: 'Save the current window arrangement (viewport layout, panels, open windows) as a saved layout.',
    run: (s) => s.saveViewspace(defaultLayoutName(s.viewspaceOrder.length)),
  },
  {
    id: 'window.manageViewspaces',
    label: 'Window layouts…',
    menu: 'window',
    group: 'Window layouts',
    order: 16,
    description: 'Open the saved layouts window to apply, rename, or delete saved window arrangements.',
    active: (s) => s.showViewspaces,
    run: (s) => s.toggleViewspaces(),
  },

  {
    id: 'window.agent',
    // Its prompt and its tools' answers carry the model to a chat.
    takesOut: true,
    label: 'AI Assistant…',
    menu: 'window',
    group: 'Panels',
    order: 17,
    description: 'Task the AI assistant: copy its prompt into an AI chat and paste the reply back.',
    // Manual mode asks the visitor to work in another chat: for a signed-in account only, like Corrections.
    enabled: (s) => signedInVisible(s, import.meta.env.DEV),
    disabledReason: (s) => (signedInVisible(s, import.meta.env.DEV) ? undefined : SIGNED_IN_REASON),
    active: (s) => s.agentWindowOpen,
    run: (s) => s.toggleAgentWindow(),
  },
  {
    id: 'window.settingsPanel',
    label: 'Selection Settings',
    menu: 'window',
    group: 'Panels',
    order: 20,
    // Note: a browser tab reserves Ctrl+T for "new tab"; the binding works in an
    // installed (standalone) window and is listed for parity with other BIM tools.
    shortcut: 'Ctrl+T',
    description: "Show or hide the left properties panel for the current selection.",
    active: (s) => s.showSettingsPanel,
    run: (s) => s.toggleSettingsPanel(),
  },
  {
    id: 'window.corrections',
    label: 'Corrections…',
    menu: 'window',
    group: 'Panels',
    order: 21,
    enabled: (s) => signedInVisible(s, import.meta.env.DEV),
    disabledReason: (s) => (signedInVisible(s, import.meta.env.DEV) ? undefined : SIGNED_IN_REASON),
    description: 'Open the Corrections panel: place review markers on plans, cuts and sheets, and follow each correction to its resolution.',
    active: (s) => s.resourceWindows.corrections,
    run: (s) => s.toggleResourceWindow('corrections'),
  },
  {
    id: 'window.devNotes',
    label: 'Requests…',
    // No menu: Requests is its own item on the menu bar, after Help (MenuBar),
    // and only for a signed-in account.
    enabled: (s) => requestsVisible(s, import.meta.env.DEV),
    description: 'Open the Requests window — bug/feature threads answered asynchronously by the coding agent.',
    active: (s) => s.resourceWindows.devNotes,
    run: (s) => s.toggleResourceWindow('devNotes'),
  },

  // --- Options: element attributes (reusable definition tables, each its own
  // floating window) + the model's parameter / link tables ---
  {
    id: 'resources.pens',
    label: 'Pens…',
    menu: 'options',
    group: 'Resources',
    order: 11,
    description: 'Edit the pen table (colour + plotted weight).',
    active: (s) => s.resourceWindows.pens,
    run: (s) => s.toggleResourceWindow('pens'),
  },
  {
    id: 'resources.lines',
    label: 'Lines…',
    menu: 'options',
    group: 'Resources',
    order: 12,
    description: 'Edit line types — dash + gap lengths, paper/model size, end rounding.',
    active: (s) => s.resourceWindows.lines,
    run: (s) => s.toggleResourceWindow('lines'),
  },
  {
    id: 'resources.materials',
    label: 'Materials…',
    menu: 'options',
    group: 'Resources',
    order: 15,
    description: 'Edit surface materials (colour, hatch, roughness).',
    active: (s) => s.resourceWindows.materials,
    run: (s) => s.toggleResourceWindow('materials'),
  },
  {
    id: 'resources.fills',
    label: 'Fills…',
    menu: 'options',
    group: 'Resources',
    order: 13,
    description: 'Define plan fills (poché pattern + colour) and assign them to closed polylines, walls, terrain or solids.',
    active: (s) => s.resourceWindows.fills,
    run: (s) => s.toggleResourceWindow('fills'),
  },
  {
    id: 'resources.hatchPatterns',
    label: 'Hatch Patterns…',
    menu: 'options',
    group: 'Resources',
    order: 14,
    description: 'Define custom hatch patterns (line families) to extend the built-in fill patterns.',
    active: (s) => s.resourceWindows.hatchPatterns,
    run: (s) => s.toggleResourceWindow('hatchPatterns'),
  },
  {
    id: 'resources.parameters',
    label: 'Parameters…',
    menu: 'options',
    group: 'Model',
    order: 30,
    description: 'Edit named parameters that drive link offsets and solid heights.',
    active: (s) => s.resourceWindows.parameters,
    run: (s) => s.toggleResourceWindow('parameters'),
  },
  {
    id: 'resources.links',
    label: 'Links…',
    menu: 'options',
    group: 'Model',
    order: 31,
    description: 'Inspect and edit parallel-offset links.',
    active: (s) => s.resourceWindows.links,
    run: (s) => s.toggleResourceWindow('links'),
  },
  {
    id: 'resources.layers',
    label: 'Layers…',
    icon: 'labels',
    menu: 'options',
    group: 'Resources',
    order: 10,
    shortcut: 'Ctrl+L',
    description: 'Create, rename, and toggle organizational layers (incl. DXF underlay layers).',
    active: (s) => s.resourceWindows.layers,
    run: (s) => s.toggleResourceWindow('layers'),
  },
  {
    id: 'resources.textStyles',
    label: 'Text Styles…',
    menu: 'options',
    group: 'Resources',
    order: 16,
    description: 'Edit reusable text styles (font, height, colour, bold/italic) used by text notes.',
    active: (s) => s.resourceWindows.textStyles,
    run: (s) => s.toggleResourceWindow('textStyles'),
  },
  {
    id: 'resources.dimStyles',
    label: 'Dimension Styles…',
    menu: 'options',
    group: 'Resources',
    order: 17,
    description: 'Edit dimension styles — line / leader widths + line types, end-tick angle and size, number text style.',
    active: (s) => s.resourceWindows.dimStyles,
    run: (s) => s.toggleResourceWindow('dimStyles'),
  },
  {
    id: 'resources.stairStyles',
    label: 'Stair Styles…',
    menu: 'options',
    group: 'Resources',
    order: 17.5,
    description: 'Edit stair styles: break line, display on the home storey and the storey above, arrow.',
    active: (s) => s.resourceWindows.stairStyles,
    run: (s) => s.toggleResourceWindow('stairStyles'),
  },
  {
    id: 'resources.sectionProfiles',
    label: 'Profiles…',
    icon: 'profile',
    menu: 'options',
    group: 'Resources',
    order: 17.6,
    description: 'Edit profiles: the cross-sections beams and columns use. Import Australian sizes from the catalogue, or make one from a selected outline.',
    active: (s) => s.resourceWindows.sectionProfiles,
    run: (s) => s.toggleResourceWindow('sectionProfiles'),
  },
  {
    id: 'resources.slabTypes',
    label: 'Slab Types…',
    icon: 'slab',
    menu: 'options',
    group: 'Resources',
    order: 17.7,
    description: 'Edit slab types: layer build-ups (name, material, thickness) that set slab thickness and fill each layer in sections.',
    active: (s) => s.resourceWindows.slabTypes,
    run: (s) => s.toggleResourceWindow('slabTypes'),
  },
  {
    id: 'resources.wallTypes',
    label: 'Wall Types…',
    icon: 'wall',
    menu: 'options',
    group: 'Resources',
    order: 17.75,
    description: 'Edit wall types: the skins (material, thickness, function) and core that walls take their build-up from.',
    active: (s) => s.resourceWindows.wallTypes,
    run: (s) => s.toggleResourceWindow('wallTypes'),
  },
  {
    id: 'resources.renovation',
    label: 'Works status…',
    menu: 'options',
    group: 'Resources',
    order: 18,
    description: 'Edit renovation filters (show / hide / override per status) and the shared override styles.',
    active: (s) => s.resourceWindows.renovation,
    run: (s) => s.toggleResourceWindow('renovation'),
  },
  {
    id: 'resources.styles3d',
    label: '3D Styles…',
    menu: 'options',
    group: 'Resources',
    order: 19,
    description: 'Edit the 3D display style — face style, crease edges, smooth angle, shadows — globally or per saved view.',
    active: (s) => s.resourceWindows.styles3d,
    run: (s) => s.toggleResourceWindow('styles3d'),
  },

  // --- Help ---
  {
    id: 'help.shortcuts',
    label: 'Keyboard Shortcuts…',
    icon: 'help',
    menu: 'help',
    order: 10,
    description: 'List every command and its keyboard shortcut.',
    // Pure descriptor: signal the ShortcutsSheet via a window event.
    run: () => window.dispatchEvent(new CustomEvent('cadd:open-shortcuts')),
  },
  {
    id: 'help.whatsnew',
    label: "What's New…",
    icon: 'help',
    menu: 'help',
    order: 15,
    description: 'Show recent features and the welcome intro.',
    // Pure descriptor: signal the WelcomeOverlay via a window event.
    run: () => window.dispatchEvent(new CustomEvent('cadd:open-whatsnew')),
  },
  {
    id: 'help.about',
    label: 'About This Build…',
    icon: 'help',
    menu: 'help',
    order: 20,
    description: 'Show which commit this running app was built from, and when.',
    // Pure descriptor: signal the AboutSheet via a window event.
    run: () => window.dispatchEvent(new CustomEvent('cadd:open-about')),
  },
]))));

/** Freeze, Unfreeze and Bake links act on the selection, or on the whole model when nothing is selected. */
const linkSelectionScope = (s: AppState): 'selection' | 'space' => {
  const r = s.currentSelectionRefs();
  const any = r.edgeIds.length + r.extrusionIds.length + r.revolveIds.length + r.groupIds.length + r.filledRegionIds.length > 0;
  return any ? 'selection' : 'space';
};
