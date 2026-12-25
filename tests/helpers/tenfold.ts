/**
 * A project ten times the size of a model, for persistence size tests: every
 * table of 50 or more records is repeated ten times with suffixed ids. It is
 * not a coherent model (references point at the first copy), so it serves
 * the save format only, never a load through the store.
 */
import type { SceneModel } from '@core/index';

export const projectOf = (model: unknown): Record<string, unknown> => ({
  format: 'cad-d-project',
  version: 105,
  activeSpaceId: 's1',
  spaceOrder: ['s1'],
  spaces: { s1: { id: 's1', name: 'Model', kind: '2d3d' } },
  models: { s1: model },
});

export const tenfold = (m: SceneModel): Record<string, unknown> => {
  const model: Record<string, unknown> = { ...(m as unknown as Record<string, unknown>) };
  for (const [k, v] of Object.entries(model)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const t = v as Record<string, unknown>;
    if (Object.keys(t).length < 50) continue;
    const out: Record<string, unknown> = {};
    for (let copy = 0; copy < 10; copy++) {
      for (const [id, rec] of Object.entries(t)) {
        const key = copy ? `${id}~${copy}` : id;
        out[key] = copy && rec && typeof rec === 'object' && 'id' in rec ? { ...(rec as object), id: key } : rec;
      }
    }
    model[k] = out;
  }
  return projectOf(model);
};
