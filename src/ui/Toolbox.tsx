/**
 * Toolbox: the vertical tool column docked at the left edge of the work area,
 * in the arrangement BIM users expect — Select / Design / Document groups, one
 * icon + short label per tool. Every button renders a registry command
 * (`CommandButton`), so the toolbox, the Design / Document menus, the command
 * palette and the shortcuts all run the same descriptors.
 *
 * The Design group swaps with the editing context (the group header names it):
 *   • a terrain open for editing offers its own content tools
 *     (Contour / Spot height / Material region);
 *   • a revolve editor offers the profile tools plus Place Revolve;
 *   • an object editor offers the tools that build an object (Dev Note
 *     2026-11-13): solids, guide lines, datums, the solid verbs. Its Document
 *     group keeps Dimension and Measure only;
 *   • a free form open for editing offers Free Form (a face drawn on it) and
 *     Push/Pull Face.
 * Elsewhere the Document group is constant; tools that don't apply in a context
 * grey out through their command's `enabled` predicate.
 */
import { useStore } from '@state/store';
import { CommandButton } from '@ui/commands';

const SELECT_TOOLS = ['select.arrow'];

const DESIGN_TOOLS = [
  'draw.wall',
  'model.door',
  'model.window',
  'draw.polygon',
  'draw.region',
  'draw.terrain',
  'model.stair',
  'model.railing',
  'model.beam',
  'model.column',
  'model.room',
  'model.roof',
  'model.freeform',
  'model.lamp',
  'model.site',
  'model.plant',
  'model.plantingArea',
  'model.grid',
  'insert.place',
  'draw.section',
  'draw.elevations',
  'draw.interiorElevation',
];
const TERRAIN_TOOLS = ['draw.contour', 'draw.spot', 'draw.region'];
const REVOLVE_TOOLS = ['draw.polygon', 'draw.polyline', 'solid.placeRevolve'];
const OBJECT_TOOLS = [
  'draw.polygon',
  'draw.polyline',
  'draw.referenceLine',
  'model.datum',
  'solid.revolve',
  'solid.sweep',
  'solid.loft',
];
/** Inside a free form open for editing: draw a face on it, push or pull a face, move an edge. */
const FREEFORM_TOOLS = ['model.freeform', 'model.freeformPushPull', 'model.freeformPushPullDistance', 'model.freeformMoveEdge'];
const OBJECT_DOCUMENT_TOOLS = ['draw.dimension', 'view.measure'];

const DOCUMENT_TOOLS = [
  'draw.dimension',
  'draw.text',
  'draw.textBox',
  'draw.areaLabel',
  'draw.fillRegion',
  'draw.polyline',
  'draw.referenceLine',
  'view.measure',
];

/** Every tool the toolbox can show, in any editing context. */
export const TOOLBOX_TOOL_IDS = [
  ...new Set([
    ...SELECT_TOOLS,
    ...DESIGN_TOOLS,
    ...TERRAIN_TOOLS,
    ...REVOLVE_TOOLS,
    ...OBJECT_TOOLS,
    ...FREEFORM_TOOLS,
    ...OBJECT_DOCUMENT_TOOLS,
    ...DOCUMENT_TOOLS,
  ]),
];

const ToolGroup = ({ title, ids }: { title: string; ids: string[] }) => (
  <div className="toolbox-group">
    <div className="toolbox-group-title">{title}</div>
    {ids.map((id) => (
      <CommandButton key={id} commandId={id} className="toolbox-btn" />
    ))}
  </div>
);

export const Toolbox = () => {
  const inTerrain = useStore((s) => s.activeTerrainId !== null);
  const inRevolve = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);
  const inObject = useStore((s) => !!s.spaces[s.activeSpaceId]?.object);
  const inFreeform = useStore((s) => s.freeformEditId !== null);
  const design = inRevolve ? REVOLVE_TOOLS : inObject ? OBJECT_TOOLS : inTerrain ? TERRAIN_TOOLS : inFreeform ? FREEFORM_TOOLS : DESIGN_TOOLS;
  const designTitle = inRevolve ? 'Revolve' : inObject ? 'Object' : inTerrain ? 'Terrain' : inFreeform ? 'Free form' : 'Design';
  // A tool promoted into the context group is not repeated below it.
  const document = (inObject ? OBJECT_DOCUMENT_TOOLS : DOCUMENT_TOOLS).filter((id) => !design.includes(id));
  return (
    <nav className="toolbox" aria-label="Toolbox">
      <ToolGroup title="Select" ids={SELECT_TOOLS} />
      <ToolGroup title={designTitle} ids={design} />
      <ToolGroup title="Document" ids={document} />
    </nav>
  );
};
