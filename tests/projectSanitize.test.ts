/**
 * Load-boundary guard: the seeded example reference is a singleton owned by one
 * Space. A legacy single-model load used to drop it into whichever Space was
 * active (the Model space), after which the project round-trip kept it in two
 * Spaces forever — Spaces "bleeding". `stripStrayReference` confines it to home.
 */
import { describe, it, expect } from 'vitest';
import { emptyModel, type SceneModel } from '../src/core/index';
import {
  stripStrayReference,
  stripStrayReferenceFromModel,
} from '../src/state/projectSanitize';

const HOME = 'space_reference';
const REF = 'ref_example_plan';

/** A model carrying the example reference. */
const withRef = (): SceneModel => {
  const m = emptyModel();
  m.references[REF] = { id: REF, name: '2 Example Street', kind: 'dxf' };
  return m;
};

describe('stripStrayReference (anti-bleed guard)', () => {
  it('removes the singleton from every Space except its home', () => {
    const out = stripStrayReference({ space_model: withRef(), [HOME]: withRef() }, REF, HOME);
    expect(out.space_model.references[REF]).toBeUndefined(); // stripped from Model
    expect(out[HOME].references[REF]).toBeDefined(); // kept in its home Space
  });

  it('leaves a clean model untouched (same reference, no churn)', () => {
    const clean = emptyModel();
    const out = stripStrayReference({ space_model: clean }, REF, HOME);
    expect(out.space_model).toBe(clean);
  });

  it('does not strip a different (user) reference that happens to share a Space', () => {
    const m = emptyModel();
    m.references['ref_user'] = { id: 'ref_user', name: 'Site', kind: 'dxf' };
    const out = stripStrayReference({ space_model: m }, REF, HOME);
    expect(out.space_model.references['ref_user']).toBeDefined();
  });

  it('single-model variant strips when loaded into a non-home Space', () => {
    expect(stripStrayReferenceFromModel(withRef(), 'space_model', REF, HOME).references[REF]).toBeUndefined();
    expect(stripStrayReferenceFromModel(withRef(), HOME, REF, HOME).references[REF]).toBeDefined();
  });
});
