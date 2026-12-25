/**
 * Load-boundary guard against Spaces "bleeding" into one another.
 *
 * Each Space owns its own SceneModel (incl. its own `references`), so user data
 * is already isolated. The one thing that can leak is the **seeded example
 * reference**: it has a fixed id and a designated home Space, but a legacy
 * single-model save loads into whichever Space is active, so a file that
 * captured the example underlay used to drop it into the Model space — after
 * which the project round-trip preserved it in two Spaces forever.
 *
 * `stripStrayReference` enforces the invariant on load: a singleton reference
 * lives in only its home Space and is removed from every other Space's model.
 * Pure (no store / no IO) so it's unit-testable on its own.
 */
import type { SceneModel, Id } from '@core/index';

/** Drop `refId` from `model.references` unless `model` belongs to its home Space. */
const withoutStray = (model: SceneModel, isHome: boolean, refId: Id): SceneModel => {
  if (isHome || !model.references[refId]) return model;
  const references = { ...model.references };
  delete references[refId];
  return { ...model, references };
};

/**
 * Return a copy of `models` with the seeded singleton `refId` present only in
 * `homeSpaceId` (removed from every other Space's model). Models that don't
 * carry it are returned untouched (same reference).
 */
export const stripStrayReference = (
  models: Record<Id, SceneModel>,
  refId: Id,
  homeSpaceId: Id,
): Record<Id, SceneModel> => {
  const out: Record<Id, SceneModel> = {};
  for (const [sid, m] of Object.entries(models)) {
    out[sid] = withoutStray(m, sid === homeSpaceId, refId);
  }
  return out;
};

/** Single-model variant (legacy load): strip `refId` unless `spaceId` is home. */
export const stripStrayReferenceFromModel = (
  model: SceneModel,
  spaceId: Id,
  refId: Id,
  homeSpaceId: Id,
): SceneModel => withoutStray(model, spaceId === homeSpaceId, refId);
