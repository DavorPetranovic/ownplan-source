/**
 * Floating **Sheets** editor, opened by the cog next to the Navigator's Sheets
 * header. Create paper sheets (size), activate one (shows the sheet overlay),
 * place viewports (a view onto the page), edit the title block, export, and
 * delete. Moved out of the right sidebar into a floating window; the Navigator's
 * Sheets section lists/activates them, this window manages them. Drag/resize/
 * persist chrome comes from FloatingPalette.
 */
import { useEffect, useState } from 'react';
import { useStore, hostModel, isHostActive } from '@state/store';
import {
  sheetToSvg,
  sheetsToPdf,
  draftIssueContexts,
  sheetsInBookOrder,
  effectiveSheetSize,
  sheetNumberOf,
  drawingTitle,
  type PaperSize,
  type TitleBlock,
} from '@core/index';
import { precomputeSectionBeyond } from '@render/projection/sectionExport';
import { planPrintOptionsFor, warmPlanProjections } from '@render/projection/planExport';
import { downloadFile } from '@state/download';
import { canTakeOut, LOOK_ONLY_REASON } from '@state/lookOnly';
import { UNDERLAY_LOADING_NOTICE, itemsForRenderReady } from '@state/itemDrawings';
import { FloatingPalette } from '../FloatingPalette';

const SIZES: PaperSize[] = ['A0', 'A1', 'A2', 'A3', 'A4'];
const TB_FIELDS: (keyof TitleBlock)[] = ['project', 'address', 'drawingNo', 'revision', 'date', 'drawnBy', 'source'];
/** Field names that read as words. */
const TB_LABEL: Partial<Record<keyof TitleBlock, string>> = { drawingNo: 'drawing number', drawnBy: 'drawn by', source: 'source (survey, older set)' };

/** Why Export SVG is off: it exports the sheet open in the focused tile. */
export const SVG_EXPORT_NEEDS_SHEET = 'Focus a sheet tile to export it';

/** The exported SVG's file name: sheet number then name, as the PDF bookmarks read. */
export const sheetSvgFileName = (number: string, name: string): string =>
  `${[number.trim(), name.trim()].filter(Boolean).join(' ') || 'sheet'}.svg`;

/**
 * The sheet name field takes the row's spare width (the number, template and
 * size controls keep theirs), with a floor so a long name stays readable.
 */
export const SHEET_NAME_STYLE = { flex: '1 1 120px', minWidth: 120 } as const;

/** What the window says while an item (a 2D drawing, a sheet template) is open instead of the model. */
export const SHEETS_ON_MODEL_ONLY = 'Open a sheet to edit sheets.';

