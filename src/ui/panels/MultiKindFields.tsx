/**
 * The fields of each kind's own card that several selected elements can share
 * (Requests 3e2b0fff): four columns list their profile, material, height and so
 * on, as one column does. A field reads "Mixed" where the elements differ and
 * writes to every one of them in one undo step (`bulkEdit`).
 *
 * What places a single element (a position, an offset along a wall, a name) is
 * left out: it means nothing across several.
 */
import {
  AREA_CLASSES,
  DEFAULT_DIM_STYLE_ID,
  RAILING_TYPES,
  RAILING_TYPE_LABELS,
  basicStairBuilder,
  isFreeOpening,
  railingBalusterSpacing,
  railingInset,
  railingPostSpacing,
  readStairSeed,
  resolveHeight,
  roofPitch,
  slabTypeOf,
  stairHomeLevel,
  stairSite,
  stairTopLevel,
  variableFor,
  wallTypesOf,
  type AreaClass,
  type Extrusion,
  type Id,
  type LampKind,
  type OpeningKind,
  type RailingType,
  type RoomFinishes,
  type StairHeightFields,
} from '@core/index';
import { bulkEdit } from '@state/bulkEdit';
import { openingCardVariables, openingVariableLabel } from '@state/slices/openingTypes';
import { useStore } from '@state/store';
import { stairPanel } from '@ui/stairs/panels';
import { StairMaterialRows, stairMaterialSummary } from '@ui/stairs/StairMaterialRows';
import type { StairHeightPatch } from '@ui/stairs/StairHeightRows';
import { ProfilePicker } from './ProfilePicker';
import { SpeciesPicker } from './SpeciesPicker';
import { LAMP_KIND_OPTIONS } from './LampRows';
import { PlantingKindRow } from './kinds/PlantingAreaPanel';
import { CardinalPicker, DEFAULT_ANCHOR, StairGroup, StairTypeSelect, openingTypeOptions } from './ToolProperties';
import { AttrSelect, CheckAcross, MaterialAcross, NumberAcross, TextAcross, sharedKey, sharedNumber } from './multiFields';

const DEG = 180 / Math.PI;
const present = <T,>(x: T | undefined | null): x is T => x != null;

/** Select value of "the next storey above" (no `topLevelId` stored). */
const NEXT = '@next';

/** The height rows of stairs and columns (StairHeightRows) over several of them. */
const HeightsAcross = ({
  items,
  noun,
  onPatch,
}: {
  items: readonly (StairHeightFields & { id: Id })[];
  noun: string;
  onPatch: (patch: (id: Id) => StairHeightPatch) => void;
}) => {
  const model = useStore((s) => s.model);
  const tops = items.map((x) => stairTopLevel(model, x));
  const rise = new Map(items.map((x) => [x.id, stairSite(model, x).storeyRise]));
  const floor = Math.max(...items.map((x) => stairHomeLevel(model, x)?.elevation ?? -Infinity));
  // Storeys every one of them can reach: above the highest home storey.
  const above = Object.values(model.levels)
    .filter((l) => l.elevation > floor)
    .sort((a, b) => a.elevation - b.elevation);
  const link = sharedKey(
    items.map((x, i) => (!tops[i] ? '' : x.topLevelId === tops[i]!.id ? x.topLevelId : NEXT)),
    (v) => v,
  );
  // A shared top storey that is not above all of them still has to read as itself.
  const own = link.value && link.value !== NEXT && !above.some((l) => l.id === link.value) ? model.levels[link.value] : undefined;
  const heights = items.map((x) => rise.get(x.id) ?? null);
  return (
    <>
      <NumberAcross
        label="Base offset"
        unit="mm"
        value={sharedNumber(items, (x) => x.baseOffset ?? 0)}
        title={`Height of each ${noun}'s foot above its home storey`}
        onCommit={(v) => onPatch(() => ({ baseOffset: v }))}
      />
      <AttrSelect
        label="Top link"
        blank="Not linked"
        options={[
          ...(above.length || link.value === NEXT ? [{ id: NEXT, name: 'Storey above' }] : []),
          ...(own ? [{ id: own.id, name: own.name }] : []),
          ...above.map((l) => ({ id: l.id, name: l.name })),
        ]}
        {...link}
        onChange={(v) =>
          onPatch((id) => {
            if (v) return { topLinked: true, topLevelId: v === NEXT ? null : v };
            // Unlinking keeps the height each one has, so nothing moves.
            const h = rise.get(id);
            return { topLinked: false, ...(h != null && h > 0 ? { height: h } : {}) };
          })
        }
      />
      {tops.every(Boolean) && (
        <NumberAcross
          label="Top offset"
          unit="mm"
          value={sharedNumber(items, (x) => x.topOffset ?? 0)}
          title={`Height of each ${noun}'s top above its linked storey`}
          onCommit={(v) => onPatch(() => ({ topOffset: v }))}
        />
      )}
      {tops.every((t) => !t) && (
        <NumberAcross
          label="Height"
          unit="mm"
          min={1}
          value={heights.every(present) ? sharedNumber(heights as number[], (h) => h) : null}
          placeholder={heights.every((h) => h === null) ? (noun === 'stair' ? 'from risers' : '3000') : undefined}
          title={`From the foot to the top of each ${noun}`}
          onCommit={(v) => onPatch(() => ({ height: v }))}
        />
      )}
    </>
  );
};

