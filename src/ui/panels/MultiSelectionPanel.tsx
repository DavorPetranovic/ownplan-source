/**
 * Grouped properties for a **multi-object (marquee) selection**.
 *
 * A box selection can gather many elements of many kinds at once. Rather than
 * the single-object editor, this lists one collapsed row per kind with its count
 * ("Walls 3"; open when only one kind is selected); expanding a row reveals the
 * properties shared by that kind, each applied to the whole group in one undo
 * step (a value that differs reads "Mixed"). Edges come from `selectedEdgeIds`, every other kind from
 * `multiSelection`. Rendered by {@link SelectionSettingsPanel} whenever a
 * multi-object selection is present.
 */
import { useStore } from '@state/store';
import type { SelectableKind } from '@state/store';
import { bulkEdit } from '@state/bulkEdit';
import {
  orderedLevels,
  orderedLayers,
  resolvePlaceableRefs,
  placeableLevelEls,
  placedUnitEls,
  levelScopeOf,
  statusOf,
  RENOVATION_STATUSES,
  LEVEL_0_ID,
  DEFAULT_TEXT_STYLE_ID,
  wallThickness,
  wallHeight,
  planDisplaySettable,
  type Id,
  type RenovationStatus,
  type WallJustification,
} from '@core/index';
import { RENO_LABELS } from './SelectionSettingsPanel';
import {
  DimensionFields,
  FreeformFields, LampFields, PlantFields, PlantingAreaFields,
  OpeningFields,
  RailingFields,
  RoofFields,
  RoomFields,
  SolidFields,
  StairFields,
  StructuralFields,
  WallBaseField,
  WallTypeField,
} from './MultiKindFields';
import { refExists } from './multiSummary';
import { AttrSelect, KindGroup, MIXED, NumberAcross, sharedKey, sharedNumber } from './multiFields';
import { PlanDisplayField } from './kinds/shared';