export const SheetsWindow = ({ onClose }: { onClose: () => void }) => {
  // The model's sheets, also while an item is open: the window lists them and
  // opens one only from a row's open button. Editing needs the model open.
  const model = useStore(hostModel);
  const takeOut = useStore(canTakeOut);
  const onModel = useStore(isHostActive);
  const sheets = model.sheets;
  const views = model.views;
  const activeSheetId = useStore((s) => s.activeSheetId);
  const addSheet = useStore((s) => s.addSheet);
  const renameSheet = useStore((s) => s.renameSheet);
  const setSheetSize = useStore((s) => s.setSheetSize);
  const deleteSheet = useStore((s) => s.deleteSheet);
  const setActiveSheet = useStore((s) => s.setActiveSheet);
  const openSheet = useStore((s) => s.openSheet);
  const addViewport = useStore((s) => s.addViewport);
  const removeViewport = useStore((s) => s.removeViewport);
  const setTitleBlock = useStore((s) => s.setTitleBlock);
  const setSheetMaster = useStore((s) => s.setSheetMaster);
  const spaces = useStore((s) => s.spaces);
  const spaceOrder = useStore((s) => s.spaceOrder);

  // An action palette left open (a drawing picked on a sheet) closes when the
  // window opens: it belongs to the canvas and would sit under this window.
  useEffect(() => {
    if (useStore.getState().palette) useStore.getState().closePalette();
  }, []);

  const [placeView, setPlaceView] = useState('');
  const active = onModel && activeSheetId ? sheets[activeSheetId] : null;
  const viewList = Object.values(views);
  const masterIds = spaceOrder.filter((sid) => spaces[sid]?.master);

  return (
    <FloatingPalette
      title="Sheets"
      storageKey="cadd.sheetsWindow.rect"
      defaultRect={{ x: 400, y: 150, w: 440, h: 420 }}
      onClose={onClose}
    >
      {!onModel && <p className="muted small">{SHEETS_ON_MODEL_ONLY}</p>}
      {/* Actions first: a long sheet list never pushes the export buttons out of view. */}
      {onModel && (
        <div className="pen-row pen-add">
          <button className="param-add-btn" onClick={() => addSheet('A1')} title="Add an A1 sheet">
            + Sheet
          </button>
        </div>
      )}

      {onModel && Object.keys(sheets).length > 0 && (
        <div className="pen-row pen-add">
          <button
            className="param-add-btn"
            disabled={!active || !takeOut}
            title={!takeOut ? LOOK_ONLY_REASON : active ? 'Export the open sheet as scaled vector SVG' : SVG_EXPORT_NEEDS_SHEET}
            onClick={async () => {
              if (!active) return;
              const s = useStore.getState();
              const items = await itemsForRenderReady(useStore.getState, s.model, [active.id]);
              if (!items) return s.setNotice(UNDERLAY_LOADING_NOTICE);
              await warmPlanProjections(s.model, [active.id]);
              const sectionBeyond = precomputeSectionBeyond(s.model, [active.id]);
              downloadFile(
                sheetSvgFileName(sheetNumberOf(s.model, active), active.name),
                sheetToSvg(s.model, active.id, s.mastersForRender(), sectionBeyond, {
                  items,
                  issueBySheet: draftIssueContexts(s.issues),
                  ...planPrintOptionsFor(s.model, [active.id]),
                }),
                'image/svg+xml',
              );
            }}
          >
            Export SVG
          </button>
          <button
            className="param-add-btn"
            disabled={!takeOut}
            title={takeOut ? 'Export all sheets as a draft PDF (records no issue)' : LOOK_ONLY_REASON}
            onClick={async () => {
              const s = useStore.getState();
              const ids = sheetsInBookOrder(s.model).map((sh) => sh.id);
              if (!ids.length) return;
              const items = await itemsForRenderReady(useStore.getState, s.model, ids);
              if (!items) return s.setNotice(UNDERLAY_LOADING_NOTICE);
              await warmPlanProjections(s.model, ids);
              downloadFile(
                'sheets-draft.pdf',
                sheetsToPdf(s.model, ids, s.mastersForRender(), precomputeSectionBeyond(s.model, ids), {
                  items,
                  issueBySheet: draftIssueContexts(s.issues),
                  ...planPrintOptionsFor(s.model, ids),
                }),
                'application/pdf',
              );
            }}
          >
            Export draft PDF
          </button>
        </div>
      )}

      {/* Book order, as the Navigator and Publish list the sheets. */}
      {sheetsInBookOrder(model).map((sh) => {
        const on = !!active && sh.id === active.id;
        if (!onModel)
          return (
            <div className="level-row sheet-row" key={sh.id}>
              <button className="space-active" title="Open this sheet" onClick={() => openSheet(sh.id)}>
                {'○'}
              </button>
              <span className="muted small sheet-no" title="Sheet number">
                {sheetNumberOf(model, sh)}
              </span>
              <span className="space-name" style={SHEET_NAME_STYLE} title={sh.name}>
                {sh.name}
              </span>
            </div>
          );
        return (
          <div className={`level-row sheet-row${on ? ' active' : ''}`} key={sh.id}>
            <button
              className={`space-active${on ? ' on' : ''}`}
              title={on ? 'Open sheet' : 'Open this sheet'}
              onClick={() => setActiveSheet(on ? null : sh.id)}
            >
              {on ? '◉' : '○'}
            </button>
            <span className="muted small sheet-no" title="Sheet number">
              {sheetNumberOf(model, sh)}
            </span>
            <input
              key={sh.name}
              className="space-name"
              style={SHEET_NAME_STYLE}
              title={sh.name}
              aria-label="Sheet name"
              defaultValue={sh.name}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => {
                const t = e.target.value.trim();
                if (t && t !== sh.name) renameSheet(sh.id, t);
                else e.target.value = sh.name;
              }}
            />
            {masterIds.length > 0 && (
              <select
                className="pen-linetype"
                value={sh.masterId && spaces[sh.masterId]?.master ? sh.masterId : ''}
                title="Sheet template (titleblock + page size)"
                onChange={(e) => setSheetMaster(sh.id, e.target.value || null)}
              >
                <option value="">no template</option>
                {masterIds.map((sid) => (
                  <option key={sid} value={sid}>
                    {spaces[sid].name}
                  </option>
                ))}
              </select>
            )}
            {sh.masterId && spaces[sh.masterId]?.master ? (
              <span className="muted small" title="Page size comes from the sheet template">
                {spaces[sh.masterId].master!.size}
              </span>
            ) : (
              <select
                className="pen-linetype"
                value={sh.size}
                title="Paper size"
                onChange={(e) => setSheetSize(sh.id, e.target.value as PaperSize)}
              >
                {SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
            <button className="param-del danger" title="Delete sheet" onClick={() => deleteSheet(sh.id)}>
              {'×'}
            </button>
          </div>
        );
      })}

      {/* Active sheet: place viewports + edit the title block. */}
      {active && (
        <div className="sheet-detail">
          <h3>
            {active.name} · {effectiveSheetSize(active, useStore.getState().mastersForRender())}
          </h3>
          <div className="pen-row">
            <select className="space-name" value={placeView} onChange={(e) => setPlaceView(e.target.value)}>
              <option value="">Place a view…</option>
              {viewList.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <button
              className="param-add-btn"
              disabled={!placeView}
              onClick={() => {
                if (placeView) addViewport(active.id, placeView);
              }}
            >
              Add
            </button>
          </div>
          {Object.values(active.viewports).map((vp) => (
            <div className="pen-row" key={vp.id}>
              <span className="space-name small">{drawingTitle(model, vp, spaces)}</span>
              <button className="param-del danger" title="Remove drawing" onClick={() => removeViewport(active.id, vp.id)}>
                {'×'}
              </button>
            </div>
          ))}
          {/* Legacy fixed title block — master-less sheets only; a master IS the
              titleblock (edit it by opening the master from the Navigator). */}
          {!(active.masterId && spaces[active.masterId]?.master) && (
            <>
              <h3>Title block</h3>
              {TB_FIELDS.map((f) => (
                <div className="field-row" key={f}>
                  <input
                    className="space-name"
                    placeholder={TB_LABEL[f] ?? f}
                    defaultValue={active.titleBlock?.[f] ?? ''}
                    onBlur={(e) => setTitleBlock(active.id, { [f]: e.target.value })}
                  />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </FloatingPalette>
  );
};
