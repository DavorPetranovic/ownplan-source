/**
 * The options blocks under a Navigator row (S4, UI-3 A / UI-5 A), opened by
 * the row's options button, apart from the tree chevron.
 *
 * View: the View preset row (the preset name, "from <folder>" when inherited,
 * or Manual), then on a preset only Source, and Scale when the preset leaves
 * the scale to the view (UI-3 A), and Trace (v72: shown read-only when the
 * preset sets it); Manual shows every field. Folder: its View
 * preset and the Sort of its views; giving a folder a preset first previews
 * the manual views that would change (UI-5 A).
 *
 * Rows indent with their depth but every value starts at the same x: the
 * label column gives back what the indent takes.
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import {
  DEFAULT_CAMERA_3D,
  DEFAULT_FOV_3D,
  DEFAULT_PLAN_CUT_HEIGHT,
  DEFAULT_TRACE_REF_COLOR,
  OPENING_LINES_LABELS,
  OPENING_LINES_MODES,
  isOpeningLinesMode,
  normalizeLens,
  docOps,
  focalOfFov,
  folderOf,
  fovOfFocal,
  hostSpaceIdOf,
  inheritedPresetOf,
  planCutHeight,
  projectOpeningLines,
  resolveViewSettings,
  traceWord,
  type Id,
  type SceneModel,
  itemKindOfSpace,
  viewContentModelOf,
  type View,
  viewResolveModel,
} from '@core/index';
import { useStore } from '@state/store';
import { captureCamera3d } from '@render/cameraBridge';
import type { FolderPresetOrigin, PendingFolderPreset } from '@state/slices/doc';
import { traceNames, traceTargets } from '../traceTargets';
import { NavIcon } from './navIcons';
import { viewSourceName, type LineMark } from './navModel';

/** One choice in a value picker. */
export interface PickOption {
  label: string;
  value: string;
  checked?: boolean;
  disabled?: boolean;
}
/** Open a value picker under a cell; `onPick` gets the chosen value. */
export type OpenPicker = (anchor: Element, cellKey: string, options: PickOption[], onPick: (value: string) => void) => void;

/** A folder preset waiting for the user's choice (UI-5 A); it lives in the store. */
export type { PendingFolderPreset } from '@state/slices/doc';

const views = (n: number) => `${n} manual view${n === 1 ? '' : 's'}`;

/**
 * The folder preset prompt, a question (nothing changes until Apply). It
 * counts every Manual view in the folder (what the user sees there) and says
 * how many of them would look different once they inherit.
 */
export const folderPendingText = (manual: number, changing: number, presetName: string): string => {
  const same = manual - changing;
  const ask = `Make ${views(manual)} inherit ${presetName}?`;
  if (same <= 0) return ask;
  if (changing <= 0) return `${ask} ${manual === 1 ? 'It already matches' : 'All already match'}`;
  return `${ask} ${changing} would change, ${same} already match${same === 1 ? 'es' : ''}`;
};

/** The note the other surface shows while a folder preset choice waits where it was picked. */
export const folderPendingElsewhere = (origin: PendingFolderPreset['origin']): string =>
  `Waiting for your choice in ${origin === 'properties' ? 'Properties' : 'Navigator'}`;

const st = () => useStore.getState();

/**
 * A waiting folder preset choice asks only on the surface it was picked in, so
 * it ends (as a cancel) when that surface stops showing the folder: no choice
 * is left waiting behind a note that points at a question no longer on screen.
 */
export const useEndFolderPresetWithSurface = (folderId: Id, origin: FolderPresetOrigin): void =>
  useEffect(
    () => () => {
      const p = st().pendingFolderPreset;
      if (p && p.folderId === folderId && (p.origin ?? 'navigator') === origin) st().resolveFolderPreset(null);
    },
    [folderId, origin],
  );

/**
 * The folder View preset cell's tooltip: how many of the views the folder's
 * preset reaches (its own views and those of subfolders without a preset of
 * their own) actually take it, since a view in Manual or its own preset does not.
 */
