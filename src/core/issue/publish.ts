/**
 * Publishing an issue set (S9; D8 B, UI-85 to UI-92, OUT-25 to OUT-29,
 * DM-38, DM-68). Pure: the store's runner calls these in order and does the
 * IO (the ordinary save, the yields between sheets, the ledger upload).
 *
 * 1. `sheetIssueContexts`: each sheet's issue text (purpose, set, date and its
 *    revision: the issue's revision when it is revised, else the one it has).
 * 2. `planIssueFiles`: the files the set writes and their names (OUT-26).
 * 3. `issueChecks`: the blocking publish integrity checks (UI-86). No
 *    planning or compliance checks (decided 2026-10-30); the one text check
 *    is the PDF's: characters its font cannot print.
 * 4. `renderIssueSheet` per sheet, then `writeIssueFiles`.
 * 5. `buildIssueSnapshot` and `buildIssueRecord`: the frozen record.
 *
 * Publishing reads only stored view, sheet and set data (UI-91), never the
 * window's working copy. Section HLR (`sectionBeyond`) and the sheet
 * templates are inputs computed by the caller (A11: core imports nothing
 * from render).
 */
import { cloneData } from '../cloneData';
import type { Id, IssueSet, PaperSize, SceneModel, Sheet } from '../types';
import { SCHEMA_VERSION } from '../types';
import { sheetToSvg } from '../export/svg';
import { assemblePdf, pdfPageOf, type PdfPage } from '../export/pdf';
import { unprintableChars } from '../export/pdfText';
import { effectiveSheetSize, layoutResolver, sheetMaster, type MasterRef } from '../layout/masterContent';
import { drawingTitle, drawingTitleLine, type SheetRenderOptions } from '../layout/drawings';
import { tokensIn, type IssueTextContext } from '../layout/sheetText';
import { drawingNumberOf, sheetNumberOf } from '../doc/numbering';
import { MAX_FILE_NAME, namesASheet, resolveFileName } from './fileNames';
import { documentSheetIds, entryExists, issueSetSheetIds } from './sets';
import { sha256Hex, utf8Bytes } from './sha256';
import type { Issue, IssueFileEntry, IssueSheetEntry, IssueSnapshot } from './types';

/** What the Review step settles before anything renders. */
export interface IssueRunInput {
  purpose: string;
  /** ISO `YYYY-MM-DD`. */
  date: string;
  /** The revision the revised sheets take ("Record issue A"). */
  revision: string;
  /** Sheets this issue advances to `revision`; a sheet never issued always is. */
  revised: ReadonlySet<Id>;
  /** Each issued sheet's current revision and its date (from the ledger). */
  current: Readonly<Record<Id, { revision: string; date: string }>>;
}

/** The purposes the Review step offers (UI-85); any text is accepted. */
export const ISSUE_PURPOSES = ['DA lodgement', 'Response to RFI', 'Amended plans'] as const;

/** Whether a sheet takes the issue's revision in this run. */
export const isRevised = (sheetId: Id, input: Pick<IssueRunInput, 'revised' | 'current'>): boolean =>
  input.revised.has(sheetId) || !input.current[sheetId];

/** Each sheet's issue text context for this run. */
export const sheetIssueContexts = (
  host: SceneModel,
  set: IssueSet,
  input: IssueRunInput,
): Record<Id, IssueTextContext> => {
  const out: Record<Id, IssueTextContext> = {};
  for (const id of issueSetSheetIds(host, set)) {
    const cur = input.current[id];
    const revised = isRevised(id, input);
    out[id] = {
      purpose: input.purpose,
      setName: set.name,
      date: input.date,
      revision: revised ? input.revision : cur.revision,
      revisionDate: revised ? input.date : cur.date,
    };
  }
  return out;
};

/** One file a publish will write. */
export interface PlannedFile {
  documentId: Id;
  documentName: string;
  format: 'pdf' | 'svg';
  name: string;
  /** Fields left unresolved in the name. */
  unresolved: string[];
  sheetIds: Id[];
  part: number;
  partCount: number;
}

/** A sheet's paper size (its template's when it has one). */
const sizeOf = (sheet: Sheet, masters?: Record<Id, MasterRef>): PaperSize => effectiveSheetSize(sheet, masters);

/**
 * The files the set writes, in document order (OUT-26). An SVG document
 * writes one file per sheet; a PDF one file, one per sheet group, or one per
 * sheet, as its split says.
 */
