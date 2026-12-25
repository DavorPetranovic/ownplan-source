/** Publishing the open model as the demo every visitor opens (File > Publish as Public Demo). */
import { create } from 'zustand';
import { plantSpecies, speciesOr, type SceneModel } from '@core/index';
import { DEMO_SPECIES_HEADER, LOOK_ONLY_QUERY } from '../../worker/demoHeaders';
import { keyOf } from './saveBase';
import { partsSupported, postPartsSave } from './saveParts';
import { useStore } from './store';

/** Whether the dialog is open. */
export const usePublishDemo = create<{ open: boolean }>(() => ({ open: false }));

/** The species the models draw, as `id|form`: single plants and what the areas hold. */
export const speciesDrawn = (models: Iterable<SceneModel>): string[] => {
  const out = new Set<string>();
  for (const m of models) {
    for (const p of Object.values(m.plants ?? {})) out.add(`${p.speciesId}|${p.form}`);
    for (const a of Object.values(m.plantingAreas ?? {}))
      for (const e of a.mix ?? []) out.add(`${e.speciesId}|${(plantSpecies(e.speciesId) ?? speciesOr(e.speciesId, 'plant')).form}`);
  }
  return [...out].sort();
};

/** Publishes what is on the canvas; the new version, or a throw with the server's reason. */
export const publishDemo = async (lookOnly: boolean): Promise<number> => {
  const s = useStore.getState();
  s.settleLinks(); // settle before save (stage 13)
  const url = `/api/save?target=demo${lookOnly ? LOOK_ONLY_QUERY : ''}`;
  const models = [s.model, ...Object.values(s.inactiveSpaceData).map((d) => d.model)];
  const headers = { [DEMO_SPECIES_HEADER]: speciesDrawn(models).join(',') };
  const res = partsSupported()
    ? await postPartsSave(url, headers, keyOf({ kind: 'demo' }))
    : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: s.exportJson() });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; version?: number; error?: string };
  if (!res.ok || !data.ok || typeof data.version !== 'number') throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.version;
};
