/**
 * The Properties rail for documentation records (S8, §4.3, UI-40..43): one
 * editor per kind, shown when nothing on the canvas is selected. The rail
 * follows the last thing picked: a Navigator row (`railItem`), else the open
 * sheet's selected drawing, else the open sheet itself.
 *
 * - Sheet: number, name, sheet group, sheet template (page size without
 *   one), and the text fields its template exposes (status, drawn, ...).
 * - Sheet group: name, prefix, numbering, and the text fields its sheets inherit.
 * - Drawing: title (follows the view, or custom), show title, number; a 2D
 *   drawing also lines up with a plan drawing or keeps its own scale. A view
 *   drawing's scale shows read-only: it is the view's (D6 A).
 * - Sheet template: name, page size, margins, default for new sheets.
 * - View: name and scale, what a section does below the ground, and the sheets it is placed on.
 * - View folder: name, View preset, and how many views it holds.
 *
 * A breadcrumb heads each editor (UI-41): the item, then its parents as links
 * that move the rail without opening anything. Every edit is one store
 * action, one `commit()` (UI-43); the model comes back first when a 2D
 * drawing or definition is open (A1), and the rail keeps its item.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  PAPER_SIZES_MM,
  drawingNumber,
  drawingScaleOf,
  modelViewOf,
  drawingShowsNorthPoint,
  drawingShowsScaleBar,
  drawingTakesNorthPoint,
  drawingTitle,
  scheduleDrawingSize,
  effectiveSheetSize,
  resolveViewSettings,
  scaleLabel,
  sheetNumberOf,
  sheetTextTokens,
  templateFieldTokens,
  type Id,
  type PaperSize,
  type SceneModel,
  type Sheet,
  type SheetGroup,
  type View,
  hostModelOf,
  hostSpaceIdOf,
  isHostActiveOf,
  viewDrift,
  workingSettings,
  drawingFrameRect,
  pictureViewOf,
} from '@core/index';
import { PictureLine, PrintAs, UpdateAllPictures } from './PictureFields';
import { useStore, hostModel, type AppState } from '@state/store';
import { driftOf } from '@state/workingCopy';
import type { RailItem } from '@state/slices/doc';
import {
  folderPendingElsewhere,
  folderPendingText,
  folderPresetTitle,
  pickFolderPreset,
  useEndFolderPresetWithSurface,
} from '@ui/navigator/ViewOptionsBlock';
import '@ui/navigator/navigator.css';
import { PropCard } from './PropCard';
import { ScheduleRail } from '@ui/schedules/ScheduleRail';
import { TemplateMargins } from './TemplateMargins';
import { BelowGroundField } from './kinds/BelowGroundField';

const st = () => useStore.getState();
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * A drawing link in the sheet's Drawings list. On the open sheet it SELECTS
 * the drawing (the same as clicking it on the page), so the arrow nudge and
 * Delete act on it; on a sheet that is not open it only moves the rail.
 */
export const pickRailDrawing = (sheetId: Id, viewportId: Id): void => {
  const s = st();
  if (s.activeSheetId === sheetId) {
    if (!s.model.sheets[sheetId]) s.ensureHostActive();
    st().selectDrawing({ sheetId, viewportId });
    const sel = st().selectedDrawing;
    if (sel && sel.sheetId === sheetId && sel.viewportId === viewportId) return;
  }
  st().setRailItem({ kind: 'drawing', sheetId, viewportId });
};

/** Run a rail edit on the model (A1), keeping the rail on its item. */
const act = (fn: (s: AppState) => void): void => {
  const keep = st().railItem;
  st().ensureHostActive();
  if (keep && !st().railItem) st().setRailItem(keep);
  fn(st());
};

type OwnNumbering = NonNullable<SheetGroup['numbering']>;

/**
 * The numbering after a Start / Step / Digits edit, or null when the input is
 * refused and the field goes back to the stored value. Only an empty Digits
 * field clears the padding; text that is not a number never changes anything.
 */
export const numberingEdit = (own: OwnNumbering, field: 'start' | 'step' | 'digits', v: string): OwnNumbering | null => {
  const t = v.trim();
  if (t === '') return field === 'digits' ? { ...own, digits: undefined } : null;
  const n = Math.round(Number(t));
  if (!Number.isFinite(n)) return null;
  if (field === 'start') return n >= 0 ? { ...own, start: n } : null;
  if (field === 'step') return n > 0 ? { ...own, step: n } : null;
  return n > 0 ? { ...own, digits: n } : null;
};

/**
 * The breadcrumb after a view's name: the storey of a plan view, the section
 * line of a section or elevation. Left out when it reads the same as the view
 * name (a plan view is named after its storey by default), so the trail never
 * says 'GROUND FLOOR > GROUND FLOOR'.
 */
