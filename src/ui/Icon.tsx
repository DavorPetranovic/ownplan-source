/**
 * Shared inline-SVG icon set + tooltip convention (PU-T9). One vocabulary used
 * across the toolbar, menus, and palettes so a given action looks the same
 * everywhere. Icons are referenced by key from a {@link Command}'s `icon` field;
 * unknown keys render nothing (label-only). `Tooltip` is the standard wrapper
 * for compact icon buttons (native `title`, kept minimal + dependency-free).
 */
import type { ReactNode } from 'react';

export type IconName =
  | 'polygon'
  | 'slab'
  | 'polyline'
  | 'rectangle'
  | 'rotatedRect'
  | 'wall'
  | 'mesh'
  | 'contour'
  | 'spot'
  | 'region'
  | 'group'
  | 'measure'
  | 'section'
  | 'elevation'
  | 'text'
  | 'textBox'
  | 'undo'
  | 'redo'
  | 'delete'
  | 'labels'
  | 'reset'
  | 'help'
  | 'arrow'
  | 'dimension'
  | 'areaLabel'
  | 'stair'
  | 'plant'
  | 'plantingArea'
  | 'lamp'
  | 'place'
  | 'refLine'
  | 'fill'
  | 'move'
  | 'rotate'
  | 'mirror'
  | 'fit'
  | 'link'
  | 'solidOp'
  | 'info'
  | 'caretDown'
  | 'thickness'
  | 'height'
  | 'justifyCenter'
  | 'justifyLeft'
  | 'justifyRight'
  | 'inherit'
  | 'layers'
  | 'duplicate'
  | 'save'
  | 'toFront'
  | 'toBack'
  | 'forward'
  | 'backward'
  | 'pushPull'
  | 'freeform'
  | 'nodeAdd'
  | 'divide'
  | 'glue'
  | 'door'
  | 'window'
  | 'flipHinge'
  | 'flipSwing'
  | 'curve'
  | 'straighten'
  | 'areaAdd'
  | 'areaSubtract'
  | 'hole'
  | 'hide'
  | 'show'
  | 'fillet'
  | 'tilt'
  | 'open'
  | 'ungroup'
  | 'unique'
  | 'unlink'
  | 'cut'
  | 'copy'
  | 'editText'
  | 'dimH'
  | 'dimV'
  | 'dimAligned'
  | 'alignParallel'
  | 'alignPerp'
  | 'linkParallel'
  | 'linkRigid'
  | 'anchor'
  | 'datum'
  | 'check'
  | 'crop'
  | 'cropClear'
  | 'moveSheet'
  | 'parent'
  | 'swapEnds'
  | 'close'
  | 'beam'
  | 'column'
  | 'room'
  | 'profile'
  | 'roof'
  | 'gable'
  | 'downpipe'
  | 'skylight'
  | 'offset'
  | 'union'
  | 'subtract'
  | 'intersect'
  | 'rail'
  | 'wallTrim'
  | 'wallRelease'
  | 'railing'
  | 'site'
  | 'grid'
  | 'fence'
  | 'filter';