/** Columns, or beams. */
export const StructuralFields = ({ ids, kind }: { ids: Id[]; kind: 'beam' | 'column' }) => {
  const model = useStore((s) => s.model);
  const update = useStore((s) => s.updateStructural);
  const items = ids.map((id) => model.structuralMembers?.[id]).filter(present);
  if (!items.length) return null;
  const all = (patch: Parameters<typeof update>[1]) => bulkEdit(ids, (id) => update(id, patch));
  const profile = sharedKey(
    items.map((x) => (x.sectionProfileId && model.sectionProfiles?.[x.sectionProfileId] ? x.sectionProfileId : '')),
    (v) => v,
  );
  const beams = items.flatMap((x) => (x.kind === 'beam' ? [x] : []));
  const columns = items.flatMap((x) => (x.kind === 'column' ? [x] : []));
  return (
    <>
      <ProfilePicker value={profile.value || null} mixed={profile.mixed} onChange={(id) => all({ sectionProfileId: id })} />
      <MaterialAcross values={items.map((x) => x.materialId)} onChange={(id) => all({ materialId: id })} />
      <CardinalPicker
        value={sharedNumber(items, (x) => x.anchor ?? DEFAULT_ANCHOR[kind])}
        fallback={DEFAULT_ANCHOR[kind]}
        onChange={(anchor) => all({ anchor })}
      />
      {kind === 'beam' ? (
        <NumberAcross
          label="Roll"
          unit="°"
          step={15}
          value={sharedNumber(beams, (x) => (x.roll ?? 0) * DEG)}
          title="Turn of the profile about the beam line"
          onCommit={(d) => all({ roll: d / DEG })}
        />
      ) : (
        <NumberAcross
          label="Rotation"
          unit="°"
          step={15}
          value={sharedNumber(columns, (x) => x.rotation * DEG)}
          title="Plan rotation of the profile"
          onCommit={(d) => all({ rotation: d / DEG })}
        />
      )}
      <CheckAcross
        label="Mirrored"
        title="Flip the profile across its vertical axis"
        values={items.map((x) => !!x.mirrored)}
        onChange={(mirrored) => all({ mirrored })}
      />
      {kind === 'beam' ? (
        <>
          <NumberAcross
            label="Start height"
            unit="mm"
            step={50}
            value={sharedNumber(beams, (x) => x.startZ)}
            title="Height of each beam line above its storey at its start"
            onCommit={(v) => all({ startZ: v })}
          />
          <NumberAcross
            label="End height"
            unit="mm"
            step={50}
            value={sharedNumber(beams, (x) => x.endZ)}
            title="Height of each beam line above its storey at its end"
            onCommit={(v) => all({ endZ: v })}
          />
        </>
      ) : (
        <HeightsAcross items={columns} noun="column" onPatch={(patch) => bulkEdit(ids, (id) => update(id, patch(id)))} />
      )}
    </>
  );
};

