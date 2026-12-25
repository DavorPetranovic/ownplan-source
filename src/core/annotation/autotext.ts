/**
 * Autotext — the project-info reference system. A text annotation can embed
 * references to {@link ProjectInfoEntry} fields as `{{Field Name}}` tokens;
 * `resolveAutotext` replaces each with the field's current value, so a title
 * note like `{{Project Name}} — {{Client}}` updates everywhere the moment the
 * project info changes. Matching is by entry name (trimmed, case-insensitive).
 * An unknown reference is left verbatim so a typo is visible rather than silently
 * blank.
 */
import type { SceneModel } from '../types';

const TOKEN = /\{\{([^}]+)\}\}/g;

/**
 * Replace `{{Field Name}}` autotext tokens in `raw` with their project-info
 * values. `extra` supplies context tokens that WIN over project-info names —
 * layout rendering passes `{{Layout Name}}`, `{{Sheet Size}}`, `{{Scale}}`… so
 * one master resolves differently on every layout using it.
 */
export const resolveAutotext = (model: SceneModel, raw: string, extra?: Record<string, string>): string => {
  if (!raw || !raw.includes('{{')) return raw;
  const byName = new Map<string, string>();
  for (const e of Object.values(model.projectInfo)) {
    byName.set(e.name.trim().toLowerCase(), e.value);
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) byName.set(k.trim().toLowerCase(), v);
  }
  return raw.replace(TOKEN, (whole, key: string) => {
    const v = byName.get(String(key).trim().toLowerCase());
    return v !== undefined ? v : whole;
  });
};

/** Whether a text string contains at least one autotext reference. */
export const hasAutotext = (raw: string): boolean => /\{\{[^}]+\}\}/.test(raw);
