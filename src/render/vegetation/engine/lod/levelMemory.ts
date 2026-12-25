/**
 * The level each plant was last drawn with, by its place and its picture. A
 * grid is built anew with every edit and every layer that is switched, and a
 * plant near a limit would come out of it on the other side of that limit:
 * trees would change that nobody touched. Plants that are gone are remembered
 * too, as a layer comes back.
 */
import { INSTANCE_STRIDE } from '../types';
import { LEVEL_NONE } from './planLod';

/** More plants than this are not worth the room; those standing are noted again at once. */
const MOST = 200_000;

export class LevelMemory {
  private readonly levels = new Map<number, number>();

  /** `at`: the plant's place in `data`; `picture`: a number of its own per picture. */
  private static key(data: Float32Array, at: number, picture: number): number {
    const o = at * INSTANCE_STRIDE;
    return (data[o] * 1_048_583 + data[o + 1]) * 1_024 + picture;
  }

  /** Starts a round of `note` for `count` plants. */
  make(count: number): void {
    if (this.levels.size + count > MOST) this.levels.clear();
  }

  note(data: Float32Array, at: number, picture: number, level: number): void {
    if (level !== LEVEL_NONE) this.levels.set(LevelMemory.key(data, at, picture), level);
  }

  of(data: Float32Array, at: number, picture: number): number {
    return this.levels.get(LevelMemory.key(data, at, picture)) ?? LEVEL_NONE;
  }

  clear(): void {
    this.levels.clear();
  }
}