export const RoofFields = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const update = useStore((s) => s.updateRoof);
  const items = ids.map((id) => model.roofs?.[id]).filter(present);
  if (!items.length) return null;
  const all = (patch: Parameters<typeof update>[1]) => bulkEdit(ids, (id) => update(id, patch));
  // A roof whose pitch a parameter sets keeps it.
  const free = items.filter((r) => !(r.pitchParameterId && model.parameters?.[r.pitchParameterId]));
  return (
    <>
      <NumberAcross
        label="Pitch"
        unit="°"
        step={2.5}
        value={sharedNumber(items, (r) => roofPitch(model, r) * DEG)}
        disabled={!free.length}
        title={free.length < items.length ? 'A roof whose pitch is set by a parameter keeps it' : undefined}
        onCommit={(d) => bulkEdit(free.map((r) => r.id), (id) => update(id, { pitch: d / DEG }))}
      />
      <NumberAcross label="Plate height" unit="mm" step={50} value={sharedNumber(items, (r) => r.baseOffset)} title="Plate line above the storey" onCommit={(v) => all({ baseOffset: v })} />
      <NumberAcross label="Overhang" unit="mm" step={50} value={sharedNumber(items, (r) => r.overhang)} title="Eave overhang of pitched edges" onCommit={(v) => all({ overhang: v })} />
      <NumberAcross label="Verge overhang" unit="mm" step={50} value={sharedNumber(items, (r) => r.vergeOverhang ?? 0)} title="Overhang of gable edges" onCommit={(v) => all({ vergeOverhang: v })} />
      <NumberAcross label="Thickness" unit="mm" value={sharedNumber(items, (r) => r.thickness)} onCommit={(v) => all({ thickness: v })} />
      <MaterialAcross values={items.map((r) => r.materialId)} onChange={(id) => all({ materialId: id ?? undefined })} />
    </>
  );
};

export const RailingFields = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const update = useStore((s) => s.updateRailing);
  const items = ids.map((id) => model.railings?.[id]).filter(present);
  if (!items.length) return null;
  const all = (patch: Parameters<typeof update>[1]) => bulkEdit(ids, (id) => update(id, patch));
  return (
    <>
      <AttrSelect
        label="Type"
        options={RAILING_TYPES.map((t) => ({ id: t, name: RAILING_TYPE_LABELS[t] }))}
        {...sharedKey(items.map((r) => r.type), (t) => t)}
        onChange={(v) => all({ type: v as RailingType })}
      />
      <NumberAcross label="Height" unit="mm" value={sharedNumber(items, (r) => r.height)} onCommit={(v) => all({ height: v })} />
      {items.every((r) => r.type === 'balusters') && (
        <NumberAcross label="Balusters at" unit="mm" value={sharedNumber(items, railingBalusterSpacing)} title="Baluster centres" onCommit={(v) => all({ balusterSpacing: v })} />
      )}
      {items.every((r) => r.type !== 'solid') && (
        <NumberAcross label="Posts at most" unit="mm" step={100} value={sharedNumber(items, railingPostSpacing)} title="Largest distance between post centres" onCommit={(v) => all({ postSpacing: v })} />
      )}
      {items.every((r) => !!r.host) && (
        <NumberAcross label="Inset" unit="mm" value={sharedNumber(items, railingInset)} title="Distance inside the host's edge" onCommit={(v) => all({ inset: v })} />
      )}
      {items.every((r) => !r.host) && (
        <NumberAcross label="Base offset" unit="mm" value={sharedNumber(items, (r) => r.baseOffset ?? 0)} title="Floor under the railing above its storey" onCommit={(v) => all({ baseOffset: v })} />
      )}
      <MaterialAcross values={items.map((r) => r.materialId)} onChange={(id) => all({ materialId: id ?? undefined })} />
      {items.every((r) => r.type === 'glass') && (
        <MaterialAcross label="Glass" blank="Clear glass" values={items.map((r) => r.panelMaterialId)} onChange={(id) => all({ panelMaterialId: id ?? undefined })} />
      )}
    </>
  );
};

const FINISHES: readonly [keyof RoomFinishes, string][] = [
  ['floor', 'Floor'],
  ['walls', 'Walls'],
  ['ceiling', 'Ceiling'],
];

export const RoomFields = ({ ids }: { ids: Id[] }) => {
  const rooms = useStore((s) => s.model.rooms);
  const update = useStore((s) => s.updateRoom);
  const items = ids.map((id) => rooms?.[id]).filter(present);
  if (!items.length) return null;
  const all = (patch: Parameters<typeof update>[1]) => bulkEdit(ids, (id) => update(id, patch));
  return (
    <>
      <CheckAcross label="Fill" title="Light fill on plan" values={items.map((r) => r.fill !== false)} onChange={(fill) => all({ fill })} />
      {FINISHES.map(([key, label]) => (
        <TextAcross key={key} label={label} {...sharedKey(items.map((r) => r.finishes?.[key] ?? ''), (v) => v)} onCommit={(v) => all({ finishes: { [key]: v } })} />
      ))}
    </>
  );
};

