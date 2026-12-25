/**
 * Hosted-opening narrowing for tests (v118): `WallOpening` is a union of
 * hosted and free openings, and the fixtures these tests use hold hosted ones.
 */
import { isHostedOpening, type HostedOpening, type SceneModel, type WallOpening } from '@core/index';

/** The opening as a hosted one; throws on a free or missing opening. */
export function hosted(o: WallOpening | undefined): HostedOpening {
  if (!o || !isHostedOpening(o)) throw new Error(`expected a hosted opening, got ${o ? 'a free one' : 'none'}`);
  return o;
}

/** Every hosted opening of the model, in table order. */
export const hostedOpenings = (m: SceneModel): HostedOpening[] => Object.values(m.openings ?? {}).filter(isHostedOpening);