export const folderPresetTitle = (host: SceneModel, folderId: Id): string => {
  const f = host.viewFolders[folderId];
  const preset = f?.viewPresetId ? host.viewPresets[f.viewPresetId] : undefined;
  if (!f || !preset) return 'No view preset on this folder';
  const reached = Object.values(host.views).filter((v) => inheritedPresetOf(host, folderOf(host, v.id)?.id)?.folderId === folderId);
  const k = reached.filter((v) => v.settingsMode === 'inherit').length;
  if (!k) return `No view inherits ${preset.name}`;
  return `${k} of ${reached.length} ${reached.length === 1 ? 'view inherits' : 'views inherit'} ${preset.name}`;
};
/**
 * Documentation edits act on the model (an open item closes first, as the
 * commands do). A 2D drawing stays open: its edits land on the model's view
 * list (v115).
 */
const onHost = (fn: () => void) => {
  const s = st();
  if (itemKindOfSpace(s.spaces[s.activeSpaceId]) === 'drawing-2d') {
    fn();
    return;
  }
  // The Properties rail may be the surface that asked: a Space swap keeps it on its item.
  const rail = st().railItem;
  st().ensureHostActive();
  if (rail && !st().railItem) st().setRailItem(rail);
  fn();
};

/**
 * The x where every value starts: 152 px, or 110 px on a rail narrower than
 * 340 px (navigator.css sets --dn-vx through a container query on the list),
 * so the values keep room to read.
 */
const VALUE_X = 152;
const VALUE_X_NARROW = 110;
const LABELS: Record<string, [string, string]> = {
  viewPreset: ['View preset', 'Preset'],
  source: ['Source', 'Source'],
  scale: ['Scale', 'Scale'],
  projection: ['Projection', 'Proj.'],
  lens: ['Lens', 'Lens'],
  shift: ['Shift', 'Shift'],
  cutHeight: ['Cut height', 'Cut'],
  planType: ['Plan type', 'Type'],
  siteLevels: ['Site levels', 'Levels'],
  layers: ['Layer preset', 'Layers'],
  renovation: ['Works status', 'Works'],
  trace: ['Trace', 'Trace'],
  style3d: ['3D style', '3D style'],
  openingLines: ['Opening lines', 'Opening'],
  heightPlane: ['Height plane', 'Height'],
  glass: ['Glass', 'Glass'],
  sort: ['Sort', 'Sort'],
};
/** The full label when it fits the column, else the short one (about 6.2 px a character at 12 px). */
const labelFor = (field: string, width: number): string => {
  const [full, short] = LABELS[field];
  return full.length * 6.2 + 2 <= width ? full : short;
};

export const SCALE_CHOICES = [1, 5, 10, 20, 50, 100, 200, 500, 1000];

const Marks = ({ marks }: { marks: LineMark[] }) => (
  <>
    {marks.map((m, i) => (
      <i key={i} className={`dn-ln ${m.cls}`} style={{ left: m.x, ...(m.w !== undefined ? { width: m.w } : {}) }} />
    ))}
  </>
);

const Row = ({
  field,
  pad,
  children,
}: {
  field: string;
  pad: number;
  children: ReactNode;
}) => {
  const full = LABELS[field][0];
  const wide = labelFor(field, Math.max(56, VALUE_X - pad));
  const narrow = labelFor(field, Math.max(56, VALUE_X_NARROW - pad));
  return (
    <div className="dn-srow" style={{ paddingLeft: pad }}>
      <span
        className="dn-sl"
        style={{ width: `max(56px, calc(var(--dn-vx, ${VALUE_X}px) - ${pad}px))` }}
        title={wide !== full || narrow !== full ? full : undefined}
      >
        {wide === narrow ? (
          wide
        ) : (
          <>
            <span className="dn-slw">{wide}</span>
            <span className="dn-sln">{narrow}</span>
          </>
        )}
      </span>
      {children}
    </div>
  );
};

/** A value cell: a button that opens its picker, or read-only text. */
const Cell = ({
  open,
  readOnly,
  title,
  onOpen,
  children,
}: {
  open?: boolean;
  readOnly?: boolean;
  title?: string;
  onOpen?: (el: Element) => void;
  children: ReactNode;
}) =>
  readOnly ? (
    <span className="dn-vc ro" title={title}>
      {children}
    </span>
  ) : (
    <button
      type="button"
      className={`dn-vc${open ? ' open' : ''}`}
      title={title}
      aria-haspopup="menu"
      onClick={(e) => {
        e.stopPropagation();
        onOpen?.(e.currentTarget);
      }}
    >
      {children}
      <span className="dn-cv">
        <NavIcon name="chevd" size={10} />
      </span>
    </button>
  );

