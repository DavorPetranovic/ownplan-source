/**
 * Properties of what a creating tool makes next, and of a selected door,
 * window or stair (Dev Notes 9527f046, a50dc1c7, 9c5a7b97: values belong in
 * Properties; the floating palettes hold verbs only).
 *
 *  - `ToolProperties`: while a creating tool is armed and nothing is selected,
 *    the values the next element is created with (`toolDefaults`), editable
 *    before the first click. Every card ends with the basics the element
 *    carries: its layer, and the renovation status new elements are stamped
 *    with (the status bar's "New elements"). A door or window in a wall has
 *    neither (its wall does); with Host None (v118) it stands free and has both.
 *  - `OpeningProperties` / `StairProperties`: the values of the selected
 *    element. An edit the model refuses (an opening wider than its run) changes
 *    nothing and the notice says why; the field re-syncs from the model.
 *
 * A stair's plan style (a `StairStyle` resource, edited in Options > Stair
 * Styles) is no part of the seed: the selected stair picks it beside its layer
 * and the armed tool keeps its own in `toolDefaults.stairDisplay`.
 *
 * A stair's settings are its SEED (builder + params, v78). The armed tool and
 * a placed stair each hold one, and both cards show it through the same panel,
 * the one its builder registers in `ui/stairs/panels.ts`; nothing here knows a
 * builder's fields.
 */
import type { ReactNode } from 'react';
import { useStore, type AppState, type ToolDefaults } from '@state/store';
import {
  basicStairBuilder,
  carryStairSeed,
  halfStairBuilder,
  quarterStairBuilder,
  stringerCountText,
  stringerStairBuilder,
  stairBuilders,
  readStairSeed,
  resolveStair,
  stairHomeLevel,
  stairRiserHeights,
  stairSite,
  stairTopLevel,
  orderedLayers,
  RENOVATION_STATUSES,
  DEFAULT_DIM_STYLE_ID,
  DEFAULT_TEXT_STYLE_ID,
  DEFAULT_STAIR_STYLE_ID,
  CARDINAL_GRID,
  DEFAULT_BEAM_ANCHOR,
  DEFAULT_COLUMN_ANCHOR,
  resolveSectionProfile,
  openingHostFrame,
  isFreeOpening,
  orderedLevels,
  wallTypesOf,
  wallTypeThickness,
  type SceneModel,
  type Variable,
  type OpeningKind,
  type RenovationStatus,
  type WallJustification,
  type SiteMarkKind,
  SITE_MARK_KINDS,
} from '@core/index';
import { siteToolSizeKey } from '@state/slices/siteMarks';
import { ProfilePicker } from './ProfilePicker';
import { PlantToolCard } from './PlantToolCard';
import { LampToolCard } from './LampToolCard';
import { PlantingAreaToolCard } from './PlantingAreaToolCard';
import { RoofToolRows } from './RoofProperties';
import { stairPanel } from '@ui/stairs/panels';
import { StairHeightRows } from '@ui/stairs/StairHeightRows';
import { BasicBuildRows, TurnBuildRows } from '@ui/stairs/BasicBuildRows';
import { StairMaterialRows, stairMaterialSummary } from '@ui/stairs/StairMaterialRows';
import { StringerBuildRows } from '@ui/stairs/StringerStairPanel';
import { stairEditable, stairEditorTiles } from '@state/slices/stairEdit';
import { DEFAULT_OPENING_HEAD, toolStairHeightFields } from '@state/slices/toolDefaults';
import { openingCardVariables, openingRangeWarning, openingValueAsDrawn, openingVariableLabel } from '@state/slices/openingTypes';
import { catalogIdOfOption, catalogTypeOptions, catalogUpdateOfOption } from '@state/slices/openingCatalog/slice';
import { objectCatalogByCategory } from '@state/slices/objectCatalog';
import { Icon } from '../Icon';
import { PropCard } from './PropCard';
import { NumberInput } from '../NumberInput';
import { Checks, Num } from './PropNum';
import { OpeningSpecFields, TextRow } from './OpeningScheduleFields';

/** The tools that create an element and show a card. */
export type CreateTool =
  | 'wall'
  | 'slab'
  | 'door'
  | 'window'
  | 'stair'
  | 'beam'
  | 'column'
  | 'roof'
  | 'polyline'
  | 'reference'
  | 'fill'
  | 'mesh'
  | 'dimension'
  | 'text'
  | 'section'
  | 'object'
  | 'site'
  | 'freeform'
  | 'plant'
  | 'plantingArea'
  | 'lamp';

/** The creating tool that is armed, or null. */
export const activeCreateTool = (s: AppState): CreateTool | null => {
  if (s.placePanelOpen) return 'object';
  if (s.sectionTool) return 'section';
  if (s.openingTool) return s.openingTool.kind;
  if (s.stairTool) return 'stair';
  if (s.structuralTool) return s.structuralTool.kind;
  if (s.siteTool) return 'site';
  if (s.plantTool) return 'plant';
  if (s.lampTool) return 'lamp';
  if (s.roofTool) return 'roof';
  if (s.freeformTool) return 'freeform';
  if (s.annoDim) return 'dimension';
  if (s.textTool && !s.textTool.editingId) return 'text';
  const d = s.draw;
  if (!d) return null;
  if (d.mode === 'wall') return 'wall';
  if (d.mode === 'region') return s.spaces[s.activeSpaceId]?.revolve ? null : 'slab';
  if (d.mode === 'polyline') return d.construction ? 'reference' : 'polyline';
  if (d.mode === 'filledRegion') return 'fill';
  if (d.mode === 'plantingArea') return 'plantingArea';
  if (d.mode === 'terrain') return 'mesh';
  if (d.mode === 'textBox' && !d.textBoxTarget) return 'text'; // a new text box: the note's values
  return null;
};

const TOOL_WORD: Record<CreateTool, string> = {
  wall: 'wall',
  slab: 'slab',
  door: 'door',
  window: 'window',
  stair: 'stair',
  beam: 'beam',
  column: 'column',
  roof: 'roof',
  polyline: 'polyline',
  reference: 'reference line',
  fill: 'fill',
  mesh: 'mesh',
  dimension: 'dimension',
  text: 'text',
  section: 'section',
  object: 'object',
  site: 'site mark',
  freeform: 'free form',
  plant: 'plant',
  plantingArea: 'planting area',
  lamp: 'lamp',
};

/** "new wall" etc., for the panel header. */
export const createToolWord = (kind: CreateTool): string => `new ${TOOL_WORD[kind]}`;

const RENO_LABELS: Record<RenovationStatus, string> = {
  existing: 'Existing',
  demolition: 'Demolition',
  proposed: 'Proposed',
};

/**
 * One select row over a resource table; '' is the `none` option. `groups`
 * follow the options as labelled option groups (choices that are not a
 * current value, such as the door and window catalog).
 */
