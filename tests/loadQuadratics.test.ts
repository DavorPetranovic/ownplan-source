/**
 * Stage 17, the 10x load (4.4 s, 3.2 s of it in `openingMarks`): loading
 * checked every element tag's target by computing its tokens, and an opening's
 * token counted every opening's mark (tags times openings). The load now checks
 * a tag's target by record lookup, and the marks are counted once per sealed
 * openings table. Oracles: the marks equal a fresh count on an unsealed copy;
 * loading a save with tags on live and on deleted targets keeps exactly the
 * tags the token check kept.
 */
import { describe, expect, it } from 'vitest';
import { generateStressProject } from '@state/stress/catalog';
import { openingMarks } from '../src/core/schedule/openingMarks';
import { sealModel } from '../src/core/deps/depsIndex';
import { tagTargetExists } from '../src/core/annotation/annoKit';
import { deserializeSaveObject, serializeModel } from '../src/core/persistence/serialize';
import type { SceneModel } from '../src/core/types';

describe('load quadratics (stage 17)', () => {
  it('opening marks are counted once per sealed table and equal a fresh count', () => {
    const m = generateStressProject('medium', 1);
    sealModel(m);
    const a = openingMarks(m);
    expect(openingMarks(m)).toBe(a);
    const fresh = openingMarks({ ...m, openings: { ...m.openings } } as SceneModel);
    expect(fresh).not.toBe(a);
    expect(fresh).toEqual(a);
    expect(Object.keys(a).length).toBe(Object.keys(m.openings ?? {}).length);
    // A new table (an edit) gets its own count.
    const ids = Object.keys(m.openings ?? {});
    const edited = { ...m, openings: { ...m.openings, [ids[0]]: { ...m.openings![ids[0]], width: m.openings![ids[0]].width + 123 } } } as SceneModel;
    sealModel(edited);
    expect(openingMarks(edited)).not.toBe(a);
    expect(openingMarks(edited)).toEqual(openingMarks({ ...edited, openings: { ...edited.openings } } as SceneModel));
  });

  it('a load keeps exactly the element tags whose target the token check finds', () => {
    const m = generateStressProject('medium', 1);
    const kinds: [string, string | undefined][] = [
      ['wall', Object.keys(m.walls)[0]],
      ['opening', Object.keys(m.openings ?? {})[0]],
      ['room', Object.keys(m.rooms ?? {})[0]],
      ['stair', Object.keys(m.stairs ?? {})[0]],
      ['roof', Object.keys(m.roofs ?? {})[0]],
    ];
    let n = 0;
    for (const [kind, id] of kinds) {
      for (const target of [id, 'gone-' + kind]) {
        if (!target) continue;
        const tid = `tag-test-${n++}`;
        (m.annotations as Record<string, unknown>)[tid] = { id: tid, kind: 'elementTag', position: [0, 0], target: { kind, id: target } };
      }
    }
    const want = Object.values(m.annotations)
      .filter((a) => a.kind === 'elementTag' && a.id.startsWith('tag-test-'))
      .filter((a) => tagTargetExists(m, (a as unknown as { target: never }).target))
      .map((a) => a.id)
      .sort();
    const loaded = deserializeSaveObject(JSON.parse(serializeModel(m)));
    const lm = ('model' in (loaded as object) ? (loaded as { model: SceneModel }).model : loaded) as SceneModel;
    const got = Object.keys(lm.annotations).filter((id) => id.startsWith('tag-test-')).sort();
    expect(got).toEqual(want);
    expect(got.length).toBeGreaterThanOrEqual(4);
    expect(got.length).toBeLessThan(n);
  });
});
