/**
 * The material of each part of a stair (v121), or of several stairs at once:
 * one select per part their bodies are built from. A row reads and writes the
 * stairs that have its part, and no others. `Part colour` is the part's own
 * fixed colour.
 */
import { stairPartsOf, STAIR_PART_LABELS, STAIR_PARTS, type SceneModel, type Stair } from '@core/index';
import { MaterialAcross } from '../panels/multiFields';

const OWN_COLOUR = 'Part colour';

/** The materials of the parts in one line, for a folded group. */
export const stairMaterialSummary = (model: SceneModel, stairs: readonly Stair[]): string => {
  const names = stairs.flatMap((s) => stairPartsOf(model, s).map((p) => model.materials[s.materials?.[p] ?? '']?.name));
  return [...new Set(names.filter(Boolean))].join(' · ') || OWN_COLOUR;
};

export const StairMaterialRows = ({
  model,
  stairs,
  onChange,
}: {
  model: SceneModel;
  stairs: readonly Stair[];
  /** The stairs that have the part, and the whole map of one of them with the part changed. */
  onChange: (having: readonly Stair[], materialsOf: (s: Stair) => Stair['materials']) => void;
}) => {
  const parts = new Map(stairs.map((s) => [s.id, stairPartsOf(model, s)]));
  return (
    <>
      {STAIR_PARTS.map((part) => {
        const having = stairs.filter((s) => parts.get(s.id)!.includes(part));
        if (!having.length) return null;
        return (
          <MaterialAcross
            key={part}
            label={STAIR_PART_LABELS[part]}
            blank={OWN_COLOUR}
            values={having.map((s) => s.materials?.[part])}
            onChange={(id) => onChange(having, (s) => ({ ...s.materials, [part]: id ?? undefined }))}
          />
        );
      })}
    </>
  );
};