const Pick = ({
  label,
  value,
  none,
  options,
  groups,
  onChange,
  title,
}: {
  label: string;
  value: string | null;
  none: string;
  options: { id: string; name: string }[];
  groups?: { label: string; options: { id: string; name: string }[] }[];
  onChange: (id: string | null) => void;
  title?: string;
}) => (
  <label className="settings-field" title={title}>
    <span>{label}</span>
    <select
      aria-label={label}
      // A resource deleted since it was picked reads as none.
      value={value && options.some((o) => o.id === value) ? value : ''}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">{none}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
      {groups
        ?.filter((g) => g.options.length > 0)
        .map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </optgroup>
        ))}
    </select>
  </label>
);

/** The basics every new element takes: its layer and its renovation status. */
const Basics = () => {
  const model = useStore((s) => s.model);
  const layerId = useStore((s) => s.toolDefaults.common.layerId);
  const set = useStore((s) => s.setToolDefaults);
  const working = useStore((s) => s.workingRenovationStatus);
  const setWorking = useStore((s) => s.setWorkingRenovationStatus);
  return (
    <>
      <Pick label="Layer" value={layerId} none="No layer" options={orderedLayers(model)} onChange={(id) => set('common', { layerId: id })} />
      <label className="settings-field">
        <span>Renovation</span>
        <select aria-label="Renovation" value={working} onChange={(e) => setWorking(e.target.value as RenovationStatus)}>
          {RENOVATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {RENO_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
    </>
  );
};

/**
 * The plan display the next placed object or revolve starts with (v108,
 * Dev Note 54795db2; also new sweeps, lofts and imported models). An object
 * that draws its own plan symbol takes none.
 */
const NewPlanDisplay = () => {
  const value = useStore((s) => s.toolDefaults.common.planDisplay);
  const set = useStore((s) => s.setToolDefaults);
  return (
    <label className="settings-field">
      <span>Plan display</span>
      <select
        aria-label="Plan display"
        value={value}
        title="How a floor plan draws the next placed object: Projection draws it whole, Cut cuts it with the plan"
        onChange={(e) => set('common', { planDisplay: e.target.value as ToolDefaults['common']['planDisplay'] })}
      >
        <option value="follow">Follow plan</option>
        <option value="cut">Cut</option>
        <option value="projection">Projection</option>
      </select>
    </label>
  );
};

/** The stair styles a stair can pick; the built-in one is the select's first entry (`defaultStairStyleName`). */
const stairStyleOptions = (model: SceneModel): { id: string; name: string }[] =>
  Object.values(model.stairStyles ?? {}).filter((st) => st.id !== DEFAULT_STAIR_STYLE_ID);

/** The built-in style under the name it carries in the Stair Styles window (it can be renamed there). */
const defaultStairStyleName = (model: SceneModel): string => model.stairStyles?.[DEFAULT_STAIR_STYLE_ID]?.name || 'Default';

const STAIR_STYLE_TITLE = 'How the stair draws on plan: break line, pens, line types, arrow';

/** The stair builder a stair is made with: straight, L, U or on stringers. */
export const StairTypeSelect = ({ value, onChange }: { value: string; onChange: (builderId: string) => void }) => (
  <label className="settings-field" title="Straight flight, a flight that turns at a landing or on winders, or open treads on steel stringers">
    <span>Type</span>
    <select aria-label="Stair type" value={value} onChange={(e) => onChange(e.target.value)}>
      {stairBuilders().map((b) => (
        <option key={b.id} value={b.id}>
          {b.label}
        </option>
      ))}
    </select>
  </label>
);

const card = (title: string, icon: string, children: ReactNode) => (
  <PropCard title={title} icon={icon}>
    {children}
  </PropCard>
);

const JUSTIFICATIONS: { value: WallJustification; label: string; icon: string }[] = [
  { value: 'center', label: 'Center', icon: 'justifyCenter' },
  { value: 'left', label: 'Left', icon: 'justifyLeft' },
  { value: 'right', label: 'Right', icon: 'justifyRight' },
];

const EMPTY_REFS = {
  edgeIds: [],
  extrusionIds: [],
  revolveIds: [],
  wallIds: [],
  terrainIds: [],
  groupIds: [],
  annotationIds: [],
  filledRegionIds: [],
};

/**
 * The Object tool's card (Dev Note 33840ea1: it had a panel of its own beside
 * Properties). Every defined object, plain or revolve: a click drops an
 * instance and hangs it on the cursor through the shared Move, its base on the
 * object's own origin; the next click in the plan places it. The tool stays
 * armed, so the card stays up for the next one.
 */
/** A category as the Object card heads its group ('fixture' -> 'Fixtures'). */
const CATEGORY_LABELS: Record<string, string> = {
  fixture: 'Fixtures',
  furniture: 'Furniture',
  fitting: 'Fittings',
  landscape: 'Landscape',
  structure: 'Structure',
};
const categoryLabel = (c: string): string => CATEGORY_LABELS[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

const ObjectToolCard = () => {
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  // Types built from the object catalog are listed under their category below.
  const editors = spaceOrder.filter(
    (sid) => (spaces[sid]?.object && !(spaces[sid].object!.catalog && !spaces[sid].object!.host)) || spaces[sid]?.revolve,
  );
  const catalog = objectCatalogByCategory();
  const startPlantTool = useStore((s) => s.startPlantTool);
  // A catalog entry: build its type when the project has none, drop a copy on
  // the cursor like any object; a wall-mount one hosts on the wall it lands on.
  const placeCatalog = (id: string) => {
    const s = useStore.getState();
    const gid = s.placeCatalogObject(id);
    if (!gid) return;
    s.startMoveGroup(gid);
    s.setMoveBase([0, 0]);
  };
  const place = (sid: string) => {
    const s = useStore.getState();
    const isObject = !!spaces[sid]?.object;
    const id = isObject ? s.placeObject(sid) : s.placeRevolve(sid);
    if (!id) return; // refused: the notice says why
    if (isObject) s.startMoveGroup(id);
    else s.startSelectionMove({ ...EMPTY_REFS, revolveIds: [id] });
    s.setMoveBase([0, 0]);
  };
  return (
    <PropCard title="New object" icon="place">
      {editors.length === 0 && catalog.length === 0 && <p className="muted small">No objects defined yet. Create one with Design ▸ New Object.</p>}
      {editors.map((sid) => (
        <button key={sid} className="nav-row place-row" onClick={() => place(sid)} title={`Place ${spaces[sid].name}: click in the plan to drop it`}>
          <Icon name={spaces[sid].object ? 'place' : 'mesh'} size={14} />
          <span className="place-row-name">{spaces[sid].name}</span>
        </button>
      ))}
      {catalog.map((g) => (
        <details key={g.category} className="place-group">
          <summary>{categoryLabel(g.category)}</summary>
          {/* Trees and shrubs are plants: the Plant tool places them. */}
          {g.category === 'landscape' ? (
            <button className="nav-row place-row" onClick={startPlantTool} title="Place a tree, shrub or low plant">
              <Icon name="plant" size={14} />
              <span className="place-row-name">Plant</span>
            </button>
          ) : (
            g.defs.map((d) => (
              <button key={d.id} className="nav-row place-row" onClick={() => placeCatalog(d.id)} title={`Place ${d.name}`}>
                <Icon name="place" size={14} />
                <span className="place-row-name">{d.name}</span>
              </button>
            ))
          )}
        </details>
      ))}
      <NewPlanDisplay />
      <Basics />
    </PropCard>
  );
};

const DEG = 180 / Math.PI;

/** Names of the reference points, read as the 3 x 3 grid shows them (x across, y up). */
const CARDINAL_NAMES: Record<number, string> = {
  7: 'Top left',
  8: 'Top centre',
  9: 'Top right',
  4: 'Middle left',
  5: 'Centre',
  6: 'Middle right',
  1: 'Bottom left',
  2: 'Bottom centre',
  3: 'Bottom right',
  10: 'Centroid',
};

/**
 * Where the member's reference line sits on its profile: a 3 x 3 grid of the
 * profile's box, and the centroid as a switch beside it (it is no box point).
 */
export const CardinalPicker = ({
  value,
  fallback,
  onChange,
}: {
  /** The stored point; undefined = the default one, null = several members with different ones (none shows). */
  value: number | undefined | null;
  fallback: number;
  onChange: (v: number) => void;
}) => {
  const cur = value === null ? null : value ?? fallback;
  return (
    <div className="settings-field" title="Reference point: where the drawn line sits on the profile">
      <span>Reference</span>
      <span className="sp-cardinal">
        <span className="sp-cardinal-grid" role="group" aria-label="Reference point">
          {CARDINAL_GRID.map((k) => (
            <button
              key={k}
              type="button"
              aria-label={CARDINAL_NAMES[k]}
              title={CARDINAL_NAMES[k]}
              aria-pressed={cur === k}
              onClick={() => onChange(k)}
            />
          ))}
        </span>
        <label title="The profile's centre of area">
          <input
            type="checkbox"
            aria-label="Centroid"
            checked={cur === 10}
            onChange={(e) => onChange(e.target.checked ? 10 : fallback === 10 ? 5 : fallback)}
          />{' '}
          Centroid
        </label>
      </span>
    </div>
  );
};

/** The reference point a member has while it stores none. */
export const DEFAULT_ANCHOR = { beam: DEFAULT_BEAM_ANCHOR, column: DEFAULT_COLUMN_ANCHOR } as const;

/** What a beam or column card edits, in the units the card shows (the angle in radians). */
interface StructuralValues {
  sectionProfileId: string | null;
  materialId: string | null;
  anchor: number | undefined;
  angle: number;
  mirrored: boolean;
}

/**
 * The rows a beam and a column share, for the armed tool and a placed member
 * alike: profile, material, reference point, roll (beam) or rotation (column),
 * mirrored.
 */
const StructuralRows = ({
  kind,
  v,
  onChange,
}: {
  kind: 'beam' | 'column';
  v: StructuralValues;
  onChange: (patch: Partial<StructuralValues>) => void;
}) => {
  const model = useStore((s) => s.model);
  return (
    <>
      <ProfilePicker value={v.sectionProfileId} onChange={(id) => onChange({ sectionProfileId: id })} />
      <Pick
        label="Material"
        value={v.materialId}
        none="Default"
        options={Object.values(model.materials)}
        onChange={(id) => onChange({ materialId: id })}
      />
      <CardinalPicker
        value={v.anchor}
        fallback={DEFAULT_ANCHOR[kind]}
        onChange={(anchor) => onChange({ anchor })}
      />
      <Num
        label={kind === 'beam' ? 'Roll' : 'Rotation'}
        value={v.angle * DEG}
        step={15}
        unit="°"
        title={kind === 'beam' ? 'Turn of the profile about the beam line' : 'Plan rotation of the profile'}
        onChange={(d) => d !== null && onChange({ angle: d / DEG })}
      />
      <Checks
        items={[{ label: 'Mirrored', checked: v.mirrored, title: 'Flip the profile across its vertical axis', onChange: (mirrored) => onChange({ mirrored }) }]}
      />
    </>
  );
};

/** The Beam and Column tools' cards: the values the next member is placed with. */
const StructuralToolCard = ({ kind }: { kind: 'beam' | 'column' }) => {
  const d = useStore((s) => s.toolDefaults);
  const set = useStore((s) => s.setToolDefaults);
  const model = useStore((s) => s.model);
  const activeLevelId = useStore((s) => s.activeLevelId);
  if (kind === 'beam') {
    const b = d.beam;
    return (
      <PropCard title="New beam" icon="beam">
        <StructuralRows
          kind="beam"
          v={{ sectionProfileId: b.sectionProfileId, materialId: b.materialId, anchor: b.anchor, angle: b.roll, mirrored: b.mirrored }}
          onChange={({ angle, ...rest }) => set('beam', { ...rest, ...(angle !== undefined ? { roll: angle } : {}) })}
        />
        <Num
          label="Start height"
          value={b.startZ}
          step={50}
          title="Height of the beam line above the storey at its start"
          onChange={(v) => v !== null && set('beam', { startZ: v })}
        />
        <Num
          label="End height"
          value={b.endZ}
          step={50}
          title="Height of the beam line above the storey at its end (different = a sloped beam)"
          onChange={(v) => v !== null && set('beam', { endZ: v })}
        />
        <Basics />
      </PropCard>
    );
  }
  const c = d.column;
  return (
    <PropCard title="New column" icon="column">
      <StructuralRows
        kind="column"
        v={{ sectionProfileId: c.sectionProfileId, materialId: c.materialId, anchor: c.anchor, angle: c.rotation, mirrored: c.mirrored }}
        onChange={({ angle, ...rest }) => set('column', { ...rest, ...(angle !== undefined ? { rotation: angle } : {}) })}
      />
      <StairHeightRows
        model={model}
        fields={toolStairHeightFields(c, activeLevelId, model.levels)}
        noun="column"
        defaultHeight="3000"
        onChange={(patch) => set('column', patch)}
      />
      <Basics />
    </PropCard>
  );
};

const SITE_MARK_LABELS: Record<SiteMarkKind, string> = {
  pit: 'Stormwater pit',
  downpipe: 'Downpipe',
  pipe: 'Stormwater pipe',
  gradient: 'Gradient arrow',
  grid: 'Grid line',
};

/** The Site tool's card (v104): which mark the next click places, and its size, grade or label family. */
const SiteToolCard = () => {
  const tool = useStore((s) => s.siteTool);
  const setOpts = useStore((s) => s.setSiteToolOptions);
  if (!tool) return null;
  const sizeKey = siteToolSizeKey(tool.mark);
  return card(
    tool.mark === 'grid' ? 'New grid line' : 'New site mark',
    tool.mark === 'grid' ? 'grid' : 'site',
    <>
      {tool.mark !== 'grid' && (
        <label className="settings-field">
          <span>Mark</span>
          <select aria-label="Mark" value={tool.mark} onChange={(e) => setOpts({ mark: e.target.value as SiteMarkKind })}>
            {SITE_MARK_KINDS.filter((k) => k !== 'grid').map((k) => (
              <option key={k} value={k}>
                {SITE_MARK_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      {sizeKey && (
        <Num
          label={tool.mark === 'pit' ? 'Size' : 'Diameter'}
          value={tool[sizeKey]}
          onChange={(v) => v !== null && v > 0 && setOpts({ [sizeKey]: v })}
        />
      )}
      {tool.mark === 'pipe' && <Num label="Grade" unit="%" step={0.5} value={tool.grade} onChange={(v) => v !== null && v > 0 && setOpts({ grade: v })} />}
      {tool.mark === 'grid' && (
        <label className="settings-field">
          <span>Labels</span>
          <select aria-label="Labels" value={tool.gridFamily} onChange={(e) => setOpts({ gridFamily: e.target.value as 'letter' | 'number' })}>
            <option value="letter">A, B, C</option>
            <option value="number">1, 2, 3</option>
          </select>
        </label>
      )}
      <Basics />
    </>,
  );
};

export const ToolProperties = () => {
  const kind = useStore(activeCreateTool);
  const interior = useStore((s) => s.sectionTool?.mode === 'interior');
  const d = useStore((s) => s.toolDefaults);
  const set = useStore((s) => s.setToolDefaults);
  const model = useStore((s) => s.model);
  // The storey the next stair lands on (the Stair tool places on the one in hand).
  const activeLevelId = useStore((s) => s.activeLevelId);
  const textTool = useStore((s) => s.textTool);
  const setTextToolStyle = useStore((s) => s.setTextToolStyle);
  const setTextToolSpace = useStore((s) => s.setTextToolSpace);
  const setToolOpeningType = useStore((s) => s.setToolOpeningType);
  const setFreeformShape = useStore((s) => s.setFreeformShape);
  const freeformEditing = useStore((s) => s.freeformEditId !== null);
  const drawSiteKind = useStore((s) => (s.draw?.mode === 'wall' ? s.draw.siteKind : undefined));
  if (!kind) return null;

  if (kind === 'polyline' || kind === 'reference') {
    return card(
      kind === 'polyline' ? 'New polyline' : 'New reference line',
      'polyline',
      <>
        <Pick label="Pen" value={d.polyline.penId} none="Default" options={Object.values(model.pens)} onChange={(id) => set('polyline', { penId: id })} />
        <Pick
          label="Line type"
          value={d.polyline.lineTypeId}
          none="Default (solid)"
          options={Object.values(model.lineTypes)}
          onChange={(id) => set('polyline', { lineTypeId: id })}
        />
        <Basics />
      </>,
    );
  }

  if (kind === 'fill') {
    return card(
      'New fill',
      'fill',
      <>
        <Pick label="Fill" value={d.fill.fillId} none="Default" options={Object.values(model.fills)} onChange={(id) => set('fill', { fillId: id })} />
        <Basics />
      </>,
    );
  }

  if (kind === 'mesh') return card('New mesh', 'mesh', <Basics />);
  // A face drawn on the free form in edit joins it: Layer and Renovation are the free form's own.
  if (kind === 'freeform')
    return card(
      freeformEditing ? 'New face' : 'New free form',
      'freeform',
      <>
        <label className="settings-field">
          <span>Shape</span>
          <select aria-label="Shape" value={d.freeform.shape} onChange={(e) => setFreeformShape(e.target.value as 'rectangle' | 'polygon')}>
            <option value="rectangle">Rectangle</option>
            <option value="polygon">Polygon</option>
          </select>
        </label>
        {!freeformEditing && <Basics />}
      </>,
    );
  if (kind === 'section') return interior ? card('New interior elevation', 'elevation', <Basics />) : card('New section', 'section', <Basics />);
  if (kind === 'object') return <ObjectToolCard />;
  if (kind === 'plant')
    return (
      <PlantToolCard>
        <Basics />
      </PlantToolCard>
    );
  if (kind === 'lamp')
    return (
      <LampToolCard>
        <Basics />
      </LampToolCard>
    );
  if (kind === 'plantingArea')
    return (
      <PlantingAreaToolCard>
        <Basics />
      </PlantingAreaToolCard>
    );
  if (kind === 'beam' || kind === 'column') return <StructuralToolCard kind={kind} />;
  if (kind === 'site') return <SiteToolCard />;
  if (kind === 'roof')
    return card(
      'New roof',
      'roof',
      <>
        <RoofToolRows />
        <Basics />
      </>,
    );

  if (kind === 'dimension') {
    return card(
      'New dimension',
      'dimension',
      <>
        <Pick
          label="Dim style"
          value={d.dimension.styleId}
          none="Default"
          options={Object.values(model.dimStyles).filter((st) => st.id !== DEFAULT_DIM_STYLE_ID)}
          onChange={(id) => set('dimension', { styleId: id })}
        />
        <Pick
          label="Text style"
          value={d.dimension.textStyleId}
          none="From dim style"
          options={Object.values(model.textStyles)}
          onChange={(id) => set('dimension', { textStyleId: id })}
        />
        <Basics />
      </>,
    );
  }

  if (kind === 'text') {
    return card(
      'New text',
      'text',
      <>
        <label className="settings-field">
          <span>Style</span>
          <select
            aria-label="Style"
            value={textTool?.styleId ?? d.text.styleId ?? model.textStyles[DEFAULT_TEXT_STYLE_ID]?.id ?? ''}
            onChange={(e) => (textTool ? setTextToolStyle(e.target.value) : set('text', { styleId: e.target.value }))}
          >
            {Object.values(model.textStyles).map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </label>
        {textTool && (
          <label className="settings-field">
            <span>Size in</span>
            <select aria-label="Size in" value={textTool.space} onChange={(e) => setTextToolSpace(e.target.value as 'model' | 'paper')}>
              <option value="model">Model (constant size)</option>
              <option value="paper">Paper (sized by drawing scale)</option>
            </select>
          </label>
        )}
        <Num
          label="Height"
          value={d.text.height}
          nullable
          placeholder="from style"
          title="Text height; blank takes it from the style"
          onChange={(v) => set('text', { height: v })}
        />
        <Basics />
      </>,
    );
  }

  if (kind === 'wall') {
    const w = d.wall;
    const site = drawSiteKind;
    const types = wallTypesOf(model);
    const wt = w.wallTypeId ? model.wallTypes?.[w.wallTypeId] : undefined;
    return (
      <PropCard title={site === 'fence' ? 'New fence' : site === 'retaining' ? 'New retaining wall' : 'New wall'} icon={site === 'fence' ? 'fence' : 'wall'}>
        {site !== 'fence' && (
          <Pick
            label="Type"
            value={w.wallTypeId}
            none="None"
            options={types.map((t) => ({ id: t.id, name: t.mark ? `${t.mark} ${t.name}` : t.name }))}
            title="A wall type sets the skins and the thickness"
            onChange={(id) => set('wall', { wallTypeId: id })}
          />
        )}
        {site === 'fence' ? null : wt ? (
          <div className="settings-field">
            <span>Thickness</span>
            <span className="prop-num inherited" title="Set by the wall type">
              <NumberInput aria-label="Thickness" value={wallTypeThickness(wt)} readOnly onCommit={() => undefined} />
              <span className="prop-num-u">mm</span>
            </span>
          </div>
        ) : (
          <Num label="Thickness" value={w.thickness} onChange={(v) => v !== null && set('wall', { thickness: v })} />
        )}
        <div className="settings-field">
          <span title="Justification: which side of the drawn line the wall body sits on">Justify</span>
          <span className="prop-seg" role="group" aria-label="Justification">
            {JUSTIFICATIONS.map((j) => (
              <button
                key={j.value}
                type="button"
                aria-label={j.label}
                title={j.label}
                aria-pressed={w.justification === j.value}
                onClick={() => set('wall', { justification: j.value })}
              >
                <Icon name={j.icon} size={14} />
              </button>
            ))}
          </span>
        </div>
        <Num
          label="Height"
          value={w.height}
          nullable
          step={100}
          placeholder={site === 'fence' ? '1800' : site === 'retaining' ? 'terrain' : 'storey'}
          title={site === 'retaining' ? 'Blank reads the base and top from the terrain each side' : site === 'fence' ? 'Blank is 1800' : 'Blank follows the storey height'}
          onChange={(v) => set('wall', { height: v })}
        />
        <Num
          label="Base offset"
          value={w.baseOffset}
          step={50}
          title="Bottom relative to the storey (+ up, - down)"
          onChange={(v) => v !== null && set('wall', { baseOffset: v })}
        />
        <Basics />
      </PropCard>
    );
  }

  if (kind === 'slab') {
    const sl = d.slab;
    return (
      <PropCard title="New slab" icon="slab">
        <Pick
          label="Build-up"
          value={sl.slabTypeId ?? null}
          none="None"
          options={Object.values(model.slabTypes ?? {})}
          onChange={(id) => set('slab', { slabTypeId: id })}
        />
        {!(sl.slabTypeId && model.slabTypes?.[sl.slabTypeId]) && (
          <Num label="Height" value={sl.height} step={100} onChange={(v) => v !== null && set('slab', { height: v })} />
        )}
        <Num
          label="Edge offset"
          value={sl.edgeOffset ?? 0}
          step={10}
          title="Outline offset from the drawn line (+ out, - in)"
          onChange={(v) => v !== null && set('slab', { edgeOffset: v })}
        />
        <Num
          label="Base offset"
          value={sl.baseOffset}
          step={50}
          title="Bottom relative to the storey (+ up, - down)"
          onChange={(v) => v !== null && set('slab', { baseOffset: v })}
        />
        <Basics />
      </PropCard>
    );
  }

  if (kind === 'door' || kind === 'window') {
    const o = d[kind];
    const free = !!o.standalone;
    const base = free ? 'the storey floor' : 'the wall base';
    return (
      <PropCard title={kind === 'door' ? 'New door' : 'New window'} icon={kind}>
        <div className="settings-field">
          <span title={`Wall: click a wall to insert the ${kind}. None: it stands free, placed with two clicks`}>Host</span>
          <span className="prop-seg" role="group" aria-label="Host">
            <button type="button" aria-pressed={!free} title={`Insert the ${kind} into a wall`} onClick={() => set(kind, { standalone: false })}>
              Wall
            </button>
            <button type="button" aria-pressed={free} title={`The ${kind} stands free: click its centre, then its direction`} onClick={() => set(kind, { standalone: true })}>
              None
            </button>
          </span>
        </div>
        <OpeningTypePick kind={kind} value={d.openingType?.[kind] ?? null} onChange={(id) => setToolOpeningType(kind, id)} />
        <Num label="Width" value={o.width} onChange={(v) => v !== null && set(kind, { width: v })} />
        {kind === 'window' && (
          <Num
            label="Sill"
            value={d.window.sillHeight}
            step={50}
            title={`Sill height above ${base}`}
            onChange={(v) => v !== null && set('window', { sillHeight: v })}
          />
        )}
        {free ? (
          <Num
            label="Head"
            value={o.headHeight ?? DEFAULT_OPENING_HEAD}
            step={50}
            title={`Head height above ${base}`}
            onChange={(v) => v !== null && set(kind, { headHeight: v })}
          />
        ) : (
          <Num
            label="Head"
            value={o.headHeight}
            nullable
            step={50}
            placeholder="wall top"
            title="Head height above the wall base; blank runs to the top of the wall"
            onChange={(v) => set(kind, { headHeight: v })}
          />
        )}
        {free && (
          <>
            <Num label="Depth" value={o.thickness} title="The wall thickness the type is drawn for" onChange={(v) => v !== null && set(kind, { thickness: v })} />
            <Basics />
          </>
        )}
      </PropCard>
    );
  }

  // The tool's seed, edited through its builder's panel and gate.
  const SeedPanel = stairPanel(d.stair.builder);
  return (
    <PropCard title="New stair" icon="stair">
      <StairTypeSelect
        value={d.stair.builder}
        onChange={(id) => {
          const next = carryStairSeed(d.stair, id);
          if (next) set('stair', next);
        }}
      />
      <StairHeightRows
        model={model}
        fields={toolStairHeightFields(d.stairHeight, activeLevelId, model.levels)}
        onChange={(patch) => set('stairHeight', patch)}
      />
      {SeedPanel && (
        <SeedPanel
          params={d.stair.params}
          site={stairSite(model, toolStairHeightFields(d.stairHeight, activeLevelId, model.levels))}
          onChange={(patch) => set('stair', { params: patch })}
        />
      )}
      <Pick
        label="Plan style"
        value={d.stairDisplay?.styleId ?? null}
        none={defaultStairStyleName(model)}
        options={stairStyleOptions(model)}
        title={STAIR_STYLE_TITLE}
        onChange={(id) => set('stairDisplay', { styleId: id })}
      />
      <Basics />
    </PropCard>
  );
};

/**
 * The object types (v81) an opening of `kind` can take: every object Space
 * hosted as that kind, then any snapshot in the model whose Space is gone (an
 * opening keeps drawing from it).
 */
export const openingTypeOptions = (
  s: Pick<AppState, 'spaces' | 'spaceOrder'>,
  model: SceneModel,
  kind: OpeningKind,
): { id: string; name: string }[] => {
  const live = s.spaceOrder.filter((sid) => s.spaces[sid]?.object?.host === kind).map((sid) => ({ id: sid, name: s.spaces[sid].name }));
  const kept = Object.values(model.openingTypes ?? {})
    .filter((t) => t.kind === kind && !live.some((o) => o.id === t.id))
    .map((t) => ({ id: t.id, name: t.name }));
  return [...live, ...kept];
};

/**
 * The Type select of the Door / Window cards: the project's types, then a
 * Catalog group with every catalog type of that kind not yet in the project.
 * Choosing a catalog entry adds it to the project and, on a placed opening
 * (`openingId`), assigns it in the same undo step; on a tool card it becomes
 * the tool's type through `onChange`.
 */
const OpeningTypePick = ({
  kind,
  value,
  onChange,
  openingId,
}: {
  kind: OpeningKind;
  value: string | null;
  onChange: (id: string | null) => void;
  openingId?: string;
}) => {
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const model = useStore((s) => s.model);
  const adoptCatalogType = useStore((s) => s.adoptCatalogType);
  const updateCatalogType = useStore((s) => s.updateCatalogType);
  return (
    <Pick
      label="Type"
      value={value}
      none="None"
      options={openingTypeOptions({ spaces, spaceOrder }, model, kind)}
      groups={[{ label: 'Catalog', options: catalogTypeOptions(spaces, kind) }]}
      title={`The ${kind} object drawn in 3D, sections and elevations`}
      onChange={(id) => {
        const updateOf = id ? catalogUpdateOfOption(id) : null;
        if (updateOf) {
          // Rebuilds that project type in place; the opening keeps its type.
          updateCatalogType(updateOf);
          return;
        }
        const catalogId = id ? catalogIdOfOption(id) : null;
        if (!catalogId) {
          onChange(id);
          return;
        }
        const spaceId = adoptCatalogType(catalogId, openingId);
        if (spaceId && !openingId) onChange(spaceId);
      }}
    />
  );
};

export const OpeningProperties = ({ openingId }: { openingId: string }) => {
  const opening = useStore((s) => s.model.openings?.[openingId] ?? null);
  const type = useStore((s) => {
    const id = s.model.openings?.[openingId]?.typeId;
    return id ? s.model.openingTypes?.[id] : undefined;
  });
  const updateOpening = useStore((s) => s.updateOpening);
  const model = useStore((s) => s.model);
  const setOpeningType = useStore((s) => s.setOpeningType);
  const setOpeningValue = useStore((s) => s.setOpeningValue);
  const setOpeningScheduleData = useStore((s) => s.setOpeningScheduleData);
  // The size the type is drawn at (the head may run to the wall top), for the range warning.
  const size = useStore((s) => {
    const o = s.model.openings?.[openingId];
    const f = o?.typeId ? openingHostFrame(s.model, o) : null;
    return f ? `${f.width}|${f.height}` : null;
  });
  if (!opening) return null;
  const { card, folded } = openingCardVariables(type);
  const [w, h] = size ? size.split('|').map(Number) : [0, 0];
  const warning = size ? openingRangeWarning(type, { width: w, height: h }) : null;
  const row = (v: Variable) => {
    const typed = opening.values?.[v.id];
    const drawn = typed !== undefined && type ? openingValueAsDrawn(type, v.id, typed, { width: w, height: h }) : undefined;
    const clamped = drawn !== undefined && Math.abs(drawn - typed!) > 1e-6;
    return (
      <Num
        key={v.id}
        label={openingVariableLabel(v)}
        value={typed ?? v.value}
        nullable
        step={v.unit === 'count' ? 1 : v.unit === 'deg' ? 5 : 10}
        unit={v.unit}
        placeholder={String(v.value)}
        title={
          clamped
            ? `Drawn at ${Number(drawn!.toFixed(2))}: the type limits ${openingVariableLabel(v)} at this size. Blank takes the type's value (${v.value})`
            : `Blank takes the type's ${openingVariableLabel(v)} (${v.value})`
        }
        onChange={(val) => setOpeningValue(opening.id, v.id, val)}
      />
    );
  };
  return (
    <PropCard title={opening.kind === 'door' ? 'Door' : 'Window'} icon={opening.kind}>
      <OpeningTypePick
        kind={opening.kind}
        value={opening.typeId ?? null}
        openingId={opening.id}
        onChange={(id) => setOpeningType(opening.id, id)}
      />
      {warning && <div className="palette-note warn">{warning}</div>}
      {card.map(row)}
      <Num label="Width" value={opening.width} onChange={(v) => v !== null && v > 0 && updateOpening(opening.id, { width: v })} />
      {isFreeOpening(opening) ? (
        <>
          <Num label="X" value={opening.free.at[0]} title="Centre" onChange={(v) => v !== null && updateOpening(opening.id, { free: { at: [v, opening.free.at[1]] } })} />
          <Num label="Y" value={opening.free.at[1]} title="Centre" onChange={(v) => v !== null && updateOpening(opening.id, { free: { at: [opening.free.at[0], v] } })} />
          <Num
            label="Angle"
            value={opening.free.angle * DEG}
            step={15}
            unit="°"
            title="Direction of its width in plan"
            onChange={(v) => v !== null && updateOpening(opening.id, { free: { angle: v / DEG } })}
          />
          <Num
            label="Depth"
            value={opening.free.thickness}
            title="The wall thickness the type is drawn for"
            onChange={(v) => v !== null && v > 0 && updateOpening(opening.id, { free: { thickness: v } })}
          />
        </>
      ) : (
        <Num
          label="Offset"
          value={opening.distance}
          title="From the start of the wall run to the near jamb"
          onChange={(v) => v !== null && v >= 0 && updateOpening(opening.id, { distance: v })}
        />
      )}
      <Num
        label="Sill"
        value={opening.sillHeight ?? 0}
        step={50}
        title={isFreeOpening(opening) ? 'Sill height above the storey floor' : 'Sill height above the wall base'}
        onChange={(v) => v !== null && updateOpening(opening.id, { sillHeight: v })}
      />
      {isFreeOpening(opening) ? (
        <Num
          label="Head"
          value={opening.headHeight}
          step={50}
          title="Head height above the storey floor"
          onChange={(v) => v !== null && updateOpening(opening.id, { headHeight: v })}
        />
      ) : (
        <Num
          label="Head"
          value={opening.headHeight ?? null}
          nullable
          step={50}
          placeholder="wall top"
          title="Head height above the wall base; blank runs to the top of the wall"
          onChange={(v) => updateOpening(opening.id, { headHeight: v ?? undefined })}
        />
      )}
      {isFreeOpening(opening) && (
        <>
          <Pick
            label="Storey"
            value={opening.levelId}
            none="None"
            options={orderedLevels(model)}
            onChange={(id) => id && updateOpening(opening.id, { levelId: id })}
          />
          <Pick
            label="Layer"
            value={opening.layerId ?? null}
            none="No layer"
            options={orderedLayers(model)}
            onChange={(id) => updateOpening(opening.id, { layerId: id })}
          />
          <label className="settings-field">
            <span>Renovation</span>
            <select
              aria-label="Renovation"
              value={opening.renovation ?? 'existing'}
              onChange={(e) => updateOpening(opening.id, { renovation: e.target.value as RenovationStatus })}
            >
              {RENOVATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {RENO_LABELS[st]}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {folded.length > 0 && (
        <StairGroup title="Settings" summary={`${folded.length}`}>
          {folded.map(row)}
        </StairGroup>
      )}
      <StairGroup title="Schedule" summary={opening.spec || opening.remarks ? 'own values' : type?.spec ? 'from type' : ''}>
        <OpeningSpecFields value={opening.spec} inherited={type?.spec} onPatch={(p) => setOpeningScheduleData(opening.id, p)} />
        <TextRow label="Remarks" value={opening.remarks ?? ''} onCommit={(v) => setOpeningScheduleData(opening.id, { remarks: v })} />
      </StairGroup>
    </PropCard>
  );
};

/** The stair's name, for the panel header. */
export const StairNameInput = ({ stairId }: { stairId: string }) => {
  const stair = useStore((s) => s.model.stairs?.[stairId] ?? null);
  const updateStair = useStore((s) => s.updateStair);
  if (!stair) return null;
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={stair.id}
      defaultValue={stair.name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== stair.name) updateStair(stair.id, { name: v });
        else e.target.value = stair.name;
      }}
    />
  );
};

/** One folded group of a stair card: its name and a one-line summary on the fold, its rows inside. */
export const StairGroup = ({ title, summary, open, children }: { title: string; summary: string; open?: boolean; children: ReactNode }) => (
  <details className="sp-grp" open={open}>
    <summary>
      <span className="sp-grp-t">{title}</span>
      <span className="sp-grp-s">{summary}</span>
    </summary>
    <div className="sp-grp-b">{children}</div>
  </details>
);

/**
 * A placed stair's card (design option 6, groups open independently): Height,
 * Flight, Materials and Display fold to a one-line summary each. While the stair editor is
 * open on this stair, a Build group follows Flight with what the editor draws
 * (each part's switch in front of its size, the nosing, the concrete joints).
 * The head button opens the stair editor, or closes it while it is open.
 */
export const StairProperties = ({ stairId }: { stairId: string }) => {
  const stair = useStore((s) => s.model.stairs?.[stairId] ?? null);
  const updateStair = useStore((s) => s.updateStair);
  const updateStairParams = useStore((s) => s.updateStairParams);
  const updateStairBuilder = useStore((s) => s.updateStairBuilder);
  const openStairStyles = useStore((s) => s.openStairStyles);
  const openStairEditor = useStore((s) => s.openStairEditor);
  const closeStairEditor = useStore((s) => s.closeStairEditor);
  const inEditor = useStore((s) => stairEditorTiles(s.tiles, stairId).length > 0);
  const editable = useStore((s) => stairEditable(s.model, stairId));
  const model = useStore((s) => s.model);
  if (!stair) return null;
  // The seed's own fields come from its builder's panel and write through
  // `updateStairParams`. A seed this version cannot read is kept and says so;
  // the stair still moves, renames and deletes.
  const seed = readStairSeed(stair);
  const SeedPanel = seed.status === 'ok' ? stairPanel(stair.builder) : undefined;
  const site = stairSite(model, stair);
  const resolved = seed.status === 'ok' ? resolveStair(model, stair) : null;
  const basic = seed.status === 'ok' && stair.builder === basicStairBuilder.id ? basicStairBuilder.parse(stair.params) : null;
  const turned =
    seed.status !== 'ok'
      ? null
      : stair.builder === quarterStairBuilder.id
        ? quarterStairBuilder.parse(stair.params)
        : stair.builder === halfStairBuilder.id
          ? halfStairBuilder.parse(stair.params)
          : null;
  const parts = basic ?? turned;
  const stringer = seed.status === 'ok' && stair.builder === stringerStairBuilder.id ? stringerStairBuilder.parse(stair.params) : null;
  const warnings = (resolved?.diagnostics ?? []).filter((x) => x.level === 'warning');

  const home = stairHomeLevel(model, stair);
  const top = stairTopLevel(model, stair);
  const rise = site.storeyRise;
  const heightSummary = `${home?.name ?? '-'} → ${top ? top.name : 'not linked'}${rise !== null ? ` · ${Math.round(rise)}` : ''}`;
  const m = resolved?.metrics;
  // A first riser of its own height is written before the others: 168 + 4 × 138.
  const heights = m ? stairRiserHeights(m, 1) : [];
  const riserSummary = m && (heights.length > 1 ? `${heights[0]} + ${m.risers - 1} × ${heights[1]}` : `${m.risers} × ${heights[0]}`);
  const flightSummary = m && m.risers > 0 ? `${riserSummary} · run ${Math.round(m.runLength)}` : '';
  const buildSummary = parts
    ? [parts.treadOn && `tread ${parts.treadThickness}`, parts.riserOn && `riser ${parts.riserThickness}`, parts.concreteOn && 'concrete']
        .filter(Boolean)
        .join(' · ') || 'plan only'
    : stringer
      ? `tread ${stringer.treadThickness} · ${stringerCountText(stringer.stringers)} ${stringer.stringerDepth}`
      : '';
  const styleName = (stair.styleId && model.stairStyles?.[stair.styleId]?.name) || defaultStairStyleName(model);
  const displaySummary = `${styleName} · ${RENO_LABELS[stair.renovation ?? 'existing']}`;

  return (
    <PropCard title="Stair" icon="stair">
      <button
        type="button"
        className="settings-subaction sp-edit"
        disabled={!editable && !inEditor}
        title={inEditor ? 'Close the stair editor: the windows go back as they were (Esc)' : 'Open the stair editor (double-click the stair does the same)'}
        onClick={() => (inEditor ? closeStairEditor(stair.id) : openStairEditor(stair.id))}
      >
        {inEditor ? 'Close stair editor' : 'Open stair editor'}
      </button>
      {seed.status === 'ok' && (
        <StairGroup title="Height" summary={heightSummary} open>
          <StairHeightRows
            model={model}
            fields={stair}
            onChange={({ topLevelId, ...rest }) =>
              updateStair(stair.id, topLevelId === undefined ? rest : { ...rest, topLevelId: topLevelId ?? undefined })
            }
          />
          <label className="settings-field">
            <span>Stairwell</span>
            <input
              type="checkbox"
              aria-label="Stairwell"
              checked={!!stair.cutsSlabs}
              title="Cut this stair's footprint out of every slab it passes through"
              onChange={(e) => updateStair(stair.id, { cutsSlabs: e.target.checked })}
            />
          </label>
        </StairGroup>
      )}
      {warnings.map((w) => (
        <div key={w.rule} className="palette-note warn">
          {w.message}
        </div>
      ))}
      {SeedPanel && (
        <StairGroup title="Flight" summary={flightSummary} open>
          <StairTypeSelect value={stair.builder} onChange={(id) => updateStairBuilder(stair.id, id)} />
          <SeedPanel params={stair.params} site={site} onChange={(patch) => updateStairParams(stair.id, patch)} />
          {m && (
            <div className="kv">
              <span>Run</span>
              <span>{Math.round(m.runLength)} mm</span>
            </div>
          )}
        </StairGroup>
      )}
      {inEditor && basic && (
        <StairGroup title="Build" summary={buildSummary} open>
          <BasicBuildRows p={basic} site={site} onChange={(patch) => updateStairParams(stair.id, patch)} />
        </StairGroup>
      )}
      {inEditor && turned && (
        <StairGroup title="Build" summary={buildSummary} open>
          <TurnBuildRows p={turned} site={site} onChange={(patch) => updateStairParams(stair.id, patch)} />
        </StairGroup>
      )}
      {inEditor && stringer && (
        <StairGroup title="Build" summary={buildSummary} open>
          <StringerBuildRows p={stringer} site={site} onChange={(patch) => updateStairParams(stair.id, patch)} />
        </StairGroup>
      )}
      {seed.status === 'unknown-builder' && (
        <p className="muted small">
          {`Made with stair builder "${stair.builder}", which this version does not have. Its settings are kept.`}
        </p>
      )}
      {seed.status === 'unreadable-params' && (
        <p className="muted small">This version cannot read this stair's settings. They are kept.</p>
      )}
      {seed.status === 'ok' && (
        <StairGroup title="Materials" summary={stairMaterialSummary(model, [stair])}>
          <StairMaterialRows model={model} stairs={[stair]} onChange={(_, materialsOf) => updateStair(stair.id, { materials: materialsOf(stair) })} />
        </StairGroup>
      )}
      <StairGroup title="Display" summary={displaySummary}>
        <Pick
          label="Plan style"
          value={stair.styleId ?? null}
          none={defaultStairStyleName(model)}
          options={stairStyleOptions(model)}
          title={STAIR_STYLE_TITLE}
          onChange={(id) => updateStair(stair.id, { styleId: id ?? undefined })}
        />
        <label className="settings-field">
          <span />
          <button
            type="button"
            className="settings-subaction"
            // On the style this stair draws with: a style deleted since reads as the default.
            onClick={() =>
              openStairStyles(stair.styleId && model.stairStyles?.[stair.styleId] ? stair.styleId : DEFAULT_STAIR_STYLE_ID)
            }
          >
            Edit stair styles…
          </button>
        </label>
        <Pick
          label="Layer"
          value={stair.layerId ?? null}
          none="No layer"
          options={orderedLayers(model)}
          onChange={(id) => updateStair(stair.id, { layerId: id ?? undefined })}
        />
        <label className="settings-field">
          <span>Renovation</span>
          <select
            aria-label="Renovation"
            value={stair.renovation ?? 'existing'}
            onChange={(e) => updateStair(stair.id, { renovation: e.target.value as RenovationStatus })}
          >
            {RENOVATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {RENO_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </StairGroup>
    </PropCard>
  );
};

/** A beam's or column's name, for the panel header. */
export const StructuralNameInput = ({ structuralId }: { structuralId: string }) => {
  const x = useStore((s) => s.model.structuralMembers?.[structuralId] ?? null);
  const updateStructural = useStore((s) => s.updateStructural);
  if (!x) return null;
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={`${x.id}:${x.name}`}
      defaultValue={x.name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && v !== x.name) updateStructural(x.id, { name: v });
        else e.target.value = x.name;
      }}
    />
  );
};

/**
 * A placed beam's or column's card: the same rows as its tool card, written
 * through `updateStructural` (a value the model refuses is a no-op there, so
 * the field re-syncs). Layer and renovation fold into Display.
 */
export const StructuralProperties = ({ structuralId }: { structuralId: string }) => {
  const x = useStore((s) => s.model.structuralMembers?.[structuralId] ?? null);
  const updateStructural = useStore((s) => s.updateStructural);
  const model = useStore((s) => s.model);
  if (!x) return null;
  const angle = x.kind === 'beam' ? x.roll ?? 0 : x.rotation;
  const profile = resolveSectionProfile(model, x.sectionProfileId);
  const displaySummary = [
    (x.layerId && model.layers?.[x.layerId]?.name) || 'No layer',
    RENO_LABELS[x.renovation ?? 'existing'],
  ].join(' · ');
  return (
    <PropCard title={x.kind === 'beam' ? 'Beam' : 'Column'} icon={x.kind}>
      <StructuralRows
        kind={x.kind}
        v={{
          // A profile deleted since reads as the default, which is what the member draws with.
          sectionProfileId: x.sectionProfileId && model.sectionProfiles?.[x.sectionProfileId] ? x.sectionProfileId : null,
          materialId: x.materialId ?? null,
          anchor: x.anchor,
          angle,
          mirrored: !!x.mirrored,
        }}
        onChange={({ angle: a, ...rest }) =>
          updateStructural(x.id, { ...rest, ...(a !== undefined ? (x.kind === 'beam' ? { roll: a } : { rotation: a }) : {}) })
        }
      />
      {x.kind === 'beam' ? (
        <>
          <Num
            label="Start height"
            value={x.startZ}
            step={50}
            title="Height of the beam line above the storey at its start"
            onChange={(v) => v !== null && updateStructural(x.id, { startZ: v })}
          />
          <Num
            label="End height"
            value={x.endZ}
            step={50}
            title="Height of the beam line above the storey at its end (different = a sloped beam)"
            onChange={(v) => v !== null && updateStructural(x.id, { endZ: v })}
          />
          <div className="kv" title={`Plan length; profile ${profile.name}`}>
            <span>Length</span>
            <span>{Math.round(Math.hypot(x.end[0] - x.start[0], x.end[1] - x.start[1]))} mm</span>
          </div>
        </>
      ) : (
        <StairHeightRows model={model} fields={x} noun="column" defaultHeight="3000" onChange={(patch) => updateStructural(x.id, patch)} />
      )}
      <StairGroup title="Display" summary={displaySummary}>
        <Pick
          label="Layer"
          value={x.layerId ?? null}
          none="No layer"
          options={orderedLayers(model)}
          onChange={(id) => updateStructural(x.id, { layerId: id })}
        />
        <label className="settings-field">
          <span>Renovation</span>
          <select
            aria-label="Renovation"
            value={x.renovation ?? 'existing'}
            onChange={(e) => updateStructural(x.id, { renovation: e.target.value as RenovationStatus })}
          >
            {RENOVATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {RENO_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </StairGroup>
    </PropCard>
  );
};