export const planIssueFiles = (
  host: SceneModel,
  set: IssueSet,
  input: IssueRunInput,
  masters?: Record<Id, MasterRef>,
): PlannedFile[] => {
  const contexts = sheetIssueContexts(host, set, input);
  const base: IssueTextContext = { purpose: input.purpose, setName: set.name, date: input.date, revision: input.revision, revisionDate: input.date };
  const out: PlannedFile[] = [];
  for (const doc of set.documents) {
    const ids = documentSheetIds(host, doc);
    if (!ids.length) continue;
    const split = doc.format === 'svg' ? 'per-sheet' : doc.split;
    let parts: { ids: Id[]; groupName?: string }[];
    if (split === 'per-sheet') parts = ids.map((id) => ({ ids: [id] }));
    else if (split === 'per-group') {
      const byGroup = new Map<string, Id[]>();
      for (const id of ids) {
        const gid = host.sheets[id].groupId;
        const key = gid && host.sheetGroups[gid] ? gid : '';
        byGroup.set(key, [...(byGroup.get(key) ?? []), id]);
      }
      parts = [...byGroup].map(([gid, list]) => ({ ids: list, groupName: gid ? host.sheetGroups[gid].name : '' }));
    } else parts = [{ ids }];
    parts.forEach((p, i) => {
      const one = p.ids.length === 1 && split === 'per-sheet' ? host.sheets[p.ids[0]] : undefined;
      const { name, unresolved } = resolveFileName(host, {
        doc,
        issue: one ? contexts[one.id] : base,
        part: i + 1,
        partCount: parts.length,
        groupName: p.groupName,
        sheet: one ? { sheet: one, size: sizeOf(one, masters) } : undefined,
      });
      out.push({
        documentId: doc.id,
        documentName: doc.name,
        format: doc.format,
        name,
        unresolved,
        sheetIds: p.ids,
        part: i + 1,
        partCount: parts.length,
      });
    });
  }
  return out;
};

/** One blocking pre-publish check (UI-86): what is wrong and where. */
export interface IssueCheck {
  key: string;
  text: string;
  sheetId?: Id;
  documentId?: Id;
}

const quoteChars = (chars: string[]): string => chars.map((c) => `"${c}"`).join(', ');

/**
 * The blocking publish integrity checks (UI-86): nothing to issue, duplicate
 * sheet numbers, file names over the limit, empty or clashing, fields that do
 * not resolve (in names and on sheets), blocked drawing kinds (3D), and, for
 * a PDF, text its font cannot print. An empty list means Publish may go.
 */