export const viewSourceCrumb = (host: SceneModel, view: View | undefined): string | undefined => {
  if (!view) return undefined;
  const source =
    view.kind === 'plan' && view.levelId
      ? host.levels[view.levelId]?.name
      : view.sectionLineId
        ? host.sectionLines[view.sectionLineId]?.name
        : undefined;
  if (!source || source.trim().toLowerCase() === view.name.trim().toLowerCase()) return undefined;
  return source;
};

/** A text input that commits on blur or Enter; Escape puts the stored value back. */
const Field = ({
  label,
  value,
  placeholder,
  onCommit,
  title,
  marker,
  note,
  inputTitle,
  stack,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
  title?: string;
  /** Shown before the label (the working copy's changed dot). */
  marker?: ReactNode;
  /** A short muted note after the label, e.g. where an inherited value comes from. */
  note?: string;
  /** Tooltip of the input itself (the full value when the field is too narrow). */
  inputTitle?: string;
  /** Label on its own line above a full-width input (long values, a source note). */
  stack?: boolean;
}) => (
  <label className={stack ? 'settings-field rail-stack' : 'settings-field'} title={title}>
    <span>
      {marker}
      {label}
      {note && <span className="rail-from"> {note}</span>}
    </span>
    <input
      type="text"
      key={value}
      defaultValue={value}
      placeholder={placeholder}
      title={inputTitle}
      aria-label={label}
      onBlur={(e) => {
        const v = e.target.value;
        if (v.trim() !== value.trim()) onCommit(v);
        e.target.value = value;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
        e.stopPropagation();
      }}
    />
  </label>
);

/** A scale input (the denominator: 100 for 1:100). */
const ScaleField = ({
  label,
  value,
  onCommit,
  marker,
  title,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  marker?: ReactNode;
  title?: string;
}) => (
  <Field
    label={label}
    value={String(value)}
    marker={marker}
    title={title ?? 'Scale denominator: 100 for 1:100'}
    onCommit={(v) => {
      const n = Number(v.replace(/^1:/, ''));
      if (Number.isFinite(n) && n > 0) onCommit(n);
    }}
  />
);

/** The rail's breadcrumb: the item, then its parents (links move the rail). */
const Crumbs = ({ items }: { items: { label: string; to?: RailItem | null }[] }) => (
  <div className="rail-crumbs">
    {items.map((c, i) => (
      <span key={i}>
        {i > 0 && '› '}
        {i === 0 ? (
          <strong>{c.label}</strong>
        ) : c.to ? (
          <button className="linklike" onClick={() => st().setRailItem(c.to!)}>
            {c.label}
          </button>
        ) : (
          c.label
        )}
      </span>
    ))}
  </div>
);

/** Collapsed extra detail (MAIN RULE: critical information first). */
const More = ({ label, children }: { label: string; children: ReactNode }) => (
  <details className="rail-more">
    <summary>{label}</summary>
    {children}
  </details>
);

/** The text fields a sheet's templates expose, with the values the sheet would print. */
const exposedFields = (s: AppState, host: SceneModel, sheet: Sheet): string[] => {
  const tpl = sheet.masterId ? s.masterModelById(sheet.masterId) : null;
  const tokens = tpl ? templateFieldTokens(tpl, host) : [];
  for (const k of Object.keys(sheet.fields ?? {})) if (!tokens.some((t) => t.toLowerCase() === k.toLowerCase())) tokens.push(k);
  return tokens;
};

/**
 * Where an empty sheet text field takes its value from: a sheet group of the
 * sheet's group chain that sets it, else the project information, else
 * nowhere (null).
 */
export const inheritedFieldSource = (host: SceneModel, sheet: Sheet, token: string): 'group' | 'project' | null => {
  const key = token.trim().toLowerCase();
  const seen = new Set<Id>();
  for (let gid = sheet.groupId; gid && !seen.has(gid); gid = host.sheetGroups[gid]?.parentId) {
    seen.add(gid);
    const f = host.sheetGroups[gid]?.fields ?? {};
    if (Object.entries(f).some(([k, v]) => k.trim().toLowerCase() === key && v.trim())) return 'group';
  }
  const project = Object.values(host.projectInfo).find((e) => e.name.trim().toLowerCase() === key);
  return project?.value.trim() ? 'project' : null;
};

// --- Sheet -------------------------------------------------------------------

