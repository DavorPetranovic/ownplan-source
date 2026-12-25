/**
 * The View settings card (S7; K-21 / K-23, M9 B, UI-53, OQ-22): the one place
 * that edits the shared working copy every tile draws through. It opens from
 * any tile's link badge and speaks for every tile, so it shows only the
 * fields the tiles on screen use: Scale with a 2D tile, 3D style with a 3D
 * tile; Layer preset and Works status always; Trace with a 2D tile (the
 * drawing traced under the canvas, screen only, never printed); Hidden
 * elements while the open view hides some. When the working copy differs from the stored view, a
 * Changed row lists the differences and holds Update view and Restore.
 *
 * Update view on a view that follows a view preset (its own or its folder's)
 * asks which to change: the preset, for every view on it, or this view made
 * Manual. Stored values are edited elsewhere (the Navigator rows, the
 * Properties rail); this card edits only the working copy, which opening
 * another view drops (OQ-22 A).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DRIFT_LABELS,
  effectiveLayerPresetId,
  layersWord,
  resolveViewSettings,
  scaleLabel,
  style3dWord,
  traceWord,
  viewDrift,
  workingSettings,
  worksWord,
  type DriftField,
  type Id,
  viewOf,
  hostModelOf,
  viewResolveModel,
} from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { canvasOf } from '@state/tileLayout';
import { settingsViewOf } from '@state/workingCopy';
import { NavIcon } from '../navigator/navIcons';
import { tileSavedViewName, unlinkedViewText, viewTilesPhrase } from './TileChrome';
import { MenuItem, MenuSep, Popover, anchorOf, type PopAnchor } from '../navigator/Popover';
import { viewIcon } from '../navigator/navModel';
import { TRACE_MODEL_LABEL, traceNames, traceTargets } from '../traceTargets';

const st = () => useStore.getState();

/** Common drawing scales (denominators), offered in the Scale field. */
const SCALES = [1, 5, 10, 20, 50, 100, 200, 500, 1000];

const CARD_W = 344;


type FieldKey = 'scale' | 'layers' | 'works' | 'style3d' | 'trace' | 'hidden';

interface MenuOption {
  key: string;
  label: string;
  checked: boolean;
  onPick: () => void;
}