export const issueChecks = (
  host: SceneModel,
  set: IssueSet,
  input: IssueRunInput,
  masters?: Record<Id, MasterRef>,
): IssueCheck[] => {
  const out: IssueCheck[] = [];
  const files = planIssueFiles(host, set, input, masters);
  const sheetIds = issueSetSheetIds(host, set);
  const contexts = sheetIssueContexts(host, set, input);
  const pdfSheets = new Set(files.filter((f) => f.format === 'pdf').flatMap((f) => f.sheetIds));
  const label = (sh: Sheet) => `${sheetNumberOf(host, sh)} ${sh.name}`.trim();

  if (!sheetIds.length) out.push({ key: 'empty', text: 'The issue set lists no sheets.' });
  for (const doc of set.documents) {
    if (doc.entries.some((e) => !entryExists(host, e)))
      out.push({ key: `gone:${doc.id}`, text: `${doc.name} lists a sheet or sheet group that no longer exists.`, documentId: doc.id });
    if (doc.entries.length && !documentSheetIds(host, doc).length)
      out.push({ key: `nosheets:${doc.id}`, text: `${doc.name} holds no sheets.`, documentId: doc.id });
    if (namesASheet(doc.fileNameTemplate) && doc.split !== 'per-sheet' && doc.format === 'pdf')
      out.push({ key: `split:${doc.id}`, text: `${doc.name}: a sheet field in the name needs Split per sheet.`, documentId: doc.id });
  }
  if (!input.revision.trim()) out.push({ key: 'rev', text: 'The issue has no revision.' });
  if (!input.purpose.trim()) out.push({ key: 'purpose', text: 'The issue has no purpose.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) out.push({ key: 'date', text: 'The issue date is not a date.' });

  // Sheet numbers: one sheet per number within the issue.
  const byNumber = new Map<string, Sheet[]>();
  for (const id of sheetIds) {
    const sh = host.sheets[id];
    const no = sheetNumberOf(host, sh).trim().toLowerCase();
    byNumber.set(no, [...(byNumber.get(no) ?? []), sh]);
  }
  for (const [, list] of byNumber)
    if (list.length > 1)
      out.push({
        key: `dupno:${list[0].id}`,
        text: `Sheet number ${sheetNumberOf(host, list[0])} is used by ${list.length} sheets.`,
        sheetId: list[0].id,
      });

  // File names.
  const seen = new Map<string, PlannedFile>();
  for (const f of files) {
    const stem = f.name.replace(/\.(pdf|svg)$/i, '');
    if (!stem) out.push({ key: `noname:${f.documentId}:${f.part}`, text: `${f.documentName}: the file name is empty.`, documentId: f.documentId });
    if (f.name.length > MAX_FILE_NAME)
      out.push({
        key: `long:${f.documentId}:${f.part}`,
        text: `${f.name.slice(0, 40)}... is ${f.name.length} characters (limit ${MAX_FILE_NAME}).`,
        documentId: f.documentId,
      });
    if (f.unresolved.length)
      out.push({
        key: `field:${f.documentId}:${f.part}`,
        text: `${f.documentName}: ${f.unresolved.map((t) => `{{${t}}}`).join(', ')} in the file name has no value.`,
        documentId: f.documentId,
      });
    const k = f.name.toLowerCase();
    const prev = seen.get(k);
    if (prev && prev !== f) out.push({ key: `dupname:${k}`, text: `Two files are named ${f.name}.`, documentId: f.documentId });
    seen.set(k, f);
  }

  // Each sheet: text fields, printable text.
  const itemNames: Record<string, { name: string }> = {};
  for (const id of sheetIds) {
    const sh = host.sheets[id];
    const size = sizeOf(sh, masters);
    const master = sheetMaster(sh, masters);
    const resolve = layoutResolver(host, sh, sheetNumberOf(host, sh), size, contexts[id]);
    const printed: string[] = [sh.name, sheetNumberOf(host, sh)];
    if (master) {
      const missing = new Set<string>();
      for (const a of Object.values(master.model.annotations)) {
        if (a.kind !== 'text') continue;
        const text = resolve(a.text);
        printed.push(text);
        for (const t of tokensIn(text)) missing.add(t);
      }
      if (missing.size)
        out.push({
          key: `fields:${id}`,
          text: `${label(sh)}: ${[...missing].map((t) => `{{${t}}}`).join(', ')} has no value.`,
          sheetId: id,
        });
    }
    for (const vp of Object.values(sh.viewports)) printed.push(drawingTitleLine(host, sh, vp, undefined, ' - ', size) || drawingTitle(host, vp, itemNames));
    if (pdfSheets.has(id)) {
      const bad = unprintableChars(printed.join(' '));
      if (bad.length)
        out.push({ key: `print:${id}`, text: `${label(sh)}: ${quoteChars(bad)} will not print in the PDF.`, sheetId: id });
    }
  }
  if (pdfSheets.size) {
    const bad = unprintableChars(`${input.purpose} ${set.name}`);
    if (bad.length) out.push({ key: 'print:issue', text: `The purpose or set name: ${quoteChars(bad)} will not print in the PDF.` });
  }
  return out;
};

/** One sheet as rendered for an issue: the whole sheet as SVG (the snapshot) and its PDF page. */
export interface RenderedIssueSheet {
  sheetId: Id;
  svg: string;
  pdf: PdfPage;
}

/** Render one sheet for the issue (the runner calls this once per sheet, yielding between). */
export const renderIssueSheet = (
  host: SceneModel,
  sheetId: Id,
  masters: Record<Id, MasterRef> | undefined,
  sectionBeyond: Record<Id, Float32Array> | undefined,
  opts: SheetRenderOptions,
): RenderedIssueSheet => ({
  sheetId,
  svg: sheetToSvg(host, sheetId, masters, sectionBeyond, opts),
  pdf: pdfPageOf(host, host.sheets[sheetId], masters, sectionBeyond, opts),
});

/** A written file: the plan, its bytes and their hash. */
export interface WrittenFile {
  file: PlannedFile;
  bytes: Uint8Array;
  mime: string;
  sha256: string;
}

/** Assemble the planned files from the rendered sheets. */
export const writeIssueFiles = (
  files: PlannedFile[],
  rendered: Readonly<Record<Id, RenderedIssueSheet>>,
  info: { producer: string; createdAt: string },
): WrittenFile[] =>
  files.map((file) => {
    const bytes =
      file.format === 'svg'
        ? utf8Bytes(rendered[file.sheetIds[0]].svg)
        : assemblePdf(
            file.sheetIds.map((id) => rendered[id].pdf),
            { title: file.name.replace(/\.pdf$/i, ''), producer: info.producer, createdAt: info.createdAt },
          );
    return { file, bytes, mime: file.format === 'svg' ? 'image/svg+xml' : 'application/pdf', sha256: sha256Hex(bytes) };
  });

/**
 * The frozen snapshot (DM-68): each sheet as rendered and the record of it,
 * plus the sheet templates they used, copied. It needs no model to show.
 */
export const buildIssueSnapshot = (
  issueId: Id,
  host: SceneModel,
  sheetIds: Id[],
  rendered: Readonly<Record<Id, RenderedIssueSheet>>,
  contexts: Readonly<Record<Id, IssueTextContext>>,
  masters?: Record<Id, MasterRef>,
  templateNames: Readonly<Record<Id, string>> = {},
): IssueSnapshot => {
  const templates: IssueSnapshot['templates'] = {};
  const sheets = sheetIds.map((id) => {
    const sh = host.sheets[id];
    const master = sheetMaster(sh, masters);
    if (master && sh.masterId && !templates[sh.masterId])
      templates[sh.masterId] = { name: templateNames[sh.masterId] ?? 'Sheet template', size: master.size, model: cloneData(master.model) };
    return {
      sheet: cloneData(sh),
      number: sheetNumberOf(host, sh),
      name: sh.name,
      size: sizeOf(sh, masters),
      revision: contexts[id]?.revision ?? '',
      svg: rendered[id].svg,
    };
  });
  return { recordVersion: 1, issueId, templates, sheets };
};

/** The sheet's group path, outermost first ('DA / Plans'). */
const groupPath = (host: SceneModel, sheet: Sheet): string | undefined => {
  const names: string[] = [];
  let id = sheet.groupId;
  const seen = new Set<Id>();
  while (id && host.sheetGroups[id] && !seen.has(id)) {
    seen.add(id);
    names.unshift(host.sheetGroups[id].name);
    id = host.sheetGroups[id].parentId;
  }
  return names.length ? names.join(' / ') : undefined;
};

/** Everything the record copies from the run. */
export interface IssueRecordInput {
  id: Id;
  seq: number;
  set: IssueSet;
  input: IssueRunInput;
  publishedAt: string;
  publishedBy: string;
  saveVersion: number;
  build: { sha: string; buildTime: string };
  snapshot: { blobId: string; bytes: number; sha256: string };
  written: WrittenFile[];
  rendered: Readonly<Record<Id, RenderedIssueSheet>>;
  runLog: Issue['runLog'];
}

/** The Issue record (DM-38): self-describing, so a past register needs no live lookup. */
export const buildIssueRecord = (host: SceneModel, r: IssueRecordInput): Issue => {
  const contexts = sheetIssueContexts(host, r.set, r.input);
  const itemNames: Record<string, { name: string }> = {};
  const sheets: IssueSheetEntry[] = issueSetSheetIds(host, r.set).map((id) => {
    const sh = host.sheets[id];
    const holder = r.written.find((w) => w.file.sheetIds.includes(id));
    const rendered = r.rendered[id];
    return {
      sheetId: id,
      number: sheetNumberOf(host, sh),
      name: sh.name,
      ...(groupPath(host, sh) ? { groupPath: groupPath(host, sh) } : {}),
      revision: contexts[id].revision ?? r.input.revision,
      revised: isRevised(id, r.input),
      ...(holder
        ? {
            page: {
              file: holder.file.name,
              index: holder.file.sheetIds.indexOf(id),
              sha256: sha256Hex(holder.file.format === 'svg' ? rendered.svg : rendered.pdf.content),
            },
          }
        : {}),
      drawings: Object.values(sh.viewports).map((vp) => ({
        drawingId: vp.id,
        ...(vp.itemId || vp.scheduleId ? {} : { viewId: vp.viewId }),
        number: drawingNumberOf(sh, vp.id),
        title: drawingTitle(host, vp, itemNames),
      })),
    };
  });
  const files: IssueFileEntry[] = r.written.map((w) => ({
    documentId: w.file.documentId,
    name: w.file.name,
    bytes: w.bytes.length,
    sha256: w.sha256,
    blobId: w.sha256,
    mime: w.mime,
  }));
  return {
    id: r.id,
    recordVersion: 1,
    seq: r.seq,
    issueSetId: r.set.id,
    issueSet: cloneData(r.set),
    revision: r.input.revision,
    purpose: r.input.purpose,
    date: r.input.date,
    publishedAt: r.publishedAt,
    publishedBy: r.publishedBy,
    saveVersion: r.saveVersion,
    build: r.build,
    schema: SCHEMA_VERSION,
    snapshot: r.snapshot,
    sheets,
    files,
    runLog: r.runLog,
  };
};

/** The snapshot as the bytes stored in the ledger, and their hash. */
export const snapshotBytes = (snap: IssueSnapshot): { bytes: Uint8Array; sha256: string } => {
  const bytes = utf8Bytes(JSON.stringify(snap));
  return { bytes, sha256: sha256Hex(bytes) };
};
