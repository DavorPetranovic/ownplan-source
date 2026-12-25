/**
 * The stair builders this build knows. A builder id is PERSISTED on every stair
 * (`Stair.builder`) and many builders coexist, so this is a plain id -> builder
 * map and deliberately not a block slot (src/core/blocks: one active engine of
 * N, never saved in a model).
 */
import { basicStairBuilder } from './basic';
import { stringerStairBuilder } from './stringer';
import { halfStairBuilder, quarterStairBuilder } from './turn';
import type { StairBuilder } from './types';

// Static imports, picker order. A Map, so a stored id like "constructor" cannot hit a prototype key.
const BUILT_IN: readonly StairBuilder<any>[] = [basicStairBuilder, quarterStairBuilder, halfStairBuilder, stringerStairBuilder];
const builders = new Map<string, StairBuilder<any>>(BUILT_IN.map((b) => [b.id, b]));

/** The builder a new stair gets when none is named. */
export const DEFAULT_STAIR_BUILDER = 'basic';

export const stairBuilder = (id: string): StairBuilder | undefined => builders.get(id);

export const stairBuilders = (): StairBuilder[] => [...builders.values()];

/** Tests only (not re-exported from core/index): add a builder, returns the undo. */
export const _registerStairBuilderForTests = (b: StairBuilder<any>): (() => void) => {
  builders.set(b.id, b);
  return () => {
    builders.delete(b.id);
  };
};
