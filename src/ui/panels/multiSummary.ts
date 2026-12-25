/**
 * The Properties header of a multi-selection: one piece per kind held, with its
 * count ("4 columns", "2 walls · 1 door").
 */
import type { Id, SceneModel } from '@core/index';
import type { SelectedRef } from '@state/store';

/** Whether the element a reference names is still in the model (an undo leaves the selection as it was). */
export const refExists = (m: SceneModel, { kind, id }: SelectedRef): boolean => {
  const tables: Record<SelectedRef['kind'], Record<Id, unknown> | undefined> = {
    extrusion: m.extrusions,
    wall: m.walls,
    terrain: m.terrains,
    group: m.groups,
    revolve: m.revolves,
    importedModel: m.importedModels,
    annotation: m.annotations,
    filledRegion: m.filledRegions,
    opening: m.openings,
    stair: m.stairs,
    structural: m.structuralMembers,
    room: m.rooms,
    roof: m.roofs,
    railing: m.railings,
    freeform: m.freeforms,
    plant: m.plants,
    plantingArea: m.plantingAreas,
    lamp: m.lamps,
  };
  return !!tables[kind]?.[id];
};

type Noun = readonly [one: string, many: string];
const noun = (one: string, many = `${one}s`): Noun => [one, many];

const nounOf = (m: SceneModel, r: SelectedRef): Noun => {
  switch (r.kind) {
    case 'extrusion':
      return noun('solid');
    case 'importedModel':
      return noun('imported model');
    case 'filledRegion':
      return noun('fill');
    case 'freeform':
      return noun('free form');
    case 'structural':
      return noun(m.structuralMembers?.[r.id]?.kind ?? 'column');
    case 'opening':
      return noun(m.openings?.[r.id]?.kind ?? 'opening');
    case 'annotation': {
      const kind = m.annotations[r.id]?.kind;
      return kind === 'text' ? noun('text') : kind === 'dimension' ? noun('dimension') : noun('annotation');
    }
    default:
      return noun(r.kind);
  }
};

export const multiSummary = (m: SceneModel, edgeIds: readonly Id[], refs: readonly SelectedRef[]): string[] => {
  const counts = new Map<string, { noun: Noun; n: number }>();
  const add = (w: Noun, n = 1) => {
    const c = counts.get(w[0]);
    if (c) c.n += n;
    else counts.set(w[0], { noun: w, n });
  };
  const edges = edgeIds.filter((id) => !!m.edges[id]).length;
  if (edges) add(noun('edge'), edges);
  for (const r of refs) if (refExists(m, r)) add(nounOf(m, r));
  return [...counts.values()].map(({ noun: [one, many], n }) => `${n} ${n === 1 ? one : many}`);
};