export const ViewOptionsBlock = ({
  host,
  viewId,
  pad,
  marks,
  openCell,
  openPicker,
}: {
  host: SceneModel;
  viewId: Id;
  /** The block's indent (its row depth's padding). */
  pad: number;
  marks: LineMark[];
  /** The cell whose picker is open (`<viewId>|<field>`), for its accent. */
  openCell: string | null;
  openPicker: OpenPicker;
}) => {
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const itemId = host.views[viewId]?.itemId;
  const content = useStore((s) => (itemId ? viewContentModelOf(s, { itemId } as View) : null));
  // A 2D drawing's view (v115) resolves against its drawing, under the model's view list and presets.
  const rm = useMemo(() => (content ? viewResolveModel(content, host) : host), [content, host]);
  const v = host.views[viewId];
  if (!v) return null;
  const resolved = resolveViewSettings(v, rm);
  const mode = v.settingsMode ?? 'manual';
  const preset = resolved.viewPresetId ? host.viewPresets[resolved.viewPresetId] : undefined;
  const folder = folderOf(host, viewId);
  const inherited = inheritedPresetOf(host, folder?.id);
  const presets = Object.values(host.viewPresets).sort((a, b) => a.name.localeCompare(b.name));
  const rowPad = pad + 18;
  const key = (f: string) => `${viewId}|${f}`;
  const pick = (f: string, options: PickOption[], onPick: (value: string) => void) => (el: Element) =>
    openPicker(el, key(f), options, onPick);

  const modeOptions: PickOption[] = [
    ...(inherited
      ? [
          {
            label: `Inherit from folder (${host.viewPresets[inherited.presetId]?.name ?? ''})`,
            value: 'inherit',
            checked: mode === 'inherit',
          },
        ]
      : []),
    ...presets.map((p) => ({ label: p.name, value: `p:${p.id}`, checked: mode === 'preset' && v.viewPresetId === p.id })),
    { label: 'Manual', value: 'manual', checked: mode === 'manual' },
  ];
  const onMode = (value: string) =>
    onHost(() => {
      if (value === 'inherit') st().setViewSettingsMode(viewId, 'inherit');
      else if (value === 'manual') st().setViewSettingsMode(viewId, 'manual');
      else st().setViewPreset(viewId, value.slice(2));
    });

  const folderName = resolved.folderId ? host.viewFolders[resolved.folderId]?.name ?? '' : '';
  const modeTitle = preset
    ? mode === 'inherit'
      ? `Inherit from folder: ${preset.name}, from the ${folderName} folder`
      : `View preset: ${preset.name}`
    : mode === 'inherit'
      ? 'Inherit from folder: the folder has no view preset'
      : 'Manual: the view sets its own values';

  const source = v.kind === '3d' ? '3D' : viewSourceName(host, v) || 'None';
  const scaleOptions = [...new Set([...SCALE_CHOICES, resolved.scale])].sort((a, b) => a - b);
  const scaleRow = (
    <Row field="scale" pad={rowPad}>
      <Cell
        open={openCell === key('scale')}
        title={`Scale: 1:${resolved.scale}`}
        onOpen={pick(
          'scale',
          scaleOptions.map((s) => ({ label: `1:${s}`, value: String(s), checked: s === resolved.scale })),
          (value) => onHost(() => st().setViewScale(viewId, Number(value))),
        )}
      >
        <span className="dn-vt">1:{resolved.scale}</span>
      </Cell>
    </Row>
  );
  // A plan view's own cut height (mm above its storey); empty = the storey's.
  const storeyCut = v.kind === 'plan' && v.levelId ? planCutHeight(host, v.levelId) : DEFAULT_PLAN_CUT_HEIGHT;
  const cutRow = (
    <Row field="cutHeight" pad={rowPad}>
      <input
        className="dn-vc dn-vin"
        type="number"
        step={100}
        aria-label="Cut height"
        key={`cut-${v.cutHeight ?? ''}`}
        defaultValue={v.cutHeight ?? ''}
        placeholder={`${Math.round(storeyCut)} (storey)`}
        title="Plan cut height above the storey (mm). Empty = the storey's."
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          const next = raw === '' ? null : Number(raw);
          if (next !== null && !Number.isFinite(next)) return;
          if (next !== (v.cutHeight ?? null)) onHost(() => st().setViewCutHeight(viewId, next));
        }}
      />
    </Row>
  );
  // Floor plan or roof plan (v87), and a roof plan's ridge and eave RLs: the view's own, like its cut.
  // Reflected ceiling plan and footing plan: v99.
  const planType = docOps.viewPlanTypeOf(v);
  const planTypeWord = {
    floor: 'Floor plan',
    roof: 'Roof plan',
    roofRl: 'Roof plan, RLs',
    ceiling: 'Reflected ceiling plan',
    footing: 'Footing plan',
  }[planType];
  const planTypeRow = (
    <Row field="planType" pad={rowPad}>
      <Cell
        open={openCell === key('planType')}
        title={`Plan type: ${planTypeWord}`}
        onOpen={pick(
          'planType',
          [
            { label: 'Floor plan', value: 'floor', checked: planType === 'floor' },
            { label: 'Roof plan', value: 'roof', checked: planType === 'roof' },
            { label: 'Roof plan with ridge and eave RLs', value: 'roofRl', checked: planType === 'roofRl' },
            { label: 'Reflected ceiling plan', value: 'ceiling', checked: planType === 'ceiling' },
            { label: 'Footing plan', value: 'footing', checked: planType === 'footing' },
          ],
          (value) => onHost(() => st().setViewPlanType(viewId, value as docOps.ViewPlanType)),
        )}
      >
        <span className="dn-vt">{planTypeWord}</span>
      </Cell>
    </Row>
  );
  // Terrain contours and spot levels (v104): the view's own switch, for screen and print.
  const siteLevelsWord = v.siteLevels ? 'Shown' : 'Hidden';
  const siteLevelsRow = (
    <Row field="siteLevels" pad={rowPad}>
      <Cell
        open={openCell === key('siteLevels')}
        title={`Site levels: ${siteLevelsWord}`}
        onOpen={pick(
          'siteLevels',
          [
            { label: 'Hidden', value: 'off', checked: !v.siteLevels },
            { label: 'Contours and spot levels', value: 'on', checked: !!v.siteLevels },
          ],
          (value) => onHost(() => st().setViewSiteLevels(viewId, value === 'on')),
        )}
      >
        <span className={`dn-vt${v.siteLevels ? '' : ' mut'}`}>{siteLevelsWord}</span>
      </Cell>
    </Row>
  );
  // The trace (v72): 2D views only; colour is edited in the card and the preset dialog.
  const traceRow = (readOnly: boolean) => {
    const spaceState = { spaces, spaceOrder, activeSpaceId };
    const t = resolved.trace;
    const word = traceWord(t, traceNames(spaceState));
    const on = !!t && t.enabled;
    const drawings = traceTargets(spaceState, hostSpaceIdOf(spaceState)).drawings;
    const options: PickOption[] = [
      { label: 'None', value: '', checked: !t },
      ...drawings.map((d) => ({ label: d.name, value: `d:${d.id}`, checked: t?.spaceId === d.id })),
      ...(t ? [{ label: 'Show trace', value: 'show', checked: t.enabled }] : []),
    ];
    const onTrace = (value: string) =>
      onHost(() => {
        if (!value) st().setViewTrace(viewId, null);
        else if (value === 'show') {
          if (t) st().setViewTrace(viewId, { ...t, enabled: !t.enabled });
        } else st().setViewTrace(viewId, { spaceId: value.slice(2), color: t?.color ?? DEFAULT_TRACE_REF_COLOR, enabled: true });
      });
    return (
      <Row field="trace" pad={rowPad}>
        <Cell
          readOnly={readOnly}
          open={openCell === key('trace')}
          title={`Trace: ${word}`}
          onOpen={pick('trace', options, onTrace)}
        >
          <span className={`dn-vt${on ? '' : ' mut'}`}>{word}</span>
        </Cell>
      </Row>
    );
  };
  // Opening lines (v81): elevations, sections and 3D; the view's own or the project's. View presets leave it to the view.
  const projectLines = projectOpeningLines(host);
  const linesWord = v.openingLines ? OPENING_LINES_LABELS[resolved.openingLines] : `Project (${OPENING_LINES_LABELS[projectLines]})`;
  const linesRow =
    v.kind === 'plan' ? null : (
      <Row field="openingLines" pad={rowPad}>
        <Cell
          open={openCell === key('openingLines')}
          title={`Opening lines: ${linesWord}`}
          onOpen={pick(
            'openingLines',
            [
              { label: `Project (${OPENING_LINES_LABELS[projectLines]})`, value: '', checked: !v.openingLines },
              ...OPENING_LINES_MODES.map((mo) => ({ label: OPENING_LINES_LABELS[mo], value: mo, checked: v.openingLines === mo })),
            ],
            (value) => onHost(() => st().setOpeningLines(isOpeningLinesMode(value) ? value : null, viewId)),
          )}
        >
          <span className={`dn-vt${v.openingLines ? '' : ' mut'}`}>{linesWord}</span>
        </Cell>
      </Row>
    );
  // Glass in a section or elevation (v128): a solid pane, or what stands behind it in lighter lines.
  const glassWord = resolved.seeThroughGlass ? 'See-through' : 'Solid';
  const glassRow =
    v.kind === 'section' ? (
      <Row field="glass" pad={rowPad}>
        <Cell
          open={openCell === key('glass')}
          title={`Glass: ${glassWord}`}
          onOpen={pick(
            'glass',
            [
              { label: 'Solid', value: 'solid', checked: !resolved.seeThroughGlass },
              { label: 'See-through', value: 'clear', checked: resolved.seeThroughGlass },
            ],
            (value) => onHost(() => st().updateView(viewId, { seeThroughGlass: value === 'clear' ? true : undefined })),
          )}
        >
          <span className={`dn-vt${resolved.seeThroughGlass ? '' : ' mut'}`}>{glassWord}</span>
        </Cell>
      </Row>
    ) : null;
  // The site's height plane on a section or elevation (v110): shown or hidden, its pen and line type.
  const hp = v.heightPlane ?? {};
  const hpPen = hp.penId ? host.pens[hp.penId] : undefined;
  const hpLine = hp.lineTypeId ? host.lineTypes[hp.lineTypeId] : undefined;
  const hpWord = hp.show === false ? 'Hidden' : [hpPen?.name ?? 'Red', hpLine?.name ?? 'dashed'].join(', ');
  const onHeightPlane = (value: string) => {
    const next = { ...hp };
    if (value === 'off') next.show = false;
    else if (value === 'on') delete next.show;
    else if (value.startsWith('pen:')) next.penId = value.slice(4) || undefined;
    else if (value.startsWith('lt:')) next.lineTypeId = value.slice(3) || undefined;
    const clean = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined));
    onHost(() => st().updateView(viewId, { heightPlane: Object.keys(clean).length ? clean : undefined }));
  };
  const heightPlaneRow =
    v.kind === 'section' || v.kind === 'elevation' ? (
      <Row field="heightPlane" pad={rowPad}>
        <Cell
          open={openCell === key('heightPlane')}
          title={`Height plane: ${hpWord}`}
          onOpen={pick(
            'heightPlane',
            [
              { label: 'Hidden', value: 'off', checked: hp.show === false },
              { label: 'Shown', value: 'on', checked: hp.show !== false },
              { label: 'Pen', value: '-pen', disabled: true },
              { label: 'Red, 0.35', value: 'pen:', checked: !hpPen },
              ...Object.values(host.pens).map((p) => ({ label: p.name, value: `pen:${p.id}`, checked: hpPen?.id === p.id })),
              { label: 'Line type', value: '-lt', disabled: true },
              { label: 'Dashed', value: 'lt:', checked: !hpLine },
              ...Object.values(host.lineTypes).map((l) => ({ label: l.name, value: `lt:${l.id}`, checked: hpLine?.id === l.id })),
            ],
            onHeightPlane,
          )}
        >
          <span className={`dn-vt${v.heightPlane ? '' : ' mut'}`}>{hpWord}</span>
        </Cell>
      </Row>
    ) : null;
  // How a 3D view prints on a sheet (G22): perspective as the pane shows it, or parallel (axonometric).
  const projectionWord = v.projection3d === 'parallel' ? 'Parallel' : 'Perspective';
  const projectionRow = (
    <Row field="projection" pad={rowPad}>
      <Cell
        open={openCell === key('projection')}
        title={`Projection: ${projectionWord}`}
        onOpen={pick(
          'projection',
          [
            { label: 'Perspective', value: 'perspective', checked: v.projection3d !== 'parallel' },
            { label: 'Parallel', value: 'parallel', checked: v.projection3d === 'parallel' },
          ],
          (value) => onHost(() => st().updateView(viewId, { projection3d: value === 'parallel' ? 'parallel' : undefined })),
        )}
      >
        <span className="dn-vt">{projectionWord}</span>
      </Cell>
    </Row>
  );
  // The lens of a 3D view's saved camera (v123), as a focal length on a 36 x 24 mm frame, and its vertical shift.
  const lensRow = (field: 'lens' | 'shift', value: number, unit: string, title: string, patch: (n: number) => { fov?: number; shift?: number }) => (
    <Row field={field} pad={rowPad}>
      <input
        className="dn-vc dn-vin"
        type="number"
        step={1}
        aria-label={`${LABELS[field][0]} (${unit})`}
        key={`${field}-${value}`}
        defaultValue={value}
        title={title}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          const next = raw === '' ? null : Number(raw);
          if (next === value || (next !== null && !Number.isFinite(next))) return;
          const cam = v.camera3d ?? captureCamera3d() ?? DEFAULT_CAMERA_3D;
          const change = next === null ? { [field === 'lens' ? 'fov' : 'shift']: undefined } : patch(next);
          onHost(() => st().updateView(viewId, { camera3d: normalizeLens({ ...cam, ...change }) }));
        }}
      />
    </Row>
  );
  const lensRows = [
    <div key="lens">
      {lensRow('lens', Math.round(focalOfFov(v.camera3d?.fov ?? DEFAULT_FOV_3D)), 'mm', 'Focal length in mm, 35 mm equivalent. Empty = the standard lens.', (mm) => ({
        fov: fovOfFocal(Math.max(mm, 1)),
      }))}
    </div>,
    <div key="shift">
      {lensRow('shift', Math.round((v.camera3d?.shift ?? 0) * 100), '%', 'Raises (+) or lowers (-) the frame by this share of its height. Verticals stay upright.', (p) => ({
        shift: p / 100,
      }))}
    </div>,
  ];
  const sourceRow = (
    <Row field="source" pad={rowPad}>
      <Cell readOnly title={`Source: ${source}`}>
        <span className="dn-vt">{source}</span>
      </Cell>
    </Row>
  );

  const rows: ReactNode[] = [
    <Row key="mode" field="viewPreset" pad={rowPad}>
      <Cell open={openCell === key('viewPreset')} title={modeTitle} onOpen={pick('viewPreset', modeOptions, onMode)}>
        {preset ? (
          <>
            <NavIcon name="viewpreset" size={12} />
            <span className="dn-vt nm">{preset.name}</span>
            {mode === 'inherit' && <span className="dn-vn">from {folderName}</span>}
          </>
        ) : mode === 'inherit' ? (
          <>
            <span className="dn-vt mut">Inherit from folder</span>
            <span className="dn-vn">none set</span>
          </>
        ) : (
          <>
            <span className="dn-vt mut">Manual</span>
            {presets.length > 0 && <span className="dn-use">Use view preset</span>}
          </>
        )}
      </Cell>
    </Row>,
  ];

  if (preset) {
    rows.push(<div key="source">{sourceRow}</div>);
    if (preset.settings.scale === undefined) rows.push(<div key="scale">{scaleRow}</div>);
    if (v.kind === '3d') rows.push(<div key="projection">{projectionRow}</div>, ...lensRows);
    if (v.kind === 'plan') rows.push(<div key="planType">{planTypeRow}</div>, <div key="cut">{cutRow}</div>, <div key="siteLevels">{siteLevelsRow}</div>);
    if (v.kind !== '3d') rows.push(<div key="trace">{traceRow(preset.settings.trace !== undefined)}</div>);
    if (linesRow) rows.push(<div key="openingLines">{linesRow}</div>);
    if (glassRow) rows.push(<div key="glass">{glassRow}</div>);
    if (heightPlaneRow) rows.push(<div key="heightPlane">{heightPlaneRow}</div>);
  } else {
    rows.push(<div key="source">{sourceRow}</div>);
    rows.push(<div key="scale">{scaleRow}</div>);
    if (v.kind === '3d') rows.push(<div key="projection">{projectionRow}</div>, ...lensRows);
    if (v.kind === 'plan') rows.push(<div key="planType">{planTypeRow}</div>, <div key="cut">{cutRow}</div>, <div key="siteLevels">{siteLevelsRow}</div>);
    const layerPresets = Object.values(rm.layerPresets).sort((a, b) => a.name.localeCompare(b.name));
    const layersText = resolved.layerPresetId
      ? rm.layerPresets[resolved.layerPresetId]?.name ?? ''
      : resolved.hiddenLayers.length
        ? `Own layers, ${resolved.hiddenLayers.length} hidden`
        : 'Own layers, all shown';
    rows.push(
      <Row key="layers" field="layers" pad={rowPad}>
        <Cell
          open={openCell === key('layers')}
          title={`Layer preset: ${layersText}`}
          onOpen={pick(
            'layers',
            [
              { label: 'Own layers', value: '', checked: !resolved.layerPresetId },
              ...layerPresets.map((p) => ({ label: p.name, value: p.id, checked: resolved.layerPresetId === p.id })),
            ],
            (value) => onHost(() => st().setViewLayerPreset(viewId, value || null)),
          )}
        >
          <span className={`dn-vt${resolved.layerPresetId ? '' : ' mut'}`}>{layersText}</span>
        </Cell>
      </Row>,
    );
    const filters = Object.values(rm.renovationFilters);
    const renoName = resolved.renovationFilterId ? rm.renovationFilters[resolved.renovationFilterId]?.name ?? 'Show all' : 'Show all';
    rows.push(
      <Row key="reno" field="renovation" pad={rowPad}>
        <Cell
          open={openCell === key('renovation')}
          title={`Works status: ${renoName}`}
          onOpen={pick(
            'renovation',
            [
              { label: 'Show all', value: '', checked: !resolved.renovationFilterId },
              ...filters.map((f) => ({ label: f.name, value: f.id, checked: resolved.renovationFilterId === f.id })),
            ],
            (value) => onHost(() => st().setViewRenovationFilter(viewId, value || null)),
          )}
        >
          <span className={`dn-vt${resolved.renovationFilterId ? '' : ' mut'}`}>{renoName}</span>
        </Cell>
      </Row>,
    );
    if (v.kind !== '3d') rows.push(<div key="trace">{traceRow(false)}</div>);
    const styles = Object.values(host.styles3d);
    const styleName = resolved.style3dId ? host.styles3d[resolved.style3dId]?.name ?? 'Default' : 'Default';
    // A 2D view has no 3D style (K-24): opening it leaves the 3D tiles' style alone.
    if (v.kind === '3d') rows.push(
      <Row key="style" field="style3d" pad={rowPad}>
        <Cell
          open={openCell === key('style3d')}
          title={`3D style: ${styleName}`}
          onOpen={pick(
            'style3d',
            [
              { label: 'Default', value: '', checked: !resolved.style3dId },
              ...styles.map((s) => ({ label: s.name, value: s.id, checked: resolved.style3dId === s.id })),
            ],
            (value) => onHost(() => st().setViewStyle3d(viewId, value || null)),
          )}
        >
          <span className={`dn-vt${resolved.style3dId ? '' : ' mut'}`}>{styleName}</span>
        </Cell>
      </Row>,
    );
    if (linesRow) rows.push(<div key="openingLines">{linesRow}</div>);
    if (glassRow) rows.push(<div key="glass">{glassRow}</div>);
    if (heightPlaneRow) rows.push(<div key="heightPlane">{heightPlaneRow}</div>);
  }

  return (
    <div className="dn-opts" data-options-for={viewId}>
      <Marks marks={marks} />
      {rows}
    </div>
  );
};

