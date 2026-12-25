/**
 * Curated "What's New" changelog + the first-visit / last-seen marker.
 *
 * The WelcomeOverlay decides what to show from ONE localStorage marker:
 *   - marker absent  → brand-new visitor → marketing welcome panel;
 *   - marker present → returning user   → entries newer than the marker
 *     (none newer → no popup at all — an overlay on every visit trains
 *     people to dismiss it blindly).
 * Any dismissal advances the marker to the newest entry, so the popup stays
 * quiet until something actually ships.
 *
 * Entries are CURATED, not generated: raw commit subjects are dev-speak
 * (`__BUILD_INFO__` already carries those for Help ▸ About This Build…).
 * When a user-visible feature lands on main, add an entry at the TOP with
 * the ship date, a short title, and one or two plain sentences a user —
 * not a developer — would care about. tests/whatsnew.test.ts holds each body
 * to two sentences and checks every `Menu > Command` path against the
 * command registry; name places that are not menus (the Navigator's + New,
 * a palette, Properties) in words.
 */

export interface WhatsNewEntry {
  /** Ship date, ISO `YYYY-MM-DD`. Entries are compared by this string. */
  date: string;
  title: string;
  body: string;
}

/** Newest first. */
export const WHATS_NEW: readonly WhatsNewEntry[] = [
  {
    date: '2026-12-16',
    title: 'Ownplan on a phone',
    body: 'On a phone you can now look through the views and sheets of a project: pick one in the drawer, then turn, move and zoom it with your fingers. Drawing stays on a computer.',
  },
  {
    date: '2026-12-15',
    title: 'The demo opens in 3D',
    body: 'The demo now opens on a 3D view, and you can turn it while the rest is still loading. One bar shows how far the loading has come, for your own projects too.',
  },
  {
    date: '2026-12-15',
    title: 'Drawings end at the ground line',
    body:
      'New sections and elevations hide cellars and column feet below the ground; for saved ones, set Below ground to Hidden in Properties. ' +
      'The name of the ground line keeps clear of note leaders, on saved elevations too.',
  },
  {
    date: '2026-12-15',
    title: 'Stronger cut lines and dashed door swings',
    body:
      'Saved sheets change too: cut lines lie over the lines behind them at every scale, 0.5 mm wide at 1:50 and larger and thin where layers touch. ' +
      'Door swings print as dashed arcs in PDF and SVG.',
  },
  {
    date: '2026-12-15',
    title: 'Columns have a length in schedules',
    body:
      'Saved schedules count columns under Length too, so totals grow and Length filters list them; numbers group thousands like dimensions. ' +
      'Notes at 1:1 lose the scale in their title; new sheets keep the title strip inside the margin.',
  },
  {
    date: '2026-12-15',
    title: 'Water in realistic light',
    body:
      'Where two waters share a view, the one most in plain sight is mirrored; the other, and water seen in a window, shows a dark far bank. ' +
      'Shallow and deep water of one material each show their own depth.',
  },
  {
    date: '2026-12-15',
    title: 'Trees are lighter in the shade',
    body:
      'Saved 3D views with plants change a little: the inside of a crown is lighter, most of all after sunset, and fewer trees show small squares. ' +
      'Window glass mirrors the room behind it more softly.',
  },
  {
    date: '2026-12-14',
    title: 'Realistic 3D views open quickly',
    body:
      'The building shows a moment after the click and turns with the mouse while its light and plants are prepared. ' +
      'The finished picture comes much sooner, also the first time in a browser.',
  },
  {
    date: '2026-12-14',
    title: 'Placed objects stand at their storey in sections',
    body:
      'Objects placed on an upper storey now sit at the right height in sections, elevations, plan cuts, shadows and IFC. ' +
      'The stray straight line above the ground in SVG sections is gone.',
  },
  {
    date: '2026-12-14',
    title: 'Schedules and markers on sheets read better',
    body:
      'Schedule columns widen to fit their text, so check tables that stand close to another drawing. ' +
      'Markers looking east or west keep name and sheet number apart, and paving joints stop at a stair.',
  },
  {
    date: '2026-12-14',
    title: 'Lamps',
    body:
      'Design > Lamp places point, spot and line lamps with their output, colour temperature and height. ' +
      'In a 3D view with realistic light they light the rooms, and walls and roofs hold their light in.',
  },
  {
    date: '2026-12-14',
    title: 'Plants, lawns and meadows',
    body:
      'Design > Plant places trees, shrubs and low plants, and Design > Planting Area draws a lawn, meadow or bed. ' +
      'Both follow the slab or terrain below and count in schedules.',
  },
  {
    date: '2026-12-14',
    title: 'Material finishes and surface images',
    body:
      'Options > Materials gives each material a finish from matte to mirror, and surface images. ' +
      'GLB and glTF files keep theirs after File > Import 3D Model.',
  },
  {
    date: '2026-12-14',
    title: 'Daylight, sky and reflections in 3D',
    body:
      'A named style in Options > 3D Styles saves its sky, clouds, sun and exposure with the project. ' +
      'With Realistic light on, glass and still water mirror their surroundings; edge lines, grid and axes are not drawn.',
  },
  {
    date: '2026-12-13',
    title: 'Stairs on three stringers, with materials',
    body:
      'Stringer stairs take three stringers, long cross risers, a top tread flush with the floor above and a first riser of its own. ' +
      'Every stair has a Materials group in Properties, one choice per part.',
  },
  {
    date: '2026-12-13',
    title: 'Realistic light and effects in 3D',
    body:
      'Options > 3D Styles has a Realistic light switch: sky or studio light, tone mapping and exposure. ' +
      'Effects beside it adds ambient occlusion and reflections; both are off by default.',
  },
  {
    date: '2026-12-13',
    title: 'Beam ends move, and arrows lock from number fields',
    body:
      'Select a beam and click either end to move it, like a wall node. ' +
      'While you move or draw, the arrow keys and Shift keep working with the cursor in the X and Y fields.',
  },
  {
    date: '2026-12-13',
    title: 'Tools stay on, and several elements edit as one',
    body:
      'Drawing tools stay on after each element until you press Escape. ' +
      'With several elements selected, Properties lists the fields they share, and a change reaches all of them in one undo step.',
  },
  {
    date: '2026-12-13',
    title: 'Door and window materials, and opacity',
    body:
      'The Materials window now lists the materials of the doors, windows and skylights in the project, and an edit there changes them. ' +
      'Opacity shows in 3D on walls and every other element, and a terrain takes its material in Properties.',
  },
  {
    date: '2026-12-13',
    title: 'Push to a distance from a point',
    body:
      'With To Distance (beside Push/pull in the toolbox and in palettes), click a snap point, type the distance and press Enter. ' +
      'The distance box now sits on the canvas.',
  },
  {
    date: '2026-12-13',
    title: 'Add vertex and Divide on edges',
    body:
      'Add vertex shows the distance to each end on the edge itself: Tab to type either one, Enter to place the vertex. ' +
      'Divide cuts an edge into equal parts, and both work on free form edges in 3D.',
  },
  {
    date: '2026-12-13',
    title: 'Move an edge of a free form',
    body:
      'Inside a free form, click an edge and choose Move, or use Design > Move Edge, then click or type a distance. ' +
      'The edge moves only where the faces beside it stay flat.',
  },
  {
    date: '2026-12-13',
    title: 'Free form modelling',
    body:
      'Design > Free Form draws a rectangle or polygon face in the 3D view. ' +
      'Design > Push/Pull Face then gives a face depth, by a click or a typed distance; double-click a free form to edit it later.',
  },
  {
    date: '2026-12-12',
    title: 'Doors and windows without a wall',
    body:
      'Set Host to None on the Door or Window tool in Properties, then click its centre and direction. ' +
      'In the palette, Detach from wall and Host in wall move one out of its wall and back.',
  },
  {
    date: '2026-12-11',
    title: 'Stringer stairs with open treads',
    body:
      'A new stair Type puts slab treads on short posts over one or two steel stringers. ' +
      'Set the stringers, their depth and gap and the post size in the stair editor.',
  },
  {
    date: '2026-12-11',
    title: 'Create your own account',
    body:
      'Anyone can create an account from the Log in window and save projects of their own. ' +
      'The owner chooses in People who gets Requests, and can close registration there.',
  },
  {
    date: '2026-12-09',
    title: 'Sheet template margins',
    body:
      "A sheet template's Properties set its margins, one value for all sides or each side on its own. " +
      'While a template is open, its page edge and margin are snap points for drawing, dimensions and Move.',
  },
  {
    date: '2026-12-08',
    title: 'Build your own schedules',
    body:
      'New schedules start from a type, and Properties sets their filter, columns, sort, groups and totals. ' +
      'Click a column heading in the table to find it there; right-click it to sort, group or remove it.',
  },
  {
    date: '2026-12-08',
    title: 'Solid operations on beams and columns',
    body:
      'A beam or column palette now has Solid operations, so a member can be cut, joined or intersected like a slab. ' +
      'A column or beam can also be picked as the cutter, to punch a slab or notch a wall.',
  },
  {
    date: '2026-12-08',
    title: 'Views of a 2D drawing',
    body:
      'With a 2D drawing open, Save view in the Views tab keeps what the drawing shows as a view, listed with all your other views and free to file in any folder. ' +
      'Opening it from anywhere opens its drawing.',
  },
  {
    date: '2026-12-07',
    title: 'Add and Subtract area on more elements',
    body:
      "Columns, plan regions, drawn rooms and underlay crops take Add area and Subtract area; a drawing's crop takes a cutter you draw, point to point or as a rectangle. " +
      'Revolves, sweeps and lofts take Solid operations, as slabs do.',
  },
  {
    date: '2026-12-07',
    title: 'Text boxes',
    body:
      'Document > Text box draws a box, then you type: the words wrap inside it and overflow runs on below. ' +
      "Its outline edits like a fill's (corners, edges, Add or Subtract area); Frame in Properties draws and prints it.",
  },
  {
    date: '2026-12-06',
    title: 'Styled words in a note',
    body:
      'The text editor has a toolbar on top, as in Word: select words and make them bold, italic, underlined, coloured or another text style. ' +
      'The editor shows each word as it draws, in its font, colour and size.',
  },
  {
    date: '2026-12-06',
    title: 'Text styles have a font',
    body:
      'Options > Text Styles gives each style a font: Sans, Serif or Mono. ' +
      'A note is as long on screen as it prints.',
  },
  {
    date: '2026-12-06',
    title: 'Text styles belong to the project',
    body:
      'Options > Text Styles is one list for the whole project, sheet templates and 2D drawings included. ' +
      'In an older file, a style that differed between them keeps its look under its own name.',
  },
  {
    date: '2026-12-06',
    title: 'One title row on action palettes',
    body:
      'The palette\'s name now sits in its drag row, and the palette widens to fit its actions, so the bin never falls outside. ' +
      'The bin is outlined like the other actions.',
  },
  {
    date: '2026-12-06',
    title: 'Schedules in their own view',
    body:
      'The Project tab\'s + New makes a schedule that opens as a spreadsheet; Properties picks its table and columns. ' +
      'Place it on a sheet from its right-click menu or by dragging the row, and it prints with the sheet.',
  },
  {
    date: '2026-12-06',
    title: 'Underlays select like a fill',
    body:
      'A click on a placed PDF, image or DXF selects it, and it highlights as you hover. ' +
      'Its outline, cropped or not, edits by edge and corner like a fill: Move, Push/pull, Add vertex, Delete vertex.',
  },
  {
    date: '2026-12-05',
    title: 'PDFs as drawn',
    body:
      'A placed PDF page now shows as drawn: black draws black, fills come through as fills, and its pictures show under the lines. ' +
      'Lines draw at their pen widths; switch off View > True Line Weight for thin lines.',
  },
  {
    date: '2026-12-05',
    title: 'Choose lines or picture when you place a PDF',
    body:
      'Placing a PDF now asks whether the page goes in as lines (snappable, sharp at any zoom) or as a picture, and remembers your last choice. ' +
      'A page with nothing to draw as lines goes in as a picture.',
  },
  {
    date: '2026-12-04',
    title: 'Placed PDF pages stay sharp',
    body:
      'A PDF page with line work is placed as lines and text: crisp at any zoom, snappable, printed as vectors. ' +
      'A scan stays a picture, as does the page on another device until the PDF is placed there.',
  },
  {
    date: '2026-12-04',
    title: 'Place a PDF, image or DXF in a 2D drawing',
    body:
      'Right-click a 2D drawing in the Navigator and choose Place PDF, image or DXF; a PDF page lands at its paper size. ' +
      'Pick an underlay with Tab: its palette moves and crops it.',
  },
  {
    date: '2026-11-25',
    title: 'Plan display by storey, and for placed objects',
    body:
      'New revolves, sweeps, lofts, imported models and objects start as Projection (set on the Object tool card); groups get Plan display too. ' +
      'Advanced… under Plan display sets Cut or Projection per storey or storey range.',
  },
  {
    date: '2026-11-25',
    title: 'Rotate, mirror and copy beams, columns, stairs, rooms and roofs',
    body:
      'A beam, column, stair, room, roof or free railing has the Move, Rotate and Mirror buttons of a wall, with + for a copy and ++ for copies. Turn a stair a quarter with Rotate and 90 typed.',
  },
  {
    date: '2026-11-25',
    title: 'Bring to front, send to back, and text backgrounds',
    body:
      'Edit > Bring to Front and Edit > Send to Back put selected lines, fills, text and dimensions over or behind other graphics. ' +
      'Tick Background on a text note or dimension to hide the fills under it.',
  },
  {
    date: '2026-11-25',
    title: 'Show a revolve or model whole on a cut plan',
    body:
      'Revolves, sweeps, lofts and imported models have a Plan display choice in Properties. ' +
      'Projection keeps one out of the plan cut and draws all of it, so a tree or a chair reads whole beside cut walls.',
  },
  {
    date: '2026-11-25',
    title: 'Select anything in 3D',
    body:
      'Click a stair, roof, beam, column, railing, imported model or the terrain in a 3D view to select it, and Shift-click to add more. ' +
      'A click on nothing clears the selection, as in the plan.',
  },
  {
    date: '2026-11-25',
    title: 'Model Library: free 3D models to place',
    body: 'File > Model Library lists free 3D models by category. Press Place, then click in the plan to drop the model.',
  },
  {
    date: '2026-11-22',
    title: 'A timeline of the project',
    body:
      'This window has a Timeline tab: what was built since June, then the dated plan ahead. ' +
      'Zoom with the wheel and click an item to read it.',
  },
  {
    date: '2026-11-21',
    title: 'Site plans: trees, fences, stormwater and grid lines',
    body:
      'Design > Object lists trees and shrubs, and Fence and Retaining Wall label their height or RLs. ' +
      'Site places stormwater pits, downpipes, pipes and driveway arrows, and Grid Line draws grids that show in sections too.',
  },
  {
    date: '2026-11-21',
    title: 'Schedules: doors and windows, finishes, drawings, planting and materials',
    body:
      'The door and window schedule now lists frame, glazing, U-value, SHGC and the way each opening faces. ' +
      'Document > Schedules adds finishes, drawing index, planting and materials tables; select one to choose its columns.',
  },
  {
    date: '2026-11-21',
    title: 'L and U stairs, landings and winders',
    body:
      'A stair has a Type: straight, L-shaped or U-shaped, turning at a landing or on winders. ' +
      'A winder outside the NCC range shows a warning.',
  },
  {
    date: '2026-11-21',
    title: 'Hatched sections',
    body:
      "Cut faces in sections and elevations fill with their material's hatch at the view's scale, slab layers included. " +
      'Voids cut by a subtraction show as holes, and imported 3D models are cut too.',
  },
  {
    date: '2026-11-21',
    title: 'Sheets show what they print',
    body: 'A drawing on a sheet shows exactly what the SVG and PDF print, and follows View > Plan Cut as the export does.',
  },
  {
    date: '2026-11-21',
    title: 'Gutters, fascias, downpipes and skylights',
    body:
      'Roof Properties add a fascia, gutter and eave lining, and the roof palette places downpipes and skylights. ' +
      'The roof catchment schedule lists the area each downpipe drains.',
  },
  {
    date: '2026-11-21',
    title: 'Shadow diagrams for 21 June',
    body:
      'Document > Shadow Diagrams (21 June) puts 9 am, noon and 3 pm shadow plans on a new sheet, the extra shadow cross hatched. ' +
      'View > Shadow Study sets the location, true north and date.',
  },
  {
    date: '2026-11-21',
    title: 'Ceilings, ramps, footings and curtain walls',
    body:
      'Design > Ceilings from Rooms hangs a ceiling in each room, and Design > Generate Footings puts footings under walls and columns. ' +
      'Make Ramp slopes a slab, and Curtain Wall fills a wall with mullions and glass.',
  },
  {
    date: '2026-11-21',
    title: 'Roofs on any footprint, with a pitch per edge',
    body:
      'Roofs now solve over splayed walls, angled bays and other irregular footprints. ' +
      'Edge pitch in the roof palette gives one edge its own slope.',
  },
  {
    date: '2026-11-21',
    title: 'Leaders, keynotes, legends, revision clouds and tags',
    body:
      'Document > Annotation adds Leader, Keynote, Legend, Revision Cloud and Tag, and Tag All tags the storey in one step. ' +
      'They work on plans, sections and elevations, and print.',
  },
  {
    date: '2026-11-21',
    title: '3D views on sheets',
    body:
      'A saved 3D view placed on a sheet prints as a line drawing of its visible edges. ' +
      "Set Projection to Parallel in the view's options for an axonometric.",
  },
  {
    date: '2026-11-21',
    title: 'DXF export',
    body:
      'File > Export View as DXF writes the open view at 1:1, and File > Export Sheet as DXF the open sheet at paper size. ' +
      'Layers, pens, line types, fills and text come across as they print.',
  },
  {
    date: '2026-11-21',
    title: 'Review corrections and sign-off',
    body:
      'Signed in, Window > Corrections places review markers on plans, sections and sheets and follows each reply. ' +
      "An issue's Review card signs it off with your name, role and date.",
  },
  {
    date: '2026-11-21',
    title: 'IFC export',
    body:
      'File > Export IFC saves the model as IFC4 for other BIM tools, with storeys, materials and layer build-ups. ' +
      'Elements keep the same IFC id from one export to the next.',
  },
  {
    date: '2026-11-21',
    title: 'Wall joins follow wall heights',
    body:
      'Where a low wall meets a taller one, the join stops at the top of the low wall. ' +
      'Above it the tall wall stands whole, in 3D, sections and plan.',
  },
  {
    date: '2026-11-21',
    title: 'Railings and balustrades',
    body:
      'Design > Railing draws a railing along a path, and Railing on Stair and Railing on Slab Edge follow their stair or slab. ' +
      'A baluster gap over 125 mm is flagged.',
  },
  {
    date: '2026-11-21',
    title: 'Levels on drawings',
    body:
      'Document > Annotation adds Level marker, Spot level, Angular dimension and Level dimension, all updating with the model. ' +
      'Set the AHD datum in File > Project Information and every RL follows it.',
  },
  {
    date: '2026-11-21',
    title: 'Height plane, setbacks and finished ground',
    body:
      'Select a terrain to set a maximum height, boundary setbacks and whether it is existing or finished ground. ' +
      'Sections and elevations draw the height plane and tint anything above it red.',
  },
  {
    date: '2026-11-21',
    title: 'Walls meet the roof',
    body:
      'Trim walls to roof in the roof palette fits the walls under a roof to its underside, and they follow when either changes. ' +
      'Release walls gives them their flat tops back.',
  },
  {
    date: '2026-11-21',
    title: 'Offset, region booleans, and sweeps and lofts you can click',
    body:
      'Offset adds a parallel copy at a typed distance, and Union, Subtract and Intersect combine a fill or slab with the next one you click. ' +
      'Sweeps and lofts now select with a click.',
  },
  {
    date: '2026-11-21',
    title: 'Section markers, scale bars and north points print',
    body:
      'Plans print section and elevation markers with their drawing and sheet number, such as 2/A-201. ' +
      'Scale bars and north points print too, switched per drawing in Properties.',
  },
  {
    date: '2026-11-21',
    title: 'Slab build-ups, holes and stairwells',
    body:
      'Options > Slab Types defines layer build-ups that sections fill layer by layer. ' +
      'The slab palette has Add hole, and a stair through a slab with Stairwells on cuts its opening.',
  },
  {
    date: '2026-11-21',
    title: 'Site surfaces, roof catchment and cut and fill',
    body:
      'Give a terrain region or slab a surface, such as deep soil or impervious, and the area schedule lists each share of the site. ' +
      'Document > Schedules adds roof catchment and cut and fill.',
  },
  {
    date: '2026-11-21',
    title: 'Wall types',
    body:
      'Options > Wall Types holds reusable wall build-ups; pick one for a wall or for the Wall tool. ' +
      'Plans and sections fill each skin at 1:100 and larger.',
  },
  {
    date: '2026-11-21',
    title: 'Roof plans',
    body:
      'Document > Roof Plan draws eaves, ridges, hips and valleys with a fall arrow and pitch on every face. ' +
      'Floor plans also print the dashed eave outline of the roof overhead.',
  },
  {
    date: '2026-11-21',
    title: 'Dimensions and notes on sections and elevations',
    body:
      'The Dimension and Text tools now work in sections and elevations, snapping to drawn lines and storey levels. ' +
      'They show in that view only and print on its sheet.',
  },
  {
    date: '2026-11-21',
    title: 'Rooms and the room schedule',
    body:
      'The Room tool places a room with one click inside walls and follows them when they move. ' +
      'Document > Room Schedule lists every room with its area and finishes.',
  },
  {
    date: '2026-11-21',
    title: 'Fixtures and furniture',
    body:
      'The Object tool lists a starter set of fixtures and furniture, each with its own plan symbol. ' +
      'A WC, basin or bed placed against a wall stays on it when the wall moves.',
  },
  {
    date: '2026-11-21',
    title: 'The Roof tool',
    body:
      'Design > Roof draws a roof from two corners or an outline, and Roof over walls fits one to a closed loop of walls. ' +
      'Set pitch, overhangs and gable ends in Properties.',
  },
  {
    date: '2026-11-21',
    title: 'Number fields apply when you leave them',
    body:
      'Number fields now apply on Enter or when you click away, and Escape restores the old value. ' +
      'One typed value is one undo step.',
  },
  {
    date: '2026-11-21',
    title: 'Save never overwrites newer work',
    body:
      'If the project was saved from another tab or device after you opened it, Save stops and says so. ' +
      'Reload opens the newer save; Save as copy keeps yours as a new project.',
  },
  {
    date: '2026-11-21',
    title: 'Printed plans show fills, hatches and placed objects',
    body:
      'Exported SVG and PDF plans now carry the fills, hatches, placed objects and imported models seen on screen. ' +
      'With View > Plan Cut on, a draft export prints the cut and the overhead outlines.',
  },
  {
    date: '2026-11-21',
    title: 'Elevations, with markers on the plan',
    body:
      'Design > Elevations creates the four elevations in one step, each with a marker on the plan that prints. ' +
      'Interior elevation looks at one wall of a room, cropped to that room.',
  },
  {
    date: '2026-11-21',
    title: 'Roofs in 3D and in sections',
    body:
      'Roofs show in 3D in their material, in sections and elevations, and as a dashed outline on their floor plan. ' +
      'Hips, valleys and ridges are worked out for you.',
  },
  {
    date: '2026-11-21',
    title: 'Profiles, and the Beam and Column tools',
    body:
      'Options > Profiles holds cross-sections, with standard Australian sizes from a catalogue. ' +
      'The Beam and Column tools use them, and editing a profile updates every beam and column.',
  },
  {
    date: '2026-11-21',
    title: 'Opening lines and sliding arrows on doors and windows',
    body:
      'Typed doors and windows show opening lines in 3D, elevations and sections, set in File > Project Information or per view. ' +
      'Sliding doors and windows show an arrow in plan.',
  },
  {
    date: '2026-11-20',
    title: 'Doors and windows in 3D, as objects you can edit',
    body:
      'A door or window can take a type: an object you build in the Object Editor, shown in 3D at the size of the opening. ' +
      "To start, use + New in the Navigator's Project tab: Starter doors and windows.",
  },
  {
    date: '2026-11-17',
    title: 'Stairs start from their height and going',
    body:
      'A stair counts its risers from its height and going, keeps every riser under 190 mm and recounts when a storey moves. ' +
      'Open stair editor in Properties sets treads, risers, nosing and joints.',
  },
  {
    date: '2026-11-17',
    title: 'Stair connections at the foot and the top',
    body:
      'In the stair editor, set how a concrete flight meets the floors at the foot and the top. ' +
      'Drag the handles in the section or type the sizes.',
  },
  {
    date: '2026-11-17',
    title: 'Stair styles: break line, storey above, arrow',
    body:
      'A stair shows a break line on plan, and Options > Stair Styles sets how each part, the storey above and the arrow draw. ' +
      'Pick a style in Properties or on the Stair tool card.',
  },
  {
    date: '2026-11-17',
    title: 'Stairs in 3D as tread, riser and concrete; a stair editor',
    body:
      'A stair shows in 3D and in sections as treads and risers on a concrete flight. ' +
      'Double-click it to open the stair editor, with a live plan and section.',
  },
  {
    date: '2026-11-16',
    title: 'Tool settings are saved with the project',
    body: 'What each tool makes next (layer, renovation status, sizes, pens and styles) is now saved with the project.',
  },
  {
    date: '2026-11-16',
    title: 'One tool at a time; Object picks from Properties; sections take a layer',
    body:
      'Starting a tool now ends the one before it. ' +
      'With the Object tool armed, Properties lists the objects, and section markers take a layer and renovation status.',
  },
  {
    date: '2026-11-16',
    title: 'One Move for everything; notes take a layer, stairs a renovation status',
    body:
      'Move on a stair, door or window works like Move on a slab: a base point, then the destination. ' +
      'Notes take a layer and stairs a renovation status.',
  },
  {
    date: '2026-11-16',
    title: 'Every drawing tool shows its properties first; doors and windows move',
    body:
      'Every drawing tool shows a card in Properties while armed, setting the layer and renovation status of what you draw. ' +
      'Doors and windows have Move on their palette.',
  },
  {
    date: '2026-11-16',
    title: 'Set a tool up in Properties before you place; stairs place by two clicks',
    body:
      'With the Wall, Slab, Door, Window or Stair tool armed, Properties shows what the next one will be made with. ' +
      'The Stair tool places a stair from its base point and direction.',
  },
  {
    date: '2026-11-16',
    title: 'Nodes follow the cursor and snap; doors pick by their swing',
    body:
      'Move on a node now starts on the node itself and snaps where you point. ' +
      'A door picks anywhere in its gap, leaf or swing arc.',
  },
  {
    date: '2026-11-15',
    title: 'Doors hang on a second click; doors, windows and datums select like everything else',
    body:
      'Door tool: the first click places the door, the second sets the swing side and hinge end. ' +
      'Doors, windows and datums highlight on hover and appear in the Tab list.',
  },
  {
    date: '2026-11-15',
    title: 'Plan cut height per view',
    body:
      "A plan view can carry its own cut height, set in its settings in the Navigator's Views tab. " +
      'Empty uses the storey cut.',
  },
  {
    date: '2026-11-14',
    title: 'Object editor: its own tools, and datums you can draw',
    body:
      'Inside an object editor the toolbox shows object tools only. ' +
      'The Datum tool draws a datum with two clicks in the Top, Front or Left view.',
  },
  {
    date: '2026-11-14',
    title: 'Door and Window tools',
    body:
      'Door and Window are toolbox tools: pick one and click a wall, and the opening centres on the cursor. ' +
      'The tool stays on until Escape.',
  },
  {
    date: '2026-11-14',
    title: 'Stairs highlight on hover; solid operations follow layers in 3D',
    body:
      'A stair highlights under the cursor and is listed with Tab. ' +
      'In 3D, an element in a solid operation hides when its layer is off.',
  },
  {
    date: '2026-11-14',
    title: 'Action palettes move to icons',
    body: 'Selection palettes now show icon buttons like the wall palette; hover a button for its name.',
  },
  {
    date: '2026-11-13',
    title: 'Walls join cleanly, one wall per run',
    body:
      'Walls meeting at a point, crossing or overshooting now join without holes or double walls. ' +
      'Each straight run is its own wall, and Select Connected Walls picks up the chain again.',
  },
  {
    date: '2026-11-13',
    title: 'The object editor opens on four views',
    body:
      'A new object opens on Top, Front, Left and 3D side by side, each view keeping its own direction. ' +
      'The object editor no longer shows storeys.',
  },
  {
    date: '2026-11-11',
    title: 'Place is now Object',
    body: 'The Place tool is now Object and places any object you have defined, plain or revolve.',
  },
  {
    date: '2026-11-11',
    title: 'Solid operations in plans, sections and sheets',
    body: 'The cut of a solid operation now shows in the Plan Cut, sections, elevations and sheets, as in 3D.',
  },
  {
    date: '2026-11-11',
    title: 'Terrain in solid operations',
    body:
      'A terrain can now take part in solid operations: dig a basement with Subtract ↑, or trim a wall to the ' +
      'ground with the terrain as the cutter.',
  },
  {
    date: '2026-11-10',
    title: 'Fill Region is now Fill',
    body: 'The Fill tool moved to the Document group of the toolbox and the Document menu, next to Area label.',
  },
  {
    date: '2026-11-10',
    title: 'Subtract with upward or downward extrusion',
    body:
      'Subtract ↑ and Subtract ↓ extend the cutter up or down before it cuts, so a roof trims the walls under it ' +
      'to its slope.',
  },
  {
    date: '2026-11-10',
    title: 'Paste images into requests',
    body:
      'In Requests, on the menu bar when signed in, paste a screenshot into a request or reply with Ctrl+V. ' +
      'Up to 8 per message.',
  },
  {
    date: '2026-11-10',
    title: 'Storey settings on right-click',
    body: 'Right-click the Storeys group or any storey in the Navigator for Storey settings.',
  },
  {
    date: '2026-11-10',
    title: 'Region is now Slab',
    body: 'The tool that draws a shape and extrudes it is now Slab. Inside a revolve editor it still reads Region.',
  },
  {
    date: '2026-11-10',
    title: 'Calculated parameters',
    body:
      'A parameter can be a formula of other parameters: in Options > Parameters, type one such as [Wall] * 2 + 10. ' +
      'It updates whenever its inputs change.',
  },
  {
    date: '2026-11-10',
    title: 'Objects in the Navigator; Edit source',
    body:
      'Right-click Objects under Contents, or use + New in the Project tab, to start an object. ' +
      'A placed revolve offers Edit source in its palette.',
  },
  {
    date: '2026-11-08',
    title: 'Trace is a view setting; edit view presets',
    body:
      'Each view keeps its own trace, the drawing shown faintly under it, set in View settings. ' +
      'Traces show on screen only and never print.',
  },
  {
    date: '2026-11-08',
    title: 'Projects',
    body:
      'File > Projects opens the demo or any of your projects, and starts, renames or archives one. ' +
      'Your earlier work is there as My project.',
  },
  {
    date: '2026-11-08',
    title: 'Invite colleagues',
    body:
      'The project owner can invite people from the Account window with a one-time link. ' +
      'Change password and Sign out everywhere are there too.',
  },
  {
    date: '2026-11-01',
    title: 'Documentation workspace',
    body:
      'A Navigator with Project, Views, Sheets and Issues tabs, and up to six view tiles side by side. ' +
      'Publish an Issue set to PDF and it stays in History with its sheets.',
  },
  {
    date: '2026-11-01',
    title: 'Workspace arrangement familiar to BIM users',
    body:
      'Tools sit in a vertical toolbox in Select, Design and Document groups. ' +
      'Shortcuts follow common BIM defaults: Ctrl+D drags, Ctrl+E rotates, Ctrl+M mirrors and Ctrl+L opens Layers.',
  },
  {
    date: '2026-10-30',
    title: 'Your saves are private',
    body:
      'Signed in, Save keeps your work in your own project, and the app opens it next time. ' +
      'Visitors see the public demo.',
  },
  {
    date: '2026-10-29',
    title: 'Doors and windows stay with their wall',
    body:
      'Editing a wall keeps every door and window where it was, and an edit that leaves one without room is refused. ' +
      "Copy, paste and mirror bring a wall's openings along.",
  },
  {
    date: '2026-08-07',
    title: 'Statutory area classes',
    body:
      'Solids carry an area class (living, garage, porch, outdoor or other) set in Properties. ' +
      'The GFA schedule counts living space only; site coverage counts everything built.',
  },
  {
    date: '2026-07-25',
    title: 'Bigger online saves',
    body: 'The online save limit is now 25 MB, so projects with image underlays and imported models save.',
  },
  {
    date: '2026-07-24',
    title: 'Image underlays',
    body:
      'Add aerial photos or scanned plans to a 2D drawing, placed, scaled and rotated like a DXF. ' +
      'Set their opacity and crop them with a boundary you edit like a polyline.',
  },
  {
    date: '2026-07-19',
    title: 'Import 3D models',
    body: 'Bring in GLB, OBJ, STL, FBX and 3DS models with their textures. They draw proper linework in the plan.',
  },
  {
    date: '2026-07-18',
    title: 'Layout sheets & drawings',
    body:
      'Design master layouts with titleblocks, then drop model and view drawings onto sheets. ' +
      'They are cropped, numbered and update with the model.',
  },
  {
    date: '2026-07-17',
    title: 'Place tool',
    body: 'A Place tool on the toolbar drops copies of any saved object into the plan.',
  },
  {
    date: '2026-07-16',
    title: 'Object editor: member tree & focus',
    body:
      "The object editor shows a tree of the object's members. " +
      'Focus one member to edit it while the rest stays ghosted.',
  },
  {
    date: '2026-07-15',
    title: 'Tilted extrusions',
    body: 'Extrusions can lean, by a hinge-and-lean gesture in elevation or by binding the tilt angle to a variable.',
  },
  {
    date: '2026-07-15',
    title: 'Project-global parameters',
    body: 'Parameters are shared across the project: define a value once and use it in formulas anywhere.',
  },
];

const LAST_SEEN_KEY = 'cadd.whatsnew.lastSeen';

/** ISO date of the newest entry the user has dismissed, or null on first visit. */
export const loadLastSeen = (): string | null => {
  try {
    return localStorage.getItem(LAST_SEEN_KEY);
  } catch {
    // Storage unavailable (private mode) — treat as a first visit; the overlay
    // will show once per session, which is the best we can do without storage.
    return null;
  }
};

export const saveLastSeen = (date: string): void => {
  try {
    localStorage.setItem(LAST_SEEN_KEY, date);
  } catch {
    // Storage unavailable — the in-session `open` state still closes the overlay.
  }
};

/** Entries strictly newer than the marker (all of them for a null marker). */
export const entriesSince = (
  entries: readonly WhatsNewEntry[],
  lastSeen: string | null,
): WhatsNewEntry[] => (lastSeen === null ? [...entries] : entries.filter((e) => e.date > lastSeen));

/** The marker value a dismissal should write: the newest entry's date. */
export const newestDate = (entries: readonly WhatsNewEntry[]): string =>
  entries.reduce((max, e) => (e.date > max ? e.date : max), '');