export const SheetRail = ({ sheetId }: { sheetId: Id }) => {
  const host = useStore(hostModel);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  useStore((s) => s.inactiveSpaceData);
  const sheet = host.sheets[sheetId];
  if (!sheet) return null;
  const templates = spaceOrder.filter((id) => spaces[id]?.master);
  const template = sheet.masterId && spaces[sheet.masterId]?.master ? spaces[sheet.masterId] : null;
  const group = sheet.groupId ? host.sheetGroups[sheet.groupId] : undefined;
  const size = effectiveSheetSize(sheet, st().mastersForRender());
  const fields = exposedFields(st(), host, sheet);
  // What each field prints without the sheet's own value (its group's, else the project's).
  const inherited = sheetTextTokens(host, { ...sheet, fields: {} }, size);
  const projectValue = (t: string) =>
    Object.values(host.projectInfo).find((e) => e.name.trim().toLowerCase() === t.trim().toLowerCase())?.value;
  const drawings = Object.values(sheet.viewports);
  return (
    <>
      <Crumbs
        items={[
          { label: `Sheet ${sheetNumberOf(host, sheet)}` },
          ...(group ? [{ label: group.name, to: { kind: 'sheetGroup', id: group.id } as RailItem }] : []),
          // The template the sheet prints on (the old sheet panel's "Edit template" shortcut).
          ...(template ? [{ label: template.name, to: { kind: 'template', id: template.id } as RailItem }] : []),
        ]}
      />
      <PropCard title="Sheet" icon="rectangle">
      <Field label="Number" value={sheetNumberOf(host, sheet)} onCommit={(v) => act((s) => s.setSheetNumber(sheetId, v))} />
      <Field label="Name" value={sheet.name} onCommit={(v) => v.trim() && act((s) => s.renameSheet(sheetId, v))} />
      <label className="settings-field rail-stack">
        <span>Sheet group</span>
        <select value={group ? group.id : ''} onChange={(e) => act((s) => s.setSheetGroup(sheetId, e.target.value || null))}>
          <option value="">None</option>
          {Object.values(host.sheetGroups)
            .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
            .map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
        </select>
      </label>
      <label className="settings-field rail-stack">
        <span>Sheet template</span>
        <select value={template ? template.id : ''} onChange={(e) => act((s) => s.setSheetMaster(sheetId, e.target.value || null))}>
          <option value="">None (plain title strip)</option>
          {templates.map((id) => (
            <option key={id} value={id}>
              {spaces[id].name} · {spaces[id].master!.size}
            </option>
          ))}
        </select>
      </label>
      {template ? (
        <div className="settings-field" title="The sheet template sets the page size">
          <span>Page size</span>
          <span className="muted">{template.master!.size}, from the template</span>
        </div>
      ) : (
        <label className="settings-field">
          <span>Page size</span>
          <select value={sheet.size} onChange={(e) => act((s) => s.setSheetSize(sheetId, e.target.value as PaperSize))}>
            {(Object.keys(PAPER_SIZES_MM) as PaperSize[]).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="settings-field">
        <span>Page border</span>
        <input
          type="checkbox"
          checked={sheet.pageBorder !== false}
          title="The 0.4 mm page edge in print"
          onChange={(e) => act((s) => s.setSheetPageBorder(sheetId, e.target.checked))}
        />
      </label>
      </PropCard>
      <PropCard title="Text fields" icon="text">
      {fields.map((t) => {
        const own = sheet.fields?.[Object.keys(sheet.fields ?? {}).find((k) => k.toLowerCase() === t.toLowerCase()) ?? t] ?? '';
        const from = own.trim() ? null : inheritedFieldSource(host, sheet, t);
        const shown = inherited[t] || projectValue(t) || '';
        return (
          <Field
            key={t}
            label={t}
            value={own}
            placeholder={shown}
            note={from && shown ? `(from ${from})` : undefined}
            inputTitle={from && shown ? shown : undefined}
            stack
            title={`{{${t}}} on this sheet; empty uses the sheet group's or the project's value`}
            onCommit={(v) => act((s) => s.setSheetField(sheetId, t, v.trim() ? v : null))}
          />
        );
      })}
      </PropCard>
      {drawings.length > 0 && (
        <More label={`Drawings (${drawings.length})`}>
          {drawings.map((vp) => {
            const scale = pictureViewOf(host, vp) ? null : drawingScaleOf(host, sheet, vp);
            return (
              <p className="muted small" key={vp.id}>
                <button
                  className="linklike"
                  onClick={() => pickRailDrawing(sheetId, vp.id)}
                >
                  {drawingNumber(sheet.viewports, vp.id)} · {drawingTitle(host, vp, spaces)}
                </button>
                {scale ? ` · ${scaleLabel(scale)}` : ''}
              </p>
            );
          })}
          <UpdateAllPictures model={host} sheetId={sheetId} />
        </More>
      )}
    </>
  );
};

// --- Sheet group -------------------------------------------------------------

export const SheetGroupRail = ({ groupId }: { groupId: Id }) => {
  const host = useStore(hostModel);
  const spaces = useStore((s) => s.spaces);
  const [, redraw] = useState(0);
  const g = host.sheetGroups[groupId];
  if (!g) return null;
  const parent = g.parentId ? host.sheetGroups[g.parentId] : undefined;
  const own = g.numbering?.mode === 'own' ? g.numbering : null;
  const commitNumbering = (field: 'start' | 'step' | 'digits', v: string) => {
    const next = own && numberingEdit(own, field, v);
    if (next) act((s) => s.updateSheetGroup(groupId, { numbering: next }));
    else redraw((x) => x + 1);
  };
  // Fields any sheet template exposes, plus the ones the group already sets.
  const tokens: string[] = [];
  for (const id of Object.keys(spaces)) {
    const tpl = spaces[id]?.master ? st().masterModelById(id) : null;
    for (const t of tpl ? templateFieldTokens(tpl, host) : [])
      if (!tokens.some((x) => x.toLowerCase() === t.toLowerCase())) tokens.push(t);
  }
  for (const k of Object.keys(g.fields ?? {})) if (!tokens.some((x) => x.toLowerCase() === k.toLowerCase())) tokens.push(k);
  const sheets = Object.values(host.sheets).filter((s) => s.groupId === groupId).length;
  return (
    <>
      <Crumbs
        items={[
          { label: g.name },
          ...(parent ? [{ label: parent.name, to: { kind: 'sheetGroup', id: parent.id } as RailItem }] : []),
        ]}
      />
      <PropCard title="Sheet group" icon="group">
      <Field label="Name" value={g.name} onCommit={(v) => v.trim() && act((s) => s.updateSheetGroup(groupId, { name: v }))} />
      <Field
        label="Prefix"
        value={g.numberPrefix ?? ''}
        placeholder="e.g. DA-"
        onCommit={(v) => act((s) => s.updateSheetGroup(groupId, { numberPrefix: v.trim() || null }))}
      />
      {/* Stacked like Sheet template: the select gets the column's full width. */}
      <label className="settings-field rail-stack">
        <span>Numbering</span>
        <select
          value={own ? 'own' : 'book'}
          onChange={(e) =>
            act((s) =>
              s.updateSheetGroup(groupId, {
                numbering: e.target.value === 'own' ? { mode: 'own', start: 100, step: 10, digits: 3 } : null,
              }),
            )
          }
        >
          <option value="book">Follows the book</option>
          <option value="own">Own sequence</option>
        </select>
      </label>
      {own && (
        <>
          <Field
            label="Start"
            value={String(own.start)}
            onCommit={(v) => commitNumbering('start', v)}
          />
          <Field
            label="Step"
            value={String(own.step)}
            onCommit={(v) => commitNumbering('step', v)}
          />
          <Field
            label="Digits"
            value={String(own.digits ?? '')}
            placeholder="none"
            onCommit={(v) => commitNumbering('digits', v)}
          />
        </>
      )}
      </PropCard>
      <PropCard title="Text fields for its sheets" icon="text">
      {tokens.map((t) => (
        <Field
          key={t}
          label={t}
          value={g.fields?.[Object.keys(g.fields ?? {}).find((k) => k.toLowerCase() === t.toLowerCase()) ?? t] ?? ''}
          title={`{{${t}}} on every sheet in the group that sets no value of its own`}
          onCommit={(v) => act((s) => s.setSheetGroupField(groupId, t, v.trim() ? v : null))}
        />
      ))}
      </PropCard>
      <p className="muted small">
        {sheets} sheet{sheets === 1 ? '' : 's'}
      </p>
    </>
  );
};

// --- Drawing -----------------------------------------------------------------

export const DrawingRail = ({ sheetId, viewportId }: { sheetId: Id; viewportId: Id }) => {
  const host = useStore(hostModel);
  const spaces = useStore((s) => s.spaces);
  const sheet = host.sheets[sheetId];
  const vp = sheet?.viewports[viewportId];
  if (!sheet || !vp) return null;
  const view = vp.itemId ? undefined : host.views[vp.viewId];
  const followName = vp.scheduleId
    ? (host.schedules?.[vp.scheduleId]?.name ?? 'Missing schedule')
    : vp.itemId
      ? (spaces[vp.itemId]?.name ?? '2D drawing')
      : (view?.name ?? 'Missing view');
  const scale = drawingScaleOf(host, sheet, vp);
  const plans = Object.values(sheet.viewports).filter((o) => modelViewOf(host, o)?.kind === 'plan');
  const frame = drawingFrameRect(host, vp);
  const source = viewSourceCrumb(host, view);
  const picture = !!pictureViewOf(host, vp);
  // The frame keeps its top left corner.
  const resize = (side: 'w' | 'h', v: string) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 10) return;
    const r = vp.sheetRect;
    act((s) => s.moveViewport(sheetId, viewportId, side === 'w' ? { w: n } : { h: n, y: r.y + r.h - n }));
  };
  return (
    <>
      <Crumbs
        items={[
          { label: `Drawing ${drawingNumber(sheet.viewports, vp.id)}` },
          ...(view ? [{ label: view.name, to: { kind: 'view', id: view.id } as RailItem }] : []),
          ...(source ? [{ label: source }] : []),
          ...(vp.itemId ? [{ label: followName }] : []),
          ...(vp.scheduleId ? [{ label: followName, to: { kind: 'schedule', id: vp.scheduleId } as RailItem }] : []),
          { label: `Sheet ${sheetNumberOf(host, sheet)}`, to: { kind: 'sheet', id: sheetId } as RailItem },
        ]}
      />
      <PropCard title="Drawing" icon="crop">
      <Field
        label="Title"
        value={vp.title ?? ''}
        placeholder={followName}
        title="Empty follows the name"
        onCommit={(v) => act((s) => s.setDrawingTitle(sheetId, viewportId, v.trim() ? v : null))}
      />
      <label className="settings-field">
        <span>Show title</span>
        <input
          type="checkbox"
          checked={!vp.titleHidden}
          onChange={(e) => act((s) => s.setDrawingTitleHidden(sheetId, viewportId, !e.target.checked))}
        />
      </label>
      {view?.kind === '3d' && <PrintAs sheetId={sheetId} vp={vp} />}
      {picture && (
        <>
          <Field label="Width mm" value={String(round1(vp.sheetRect.w))} onCommit={(v) => resize('w', v)} />
          <Field label="Height mm" value={String(round1(vp.sheetRect.h))} onCommit={(v) => resize('h', v)} />
          <PictureLine model={host} vp={vp} />
        </>
      )}
      {!vp.scheduleId && !picture && (
        <label className="settings-field">
          <span>Scale bar</span>
          <input
            type="checkbox"
            checked={drawingShowsScaleBar(host, vp)}
            onChange={(e) => act((s) => s.setDrawingMark(sheetId, viewportId, 'scaleBar', e.target.checked))}
          />
        </label>
      )}
      {drawingTakesNorthPoint(host, vp) && (
        <label className="settings-field">
          <span>North point</span>
          <input
            type="checkbox"
            checked={drawingShowsNorthPoint(host, vp)}
            onChange={(e) => act((s) => s.setDrawingMark(sheetId, viewportId, 'northPoint', e.target.checked))}
          />
        </label>
      )}
      <Field
        label="Number"
        value={drawingNumber(sheet.viewports, vp.id)}
        onCommit={(v) => act((s) => s.setDrawingNumber(sheetId, viewportId, v))}
      />
      {vp.itemId ? (
        <>
          <label className="settings-field rail-stack" title="Lined up: the plan drawing's scale, shared coordinates, moves with it">
            <span>Line up with</span>
            <select
              value={vp.alignWith && sheet.viewports[vp.alignWith] ? vp.alignWith : ''}
              onChange={(e) => act((s) => s.setDrawingAlign(sheetId, viewportId, e.target.value || null))}
            >
              <option value="">Nothing (own position)</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {drawingNumber(sheet.viewports, p.id)} · {drawingTitle(host, p)}
                </option>
              ))}
            </select>
          </label>
          {vp.alignWith && sheet.viewports[vp.alignWith] ? (
            <p className="muted small">Scale {scale ? scaleLabel(scale) : ''}, from the plan drawing.</p>
          ) : (
            <ScaleField
              label="Scale 1:"
              value={vp.scale ?? 100}
              onCommit={(n) => act((s) => s.setItemDrawingScale(sheetId, viewportId, n))}
            />
          )}
        </>
      ) : vp.scheduleId ? (
        <Field
          label="Table size %"
          value={String(Math.round(scheduleDrawingSize(vp) * 100))}
          title="100 = text 2.6 mm high"
          onCommit={(v) => {
            const n = Number(v.replace('%', ''));
            if (Number.isFinite(n) && n >= 50 && n <= 400) act((s) => s.setItemDrawingScale(sheetId, viewportId, 100 / n));
          }}
        />
      ) : picture ? null : (
        <p className="muted small">Scale {scale ? scaleLabel(scale) : ''}, set by the view.</p>
      )}
      <p className="muted small">
        {vp.clip && !picture && (
          <>
            <button className="linklike" onClick={() => act((s) => s.setViewportClip(sheetId, viewportId, null))}>
              Clear crop
            </button>{' '}
          </>
        )}
        <button
          className="linklike"
          onClick={() =>
            act((s) => {
              s.removeViewport(sheetId, viewportId);
              s.selectDrawing(null);
              s.setRailItem(null);
            })
          }
        >
          Delete drawing
        </button>
      </p>
      <More label="Placement">
        <p className="muted small">
          x {frame.x.toFixed(1)} mm, y {frame.y.toFixed(1)} mm, {frame.w.toFixed(0)} by {frame.h.toFixed(0)} mm
        </p>
      </More>
  </PropCard>
    </>
  );
};

