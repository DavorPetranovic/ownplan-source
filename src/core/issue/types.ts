/**
 * The Issue record (S9; D8 B, DM-38, DM-68, OQ-27 A). One Issue per
 * submission: append-only, outside undo, never migrated. It lives in the
 * issue ledger (`/api/issues`), never in the project save, together with the
 * bytes it names (its files and its frozen snapshot, each stored under its
 * SHA-256). The save keeps only the reusable recipe (`IssueSet`).
 *
 * `build` and `saveVersion` are technical metadata: they say which app build
 * and which save produced the files, and are never printed (follow-up,
 * 2026-10-30). There is no production record or declaration (D15).
 */
import type { Id, IssueSet, PaperSize, SceneModel, Sheet } from '../types';

/** One file an Issue wrote (a PDF, or one SVG per sheet). */
export interface IssueFileEntry {
  documentId: Id;
  name: string;
  bytes: number;
  sha256: string;
  /** The ledger key the bytes are stored under (today: the SHA-256 itself). */
  blobId: string;
  mime: string;
}

/** One sheet as issued. Self-describing: a past issue's register needs no live lookup. */
export interface IssueSheetEntry {
  sheetId: Id;
  number: string;
  name: string;
  /** e.g. 'DA / Plans'. */
  groupPath?: string;
  /** The revision this issue gave the sheet. */
  revision: string;
  /** True when this issue advanced the sheet's revision. */
  revised: boolean;
  /** Where the sheet sits in the files (the first file holding it). */
  page?: { file: string; index: number; sha256: string };
  drawings: { drawingId: Id; viewId?: Id; number: string; title: string }[];
}

/** The frozen record of one submission (DM-38). */
export interface Issue {
  id: Id;
  /** The record's own shape version, read as written. */
  recordVersion: 1;
  /** 1, 2, 3 ... per project; the ledger refuses gaps. */
  seq: number;
  issueSetId: Id;
  /** The recipe as published, copied. */
  issueSet: IssueSet;
  /** The revision the revised sheets took ("Record issue A"). */
  revision: string;
  purpose: string;
  /** ISO date printed on the sheets. */
  date: string;
  /** ISO timestamp. */
  publishedAt: string;
  publishedBy: string;
  /** The save the files were rendered from; never printed. */
  saveVersion: number;
  /** The app build (`__BUILD_INFO__`); never printed. */
  build: { sha: string; buildTime: string };
  /** SCHEMA_VERSION at publish. */
  schema: number;
  /** The frozen sheets as issued (DM-68), stored as their own blob. */
  snapshot: { blobId: string; bytes: number; sha256: string };
  sheets: IssueSheetEntry[];
  files: IssueFileEntry[];
  /** One line per step, OUT-45. */
  runLog: { stage: string; item: string; ms: number; bytes?: number }[];
}

/** A sheet template the issued sheets used, copied (DM-68). */
export interface IssueSnapshotTemplate {
  name: string;
  size: PaperSize;
  model: SceneModel;
}

/**
 * DM-68: the body stored at `Issue.snapshot.blobId`. Self-contained: it holds
 * what the sheets showed (each sheet as rendered, in paper mm), so the Issues
 * tab draws them exactly as issued after the model has moved on. Read as
 * written, never migrated or re-rendered.
 */
export interface IssueSnapshot {
  recordVersion: 1;
  issueId: Id;
  templates: Record<Id, IssueSnapshotTemplate>;
  sheets: {
    /** The sheet record as issued, copied. */
    sheet: Sheet;
    number: string;
    name: string;
    size: PaperSize;
    revision: string;
    /** The whole sheet as rendered for this issue (standalone SVG, paper mm). */
    svg: string;
  }[];
}
