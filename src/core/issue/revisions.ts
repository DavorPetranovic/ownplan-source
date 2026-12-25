/**
 * Revisions are derived, never stored on a sheet (DM-38): a sheet's current
 * revision is the one the newest Issue listing it gave it, so undo can never
 * un-issue a sheet. The next revision is suggested from the scheme
 * (`DocSettings.revisionScheme`): letters A, B ... Z, AA, or numbers 1, 2 ...
 */
import type { DocSettings, Id } from '../types';
import type { IssueTextContext } from '../layout/sheetText';
import type { Issue } from './types';

/** Issues newest first (by sequence). */
const newestFirst = (issues: readonly Issue[]): Issue[] => [...issues].sort((a, b) => b.seq - a.seq);

/** A sheet's current revision and the date it was issued, or null when it never went out. */
export const currentRevision = (sheetId: Id, issues: readonly Issue[]): { revision: string; date: string } | null => {
  for (const iss of newestFirst(issues)) {
    const e = iss.sheets.find((s) => s.sheetId === sheetId);
    if (e) return { revision: e.revision, date: iss.date };
  }
  return null;
};

/** Every sheet that went out in an issue. */
export const issuedSheetIdsOf = (issues: readonly Issue[]): Set<Id> =>
  new Set(issues.flatMap((iss) => iss.sheets.map((s) => s.sheetId)));

/** Every sheet's current revision, by sheet id. */
export const revisionsBySheet = (issues: readonly Issue[]): Record<Id, string> => {
  const out: Record<Id, string> = {};
  for (const iss of [...issues].sort((a, b) => a.seq - b.seq)) for (const s of iss.sheets) out[s.sheetId] = s.revision;
  return out;
};

/** Revision order: longer letters come later (Z < AA), numbers by value. */
export const compareRevisions = (a: string, b: string): number => {
  const na = /^\d+$/.test(a);
  const nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** The revision after `prev` in the scheme; '' (never issued) starts it at A or 1. */
export const nextRevision = (prev: string, scheme: DocSettings['revisionScheme'] = 'letter'): string => {
  const p = prev.trim();
  if (!p) return scheme === 'number' ? '1' : 'A';
  const num = /^(.*?)(\d+)$/.exec(p);
  if (num) return `${num[1]}${Number(num[2]) + 1}`;
  if (/^[A-Z]+$/i.test(p)) {
    const upper = p === p.toUpperCase();
    const chars = p.toUpperCase().split('');
    let i = chars.length - 1;
    while (i >= 0 && chars[i] === 'Z') {
      chars[i] = 'A';
      i--;
    }
    if (i < 0) chars.unshift('A');
    else chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
    const next = chars.join('');
    return upper ? next : next.toLowerCase();
  }
  return scheme === 'number' ? '1' : 'A';
};

/** The revision an issue of these sheets suggests: the one after the highest current revision among them. */
export const suggestedRevision = (
  sheetIds: Id[],
  issues: readonly Issue[],
  scheme: DocSettings['revisionScheme'] = 'letter',
): string => {
  const revs = sheetIds.map((id) => currentRevision(id, issues)?.revision).filter((r): r is string => !!r);
  const top = revs.sort(compareRevisions).pop() ?? '';
  return nextRevision(top, scheme);
};

/**
 * The text context a draft (the screen, Export draft PDF) prints with: each
 * issued sheet's current revision and its date, so `{{Revision}}` reads the
 * revision the sheet last went out at. Issue tokens stay blank in a draft.
 */
export const draftIssueContexts = (issues: readonly Issue[]): Record<Id, IssueTextContext> => {
  const out: Record<Id, IssueTextContext> = {};
  for (const iss of [...issues].sort((a, b) => a.seq - b.seq))
    for (const s of iss.sheets) out[s.sheetId] = { revision: s.revision, revisionDate: iss.date };
  return out;
};