export const StairFields = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const update = useStore((s) => s.updateStair);
  const updateParams = useStore((s) => s.updateStairParams);
  const updateBuilder = useStore((s) => s.updateStairBuilder);
  const items = ids.map((id) => model.stairs?.[id]).filter(present);
  // A stair this version cannot read shows no values of its own, alone or here.
  if (!items.length || items.some((x) => readStairSeed(x).status !== 'ok')) return null;
  const builder = sharedKey(items.map((x) => x.builder), (v) => v);
  // The flight's fields are one panel over one set of values: shown when the stairs match.
  const site = stairSite(model, items[0]);
  const same = new Set(items.map((x) => JSON.stringify([x.builder, x.params, stairSite(model, x).storeyRise]))).size === 1;
  const SeedPanel = same ? stairPanel(items[0].builder) : undefined;
  return (
    <>
      <HeightsAcross
        items={items}
        noun="stair"
        onPatch={(patch) =>
          bulkEdit(ids, (id) => {
            const { topLevelId, ...rest } = patch(id);
            update(id, topLevelId === undefined ? rest : { ...rest, topLevelId: topLevelId ?? undefined });
          })
        }
      />
      <CheckAcross
        label="Stairwell"
        title="Cut each stair's footprint out of every slab it passes through"
        values={items.map((x) => !!x.cutsSlabs)}
        onChange={(cutsSlabs) => bulkEdit(ids, (id) => update(id, { cutsSlabs }))}
      />
      {!builder.mixed && <StairTypeSelect value={builder.value || basicStairBuilder.id} onChange={(b) => bulkEdit(ids, (id) => updateBuilder(id, b))} />}
      {SeedPanel && <SeedPanel params={items[0].params} site={site} onChange={(patch) => bulkEdit(ids, (id) => updateParams(id, patch))} />}
      <StairGroup title="Materials" summary={stairMaterialSummary(model, items)}>
        <StairMaterialRows
          model={model}
          stairs={items}
          onChange={(having, materialsOf) =>
            bulkEdit(having.map((x) => x.id), (id) => update(id, { materials: materialsOf(model.stairs![id]) }))
          }
        />
      </StairGroup>
    </>
  );
};

export const FreeformFields = ({ ids }: { ids: Id[] }) => {
  const freeforms = useStore((s) => s.model.freeforms);
  const update = useStore((s) => s.updateFreeform);
  const items = ids.map((id) => freeforms?.[id]).filter(present);
  return <MaterialAcross values={items.map((x) => x.materialId)} onChange={(id) => bulkEdit(ids, (x) => update(x, { materialId: id }))} />;
};

export const PlantFields = ({ ids }: { ids: Id[] }) => {
  const plants = useStore((s) => s.model.plants);
  const update = useStore((s) => s.updatePlants);
  const items = ids.map((id) => plants?.[id]).filter(present);
  if (!items.length) return null;
  const species = sharedKey(items.map((p) => p.speciesId), (v) => v);
  return (
    <>
      <SpeciesPicker value={species.value || null} mixed={species.mixed} onChange={(speciesId) => update(ids, { speciesId })} />
      <NumberAcross label="Height" unit="mm" step={500} value={sharedNumber(items, (p) => p.height)} onCommit={(height) => update(ids, { height })} />
      <NumberAcross label="Spread" unit="mm" step={500} value={sharedNumber(items, (p) => p.spread)} onCommit={(spread) => update(ids, { spread })} />
      <AttrSelect label="Fill" blank="Default" options={[{ id: 'none', name: 'No fill' }]} {...sharedKey(items.map((p) => p.planFill ?? ''), (v) => v)} onChange={(v) => update(ids, { planFill: v === 'none' ? 'none' : undefined })} />
    </>
  );
};

export const PlantingAreaFields = ({ ids }: { ids: Id[] }) => {
  const areas = useStore((s) => s.model.plantingAreas);
  const update = useStore((s) => s.updatePlantingAreas);
  const items = ids.map((id) => areas?.[id]).filter(present);
  if (!items.length) return null;
  const kind = sharedKey(items.map((a) => a.kind), (v) => v);
  return <PlantingKindRow value={kind.mixed ? '' : items[0].kind} onChange={(k) => update(ids, { kind: k })} />;
};

