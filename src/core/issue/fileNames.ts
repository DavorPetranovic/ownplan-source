/**
 * Issue file names (OUT-25 to OUT-29, UI-81). A document's name template is
 * text with fields in double braces, resolved per file:
 *
 * - `{{Doc Title}}` the document's name; `{{Issue Set}}`, `{{Issue Purpose}}`,
 *   `{{Issue Date}}` / `{{Issue Date:DDMMYY}}`, `{{Revision}}`;
 * - `{{Part}}` / `{{Part Count}}` for split documents;
 * - `{{Sheet Group}}` for a per-group file, and every sheet field
 *   (`{{Sheet Number}}`, `{{Sheet Name}}`, ...) for a per-sheet file only;
 * - project information (`{{Address}}`, ...).
 *
 * A field that resolves to nothing known stays in the name and fails the
 * pre-publish check, as does a name over 150 characters (the extension
 * counts, OQ-13 A) or two files with one name (OUT-27). Characters file
 * systems reject are replaced.
 */
import type { IssueDocument, PaperSize, SceneModel, Sheet } from '../types';
import { resolveAutotext } from '../annotation/autotext';
import { formatIssueDate, sheetTextTokens, tokensIn, type IssueTextContext } from '../layout/sheetText';

/** The Planning Portal's limit, counting the extension. */
export const MAX_FILE_NAME = 150;

/** The default name template of a new document. */
export const DEFAULT_FILE_NAME_TEMPLATE = '{{Issue Set}} - {{Doc Title}} - Rev {{Revision}}';

/** The fields the name template picker offers, in its order. */
export const FILE_NAME_TOKENS: readonly { token: string; perSheet?: boolean }[] = [
  { token: 'Doc Title' },
  { token: 'Issue Set' },
  { token: 'Issue Purpose' },
  { token: 'Issue Date' },
  { token: 'Issue Date:DDMMYY' },
  { token: 'Revision' },
  { token: 'Part' },
  { token: 'Part Count' },
  { token: 'Sheet Group' },
  { token: 'Sheet Number', perSheet: true },
  { token: 'Sheet Name', perSheet: true },
];

/** The file extension a document writes. */
export const extensionOf = (doc: Pick<IssueDocument, 'format'>): string => (doc.format === 'svg' ? '.svg' : '.pdf');

/** Replace what common file systems reject, collapse spaces, and drop trailing dots and spaces. */
export const sanitizeFileName = (name: string): string =>
  name
    .replace(/[/\\:*?"<>|]/g, '-')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');

/** What one file's name resolves from. */
export interface FileNameContext {
  doc: Pick<IssueDocument, 'name' | 'fileNameTemplate' | 'format'>;
  issue: IssueTextContext;
  part: number;
  partCount: number;
  /** The sheet group a per-group file holds ('' for its ungrouped sheets). */
  groupName?: string;
  /** The one sheet a per-sheet file holds (its fields resolve). */
  sheet?: { sheet: Sheet; size: PaperSize };
}

export interface ResolvedFileName {
  /** The file name with its extension. */
  name: string;
  /** Fields that did not resolve (they stay in the name). */
  unresolved: string[];
}

const hasToken = (template: string, names: string[]): boolean =>
  tokensIn(template).some((t) => names.some((n) => t.split(':')[0].trim().toLowerCase() === n.toLowerCase()));

/** Whether a template names one sheet's fields (it then needs Split: per sheet, OUT-58). */
export const namesASheet = (template: string): boolean =>
  hasToken(
    template,
    FILE_NAME_TOKENS.filter((t) => t.perSheet).map((t) => t.token),
  );

/** Resolve one file's name. */
export const resolveFileName = (host: SceneModel, ctx: FileNameContext): ResolvedFileName => {
  const tokens: Record<string, string> = ctx.sheet
    ? sheetTextTokens(host, ctx.sheet.sheet, ctx.sheet.size, { issue: ctx.issue })
    : {
        'Issue Purpose': ctx.issue.purpose ?? '',
        'Issue Set': ctx.issue.setName ?? '',
        'Issue Date': ctx.issue.date ? formatIssueDate(ctx.issue.date) : '',
        Revision: ctx.issue.revision ?? '',
      };
  tokens['Doc Title'] = ctx.doc.name;
  tokens.Part = String(ctx.part);
  tokens['Part Count'] = String(ctx.partCount);
  if (ctx.groupName !== undefined) tokens['Sheet Group'] = ctx.groupName;
  let template = ctx.doc.fileNameTemplate.trim() || ctx.doc.name;
  // OUT-28: split parts say so unless the template already tells them apart.
  if (ctx.partCount > 1 && !hasToken(template, ['Part', 'Sheet Group', 'Sheet Number', 'Sheet Name'])) {
    template += ' (Part {{Part}} of {{Part Count}})';
  }
  const dated = template.replace(/\{\{\s*Issue Date\s*:\s*([^}]*)\}\}/gi, (_w, fmt: string) =>
    ctx.issue.date ? formatIssueDate(ctx.issue.date, fmt.trim() || undefined) : '',
  );
  const resolved = resolveAutotext(host, dated, tokens);
  const unresolved = tokensIn(resolved);
  return { name: `${sanitizeFileName(resolved)}${extensionOf(ctx.doc)}`, unresolved };
};