// 16×16 stroke icons (currentColor), kept terse. Paths favour legibility over detail.
const PATHS: Record<IconName, ReactNode> = {
  polygon: <path d="M8 2l5 4-2 7H5L3 6z" />,
  // Slab: a thin plate in axonometric, top face and its edge (slab-icon option 1).
  slab: <><path d="M2 7.5l6-3 6 3-6 3z" /><path d="M2 7.5v2l6 3 6-3v-2M8 10.5v2" /></>,
  polyline: <path d="M2 12l4-6 3 3 5-7" />,
  rectangle: <rect x="3" y="4" width="10" height="8" rx="1" />,
  rotatedRect: <path d="M3 9l6-5 4 3-6 5z" />,
  wall: <path d="M2 5h12M2 11h12M2 5v6M14 5v6" />,
  mesh: <path d="M2 12l4-7 4 4 4-5M2 12h12" />,
  contour: <path d="M2 10c3-4 9 4 12 0M2 6c3-4 9 4 12 0" />,
  spot: <><circle cx="8" cy="8" r="1.6" /><path d="M8 2v2M8 12v2M2 8h2M12 8h2" /></>,
  region: <><path d="M3 8l3-5 7 2-1 8-7 1z" /><path d="M6 3l-1 4 5 1" /></>,
  group: <><rect x="2.5" y="2.5" width="6" height="6" /><rect x="7.5" y="7.5" width="6" height="6" /></>,
  measure: <path d="M2 11l9-9 3 3-9 9zM5 8l1 1M8 5l1 1" />,
  section: <path d="M2 9h12M4 9V5M12 9V5M4 5l-1.5 1.5M12 5l-1.5 1.5" />,
  // Elevation marker: a circle with its pointer toward the face looked at.
  elevation: <><circle cx="8" cy="9" r="4" /><path d="M4 9l4-7 4 7" /></>,
  text: <path d="M3 4h10M3 4v1.5M13 4v1.5M8 4v9M6 13h4" />,
  // Text box: a frame with a T inside.
  textBox: <><rect x="1.5" y="1.5" width="13" height="13" /><path d="M5 5h6M8 5v6.5" /></>,
  undo: <path d="M6 4L2 8l4 4M2 8h7a4 4 0 014 4" />,
  redo: <path d="M10 4l4 4-4 4M14 8H7a4 4 0 00-4 4" />,
  delete: <path d="M3 4.5h10M6 4.5V2.5h4v2M4.5 4.5l.8 9.5h5.4l.8-9.5M7 7v4.5M9 7v4.5" />,
  labels: <path d="M2 4h9l3 4-3 4H2z" />,
  reset: <path d="M13 8a5 5 0 11-1.5-3.5M13 2v3h-3" />,
  help: <><circle cx="8" cy="8" r="6" /><path d="M6.5 6.5a1.5 1.5 0 113 .5c0 1-1.5 1.2-1.5 2.5M8 12h.01" /></>,
  // Toolbox + gesture glyphs (own drawings, same 16-grid stroke vocabulary).
  arrow: <path d="M4 2v11l3-2.6 2 4 2-1-2-3.9 4-.5z" />,
  dimension: <path d="M2 12h12M2 10v4M14 10v4M3 5.5h10M3 5.5l2-1.5M3 5.5l2 1.5M13 5.5l-2-1.5M13 5.5l-2 1.5" />,
  areaLabel: <><path d="M2 3h12v10H2z" /><path d="M5 7.5h6M5 10h3.5" /></>,
  stair: <path d="M2 14h3v-3h3V8h3V5h3V2" />,
  // Free form: a box, its top face lifted (the dashed corners above it), and the arrow of the pull.
  freeform: <><path d="M2.5 9.5L8 7l5.5 2.5L8 12z" /><path d="M2.5 9.5V12L8 14.5l5.5-2.5V9.5M8 12v2.5" /><path d="M8 9V1.5M6 3.5l2-2 2 2" /></>,
  // A tree seen from the side: crown over trunk.
  // A shade on its stem, with the light below it.
  lamp: <><path d="M5.5 2h5l2 5h-9zM8 7v7M5.5 14h5" /><path d="M10.5 7v2" /></>,
  plant: <><path d="M8 1.5a4 4 0 0 1 3.6 5.7A3 3 0 0 1 10.5 11h-5a3 3 0 0 1-1.1-3.8A4 4 0 0 1 8 1.5z" /><path d="M8 7v7.5M5.5 14.5h5" /></>,
  // An outline with tufts of grass in it.
  plantingArea: <><path d="M2 5l5-3 7 2-1 9-9 1z" /><path d="M6.5 10.5V7M6.5 10.5L5 8M6.5 10.5L8 8M10.5 9.5V6.5M10.5 9.5L9.5 7.5M10.5 9.5l1-2" /></>,
  place: <><rect x="5" y="5" width="6" height="6" /><path d="M8 1.5V4M8 12v2.5M1.5 8H4M12 8h2.5" /></>,
  refLine: <path d="M2 13l2.5-2.5M6 9l2.5-2.5M10 5l2.5-2.5" />,
  fill: <><path d="M3 3h10v10H3z" /><path d="M3 9l6-6M3 13l10-10M7 13l6-6M11 13l2-2" /></>,
  move: <path d="M8 2v12M2 8h12M8 2l-2 2M8 2l2 2M8 14l-2-2M8 14l2-2M2 8l2-2M2 8l2 2M14 8l-2-2M14 8l-2 2" />,
  rotate: <><path d="M3.5 4.5A5 5 0 1 1 3 9" /><path d="M3.5 1.5v3h3" /><circle cx="8" cy="8" r="0.8" /></>,
  mirror: <><path d="M8 1.5v13" strokeDasharray="2 1.5" /><path d="M2.5 5l3.5 3-3.5 3zM13.5 5L10 8l3.5 3z" /></>,
  fit: <><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" /><rect x="5.5" y="5.5" width="5" height="5" /></>,
  link: <><path d="M6.3 9.7l3.4-3.4" /><path d="M7.2 4.6l1.1-1.1a2.6 2.6 0 0 1 3.7 3.7l-1.1 1.1M8.8 11.4l-1.1 1.1a2.6 2.6 0 0 1-3.7-3.7l1.1-1.1" /></>,
  solidOp: <><rect x="1.5" y="1.5" width="8.5" height="8.5" rx="1" /><rect x="6" y="6" width="8.5" height="8.5" rx="1" strokeDasharray="1.8 1.4" /></>,
  info: <><circle cx="8" cy="8" r="6" /><path d="M8 7.2v3.6M8 5h.01" /></>,
  caretDown: <path d="M4.5 6.5L8 10l3.5-3.5" />,
  thickness: <path d="M3 2.5v11M13 2.5v11M5 8h6M5 8l1.6-1.6M5 8l1.6 1.6M11 8l-1.6-1.6M11 8l-1.6 1.6" />,
  height: <path d="M2.5 2.5h11M2.5 13.5h11M8 4.5v7M8 4.5L6.4 6.1M8 4.5l1.6 1.6M8 11.5l-1.6-1.6M8 11.5l1.6-1.6" />,
  justifyCenter: <><rect x="2" y="4.5" width="12" height="7" rx=".5" /><path d="M1 8h14" strokeDasharray="1.6 1.4" /></>,
  justifyLeft: <><rect x="2" y="3" width="12" height="7" rx=".5" /><path d="M1 10h14" strokeDasharray="1.6 1.4" /></>,
  justifyRight: <><rect x="2" y="6" width="12" height="7" rx=".5" /><path d="M1 6h14" strokeDasharray="1.6 1.4" /></>,
  inherit: <path d="M2 2.5h12M8 5v8M5.5 10.5L8 13l2.5-2.5" />,
  layers: <><path d="M8 2l6 3-6 3-6-3z" /><path d="M2 8l6 3 6-3M2 11l6 3 6-3" /></>,
  // Palette verbs (action palettes, 2026-11-14).
  pushPull: <path d="M3.5 2v12M7 8h7.5M7 8l2-2M7 8l2 2M14.5 8l-2-2M14.5 8l-2 2" />,
  nodeAdd: <><path d="M1.5 11.5h4.7M9.8 11.5h4.7" /><circle cx="8" cy="11.5" r="1.8" /><path d="M8 2v5M5.5 4.5h5" /></>,
  divide: <><path d="M1.5 10h13" /><path d="M5.8 7v6M10.2 7v6" /><path d="M1.5 7.5v5M14.5 7.5v5" /></>,
  glue: <><circle cx="8" cy="8" r="2" /><path d="M2 2l4 4M14 2l-4 4M8 10.5V14" /></>,
  door: <path d="M2 14h12M4.5 14V2.5h7V14M9 8.5h.01" />,
  window: <path d="M2.5 2.5h11v11h-11zM8 2.5v11M2.5 8h11" />,
  flipHinge: <><path d="M8 2v12" strokeDasharray="1.8 1.4" /><path d="M1.5 8h13M1.5 8l2-2M1.5 8l2 2M14.5 8l-2-2M14.5 8l-2 2" /></>,
  flipSwing: <><path d="M2 8h12" strokeDasharray="1.8 1.4" /><path d="M8 1.5v13M8 1.5l-2 2M8 1.5l2 2M8 14.5l-2-2M8 14.5l2-2" /></>,
  curve: <><path d="M3 12a6.5 6.5 0 0 1 10 0" /><circle cx="3" cy="12" r="1" /><circle cx="13" cy="12" r="1" /></>,
  straighten: <><path d="M3.5 8h9" /><circle cx="2.5" cy="8" r="1" /><circle cx="13.5" cy="8" r="1" /></>,
  areaAdd: <><path d="M2 6h8v8H2z" /><path d="M12.5 1.5v5M10 4h5" /></>,
  hole: <><rect x="2" y="2" width="12" height="12" rx="1" /><rect x="5.5" y="5.5" width="5" height="5" strokeDasharray="1.6 1.2" /></>,
  areaSubtract: <><path d="M2 6h8v8H2z" /><path d="M10 4h5" /></>,
  hide: <><path d="M1.5 8c2-3.3 4.2-4.5 6.5-4.5s4.5 1.2 6.5 4.5c-2 3.3-4.2 4.5-6.5 4.5S3.5 11.3 1.5 8z" /><path d="M3 13L13 3" /></>,
  show: <><path d="M1.5 8c2-3.3 4.2-4.5 6.5-4.5s4.5 1.2 6.5 4.5c-2 3.3-4.2 4.5-6.5 4.5S3.5 11.3 1.5 8z" /><circle cx="8" cy="8" r="1.8" /></>,
  fillet: <path d="M3 13.5v-5A5.5 5.5 0 0 1 8.5 3h5" />,
  // Batch 2 (edge, solid, selection, group, terrain, section line, dimension).
  tilt: <><path d="M2.5 13.5h11M4.5 13.5L9.5 3" /><path d="M9 13.5a4.5 4.5 0 0 0-1.7-3.5" /></>,
  open: <><path d="M9 2.5h4.5v11H9" /><path d="M2.5 8h7M7 5.5L9.5 8 7 10.5" /></>,
  ungroup: <><rect x="2" y="2" width="5" height="5" /><rect x="9" y="9" width="5" height="5" /><path d="M10.5 5.500l-5 5" strokeDasharray="1.6 1.4" /></>,
  unique: <><rect x="3" y="3" width="10" height="10" rx="1" /><path d="M7 6.5l1.3-1v5" /></>,
  unlink: <><path d="M7.2 4.6l1.1-1.1a2.6 2.6 0 0 1 3.7 3.7l-1.1 1.1M8.8 11.4l-1.1 1.1a2.6 2.6 0 0 1-3.7-3.7l1.1-1.1" /><path d="M2.5 2.500l2 2M11.5 11.500l2 2" /></>,
  cut: <><circle cx="4.5" cy="11.5" r="1.8" /><circle cx="11.5" cy="11.5" r="1.8" /><path d="M5.7 10.200L12 2.500M10.3 10.200L4 2.5" /></>,
  copy: <><path d="M5.5 3.500h-2v10h9v-10h-2" /><rect x="5.5" y="2" width="5" height="3" rx=".8" /></>,
  editText: <path d="M3 13l.8-3.2 7-7 2.4 2.4-7 7zM9.8 3.800l2.4 2.4" />,
  dimH: <path d="M2 8h12M2 5v6M14 5v6" />,
  dimV: <path d="M8 2v12M5 2h6M5 14h6" />,
  dimAligned: <path d="M3.5 12.500l9-9M2 11l3 3M11 2l3 3" />,
  alignParallel: <path d="M3 12.500l6-9M7 12.500l6-9" />,
  alignPerp: <path d="M2.5 13h11M8 13V3M8 10.500h2.500V13" />,
  linkParallel: <><path d="M2.5 5h11M2.5 11h11" /><path d="M8 5v6" strokeDasharray="1.6 1.4" /></>,
  linkRigid: <path d="M2.5 5h11M2.5 11h11M5.5 5v6M10.5 5v6" />,
  // Batch 3 (sheet drawings, command prompts).
  anchor: <><circle cx="8" cy="8" r="3" /><path d="M8 1.5V5M8 11v3.5M1.5 8H5M11 8h3.5" /></>,
  datum: <><path d="M1.5 10h13" strokeDasharray="2.2 1.6" /><path d="M3.5 10l2-3.5h-4z" /></>,
  check: <path d="M3 8.5l3.2 3.2L13 4.8" />,
  crop: <path d="M4.5 1.5v10h10M1.5 4.5h10v10" />,
  cropClear: <><path d="M4.5 1.5v10h10M1.5 4.5h10v10" /><path d="M2 14L14 2" strokeDasharray="1.8 1.4" /></>,
  moveSheet: <><path d="M2.5 2.5h7v11h-7z" /><path d="M11 8h4M13 6l2 2-2 2" /></>,
  parent: <path d="M3 3h10M8 13.5V6.5M5 9.5l3-3 3 3" />,
  swapEnds: <path d="M2.5 5.5h11M11 3l2.5 2.5L11 8M13.5 10.5h-11M5 8l-2.5 2.5L5 13" />,
  close: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
  // Profiles and structural members (v82): an I section, then that section run out level or upright.
  profile: <path d="M3.5 2.5h9v2H9v7h3.5v2h-9v-2H7v-7H3.5z" />,
  beam: <path d="M1.5 5h4M1.5 11h4M3.5 5v6M5.5 5h9M5.5 11h9M14.5 5v6" />,
  column: <path d="M4 2h8M4 14h8M6 2v12M10 2v12" />,
  room: <><path d="M2 2h12v12H2z" /><path d="M5 7h6M6 10h4" /></>,
  // Railing: a top rail on two posts with balusters between them.
  railing: <><path d="M2 4h12M3 4v10M13 4v10M2 12h12" /><path d="M6 4v8M8 4v8M10 4v8" /></>,
  // A hipped roof seen in plan: the eave outline, the ridge and the four hips.
  roof: <path d="M1.5 3.5h13v9h-13zM5.5 8h5M1.5 3.5l4 4.5-4 4.5M14.5 3.5l-4 4.5 4 4.5" />,
  // A gable end: the wall's triangle under two roof slopes.
  gable: <path d="M2.5 13.5h11v-6L8 2.5l-5.5 5zM1 8.5L8 2l7 6.5" />,
  // A downpipe: the gutter at the eave and the pipe down from it.
  downpipe: <path d="M2 3.5h12M3 3.5v2h7v-2M9 5.5v8.5M11 5.5v8.5" />,
  // A skylight: a pane on a roof slope.
  skylight: <path d="M1 12L8 3l7 9M5.5 9.5l3.5-4 2.5 3.2-3.5 4z" />,
  // Offset: a polyline and its parallel copy (dashed).
  offset: <><path d="M2 13V6l5-4h7" /><path d="M5 13V7.5L8.2 5H14" strokeDasharray="1.6 1.2" /></>,
  // 2D booleans: two overlapping squares, the kept area drawn solid.
  union: <path d="M2 2h8v4h4v8H6v-4H2z" />,
  subtract: <><path d="M2 2h8v4H6v4H2z" /><path d="M10 6h4v8H6v-4" strokeDasharray="1.6 1.2" /></>,
  intersect: <><path d="M6 6h4v4H6z" /><path d="M6 6V2h8v8h-4M10 10v4H2V6h4" strokeDasharray="1.6 1.2" /></>,
  // A sweep's rail: a curved path with its end stations.
  rail: <><path d="M2.5 12.5c3-1 3-8 6-9s4 4 5 5" /><path d="M1 11l3 3M12 9l3-1.5" /></>,
  // Trim walls to roof: a wall rising to meet the slope above it.
  wallTrim: <><path d="M1 7L8 1.5 15 7" /><path d="M4 14.5V6M12 14.5V6M4 14.5h8" /><path d="M8 13V7.5M6.5 9L8 7.5 9.5 9" /></>,
  // Release walls: the wall drops back to a flat top under the slope.
  wallRelease: <><path d="M1 7L8 1.5 15 7" /><path d="M4 14.5V9h8v5.5M4 14.5h8" /></>,
  // Site marks (v104): a stormwater pit (square with its diagonals) and a fall arrow.
  site: <path d="M2 9h6v5H2zM2 9l6 5M8 9l-6 5M9 3h5M12 1.5L14 3l-2 1.5" />,
  // A grid line between two bubbles.
  grid: <><circle cx="8" cy="3" r="2" /><circle cx="8" cy="13" r="2" /><path d="M8 5v1.5M8 8v.5M8 10v1" /></>,
  // A fence: posts and two rails.
  fence: <path d="M3 3v11M8 3v11M13 3v11M2 6h12M2 11h12" />,
  // A funnel: a schedule's filter.
  filter: <path d="M2 3h12L9.5 8.5v4.5l-3 1.5v-6z" />,
  duplicate: <><rect x="5" y="5" width="8.5" height="8.5" rx="1" /><path d="M3 10.5V3.5a1 1 0 0 1 1-1h6.5" /></>,
  save: <><path d="M3 2.5h8l2.5 2.5v8.5h-11z" /><path d="M5.5 2.5v3.5h5V2.5M5 13.5V9.5h6v4" /></>,
  // Display order (v106): the shaded square is the one that moves.
  toFront: <><path d="M2 2h8v4M2 2v8h4" /><rect x="6" y="6" width="8" height="8" fill="currentColor" /></>,
  toBack: <><path d="M2 2h8v4H6v4H2z" fill="currentColor" /><rect x="6" y="6" width="8" height="8" /></>,
  forward: <><rect x="2" y="6" width="7.5" height="7.5" /><path d="M12.5 10V2.5M10.5 4.5l2-2 2 2" /></>,
  backward: <><rect x="2" y="2.5" width="7.5" height="7.5" /><path d="M12.5 6v7.5M10.5 11.5l2 2 2-2" /></>,
};

export const Icon = ({ name, size = 14 }: { name?: string; size?: number }) => {
  if (!name || !(name in PATHS)) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[name as IconName]}
    </svg>
  );
};

/** Standard compact-button tooltip wrapper (native title; one convention). */
export const Tooltip = ({ label, children }: { label: string; children: ReactNode }) => (
  <span title={label} className="tooltip-wrap">
    {children}
  </span>
);