export const LampFields = ({ ids }: { ids: Id[] }) => {
  const lamps = useStore((s) => s.model.lamps);
  const update = useStore((s) => s.updateLamps);
  const items = ids.map((id) => lamps?.[id]).filter(present);
  if (!items.length) return null;
  return (
    <>
      <CheckAcross label="On" values={items.map((l) => !l.off)} onChange={(on) => update(ids, { off: !on })} />
      <AttrSelect label="Kind" options={LAMP_KIND_OPTIONS} {...sharedKey(items.map((l) => l.kind), (v) => v)} onChange={(kind) => update(ids, { kind: kind as LampKind })} />
      <NumberAcross label="Height" unit="mm" step={100} value={sharedNumber(items, (l) => l.height)} onCommit={(height) => update(ids, { height })} />
      <NumberAcross label="Output" unit="lm" step={100} value={sharedNumber(items, (l) => l.output)} onCommit={(output) => update(ids, { output })} />
      <NumberAcross label="Temperature" unit="K" step={100} value={sharedNumber(items, (l) => l.temperature)} onCommit={(temperature) => update(ids, { temperature })} />
    </>
  );
};

/** Doors, or windows. */
export const OpeningFields = ({ ids, kind }: { ids: Id[]; kind: OpeningKind }) => {
  const model = useStore((s) => s.model);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const update = useStore((s) => s.updateOpenings);
  const setType = useStore((s) => s.setOpeningType);
  const setValue = useStore((s) => s.setOpeningValue);
  const items = ids.map((id) => model.openings?.[id]).filter(present);
  if (!items.length) return null;
  const anyFree = items.some(isFreeOpening);
  const typeKey = sharedKey(items.map((o) => o.typeId ?? ''), (v) => v);
  const type = typeKey.mixed || !typeKey.value ? undefined : model.openingTypes?.[typeKey.value];
  const heads = items.map((o) => o.headHeight ?? null);
  const toTop = heads.every((h) => h === null);
  return (
    <>
      <AttrSelect
        label="Type"
        // A free door or window is drawn by its type alone: it keeps one.
        blank={anyFree ? undefined : 'None'}
        options={openingTypeOptions({ spaces, spaceOrder }, model, kind)}
        {...typeKey}
        onChange={(v) => bulkEdit(ids, (id) => setType(id, v || null))}
      />
      {openingCardVariables(type).card.map((v) => (
        <NumberAcross
          key={v.id}
          label={openingVariableLabel(v)}
          unit={v.unit}
          step={v.unit === 'count' ? 1 : v.unit === 'deg' ? 5 : 10}
          value={sharedNumber(items, (o) => o.values?.[v.id] ?? v.value)}
          title={`Blank takes the type's ${openingVariableLabel(v)} (${v.value})`}
          onCommit={(x) => bulkEdit(ids, (id) => setValue(id, v.id, x))}
          onCommitEmpty={() => bulkEdit(ids, (id) => setValue(id, v.id, null))}
        />
      ))}
      <NumberAcross label="Width" unit="mm" min={1} value={sharedNumber(items, (o) => o.width)} onCommit={(v) => update(ids, { width: v })} />
      <NumberAcross label="Sill" unit="mm" step={50} value={sharedNumber(items, (o) => o.sillHeight ?? 0)} onCommit={(v) => update(ids, { sillHeight: v })} />
      <NumberAcross
        label="Head"
        unit="mm"
        step={50}
        value={heads.every(present) ? sharedNumber(heads as number[], (h) => h) : null}
        placeholder={toTop ? 'wall top' : undefined}
        title={anyFree ? undefined : 'Head height above the wall base; blank runs to the top of the wall'}
        onCommit={(v) => update(ids, { headHeight: v })}
        onCommitEmpty={anyFree ? undefined : () => update(ids, { headHeight: undefined })}
      />
    </>
  );
};