// --- Sheet template ------------------------------------------------------------

export const TemplateRail = ({ templateId }: { templateId: Id }) => {
  const host = useStore(hostModel);
  const space = useStore((s) => s.spaces[templateId]);
  if (!space?.master) return null;
  const isDefault = host.docSettings.defaultTemplateId === templateId;
  const usedBy = Object.values(host.sheets).filter((s) => s.masterId === templateId).length;
  return (
    <>
      <Crumbs items={[{ label: space.name }, { label: 'Sheet templates' }]} />
      <PropCard title="Sheet template" icon="rectangle">
      <Field label="Name" value={space.name} onCommit={(v) => v.trim() && st().renameSpace(templateId, v.trim())} />
      <label className="settings-field">
        <span>Page size</span>
        <select value={space.master.size} onChange={(e) => st().setMasterSize(templateId, e.target.value as PaperSize)}>
          {(Object.keys(PAPER_SIZES_MM) as PaperSize[]).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      <TemplateMargins key={templateId} templateId={templateId} />
      <label className="settings-field" title="New sheets use this template">
        <span>Default for new sheets</span>
        <input
          type="checkbox"
          checked={isDefault}
          onChange={(e) => st().setDefaultTemplate(e.target.checked ? templateId : null)}
        />
      </label>
      <p className="muted small">
        Used by {usedBy} sheet{usedBy === 1 ? '' : 's'}
      </p>
  </PropCard>
    </>
  );
};

// --- View --------------------------------------------------------------------

/** The View settings card's wording for a working value not saved to the view. */
export const SCALE_NOT_SAVED = 'Changed, not saved to the view';

/**
 * The model's working scale while `viewId` is its linked settings view and
 * the scale differs from the stored one, else null. Read through the host
 * (A1), as the Navigator's changed dot is: while a 2D drawing or another item
 * is open, the model's working copy is parked in `workingCopies`.
 */
export const driftedWorkingScale = (s: AppState, viewId: Id): number | null => {
  if (isHostActiveOf(s)) {
    return s.settingsViewId === viewId && s.workingScale !== null && driftOf(s).some((d) => d.field === 'scale')
      ? s.workingScale
      : null;
  }
  const wc = s.workingCopies[hostSpaceIdOf(s)];
  if (!wc || wc.settingsViewId !== viewId || wc.workingScale === null) return null;
  const m = hostModelOf(s);
  const view = m.views[viewId];
  return view && viewDrift(workingSettings(wc), view, m).some((d) => d.field === 'scale') ? wc.workingScale : null;
};

export const ViewRail = ({ viewId }: { viewId: Id }) => {
  const host = useStore(hostModel);
  // The linked settings view whose working scale differs: the canvases draw
  // at the working scale, so show it with the View settings card's marker.
  const working = useStore((s) => driftedWorkingScale(s, viewId));
  const view = host.views[viewId];
  if (!view) return null;
  const resolved = resolveViewSettings(view, host);
  const presetScale = resolved.viewPresetId ? host.viewPresets[resolved.viewPresetId]?.settings.scale : undefined;
  const placed = Object.values(host.sheets).filter((s) => Object.values(s.viewports).some((vp) => vp.viewId === viewId));
  const source = viewSourceCrumb(host, view);
  const line = view.sectionLineId ? host.sectionLines[view.sectionLineId] : undefined;
  return (
    <>
      <Crumbs items={[{ label: view.name }, ...(source ? [{ label: source }] : [])]} />
      <PropCard title="View" icon="show">
      <Field label="Name" value={view.name} onCommit={(v) => v.trim() && act((s) => s.renameView(viewId, v))} />
      {view.kind !== '3d' &&
        (presetScale ? (
          <p className="muted small">Scale {scaleLabel(resolved.scale)}, from its view preset.</p>
        ) : (
          <ScaleField
            label="Scale 1:"
            value={working ?? resolved.scale}
            marker={working !== null ? <span className="vt-wdot" title={SCALE_NOT_SAVED} aria-label={SCALE_NOT_SAVED} /> : undefined}
            title={working !== null ? `${SCALE_NOT_SAVED}: the view stores ${scaleLabel(resolved.scale)}` : undefined}
            onCommit={(n) => act((s) => s.setViewScale(viewId, n))}
          />
        ))}
      {line && <BelowGroundField model={host} line={line} onChange={(hidden) => act((s) => s.setSectionBelowGround(line.id, hidden))} />}
      {placed.length > 0 && (
        <More label={`Placed on (${placed.length})`}>
          {placed.map((s) => (
            <p className="muted small" key={s.id}>
              <button className="linklike" onClick={() => st().setRailItem({ kind: 'sheet', id: s.id })}>
                {sheetNumberOf(host, s)} {s.name}
              </button>
            </p>
          ))}
        </More>
      )}
  </PropCard>
    </>
  );
};

// --- View folder -------------------------------------------------------------

/** The views a folder holds, its subfolders' included. */
export const folderViewCount = (host: SceneModel, folderId: Id, seen = new Set<Id>()): number => {
  const f = host.viewFolders[folderId];
  if (!f || seen.has(folderId)) return 0;
  seen.add(folderId);
  let n = f.items.filter((id) => host.views[id]).length;
  for (const c of Object.values(host.viewFolders)) if (c.parentId === folderId) n += folderViewCount(host, c.id, seen);
  return n;
};

/**
 * A view folder: name, View preset and how many views it holds. The preset
 * picker offers what the folder's row options offer, and asks the same
 * question first when Manual views in scope would be made to inherit.
 */
export const FolderRail = ({ folderId }: { folderId: Id }) => {
  const host = useStore(hostModel);
  // The waiting choice is shared with the Navigator's folder options. The
  // question shows where the pick was made; a Navigator pick shows a note here.
  const shared = useStore((s) => s.pendingFolderPreset);
  useEndFolderPresetWithSurface(folderId, 'properties');
  const f = host.viewFolders[folderId];
  if (!f) return null;
  const pending = shared && shared.folderId === folderId ? shared : null;
  const parent = f.parentId ? host.viewFolders[f.parentId] : undefined;
  const preset = f.viewPresetId ? host.viewPresets[f.viewPresetId] : undefined;
  const presets = Object.values(host.viewPresets).sort((a, b) => a.name.localeCompare(b.name));
  const count = folderViewCount(host, folderId);
  const choose = (presetId: Id | null) =>
    pickFolderPreset(
      host,
      folderId,
      presetId,
      !!pending,
      (id) => st().chooseFolderPreset(folderId, id, 'properties'),
      (policy) => st().resolveFolderPreset(policy),
    );
  const resolve = (policy: 'apply' | 'keepManual') => st().resolveFolderPreset(policy);
  return (
    <>
      <Crumbs
        items={[
          { label: f.name },
          ...(parent ? [{ label: parent.name, to: { kind: 'folder', id: parent.id } as RailItem }] : []),
        ]}
      />
      <PropCard title="Folder" icon="open">
      <Field label="Name" value={f.name} onCommit={(v) => v.trim() && act((s) => s.renameFolder(folderId, v.trim()))} />
      <label className="settings-field rail-stack" title={folderPresetTitle(host, folderId)}>
        <span>View preset</span>
        <select aria-label="View preset" value={pending?.presetId ?? preset?.id ?? ''} onChange={(e) => choose(e.target.value || null)}>
          <option value="">None</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {pending && pending.origin !== 'properties' && (
        <p className="muted small" role="status">
          {folderPendingElsewhere(pending.origin)}
        </p>
      )}
      {pending && pending.origin === 'properties' && (
        <div className="dn-pend" role="alert">
          <span>
            {folderPendingText(pending.manualIds.length, pending.viewIds.length, host.viewPresets[pending.presetId]?.name ?? '')}
          </span>
          <span className="pa">
            <button type="button" className="dn-btn xs" onClick={() => resolve('keepManual')}>
              Keep manual views
            </button>
            <button type="button" className="dn-btn xs primary" onClick={() => resolve('apply')}>
              Apply
            </button>
          </span>
        </div>
      )}
      <p className="muted small">
        {count} view{count === 1 ? '' : 's'}
      </p>
  </PropCard>
    </>
  );
};

/** The editor for a rail item; null when the record is gone. */
export const DocRail = ({ item }: { item: RailItem }) => {
  switch (item.kind) {
    case 'sheet':
      return <SheetRail sheetId={item.id} />;
    case 'sheetGroup':
      return <SheetGroupRail groupId={item.id} />;
    case 'drawing':
      return <DrawingRail sheetId={item.sheetId} viewportId={item.viewportId} />;
    case 'template':
      return <TemplateRail templateId={item.id} />;
    case 'view':
      return <ViewRail viewId={item.id} />;
    case 'folder':
      return <FolderRail folderId={item.id} />;
    case 'schedule':
      return <ScheduleRail scheduleId={item.id} />;
    default:
      return null;
  }
};

/** Whether a rail item still names a record (a deleted one drops back to the open sheet). */
export const railItemLive = (s: AppState, item: RailItem | null): boolean => {
  if (!item) return false;
  const m = hostModel(s);
  switch (item.kind) {
    case 'sheet':
      return !!m.sheets[item.id];
    case 'sheetGroup':
      return !!m.sheetGroups[item.id];
    case 'drawing':
      return !!m.sheets[item.sheetId]?.viewports[item.viewportId];
    case 'template':
      return !!s.spaces[item.id]?.master;
    case 'view':
      return !!m.views[item.id];
    case 'folder':
      return !!m.viewFolders[item.id];
    case 'schedule':
      return !!m.schedules?.[item.id];
    default:
      return false;
  }
};

/** A rail label for the panel head (what the rail shows). */
export const railItemWord = (item: RailItem): string =>
  item.kind === 'sheetGroup' ? 'sheet group' : item.kind === 'template' ? 'sheet template' : item.kind === 'folder' ? 'view folder' : item.kind;

/** The rail item for what the focused tile shows: its saved view or its sheet; null for an unsaved viewpoint. */
export const focusedTileRail = (s: AppState): RailItem | null => {
  const tile = s.tiles.tiles[s.tiles.focusedTileId];
  const refId = tile?.item.refId;
  if (!tile || !refId) return null;
  const kind = tile.item.kind;
  if (kind === 'sheet') return hostModel(s).sheets[refId] ? { kind: 'sheet', id: refId } : null;
  if (kind === 'schedule') return hostModel(s).schedules?.[refId] ? { kind: 'schedule', id: refId } : null;
  if ((kind === 'plan' || kind === 'cut' || kind === '3d') && hostModel(s).views[refId]) return { kind: 'view', id: refId };
  return null;
};

const sameRail = (a: RailItem | null, b: RailItem | null): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The rail once the focus moved to another tile (or the focused tile shows
 * something else): a view or sheet rail follows the tile, so Properties never
 * keeps describing a view no tile has focus on. An empty rail follows too, so
 * a view tile focused again after the focus left it shows its view; only the
 * open sheet's own tile leaves an empty rail empty (it already describes that
 * sheet and its selected drawing). A drawing, sheet group or template picked
 * in the Navigator stays. `undefined` = keep the rail as it is.
 */
