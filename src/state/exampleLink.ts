/**
 * Links into an example project (project workspace pages, /project/<slug>/):
 * `?project=<slug>&sheet=<drawing no>`. Pure helpers, free of the store, so
 * they can be tested on their own; state/projects.ts does the opening.
 */

const EXAMPLE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

/** The example project a URL's query names, or null. */
export const exampleFromUrl = (search: string): { slug: string; sheet: string | null } | null => {
  const q = new URLSearchParams(search);
  const slug = q.get('project')?.trim().toLowerCase();
  if (!slug || !EXAMPLE_SLUG_RE.test(slug)) return null;
  const sheet = q.get('sheet')?.trim();
  return { slug, sheet: sheet ? sheet.slice(0, 40) : null };
};

/** The sheet a drawing number names: its title block number, else a name that starts with it. */
export const sheetIdForDrawingNo = (
  sheets: Record<string, { id: string; name: string; titleBlock?: { drawingNo?: string } }>,
  drawingNo: string,
): string | null => {
  const want = drawingNo.trim().toLowerCase();
  if (!want) return null;
  const all = Object.values(sheets);
  const hit =
    all.find((s) => s.titleBlock?.drawingNo?.trim().toLowerCase() === want) ??
    all.find((s) => s.name.trim().toLowerCase().startsWith(want));
  return hit ? hit.id : null;
};