const SORT_WORDS: Record<string, string> = { '': 'As placed', name: 'By name', source: 'By source' };

/**
 * A folder View preset picked in the row options. The prompt (UI-5 A) only
 * asks when a Manual view would look different: when every Manual view the
 * folder governs already matches the preset, nothing changes on screen, so the
 * folder takes the preset directly and those views stay Manual (only the
 * prompt's Apply turns a Manual view to Inherit). Picking the stored preset
 * again while a prompt is open just withdraws the prompt.
 */
export const pickFolderPreset = (
  host: SceneModel,
  folderId: Id,
  presetId: Id | null,
  promptOpen: boolean,
  onPreset: (presetId: Id | null) => void,
  onResolvePending: (policy: 'apply' | 'keepManual' | null) => void,
): void => {
  const stored = host.viewFolders[folderId]?.viewPresetId ?? null;
  if (promptOpen && presetId === stored) {
    onResolvePending(null);
    return;
  }
  if (presetId && !docOps.folderPresetPreview(host, folderId, presetId).length) {
    onResolvePending(null);
    onHost(() => st().setFolderPreset(folderId, presetId, 'keepManual'));
    return;
  }
  onPreset(presetId);
};

export const FolderOptionsBlock = ({
  host,
  folderId,
  pad,
  marks,
  openCell,
  openPicker,
  pending,
  onPreset,
  onResolvePending,
}: {
  host: SceneModel;
  folderId: Id;
  pad: number;
  marks: LineMark[];
  openCell: string | null;
  openPicker: OpenPicker;
  pending: PendingFolderPreset | null;
  /** The user picked a preset (null = none) for the folder. */
  onPreset: (presetId: Id | null) => void;
  onResolvePending: (policy: 'apply' | 'keepManual' | null) => void;
}) => {
  useEndFolderPresetWithSurface(folderId, 'navigator');
  const f = host.viewFolders[folderId];
  if (!f) return null;
  const preset = f.viewPresetId ? host.viewPresets[f.viewPresetId] : undefined;
  const presets = Object.values(host.viewPresets).sort((a, b) => a.name.localeCompare(b.name));
  const rowPad = pad + 18;
  const key = (field: string) => `${folderId}|${field}`;
  const mine = pending && pending.folderId === folderId ? pending : null;
  // While the prompt is open the cell shows the choice it asks about.
  const pendingPreset = mine ? host.viewPresets[mine.presetId] : undefined;
  const shown = pendingPreset ?? preset;
  return (
    <div className="dn-opts" data-options-for={folderId}>
      <Marks marks={marks} />
      <Row field="viewPreset" pad={rowPad}>
        <Cell
          open={openCell === key('viewPreset')}
          title={pendingPreset ? `${pendingPreset.name}: waiting for Keep manual views or Apply` : folderPresetTitle(host, folderId)}
          onOpen={(el) =>
            openPicker(
              el,
              key('viewPreset'),
              [
                { label: 'None', value: '', checked: !shown },
                ...presets.map((p) => ({ label: p.name, value: p.id, checked: shown?.id === p.id })),
              ],
              (value) => pickFolderPreset(host, folderId, value || null, !!mine, onPreset, onResolvePending),
            )
          }
        >
          {shown ? (
            <>
              <NavIcon name="viewpreset" size={12} />
              <span className="dn-vt nm" style={pendingPreset ? { fontStyle: 'italic' } : undefined}>
                {shown.name}
              </span>
            </>
          ) : (
            <span className="dn-vt mut">None</span>
          )}
        </Cell>
      </Row>
      {f.items.length > 1 && (
        <Row field="sort" pad={rowPad}>
          <Cell
            open={openCell === key('sort')}
            onOpen={(el) =>
              openPicker(
                el,
                key('sort'),
                Object.entries(SORT_WORDS).map(([value, label]) => ({ label, value, checked: (f.sort ?? '') === value })),
                (value) => onHost(() => st().setFolderSort(folderId, (value || null) as 'name' | 'source' | null)),
              )
            }
          >
            <span className="dn-vt">{SORT_WORDS[f.sort ?? '']}</span>
          </Cell>
        </Row>
      )}
      {/* The prompt sits last, in the flow, so no value row moves under it.
          A pick made in Properties asks there; this shows a note pointing to it. */}
      {mine && mine.origin === 'properties' && (
        <div className="dn-pend muted" role="status" style={{ marginLeft: rowPad }}>
          <span>{folderPendingElsewhere(mine.origin)}</span>
        </div>
      )}
      {mine && mine.origin !== 'properties' && (
        <div className="dn-pend" role="alert" style={{ marginLeft: rowPad }}>
          <span>
            {folderPendingText(mine.manualIds.length, mine.viewIds.length, host.viewPresets[mine.presetId]?.name ?? '')}
          </span>
          <span className="pa">
            <button type="button" className="dn-btn xs" onClick={() => onResolvePending('keepManual')}>
              Keep manual views
            </button>
            <button type="button" className="dn-btn xs primary" onClick={() => onResolvePending('apply')}>
              Apply
            </button>
          </span>
        </div>
      )}
    </div>
  );
};