/** What solids share beside pen, fill, material and layer. */
export const SolidFields = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const setSlabType = useStore((s) => s.setExtrusionSlabType);
  const setHeight = useStore((s) => s.setExtrusionHeight);
  const setBase = useStore((s) => s.setExtrusionBaseOffset);
  const setArea = useStore((s) => s.setExtrusionAreaClass);
  const items = ids.map((id) => model.extrusions[id]).filter(present);
  const slabTypes = Object.values(model.slabTypes ?? {});
  // In an object, a variable can drive a member's height or its base.
  const tables = [model.variables, ...Object.values(model.groups).map((g) => g.variables)];
  const driven = (ex: Extrusion, target: 'memberHeight' | 'memberOffsetZ') => tables.some((t) => !!variableFor(t, target, ex.id));
  const freeBase = items.filter((ex) => !driven(ex, 'memberOffsetZ'));
  // A height something else sets stays: a build-up, a variable, a parameter, a footing's depth.
  const free = items.filter(
    (ex) =>
      !driven(ex, 'memberHeight') &&
      !slabTypeOf(model, ex) &&
      !variableFor(ex.variables, 'height') &&
      !(ex.heightParameterId && model.parameters[ex.heightParameterId]) &&
      ex.part !== 'footing',
  );
  if (!items.length) return null;
  return (
    <>
      {slabTypes.length > 0 && items.every((ex) => !ex.tilt && !ex.part) && (
        <AttrSelect
          label="Build-up"
          blank="None"
          options={slabTypes}
          {...sharedKey(items.map((ex) => slabTypeOf(model, ex)?.id ?? ''), (v) => v)}
          onChange={(v) => bulkEdit(ids, (id) => setSlabType(id, v || null))}
        />
      )}
      <NumberAcross
        label="Height"
        unit="mm"
        min={1}
        step={100}
        value={sharedNumber(items, (ex) => resolveHeight(model, ex))}
        disabled={!free.length}
        title={free.length < items.length ? 'A height set by a build-up, a variable, a parameter or a footing depth stays' : undefined}
        onCommit={(v) => bulkEdit(free.map((ex) => ex.id), (id) => setHeight(id, v))}
      />
      {items.every((ex) => ex.part !== 'ramp') && (
        <NumberAcross
          label="Base offset"
          unit="mm"
          step={50}
          value={sharedNumber(items, (ex) => ex.baseOffset ?? 0)}
          disabled={!freeBase.length}
          title={freeBase.length < items.length ? 'An offset set by a variable stays' : 'Bottom relative to the home storey (+ up, - down)'}
          onCommit={(v) => bulkEdit(freeBase.map((ex) => ex.id), (id) => setBase(id, v))}
        />
      )}
      <AttrSelect
        label="Area class"
        options={AREA_CLASSES.map((c) => ({ id: c, name: c }))}
        {...sharedKey(items.map((ex) => ex.areaClass ?? 'living'), (v) => v)}
        onChange={(v) => bulkEdit(ids, (id) => setArea(id, v as AreaClass))}
      />
    </>
  );
};

/** The wall type, above the wall's sizes. */
export const WallTypeField = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const setWallType = useStore((s) => s.setWallType);
  const types = wallTypesOf(model);
  if (!types.length) return null;
  return (
    <AttrSelect
      label="Type"
      blank="None"
      options={types.map((t) => ({ id: t.id, name: t.mark ? `${t.mark} ${t.name}` : t.name }))}
      {...sharedKey(ids, (id) => model.walls[id]?.wallTypeId ?? '')}
      onChange={(v) => setWallType(ids, v || null)}
    />
  );
};

export const WallBaseField = ({ ids }: { ids: Id[] }) => {
  const walls = useStore((s) => s.model.walls);
  const setBase = useStore((s) => s.setWallBaseOffset);
  return (
    <NumberAcross
      label="Base offset"
      unit="mm"
      step={50}
      value={sharedNumber(ids, (id) => walls[id]?.baseOffset ?? 0)}
      title="Bottom relative to the home storey (+ up, - down)"
      onCommit={(v) => bulkEdit(ids, (id) => setBase(id, v))}
    />
  );
};

export const DimensionFields = ({ ids }: { ids: Id[] }) => {
  const model = useStore((s) => s.model);
  const setStyle = useStore((s) => s.setDimensionStyle);
  const setLayer = useStore((s) => s.setDimensionLayer);
  const dims = ids.flatMap((id) => {
    const a = model.annotations[id];
    return a?.kind === 'dimension' ? [a] : [];
  });
  // The default style is the blank choice, stored or not.
  const styles = Object.values(model.dimStyles).filter((st) => st.id !== DEFAULT_DIM_STYLE_ID);
  return (
    <>
      {styles.length > 0 && (
        <AttrSelect
          label="Style"
          blank="Default"
          options={styles}
          {...sharedKey(dims.map((d) => (styles.some((st) => st.id === d.styleId) ? d.styleId! : '')), (v) => v)}
          onChange={(v) => bulkEdit(ids, (id) => setStyle(id, v || null))}
        />
      )}
      <AttrSelect
        label="Layer"
        blank="No layer"
        options={Object.values(model.layers)}
        {...sharedKey(dims.map((d) => d.layerId ?? ''), (v) => v)}
        onChange={(v) => bulkEdit(ids, (id) => setLayer(id, v || null))}
      />
    </>
  );
};