export const MultiSelectionPanel = () => {
  const model = useStore((s) => s.model);
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const multiSelection = useStore((s) => s.multiSelection);
  const assignSelectionPen = useStore((s) => s.assignSelectionPen);
  const assignSelectionLineType = useStore((s) => s.assignSelectionLineType);
  const assignSelectionMaterial = useStore((s) => s.assignSelectionMaterial);
  const assignSelectionFill = useStore((s) => s.assignSelectionFill);
  const assignSelectionLevel = useStore((s) => s.assignSelectionLevel);
  const assignSelectionLayer = useStore((s) => s.assignSelectionLayer);
  const assignSelectionTextStyle = useStore((s) => s.assignSelectionTextStyle);
  const assignSelectionTextSpace = useStore((s) => s.assignSelectionTextSpace);
  const setSelectionLevelSpan = useStore((s) => s.setSelectionLevelSpan);
  const setSelectionAllLevels = useStore((s) => s.setSelectionAllLevels);
  const openStoreyVisibility = useStore((s) => s.openStoreyVisibility);
  const assignSelectionRenovation = useStore((s) => s.assignSelectionRenovation);
  const updateStructural = useStore((s) => s.updateStructural);
  const setWallThickness = useStore((s) => s.setWallThickness);
  const setWallHeight = useStore((s) => s.setWallHeight);
  const setWallJustification = useStore((s) => s.setWallJustification);

  // An undo can leave a reference to an element that is gone.
  const live = multiSelection.filter((r) => refExists(model, r));
  const idsOfKind = (kind: SelectableKind): Id[] => live.filter((r) => r.kind === kind).map((r) => r.id);
  const extrusionIds = idsOfKind('extrusion');
  const wallIds = idsOfKind('wall');
  const terrainIds = idsOfKind('terrain');
  const groupIds = idsOfKind('group');
  const fillIds = idsOfKind('filledRegion').filter((id) => !!model.filledRegions[id]);
  const textIds = idsOfKind('annotation').filter((id) => model.annotations[id]?.kind === 'text');
  const dimensionIds = idsOfKind('annotation').filter((id) => model.annotations[id]?.kind === 'dimension');
  const edgeIds = selectedEdgeIds.filter((id) => !!model.edges[id]);
  // A typed wall takes its thickness from its type (v96), a linked one from its parameter: a shared edit leaves both.
  const freeWalls = wallIds.filter((id) => {
    const w = model.walls[id];
    return !w.wallTypeId && !(w.thicknessParameterId && model.parameters[w.thicknessParameterId]);
  });

  const pens = Object.values(model.pens);
  const lineTypes = Object.values(model.lineTypes);
  const materials = Object.values(model.materials);
  const fills = Object.values(model.fills);
  const layers = orderedLayers(model);
  const levels = orderedLevels(model);
  // An object or revolve editor has no storeys of its own (Dev Notes
  // 5beb54bf): the storey fields stay off there.
  const onDefinition = useStore(
    (s) => !!s.spaces[s.activeSpaceId]?.object || !!s.spaces[s.activeSpaceId]?.revolve || !!s.spaces[s.activeSpaceId]?.profile,
  );
  const textStyles = Object.values(model.textStyles);
  // A region in a revolve editor is a profile to revolve: a height or an offset drives nothing there.
  const onRevolve = useStore((s) => !!s.spaces[s.activeSpaceId]?.revolve);

  // Storey scope spans every placeable kind, so it is one selection-wide control
  // (not per-kind): the actions resolve the whole marquee selection themselves.
  const refs = resolvePlaceableRefs(model, { edgeIds, multi: live });
  const placeableEls = placeableLevelEls(model, refs);
  const scopeSet = new Set(placeableEls.map(levelScopeOf));
  const sharedScope = scopeSet.size === 1 ? [...scopeSet][0] : null;

  // Renovation status is selection-wide too, and reaches further than the storey
  // controls: every annotation kind + filled regions carry one.
  const renoValues: RenovationStatus[] = [
    ...refs.extrusionIds.map((id) => statusOf(model.extrusions[id])),
    ...refs.wallIds.map((id) => statusOf(model.walls[id])),
    ...refs.terrainIds.map((id) => statusOf(model.terrains[id])),
    ...refs.groupIds.map((id) => statusOf(model.groups[id])),
    ...refs.openPathIds.map((id) => statusOf(model.profiles[id])),
    ...idsOfKind('annotation').map((id) => statusOf(model.annotations[id])),
    ...idsOfKind('filledRegion').map((id) => statusOf(model.filledRegions[id])),
    ...refs.revolveIds.map((id) => statusOf(model.revolves[id])),
    ...refs.importedModelIds.map((id) => statusOf(model.importedModels[id])),
    ...placedUnitEls(model, refs).map((el) => statusOf(el)),
  ];

  // Placed kinds: the fields their own card shares, then the layer and the home storey.
  type Placed = { levelId?: Id; layerId?: Id };
  const structuralOf = (kind: 'beam' | 'column') => idsOfKind('structural').filter((id) => model.structuralMembers?.[id]?.kind === kind);
  const openingsOf = (kind: 'door' | 'window') => idsOfKind('opening').filter((id) => model.openings?.[id]?.kind === kind);
  const of = (kind: SelectableKind, table: Record<Id, Placed> | undefined): Id[] => idsOfKind(kind).filter((id) => !!table?.[id]);
  const placed: { title: string; kind: SelectableKind; ids: Id[]; table: Record<Id, Placed> | undefined; fields?: JSX.Element }[] = [
    { title: 'Revolves', kind: 'revolve', ids: of('revolve', model.revolves), table: model.revolves },
    { title: 'Imported models', kind: 'importedModel', ids: of('importedModel', model.importedModels), table: model.importedModels },
    { title: 'Stairs', kind: 'stair', ids: of('stair', model.stairs), table: model.stairs, fields: <StairFields ids={of('stair', model.stairs)} /> },
    { title: 'Columns', kind: 'structural', ids: structuralOf('column'), table: model.structuralMembers, fields: <StructuralFields ids={structuralOf('column')} kind="column" /> },
    { title: 'Beams', kind: 'structural', ids: structuralOf('beam'), table: model.structuralMembers, fields: <StructuralFields ids={structuralOf('beam')} kind="beam" /> },
    { title: 'Rooms', kind: 'room', ids: of('room', model.rooms), table: model.rooms, fields: <RoomFields ids={of('room', model.rooms)} /> },
    { title: 'Roofs', kind: 'roof', ids: of('roof', model.roofs), table: model.roofs, fields: <RoofFields ids={of('roof', model.roofs)} /> },
    { title: 'Railings', kind: 'railing', ids: of('railing', model.railings), table: model.railings, fields: <RailingFields ids={of('railing', model.railings)} /> },
    { title: 'Free forms', kind: 'freeform', ids: of('freeform', model.freeforms), table: model.freeforms, fields: <FreeformFields ids={of('freeform', model.freeforms)} /> },
    { title: 'Plants', kind: 'plant', ids: of('plant', model.plants), table: model.plants, fields: <PlantFields ids={of('plant', model.plants)} /> },
    { title: 'Planting areas', kind: 'plantingArea', ids: of('plantingArea', model.plantingAreas), table: model.plantingAreas, fields: <PlantingAreaFields ids={of('plantingArea', model.plantingAreas)} /> },
    { title: 'Lamps', kind: 'lamp', ids: of('lamp', model.lamps), table: model.lamps, fields: <LampFields ids={of('lamp', model.lamps)} /> },
  ];
  // One kind alone opens at once: its fields are what the selection was made for.
  const sole =
    [edgeIds, extrusionIds, wallIds, terrainIds, groupIds, fillIds, textIds, dimensionIds, openingsOf('door'), openingsOf('window'), ...placed.map((p) => p.ids)]
      .filter((ids) => ids.length > 0).length === 1;
  const group = (title: string, count: number) => ({ title, count, defaultOpen: sole });
  // Plan display (v105, v108) is selection-wide too: every selected element that carries it.
  const planDisplayIds = live.map((r) => r.id).filter((id) => planDisplaySettable(model, id));
  const renoSet = new Set(renoValues);
  const sharedReno = renoSet.size === 1 ? [...renoSet][0] : null;

  // Reusable shared-attribute fields (each scoped to one kind's ids).
  const penField = (ids: Id[], get: (id: Id) => Id | undefined, only: SelectableKind) => {
    const sk = sharedKey(ids, (id) => get(id) ?? '');
    return <AttrSelect label="Pen" blank="Default" options={pens} value={sk.value} mixed={sk.mixed} onChange={(v) => assignSelectionPen(v || null, only)} />;
  };
  const lineTypeField = (ids: Id[], get: (id: Id) => Id | undefined, only: SelectableKind) => {
    const sk = sharedKey(ids, (id) => get(id) ?? '');
    return <AttrSelect label="Line Type" blank="Default (solid)" options={lineTypes} value={sk.value} mixed={sk.mixed} onChange={(v) => assignSelectionLineType(v || null, only)} />;
  };
  const materialField = (ids: Id[], get: (id: Id) => Id | undefined, only: SelectableKind) => {
    const sk = sharedKey(ids, (id) => get(id) ?? '');
    return <AttrSelect label="Material" blank="Default" options={materials} value={sk.value} mixed={sk.mixed} onChange={(v) => assignSelectionMaterial(v || null, only)} />;
  };
  const fillField = (ids: Id[], get: (id: Id) => Id | undefined, only: SelectableKind) => {
    const sk = sharedKey(ids, (id) => get(id) ?? '');
    return <AttrSelect label="Fill" blank="No fill" options={fills} value={sk.value} mixed={sk.mixed} onChange={(v) => assignSelectionFill(v || null, only)} />;
  };
  const layerField = (ids: Id[], get: (id: Id) => Id | undefined, only: SelectableKind) => {
    const sk = sharedKey(ids, (id) => get(id) ?? '');
    return <AttrSelect label="Layer" blank="No layer" options={layers} value={sk.value} mixed={sk.mixed} onChange={(v) => assignSelectionLayer(v || null, only)} />;
  };
  const levelField = (ids: Id[], get: (id: Id) => Id, only: SelectableKind) => {
    if (onDefinition) return null;
    const sk = sharedKey(ids, get);
    return <AttrSelect label="Level" options={levels} value={sk.value} mixed={sk.mixed} onChange={(v) => assignSelectionLevel(v, only)} />;
  };

  return (
    <>
      {renoValues.length > 0 && (
        <section className="panel-section">
          <div className="panel-section-body prop-card">
            <AttrSelect
              label="Renovation"
              options={RENOVATION_STATUSES.map((s) => ({ id: s, name: RENO_LABELS[s] }))}
              value={sharedReno ?? ''}
              mixed={sharedReno === null}
              onChange={(v) => assignSelectionRenovation(v as RenovationStatus)}
            />
          </div>
        </section>
      )}

      {placeableEls.length > 0 && !onDefinition && (
        <section className="panel-section">
          <div className="panel-section-body prop-card">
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
            {sharedScope === 'range' && (
              <label className="settings-field">
                <span />
                <button type="button" className="settings-subaction" onClick={openStoreyVisibility}>
                  Edit reach…
                </button>
              </label>
            )}
          </div>
        </section>
      )}

      {planDisplayIds.length > 0 && !onDefinition && (
        <section className="panel-section">
          <div className="panel-section-body prop-card">
            <PlanDisplayField ids={planDisplayIds} />
          </div>
        </section>
      )}

      {edgeIds.length > 0 && (
        <KindGroup {...group('Edges', edgeIds.length)}>
          {penField(edgeIds, (id) => model.edges[id]?.penId, 'edge')}
          {lineTypeField(edgeIds, (id) => model.edges[id]?.lineTypeId, 'edge')}
        </KindGroup>
      )}

      {extrusionIds.length > 0 && (
        <KindGroup {...group('Solids', extrusionIds.length)}>
          {!onRevolve && <SolidFields ids={extrusionIds} />}
          {penField(extrusionIds, (id) => model.extrusions[id]?.penId, 'extrusion')}
          {lineTypeField(extrusionIds, (id) => model.extrusions[id]?.lineTypeId, 'extrusion')}
          {materialField(extrusionIds, (id) => model.extrusions[id]?.materialId, 'extrusion')}
          {fillField(extrusionIds, (id) => model.extrusions[id]?.fillId, 'extrusion')}
          {layerField(extrusionIds, (id) => model.extrusions[id]?.layerId, 'extrusion')}
          {levelField(extrusionIds, (id) => model.extrusions[id]?.levelId ?? LEVEL_0_ID, 'extrusion')}
        </KindGroup>
      )}

      {wallIds.length > 0 && (
        <KindGroup {...group('Walls', wallIds.length)}>
          <WallTypeField ids={wallIds} />
          <NumberAcross
            label="Thickness"
            min={1}
            value={sharedNumber(wallIds, (id) => (model.walls[id] ? wallThickness(model, model.walls[id]) : 0))}
            disabled={!freeWalls.length}
            title={freeWalls.length < wallIds.length ? 'A thickness set by a wall type or a parameter stays' : undefined}
            onCommit={(v) => setWallThickness(freeWalls, v)}
          />
          <NumberAcross
            label="Height"
            min={1}
            value={sharedNumber(wallIds, (id) => (model.walls[id] ? wallHeight(model, model.walls[id]) : 0))}
            onCommit={(v) => setWallHeight(wallIds, v)}
          />
          <AttrSelect
            label="Justify"
            options={[
              { id: 'center', name: 'Center' },
              { id: 'left', name: 'Left' },
              { id: 'right', name: 'Right' },
            ]}
            {...sharedKey(wallIds, (id) => model.walls[id]?.justification ?? 'center')}
            onChange={(v) => setWallJustification(wallIds, v as WallJustification)}
          />
          <WallBaseField ids={wallIds} />
          {penField(wallIds, (id) => model.walls[id]?.penId, 'wall')}
          {lineTypeField(wallIds, (id) => model.walls[id]?.lineTypeId, 'wall')}
          {materialField(wallIds, (id) => model.walls[id]?.materialId, 'wall')}
          {fillField(wallIds, (id) => model.walls[id]?.fillId, 'wall')}
          {layerField(wallIds, (id) => model.walls[id]?.layerId, 'wall')}
          {levelField(wallIds, (id) => model.walls[id]?.levelId ?? LEVEL_0_ID, 'wall')}
        </KindGroup>
      )}

      {terrainIds.length > 0 && (
        <KindGroup {...group('Terrains', terrainIds.length)}>
          {penField(terrainIds, (id) => model.terrains[id]?.penId, 'terrain')}
          {lineTypeField(terrainIds, (id) => model.terrains[id]?.lineTypeId, 'terrain')}
          {materialField(terrainIds, (id) => model.terrains[id]?.materialId, 'terrain')}
          {fillField(terrainIds, (id) => model.terrains[id]?.fillId, 'terrain')}
          {layerField(terrainIds, (id) => model.terrains[id]?.layerId, 'terrain')}
          {levelField(terrainIds, (id) => model.terrains[id]?.levelId ?? LEVEL_0_ID, 'terrain')}
        </KindGroup>
      )}

      {groupIds.length > 0 && (
        <KindGroup {...group('Groups', groupIds.length)}>
          {layerField(groupIds, (id) => model.groups[id]?.layerId, 'group')}
          {levelField(groupIds, (id) => model.groups[id]?.levelId ?? LEVEL_0_ID, 'group')}
        </KindGroup>
      )}

      {placed.map(({ title, kind, ids, table, fields }) => {
        if (!ids.length) return null;
        // Beams and columns are one kind to the bulk setters: with both held, each group writes its own ids.
        const ownOnly = kind === 'structural';
        const layer = sharedKey(ids, (id) => table?.[id]?.layerId ?? '');
        const level = sharedKey(ids, (id) => table?.[id]?.levelId ?? LEVEL_0_ID);
        return (
          <KindGroup key={title} {...group(title, ids.length)}>
            {fields}
            {ownOnly ? (
              <>
                <AttrSelect label="Layer" blank="No layer" options={layers} {...layer} onChange={(v) => bulkEdit(ids, (id) => updateStructural(id, { layerId: v || null }))} />
                {!onDefinition && <AttrSelect label="Level" options={levels} {...level} onChange={(v) => bulkEdit(ids, (id) => updateStructural(id, { levelId: v }))} />}
              </>
            ) : (
              <>
                {layerField(ids, (id) => table?.[id]?.layerId, kind)}
                {/* A railing on a stair or a slab takes its host's storey. */}
                {!(kind === 'railing' && ids.some((id) => !!model.railings?.[id]?.host)) &&
                  levelField(ids, (id) => table?.[id]?.levelId ?? LEVEL_0_ID, kind)}
              </>
            )}
          </KindGroup>
        );
      })}

      {(['door', 'window'] as const).map((kind) => {
        const ids = openingsOf(kind);
        return ids.length > 0 ? (
          <KindGroup key={kind} {...group(kind === 'door' ? 'Doors' : 'Windows', ids.length)}>
            <OpeningFields ids={ids} kind={kind} />
          </KindGroup>
        ) : null;
      })}

      {fillIds.length > 0 && (
        <KindGroup {...group('Fills', fillIds.length)}>
          {fillField(fillIds, (id) => model.filledRegions[id]?.fillId, 'filledRegion')}
          {layerField(fillIds, (id) => model.filledRegions[id]?.layerId, 'filledRegion')}
          {levelField(fillIds, (id) => model.filledRegions[id]?.levelId ?? LEVEL_0_ID, 'filledRegion')}
        </KindGroup>
      )}

      {dimensionIds.length > 0 && (
        <KindGroup {...group('Dimensions', dimensionIds.length)}>
          <DimensionFields ids={dimensionIds} />
        </KindGroup>
      )}

      {textIds.length > 0 && (
        <KindGroup {...group('Text', textIds.length)}>
          <AttrSelect
            label="Style"
            options={textStyles}
            {...sharedKey(textIds, (id) => {
              const a = model.annotations[id];
              return a?.kind === 'text' ? a.styleId ?? DEFAULT_TEXT_STYLE_ID : DEFAULT_TEXT_STYLE_ID;
            })}
            onChange={(v) => assignSelectionTextStyle(v || DEFAULT_TEXT_STYLE_ID)}
          />
          <AttrSelect
            label="Size in"
            options={[
              { id: 'model', name: 'Model (constant size)' },
              { id: 'paper', name: 'Paper (by scale)' },
            ]}
            {...sharedKey(textIds, (id) => {
              const a = model.annotations[id];
              return a?.kind === 'text' ? a.space ?? 'model' : 'model';
            })}
            onChange={(v) => assignSelectionTextSpace(v === 'paper' ? 'paper' : 'model')}
          />
        </KindGroup>
      )}
    </>
  );
};
