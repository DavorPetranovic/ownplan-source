/**
 * Left-hand **properties** panel: the editable settings of whatever is selected.
 * This is the home for *properties* (pen, level, storeys, layer, height,
 * material, name, link distance); *actions* (move, open, ungroup, delete, …)
 * live on the floating contextual palette instead. With a multi-selection it
 * shows only the settings the elements have in **common**, each applied to the
 * whole selection at once; a value that differs reads "Mixed".
 *
 * Since G35 this file draws only what every kind shares (the header, the
 * Position and Display cards' shared fields, the empty / tool / rail / sheet
 * states). Each selected unit kind's own fields come from its panel in the
 * selection table's UI half (`src/ui/selection/kindPanels.ts`), one slot at a
 * time (see `./kinds/types.ts`).
 *
 * Always present (toggle from Window ▸ Selection Settings) so it doesn't pop in
 * and out as the selection changes; it shows an empty state when nothing's
 * selected. Modeless — it never changes the active tool.
 */
import type { ReactNode } from 'react';
import { useStore } from '@state/store';
import {
  resolveSelectionTargets,
  resolvePlaceableRefs,
  placeableLevelEls,
  levelScopeOf,
  orderedLevels,
  orderedLayers,
  statusOf,
  LEVEL_0_ID,
  type Id,
  type RenovationStatus,
} from '@core/index';
import { selectedUnits, type SelectionRecord, type UnitKind } from '@state/selectionTable';
import { KIND_PANELS, NAME_ORDER, PANEL_ORDER, SUMMARY_ORDER } from '@ui/selection/kindPanels';
import { MultiSelectionPanel } from './MultiSelectionPanel';
import { SheetProperties } from './SheetProperties';
import { DocRail, railItemLive, railItemWord, useRailFollowsFocus } from './DocRail';
import { PropCard } from './PropCard';
import { multiSummary } from './multiSummary';
import { ToolProperties, activeCreateTool, createToolWord } from './ToolProperties';
import { RENO_LABELS, RenoOptions } from './kinds/shared';
import { FilletCard, filletOfEdges } from './kinds/FilletCard';
import type { PanelCtx, PanelSlot } from './kinds/types';
import { freeformSelectedFace } from '@state/slices/freeformTool';
import { freeformSelectedEdge } from '@state/slices/freeformEdge';

export { RENO_LABELS };

const MIXED = '— Mixed —';


/** Collapse a set of values to the single shared one, or `null` when they differ. */
const shared = <T,>(values: Iterable<T>): T | null => {
  const set = new Set(values);
  return set.size === 1 ? [...set][0] : null;
};

/** The filled unit slots as one stable string, so the panel re-renders only when they change. */
const unitsKey = (s: Parameters<typeof selectedUnits>[0]): string =>
  selectedUnits(s)
    .map((u) => `${u.kind}\u0000${u.id}`)
    .join('\u0001');

const parseUnits = (key: string): SelectionRecord[] =>
  key
    ? key.split('\u0001').map((part) => {
        const [kind, id] = part.split('\u0000');
        return { kind: kind as UnitKind, id };
      })
    : [];

