/**
 * Builder 'basic' parameters in full, for exact-params asserts. The seventeen
 * values are written out here, so a changed default in the builder shows up as
 * a failing test.
 */
import type { BasicStairParams } from '../../src/core/index';

export const BASIC_PARAMS: BasicStairParams = {
  width: 900,
  going: 250,
  risers: 17,
  risersAuto: false,
  treadOn: true,
  riserOn: true,
  concreteOn: true,
  treadThickness: 40,
  riserThickness: 20,
  waist: 150,
  nosing: 0,
  bottomType: 'floor',
  bottomDrop: 50,
  topType: 'edge',
  topLength: 400,
  topThickness: 200,
  topDrop: 0,
};

/** The key order a fresh 'basic' seed is written in. */
export const BASIC_KEYS = Object.keys(BASIC_PARAMS);

/** The defaults with `over` on top; a key the builder does not know lands after the builder's own. */
export const fullBasic = <T extends Record<string, unknown>>(over?: T): BasicStairParams & T =>
  ({ ...BASIC_PARAMS, ...over }) as BasicStairParams & T;

/**
 * A FRESH 'basic' seed (`defaults()`, what a new stair and the Stair tool get):
 * the parse defaults with the automatic riser count on (v80). `BASIC_PARAMS`
 * stays what `parse` reads for an absent key: a stored seed keeps its count.
 */
export const FRESH_BASIC: BasicStairParams = { ...BASIC_PARAMS, risersAuto: true };

/** The fresh seed with `over` on top. */
export const freshBasic = <T extends Record<string, unknown>>(over?: T): BasicStairParams & T =>
  ({ ...FRESH_BASIC, ...over }) as BasicStairParams & T;