export const railAfterFocus = (s: AppState): RailItem | null | undefined => {
  const cur = s.railItem;
  if (cur && cur.kind !== 'view' && cur.kind !== 'sheet' && cur.kind !== 'schedule') return undefined;
  const next = focusedTileRail(s);
  if (!cur && next?.kind === 'sheet' && next.id === s.activeSheetId) return undefined;
  return sameRail(cur, next) ? undefined : next;
};

/**
 * Whether a pointer button is held. A press that moves focus into a tile is
 * usually an empty-canvas click too, and the canvas clears the selection (and
 * the rail) on its pointer-up; the rail follow then waits for that release so
 * the clear cannot undo it.
 */
let pointerHeld = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => { pointerHeld = true; }, true);
  window.addEventListener('pointerup', () => { pointerHeld = false; }, true);
  window.addEventListener('pointercancel', () => { pointerHeld = false; }, true);
}

/** Keep the rail on the focused tile (mounted by the Properties panel). */
export const useRailFollowsFocus = (): void => {
  const sig = useStore((s) => {
    const tile = s.tiles.tiles[s.tiles.focusedTileId];
    return tile ? `${tile.id}|${tile.item.kind}|${tile.item.refId ?? ''}` : '';
  });
  const last = useRef(sig);
  useEffect(() => {
    if (last.current === sig) return;
    last.current = sig;
    const follow = () => {
      const next = railAfterFocus(st());
      if (next !== undefined) st().setRailItem(next);
    };
    if (!pointerHeld) {
      follow();
      return;
    }
    // Run after every pointer-up handler of this gesture (the canvas clear
    // included): a bubbling window listener added now runs after theirs, and
    // the timeout lets any state they set settle first.
    const onUp = () => {
      window.removeEventListener('pointerup', onUp);
      setTimeout(follow, 0);
    };
    window.addEventListener('pointerup', onUp);
    return () => window.removeEventListener('pointerup', onUp);
  }, [sig]);
};