export const SelectionSettingsPanel = () => {
  const model = useStore((s) => s.model);
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const multiSelection = useStore((s) => s.multiSelection);
  const activeSheetId = useStore((s) => s.activeSheetId);
  const selectedDrawing = useStore((s) => s.selectedDrawing);
  const selectedVertex = useStore((s) => s.selectedVertex);
  // The documentation record the rail follows (UI-40): a Navigator row, or a crumb.
  const railItem = useStore((s) => (railItemLive(s, s.railItem) ? s.railItem : null));
  // A view or sheet in the rail follows the focused tile (it never describes a tile left behind).
  useRailFollowsFocus();
  const units = parseUnits(useStore(unitsKey));
  // A creating tool that is armed shows what it will make (nothing is selected then).
  const createTool = useStore(activeCreateTool);
  const assignPenToSelection = useStore((s) => s.assignPenToSelection);
  const assignLineTypeToSelection = useStore((s) => s.assignLineTypeToSelection);
  const assignFillToSelection = useStore((s) => s.assignFillToSelection);
  const assignSelectionToLevel = useStore((s) => s.assignSelectionToLevel);
  const assignSelectionRenovation = useStore((s) => s.assignSelectionRenovation);
  const setSelectionLevelSpan = useStore((s) => s.setSelectionLevelSpan);
  const setSelectionAllLevels = useStore((s) => s.setSelectionAllLevels);
  const openStoreyVisibility = useStore((s) => s.openStoreyVisibility);
  const assignLayerToSelection = useStore((s) => s.assignLayerToSelection);
  // Inside a revolve editor, variables are model-scoped (local to the whole
  // revolve, listed in the editor's navigator): regions and links BIND to them
  // here rather than owning them. In EITHER editor (revolve or object) a
  // link's / fillet's driving variable is model-scoped.
  const isRevolveSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);
  const isObjectSpace = useStore((s) => !!s.spaces[s.activeSpaceId]?.object);
  const isEditorSpace = isRevolveSpace || isObjectSpace;
  const freeformFace = useStore(freeformSelectedFace);
  // Two numbers, so the panel re-renders only when the selected edge changes.
  const edgeA = useStore((s) => freeformSelectedEdge(s)?.a ?? null);
  const edgeB = useStore((s) => freeformSelectedEdge(s)?.b ?? null);
  const freeformEdge = edgeA !== null && edgeB !== null ? ([edgeA, edgeB] as const) : null;
  const ctx: PanelCtx = { isRevolveSpace, isEditorSpace, freeformFace, freeformEdge };

  const idOf = (kind: UnitKind): Id | null => units.find((u) => u.kind === kind)?.id ?? null;
  const selectedExtrusionId = idOf('extrusion');
  const selectedTerrainId = idOf('terrain');
  const targets = resolveSelectionTargets(model, {
    edgeIds: selectedEdgeIds,
    extrusionId: selectedExtrusionId,
    terrainId: selectedTerrainId,
  });
  // The elements the shared fields read (null when the slot is empty or the element is gone).
  const groupId = idOf('group');
  const group = groupId ? model.groups[groupId] : null;
  const wallId = idOf('wall');
  const wall = wallId ? model.walls[wallId] : null;
  const annoId = idOf('annotation');
  const annoSel = annoId ? model.annotations[annoId] : null;
  const textAnno = annoSel && annoSel.kind === 'text' ? annoSel : null;
  const filledRegionId = idOf('filledRegion');
  const filledRegion = filledRegionId ? model.filledRegions[filledRegionId] : null;
  const fillet = filletOfEdges(model, selectedEdgeIds);

  // A single solid (however picked) gets its own panel: by its face, or as the
  // only solid its selected edges belong to.
  const soleSolidId =
    targets.extrusionIds.length === 1 && targets.openPathIds.length === 0 && targets.terrainIds.length === 0 && !group
      ? targets.extrusionIds[0]
      : null;
  // The kinds whose panels draw: every filled slot (the face slot gives way to
  // the sole solid, which edges can pick too), in panel order.
  const panelUnits: SelectionRecord[] = [
    ...units.filter((u) => u.kind !== 'extrusion'),
    ...(soleSolidId ? [{ kind: 'extrusion' as const, id: soleSolidId }] : []),
  ].sort((a, b) => PANEL_ORDER.indexOf(a.kind) - PANEL_ORDER.indexOf(b.kind));
  const slotsOf = (u: SelectionRecord): readonly PanelSlot[] => KIND_PANELS[u.kind]?.slots(model, u.id, ctx) ?? [];
  const slotUnits = (slot: PanelSlot): SelectionRecord[] => panelUnits.filter((u) => slotsOf(u).includes(slot));
  const renderSlot = (slot: PanelSlot): ReactNode[] =>
    slotUnits(slot).map((u) => {
      const Panel = KIND_PANELS[u.kind]!.Panel;
      return <Panel key={`${slot}:${u.kind}:${u.id}`} id={u.id} slot={slot} ctx={ctx} />;
    });

  const hasGeometry = selectedEdgeIds.length > 0 || selectedExtrusionId !== null;
  const levelBearing =
    targets.extrusionIds.length + targets.openPathIds.length + targets.terrainIds.length > 0 || group !== null || textAnno !== null;
  // Shared plan Fill across the fillable selection: solids, closed polylines,
  // walls, and terrain surfaces — set via the same `assignFillToSelection` the
  // Fills window uses. (Terrain material regions are sub-elements: palette only.)
  const fillValues: (Id | undefined)[] = [];
  for (const id of targets.extrusionIds) fillValues.push(model.extrusions[id]?.fillId);
  for (const id of targets.openPathIds) {
    const p = model.profiles[id];
    if (p?.closed) fillValues.push(p.fillId);
  }
  for (const id of targets.terrainIds) fillValues.push(model.terrains[id]?.fillId);
  if (wall) fillValues.push(wall.fillId);
  const hasFillable = fillValues.length > 0;
  const sharedFill = hasFillable ? shared(fillValues) : null;

  // The header summary: solids and polylines from the resolved targets, then
  // one piece per selected unit kind (its panel says how it reads).
  const summary: string[] = [];
  if (targets.extrusionIds.length) summary.push(`${targets.extrusionIds.length} solid${targets.extrusionIds.length > 1 ? 's' : ''}`);
  if (targets.openPathIds.length) summary.push(`${targets.openPathIds.length} polyline${targets.openPathIds.length > 1 ? 's' : ''}`);
  for (const kind of SUMMARY_ORDER)
    for (const u of units) {
      if (u.kind !== kind) continue;
      const piece = KIND_PANELS[kind]?.summary(model, u.id);
      if (piece) summary.push(piece);
    }
  if (selectedVertex) summary.push('1 vertex');
  if (summary.length === 0 && selectedEdgeIds.length)
    summary.push(`${selectedEdgeIds.length} edge${selectedEdgeIds.length > 1 ? 's' : ''}`);

  // Something to edit: geometry, a vertex, or a unit whose panel reads it.
  const anything =
    hasGeometry || selectedVertex !== null || units.some((u) => !!KIND_PANELS[u.kind]?.summary(model, u.id));

  // Shared pen across all selected geometry (an undefined penId = the default pen).
  const penValues: (Id | undefined)[] = [];
  for (const id of selectedEdgeIds) penValues.push(model.edges[id]?.penId);
  if (selectedExtrusionId) penValues.push(model.extrusions[selectedExtrusionId]?.penId);
  const sharedPen = hasGeometry ? shared(penValues) : null;

  // Shared line type — an independent element attribute (undefined = "Default",
  // i.e. inherit → solid). Mirrors the pen control, applied to the same geometry.
  const lineTypeValues: (Id | undefined)[] = [];
  for (const id of selectedEdgeIds) lineTypeValues.push(model.edges[id]?.lineTypeId);
  if (selectedExtrusionId) lineTypeValues.push(model.extrusions[selectedExtrusionId]?.lineTypeId);
  const sharedLineType = hasGeometry ? shared(lineTypeValues) : null;
  const allLineTypeDefault = lineTypeValues.every((t) => t === undefined);

  // Shared level across everything a storey can own.
  const levelValues: Id[] = [];
  for (const id of targets.extrusionIds) levelValues.push(model.extrusions[id]?.levelId ?? LEVEL_0_ID);
  for (const id of targets.openPathIds) levelValues.push(model.profiles[id]?.levelId ?? LEVEL_0_ID);
  for (const id of targets.terrainIds) levelValues.push(model.terrains[id]?.levelId ?? LEVEL_0_ID);
  if (group) levelValues.push(group.levelId ?? LEVEL_0_ID);
  if (textAnno) levelValues.push(textAnno.levelId ?? LEVEL_0_ID);
  const sharedLevel = shared(levelValues);

  // Storey reach (home / all / range) across every placeable in the selection —
  // solids, walls, terrains, groups, open paths, and filled regions alike.
  const placeableEls = placeableLevelEls(
    model,
    resolvePlaceableRefs(model, {
      edgeIds: selectedEdgeIds,
      extrusionId: selectedExtrusionId,
      revolveId: idOf('revolve'),
      terrainId: selectedTerrainId,
      wallId,
      groupId,
      annotationId: annoId,
      filledRegionId,
      importedModelId: idOf('importedModel'),
    }),
  );
  const hasPlaceables = placeableEls.length > 0;

  // Shared renovation status across everything that carries one — the placeables
  // PLUS every annotation kind and filled regions (unlike levels/layers).
  const renoValues: RenovationStatus[] = [
    ...targets.extrusionIds.map((id) => statusOf(model.extrusions[id])),
    ...targets.openPathIds.map((id) => statusOf(model.profiles[id])),
    ...targets.terrainIds.map((id) => statusOf(model.terrains[id])),
  ];
  if (wall) renoValues.push(statusOf(wall));
  if (group) renoValues.push(statusOf(group));
  if (annoSel) renoValues.push(statusOf(annoSel));
  if (filledRegion) renoValues.push(statusOf(filledRegion));
  const renoBearing = renoValues.length > 0;
  const sharedReno = shared(renoValues);
  // A legacy text note (no storey fields) behaves as all-storeys — show it that
  // way rather than the literal 'home' its absent fields would read as.
  const legacyText = textAnno && textAnno.levelId == null && textAnno.levelSpan == null && textAnno.allLevels == null;
  const sharedScope = shared(placeableEls.map((el) => (legacyText && el === textAnno ? 'all' : levelScopeOf(el))));

  // Layer is a property of every geometry kind (solids, polylines, filled
  // regions, walls, top-level or inside a group), so it gets a shared control.
  const layerValues: (Id | undefined)[] = [];
  for (const id of targets.extrusionIds) layerValues.push(model.extrusions[id]?.layerId);
  for (const id of targets.openPathIds) layerValues.push(model.profiles[id]?.layerId);
  for (const id of targets.terrainIds) layerValues.push(model.terrains[id]?.layerId);
  if (wall) layerValues.push(wall.layerId);
  if (group) layerValues.push(group.layerId);
  if (filledRegion) layerValues.push(filledRegion.layerId);
  const hasLayerable = layerValues.length > 0;
  const sharedLayer = hasLayerable ? shared(layerValues) : null;

  // A marquee can select many whole objects at once → the grouped editor below.
  const isMulti = multiSelection.length > 0;

  const levels = orderedLevels(model);
  const pens = Object.values(model.pens);
  const lineTypes = Object.values(model.lineTypes);
  const fills = Object.values(model.fills);
  const layers = orderedLayers(model);

  // Option 8 (a card per group): with one element selected, its name sits in
  // the header and its fields in cards on a grey rail. A multi-selection, an
  // open sheet and a record picked in the Navigator draw as cards too; only
  // the empty state keeps the plain layout.
  // The Object tool keeps its card up over the instance it has just placed
  // (the instance is selected), so the next one is a click away.
  const toolCard = !isMulti && (createTool === 'object' || !anything) ? createTool : null;
  const cards = isMulti || anything || !!railItem || !!activeSheetId || !!toolCard;
  const nameUnit = isMulti
    ? null
    : NAME_ORDER.map((kind) => panelUnits.find((u) => u.kind === kind && slotsOf(u).includes('name'))).find(Boolean) ?? null;
  const NamePanel = nameUnit ? KIND_PANELS[nameUnit.kind]!.Panel : null;
  const nameInput: ReactNode = nameUnit && NamePanel ? <NamePanel id={nameUnit.id} slot="name" ctx={ctx} /> : null;

  return (
    <aside className={cards ? 'settings-panel prop-cards' : 'settings-panel'}>
      <div className={cards ? 'settings-head prop-head' : 'settings-head'}>
        {cards && nameInput ? nameInput : <strong>Properties</strong>}
        <span className="muted small">
          {(isMulti ? multiSummary(model, selectedEdgeIds, multiSelection) : summary).join(' · ') ||
            (toolCard
              ? createToolWord(toolCard)
              : railItem
              ? railItemWord(railItem)
              : activeSheetId
                ? selectedDrawing
                  ? '1 drawing'
                  : 'sheet'
                : 'nothing selected')}
        </span>
      </div>

      {isMulti && <MultiSelectionPanel />}
      {!isMulti && (
        <>
      {/* An open sheet with nothing selected shows the LAYOUT's properties
          (name, master, size, placed drawings). */}
      {toolCard && <ToolProperties />}
      {!anything && !toolCard && railItem && <DocRail item={railItem} />}
      {!anything && !toolCard && !railItem && activeSheetId && <SheetProperties />}
      {!anything && !toolCard && !railItem && !activeSheetId && <p className="muted small">Select an element to edit its properties.</p>}

      {renderSlot('head')}
      {fillet && <FilletCard filletId={fillet.id} ctx={ctx} />}

      {/* Position: where the element sits vertically and which storeys show it.
          Placement-scoped properties (level, storeys, renovation, layer) are
          hidden inside a revolve editor: a drawn region is section stock, and
          those belong to the placed Revolve as a whole. The storey fields are
          hidden in an object editor too: a definition has no storeys, its
          placed instance takes the storey it is placed on. */}
      <PropCard title="Position" icon="height">
        {renderSlot('position')}
        {levelBearing && !isEditorSpace && (
          <label className="settings-field">
            <span>Level</span>
            <select value={sharedLevel ?? '__mixed__'} onChange={(e) => assignSelectionToLevel(e.target.value)}>
              {sharedLevel === null && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              {levels.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {hasPlaceables && !isEditorSpace && (
          <label className="settings-field">
            <span>Storeys</span>
            <select
              value={sharedScope ?? '__mixed__'}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'home') setSelectionLevelSpan(0, 0);
                else if (v === 'all') setSelectionAllLevels(true);
                else {
                  if (sharedScope !== 'range') setSelectionLevelSpan(1, 0);
                  openStoreyVisibility();
                }
              }}
            >
              {sharedScope === null && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              <option value="home">Home only</option>
              <option value="all">All storeys</option>
              <option value="range">Range…</option>
            </select>
          </label>
        )}
        {hasPlaceables && !isEditorSpace && sharedScope === 'range' && (
          <label className="settings-field">
            <span />
            <button type="button" className="settings-subaction" onClick={openStoreyVisibility}>
              Edit reach…
            </button>
          </label>
        )}
      </PropCard>

      {renderSlot('afterPosition')}

      {/* Display: how the element draws (pen, line type, phase, layer, fill, material). */}
      <PropCard title="Display" icon="layers">
        {hasGeometry && (
          <label className="settings-field">
            <span>Pen</span>
            <select
              value={sharedPen ?? (penValues.every((p) => p === undefined) ? '' : '__mixed__')}
              onChange={(e) => assignPenToSelection(e.target.value || null)}
            >
              {sharedPen === null && !penValues.every((p) => p === undefined) && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              <option value="">Default</option>
              {pens.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {hasGeometry && (
          <label className="settings-field">
            <span>Line Type</span>
            <select
              value={sharedLineType ?? (allLineTypeDefault ? '' : '__mixed__')}
              onChange={(e) => assignLineTypeToSelection(e.target.value || null)}
            >
              {sharedLineType === null && !allLineTypeDefault && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              <option value="">Default (solid)</option>
              {lineTypes.map((lt) => (
                <option key={lt.id} value={lt.id}>
                  {lt.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {renderSlot('displayLead')}
        {renoBearing && !isRevolveSpace && (
          <label className="settings-field">
            <span>Renovation</span>
            <select
              value={sharedReno ?? '__mixed__'}
              onChange={(e) => assignSelectionRenovation(e.target.value as RenovationStatus)}
            >
              {sharedReno === null && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              <RenoOptions />
            </select>
          </label>
        )}
        {hasLayerable && !isRevolveSpace && (
          <label className="settings-field">
            <span>Layer</span>
            <select
              value={sharedLayer === null ? '__mixed__' : sharedLayer ?? ''}
              title="Organizational layer — hiding the layer hides this element (a group member carries its own layer)"
              onChange={(e) => assignLayerToSelection(e.target.value || null)}
            >
              {sharedLayer === null && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              <option value="">No layer</option>
              {layers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {hasFillable && (
          <label className="settings-field">
            <span>Fill</span>
            <select
              value={sharedFill === null ? '__mixed__' : sharedFill ?? ''}
              onChange={(e) => assignFillToSelection(e.target.value || null)}
            >
              {sharedFill === null && (
                <option value="__mixed__" disabled>
                  {MIXED}
                </option>
              )}
              <option value="">No fill</option>
              {fills.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {renderSlot('displayTail')}
      </PropCard>

      {renderSlot('tail')}

      {/* Destructive actions close the panel — after every property, including
          the shared Storeys/Layer controls, so the reading order isn't broken.
          (The wrapping div keeps .settings-subaction's flex-grow from filling
          the panel's leftover height — dev-note bug.) */}
      {renderSlot('actions')}
        </>
      )}
    </aside>
  );
};