/** One field: its label (with the drift dot) and a value button opening its options. */
const Field = ({
  label,
  value,
  changed,
  open,
  onOpen,
  hint,
  extra,
}: {
  label: string;
  value: string;
  changed: boolean;
  open: boolean;
  onOpen: (el: Element) => void;
  /** Tooltip override for the value button. */
  hint?: string;
  /** A compact control after the value button. */
  extra?: ReactNode;
}) => (
  <div className={extra ? 'vs-f x' : 'vs-f'}>
    <span className="k">
      {changed && <span className="vt-wdot" title="Changed, not saved to the view" />}
      {label}
    </span>
    <button
      type="button"
      className={`vs-qf${open ? ' open' : ''}${changed ? ' chg' : ''}`}
      title={hint ?? `${label}: ${value}`}
      aria-label={`${label}: ${value}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      <span className="v">{value}</span>
      <NavIcon name="chevd" size={10} />
    </button>
    {extra}
  </div>
);

const Card = ({ tileId }: { tileId: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  const open = useStore((s) => s.model);
  const host = useStore(hostModelOf);
  const tiles = useStore((s) => s.tiles.tiles);
  const view = useStore(settingsViewOf);
  // A 2D drawing's view (v115) resolves against the drawing with the model's view list and presets.
  const model = useMemo(() => (view?.itemId ? viewResolveModel(open, host) : open), [view, open, host]);
  // Unlinked settings (K-20) on a tile that shows a saved view: the card names that view.
  const tileView = useStore((s) => tileSavedViewName(s, tileId));
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const workingLayerPresetId = useStore((s) => s.workingLayerPresetId);
  const activeRenovationFilterId = useStore((s) => s.activeRenovationFilterId);
  const activeStyle3dId = useStore((s) => s.activeStyle3dId);
  const workingScale = useStore((s) => s.workingScale);
  const workingTrace = useStore((s) => s.workingTrace);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);
  const activeSpaceId = useStore((s) => s.activeSpaceId);
  const planScale = useDisplayPrefs((p) => p.planScale);
  // Elements hidden in the open plan view (its overrides), and the reveal mode.
  const activeView = useStore((s) => (s.activeViewId ? viewOf(s, s.activeViewId) ?? null : null));
  const revealHidden = useStore((s) => s.revealHiddenInView);

  const [menu, setMenu] = useState<{ field: FieldKey; anchor: PopAnchor } | null>(null);
  const [details, setDetails] = useState(false);
  const [askHow, setAskHow] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const working = useMemo(
    () =>
      workingSettings({
        hiddenLayerIds,
        workingLayerPresetId,
        activeRenovationFilterId,
        activeStyle3dId,
        workingScale,
        workingTrace,
      }),
    [hiddenLayerIds, workingLayerPresetId, activeRenovationFilterId, activeStyle3dId, workingScale, workingTrace],
  );
  const spaceState = useMemo(() => ({ spaces, spaceOrder, activeSpaceId }), [spaces, spaceOrder, activeSpaceId]);
  const names = useMemo(() => traceNames(spaceState), [spaceState]);
  const drift = useMemo(() => (view ? viewDrift(working, view, model, names) : []), [working, view, model, names]);
  const resolved = useMemo(() => (view ? resolveViewSettings(view, model) : null), [view, model]);
  const changed = new Set<DriftField>(drift.map((d) => d.field));
  // No working scale: the canvas shows the browser default, not the view's scale.
  const canvasScale = !!view && view.kind !== '3d' && workingScale === null;

  const kinds = Object.values(tiles).map((t) => canvasOf(t.item.kind));
  const has2d = kinds.includes('2d');
  const has3d = kinds.includes('3d');
  const drawn = kinds.filter((k) => k === '2d' || k === '3d').length;
  const hiddenCount = Object.values(activeView?.overrides?.byEntity ?? {}).filter((d) => d.hidden).length;
  const presetName = resolved?.viewPresetId ? model.viewPresets[resolved.viewPresetId]?.name ?? null : null;
  const presetUsers = useMemo(() => {
    if (!resolved?.viewPresetId) return 0;
    return Object.values(model.views).filter((v) => resolveViewSettings(v, model).viewPresetId === resolved.viewPresetId)
      .length;
  }, [resolved, model]);

  // Place the card under the badge it opened from (above when it does not fit), inside the window.
  useLayoutEffect(() => {
    const place = () => {
      const badge = document.querySelector(`[data-tile="${tileId}"] .vt-lnk`);
      const r = badge?.getBoundingClientRect() ?? document.querySelector('.vt-work')?.getBoundingClientRect();
      if (!r) return;
      const h = ref.current?.offsetHeight ?? 240;
      const left = Math.max(4, Math.min(window.innerWidth - CARD_W - 4, r.right - CARD_W));
      const below = r.bottom + 4;
      const top = below + h > window.innerHeight - 4 && r.top - h - 4 > 4 ? r.top - h - 4 : below;
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });

  // Close on a press outside (the badges toggle it themselves; its own menus are inside it) and on Escape.
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t) || t.closest('.vt-lnk, .dn-pop')) return;
      st().closeViewSettingsCard();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || menu) return;
      e.stopPropagation();
      e.preventDefault();
      st().closeViewSettingsCard();
    };
    document.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [menu]);

  // A finished update, a restore or another view opening closes the question.
  useEffect(() => {
    if (!drift.length) {
      setAskHow(false);
      setDetails(false);
    }
  }, [drift.length]);

  // A press on the open menu's own field closes it (the popover's outside
  // press); the click that follows must not reopen it.
  const closedRef = useRef<{ field: FieldKey; at: number } | null>(null);
  const closeMenu = () => {
    if (menu) closedRef.current = { field: menu.field, at: Date.now() };
    setMenu(null);
  };
  const openMenu = (field: FieldKey) => (el: Element) => {
    const c = closedRef.current;
    if (c && c.field === field && Date.now() - c.at < 400) return;
    setMenu({ field, anchor: anchorOf(el) });
  };

  const optionsFor = (field: FieldKey): MenuOption[] => {
    switch (field) {
      case 'scale': {
        const list = SCALES.includes(planScale) ? SCALES : [...SCALES, planScale].sort((a, b) => a - b);
        return list.map((n) => ({
          key: String(n),
          label: scaleLabel(n),
          checked: n === planScale,
          onPick: () => st().setWorkingScale(n),
        }));
      }
      case 'layers': {
        const current = effectiveLayerPresetId(model, working);
        return [
          { key: '', label: 'Own layers', checked: !current, onPick: () => st().setWorkingLayerPreset(null) },
          ...Object.values(model.layerPresets).map((p) => ({
            key: p.id,
            label: p.name,
            checked: current === p.id,
            onPick: () => st().setWorkingLayerPreset(p.id),
          })),
        ];
      }
      case 'works':
        return [
          { key: '', label: 'Show all', checked: !activeRenovationFilterId, onPick: () => st().setActiveRenovationFilter(null) },
          ...Object.values(model.renovationFilters).map((f) => ({
            key: f.id,
            label: f.name,
            checked: activeRenovationFilterId === f.id,
            onPick: () => st().setActiveRenovationFilter(f.id),
          })),
        ];
      case 'style3d':
        return [
          { key: '', label: 'Default', checked: !activeStyle3dId, onPick: () => st().setActiveStyle3d(null) },
          ...Object.values(model.styles3d).map((p) => ({
            key: p.id,
            label: p.name,
            checked: activeStyle3dId === p.id,
            onPick: () => st().setActiveStyle3d(p.id),
          })),
        ];
      case 'trace': {
        const targets = traceTargets(spaceState);
        const current = workingTrace?.spaceId ?? null;
        const pick = (id: Id | null) => () => st().setTraceRefSpace(id);
        return [
          { key: '', label: 'None', checked: !current, onPick: pick(null) },
          ...(targets.model
            ? [{ key: targets.model, label: TRACE_MODEL_LABEL, checked: current === targets.model, onPick: pick(targets.model) }]
            : []),
          ...targets.drawings.map((d) => ({ key: d.id, label: d.name, checked: current === d.id, onPick: pick(d.id) })),
        ];
      }
      default:
        return [];
    }
  };

  const hiddenLayers = Object.keys(hiddenLayerIds).filter((id) => hiddenLayerIds[id] && model.layers[id]);
  const layerPreset: Id | null = effectiveLayerPresetId(model, working);
  const update = () => {
    if (presetName) setAskHow(true);
    else st().updateViewFromWorking();
  };

  return (
    <div
      ref={ref}
      className="vs-card"
      role="dialog"
      aria-label="View settings"
      style={pos ? { left: pos.left, top: pos.top, width: CARD_W } : { visibility: 'hidden', width: CARD_W }}
    >
      <div className="vs-h">
        <NavIcon name="link" size={14} />
        <b>View settings</b>
        <span className="datum">{drawn > 1 ? viewTilesPhrase(drawn) : 'this tile'}</span>
        <button
          type="button"
          className="vt-ib"
          title="Close"
          aria-label="Close"
          onClick={() => st().closeViewSettingsCard()}
        >
          <NavIcon name="close" size={12} />
        </button>
      </div>
      <div className="vs-w">
        {view ? (
          <>
            <NavIcon name={viewIcon(view, model)} size={14} />
            <span className="nm">{view.name}</span>
            {presetName && (
              <span className="datum" title={resolved?.folderId ? 'View preset, from its folder' : 'View preset'}>
                {presetName}
              </span>
            )}
          </>
        ) : (
          <span className="muted">{tileView ? unlinkedViewText(tileView) : 'No view open'}</span>
        )}
      </div>
      {drift.length > 0 && view && (
        <div className="vs-c">
          <div className="vs-c-row">
            <button
              type="button"
              className={`vs-badge${details ? ' open' : ''}`}
              title="Differs from the stored view: show the differences"
              aria-expanded={details}
              onClick={() => setDetails((d) => !d)}
            >
              <span className="vt-wdot" />
              Changed
            </button>
            <span className="vt-grow" />
            {!askHow && (
              <>
                <button type="button" className="dn-btn xs" onClick={update}>
                  Update view
                </button>
                <button type="button" className="dn-btn xs" onClick={() => st().restoreView()}>
                  Restore
                </button>
              </>
            )}
          </div>
          {details && (
            <div className="vs-diff">
              {drift.map((d) => (
                <div key={d.field} className="dr">
                  <span className="k">{DRIFT_LABELS[d.field]}</span>
                  <span className="d" title={d.now}>
                    <s>{d.was}</s> <NavIcon name="chev" size={10} /> {d.now}
                  </span>
                </div>
              ))}
            </div>
          )}
          {askHow && (
            <div className="vs-ask">
              <p>
                {view.name} follows the view preset <b>{presetName}</b>
                {presetUsers > 1 ? `, used by ${presetUsers} views` : ''}.
              </p>
              <div className="pa">
                <button type="button" className="dn-btn xs" onClick={() => setAskHow(false)}>
                  Cancel
                </button>
                <button type="button" className="dn-btn xs" onClick={() => st().updateViewFromWorking('manual')}>
                  Make manual
                </button>
                <button type="button" className="dn-btn xs primary" onClick={() => st().updateViewFromWorking('preset')}>
                  Update preset
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {has2d && (
        <Field
          // A plain storey draws at the browser default (D9 A, K-20), which is
          // not the linked view's scale: say so instead of showing it as the view's.
          label={canvasScale ? 'Scale (this canvas)' : 'Scale'}
          hint={
            canvasScale && view && resolved?.scale
              ? `Browser default for a plain storey; ${view.name} is ${scaleLabel(resolved.scale)}`
              : undefined
          }
          value={scaleLabel(planScale)}
          changed={changed.has('scale')}
          open={menu?.field === 'scale'}
          onOpen={openMenu('scale')}
        />
      )}
      <Field
        label="Layer preset"
        value={layersWord(model, layerPreset, hiddenLayers)}
        changed={changed.has('layers')}
        open={menu?.field === 'layers'}
        onOpen={openMenu('layers')}
      />
      <Field
        label="Works status"
        value={worksWord(model, activeRenovationFilterId)}
        changed={changed.has('works')}
        open={menu?.field === 'works'}
        onOpen={openMenu('works')}
      />
      {has2d && (
        <Field
          label="Trace"
          value={traceWord(workingTrace, names)}
          changed={changed.has('trace')}
          open={menu?.field === 'trace'}
          onOpen={openMenu('trace')}
          extra={
            workingTrace && spaces[workingTrace.spaceId] && (
              <input
                type="color"
                className="vs-sw"
                value={workingTrace.color}
                title="Trace colour"
                aria-label="Trace colour"
                onChange={(e) => st().setTraceRefColor(e.target.value)}
              />
            )
          }
        />
      )}
      {has3d && (
        <Field
          label="3D style"
          value={style3dWord(model, activeStyle3dId)}
          changed={changed.has('style3d')}
          open={menu?.field === 'style3d'}
          onOpen={openMenu('style3d')}
        />
      )}
      {activeView && (hiddenCount > 0 || revealHidden) && (
        <Field
          label="Hidden elements"
          value={revealHidden ? 'Showing hidden' : `${hiddenCount} hidden`}
          changed={false}
          open={menu?.field === 'hidden'}
          onOpen={openMenu('hidden')}
        />
      )}
      {menu && (
        <Popover anchor={menu.anchor} onClose={closeMenu} label="View setting">
          {menu.field === 'hidden' ? (
            <>
              <MenuItem
                label="Show hidden elements"
                checked={revealHidden}
                title="Ghost the elements hidden in this view, to edit or unhide them"
                onClick={() => {
                  setMenu(null);
                  st().toggleRevealHidden();
                }}
              />
              <MenuSep />
              <MenuItem
                label="Unhide all"
                disabled={hiddenCount === 0}
                onClick={() => {
                  setMenu(null);
                  st().unhideAllInView();
                }}
              />
            </>
          ) : (
            <>
              {optionsFor(menu.field).map((o) => (
                <MenuItem
                  key={o.key}
                  label={o.label}
                  checked={o.checked}
                  onClick={() => {
                    setMenu(null);
                    o.onPick();
                  }}
                />
              ))}
              {menu.field === 'trace' && workingTrace && spaces[workingTrace.spaceId] && (
                <>
                  <MenuSep />
                  <MenuItem
                    label="Show trace"
                    checked={workingTrace.enabled}
                    onClick={() => {
                      setMenu(null);
                      st().setTraceRefEnabled(!workingTrace.enabled);
                    }}
                  />
                </>
              )}
            </>
          )}
        </Popover>
      )}
    </div>
  );
};

/** The card, while a tile's badge holds it open. */
export const ViewSettingsCard = () => {
  const tileId = useStore((s) => s.viewSettingsCardTileId);
  return tileId ? <Card key={tileId} tileId={tileId} /> : null;
};
