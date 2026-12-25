/**
 * Issue set operations (S9, D8 B, DM-36, UI-80): pure, in-place edits of the
 * host model's `issueSets`, each returning false when refused so the store
 * commits nothing (one `commit()` per accepted edit: one undo step). The
 * issue records themselves never live here: they are in the ledger.
 *
 * Which sheets a document holds is resolved at use (`documentSheetIds`): a
 * linked sheet group brings the sheets it holds now, in book order, with its
 * subgroups' sheets; a fixed sheet entry brings that sheet. Entries whose
 * sheet or group is gone are skipped, and the editor marks them.
 */
import type { Id, IssueDocument, IssueEntry, IssueSet, SceneModel } from '../types';
import { sheetsInBookOrder } from '../doc/numbering';
import { DEFAULT_FILE_NAME_TEMPLATE } from './fileNames';

/** A new document: a PDF in one file, named by the default template. */
export const newIssueDocument = (id: Id, name: string, entries: IssueEntry[] = []): IssueDocument => ({
  id,
  name,
  entries,
  format: 'pdf',
  fileNameTemplate: DEFAULT_FILE_NAME_TEMPLATE,
  split: 'one-file',
});

/**
 * What a new set's first document lists: every top-level sheet group (linked),
 * then the sheets in no group; nothing when the project has no sheets.
 */
export const defaultIssueEntries = (m: SceneModel): IssueEntry[] => {
  const groups = Object.values(m.sheetGroups)
    .filter((g) => !g.parentId || !m.sheetGroups[g.parentId])
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map<IssueEntry>((g) => ({ kind: 'group', groupId: g.id }));
  const loose = sheetsInBookOrder(m)
    .filter((sh) => !sh.groupId || !m.sheetGroups[sh.groupId])
    .map<IssueEntry>((sh) => ({ kind: 'sheet', sheetId: sh.id }));
  return [...groups, ...loose];
};

export const addIssueSet = (m: SceneModel, id: Id, name: string, doc: IssueDocument): boolean => {
  const n = name.trim();
  if (!n || m.issueSets[id]) return false;
  m.issueSets[id] = { id, name: n, documents: [doc] };
  return true;
};

export const updateIssueSet = (
  m: SceneModel,
  setId: Id,
  patch: { name?: string; purposeDefault?: string | null },
): boolean => {
  const set = m.issueSets[setId];
  if (!set) return false;
  let changed = false;
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n) return false;
    if (n !== set.name) {
      set.name = n;
      changed = true;
    }
  }
  if (patch.purposeDefault !== undefined) {
    const p = patch.purposeDefault?.trim() || undefined;
    if (p !== set.purposeDefault) {
      if (p) set.purposeDefault = p;
      else delete set.purposeDefault;
      changed = true;
    }
  }
  return changed;
};

export const deleteIssueSet = (m: SceneModel, setId: Id): boolean => {
  if (!m.issueSets[setId]) return false;
  delete m.issueSets[setId];
  return true;
};

export const addIssueDocument = (m: SceneModel, setId: Id, doc: IssueDocument): boolean => {
  const set = m.issueSets[setId];
  if (!set || set.documents.some((d) => d.id === doc.id)) return false;
  set.documents.push(doc);
  return true;
};

/** The fields a document edit may change. */
export type IssueDocumentPatch = Partial<Omit<IssueDocument, 'id'>>;

export const updateIssueDocument = (m: SceneModel, setId: Id, docId: Id, patch: IssueDocumentPatch): boolean => {
  const doc = m.issueSets[setId]?.documents.find((d) => d.id === docId);
  if (!doc) return false;
  if (patch.name !== undefined && !patch.name.trim()) return false;
  const next: IssueDocument = { ...doc, ...patch, id: doc.id };
  if (patch.name !== undefined) next.name = patch.name.trim();
  if (JSON.stringify(next) === JSON.stringify(doc)) return false;
  Object.assign(doc, next);
  return true;
};

/** Remove a document; the last one stays (a set always writes something). */
export const removeIssueDocument = (m: SceneModel, setId: Id, docId: Id): boolean => {
  const set = m.issueSets[setId];
  if (!set || set.documents.length <= 1) return false;
  const i = set.documents.findIndex((d) => d.id === docId);
  if (i < 0) return false;
  set.documents.splice(i, 1);
  return true;
};

export const moveIssueDocument = (m: SceneModel, setId: Id, docId: Id, index: number): boolean => {
  const set = m.issueSets[setId];
  const i = set ? set.documents.findIndex((d) => d.id === docId) : -1;
  if (!set || i < 0) return false;
  const to = Math.max(0, Math.min(set.documents.length - 1, index));
  if (to === i) return false;
  const [doc] = set.documents.splice(i, 1);
  set.documents.splice(to, 0, doc);
  return true;
};

/** A group and every group under it (cycle-safe). */
const groupAndBelow = (m: SceneModel, groupId: Id): Set<Id> => {
  const out = new Set<Id>([groupId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const g of Object.values(m.sheetGroups)) {
      if (g.parentId && out.has(g.parentId) && !out.has(g.id)) {
        out.add(g.id);
        grew = true;
      }
    }
  }
  return out;
};

/** Whether an entry still names something in the model. */
export const entryExists = (m: SceneModel, e: IssueEntry): boolean =>
  e.kind === 'group' ? !!m.sheetGroups[e.groupId] : !!m.sheets[e.sheetId];

/** The sheets one entry brings, in book order. */
export const entrySheetIds = (m: SceneModel, e: IssueEntry): Id[] => {
  if (e.kind === 'sheet') return m.sheets[e.sheetId] ? [e.sheetId] : [];
  if (!m.sheetGroups[e.groupId]) return [];
  const groups = groupAndBelow(m, e.groupId);
  return sheetsInBookOrder(m)
    .filter((sh) => sh.groupId && groups.has(sh.groupId))
    .map((sh) => sh.id);
};

/** The sheets a document holds, in entry order, each once. */
export const documentSheetIds = (m: SceneModel, doc: Pick<IssueDocument, 'entries'>): Id[] => {
  const out: Id[] = [];
  for (const e of doc.entries) for (const id of entrySheetIds(m, e)) if (!out.includes(id)) out.push(id);
  return out;
};

/** Every sheet an issue set holds, in document order, each once. */
export const issueSetSheetIds = (m: SceneModel, set: Pick<IssueSet, 'documents'>): Id[] => {
  const out: Id[] = [];
  for (const d of set.documents) for (const id of documentSheetIds(m, d)) if (!out.includes(id)) out.push(id);
  return out;
};
