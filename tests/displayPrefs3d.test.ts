// @vitest-environment jsdom
/**
 * 3D Styles display prefs — defaults, clamping and localStorage round-trip.
 * The store reads localStorage at module load, so each scenario re-imports the
 * module fresh (`vi.resetModules`) after seeding storage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const freshPrefs = async () => (await import('../src/state/displayPrefs')).useDisplayPrefs;

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

describe('3D style prefs', () => {
  it('has the documented defaults', async () => {
    const prefs = await freshPrefs();
    const s = prefs.getState();
    expect(s.faceStyle3d).toBe('by-material');
    expect(s.edges3d).toBe(true);
    expect(s.edgeWidth3d).toBe(1.5);
    expect(s.smoothAngle3d).toBe(35);
    expect(s.shadows3d).toBe(false);
  });

  it('clamps edge width and smooth angle on set', async () => {
    const prefs = await freshPrefs();
    prefs.getState().setEdgeWidth3d(100);
    expect(prefs.getState().edgeWidth3d).toBe(8);
    prefs.getState().setEdgeWidth3d(0);
    expect(prefs.getState().edgeWidth3d).toBe(0.5);
    prefs.getState().setSmoothAngle3d(360);
    expect(prefs.getState().smoothAngle3d).toBe(89);
    prefs.getState().setSmoothAngle3d(-5);
    expect(prefs.getState().smoothAngle3d).toBe(1);
    // Non-finite input is ignored, not clamped.
    prefs.getState().setEdgeWidth3d(NaN);
    expect(prefs.getState().edgeWidth3d).toBe(0.5);
  });

  it('rejects an unknown face style', async () => {
    const prefs = await freshPrefs();
    prefs.getState().setFaceStyle3d('sepia' as never);
    expect(prefs.getState().faceStyle3d).toBe('by-material');
  });

  it('round-trips through localStorage', async () => {
    const prefs = await freshPrefs();
    prefs.getState().setFaceStyle3d('transparent');
    prefs.getState().setEdges3d(false);
    prefs.getState().setEdgeWidth3d(3);
    prefs.getState().setSmoothAngle3d(60);
    prefs.getState().setShadows3d(true);

    vi.resetModules(); // simulate a reload: state rebuilt from storage
    const reloaded = await freshPrefs();
    const s = reloaded.getState();
    expect(s.faceStyle3d).toBe('transparent');
    expect(s.edges3d).toBe(false);
    expect(s.edgeWidth3d).toBe(3);
    expect(s.smoothAngle3d).toBe(60);
    expect(s.shadows3d).toBe(true);
  });

  it('clamps out-of-range persisted values on load', async () => {
    localStorage.setItem('cadd.edgeWidth3d', '999');
    localStorage.setItem('cadd.smoothAngle3d', '0.2');
    localStorage.setItem('cadd.faceStyle3d', 'garbage');
    const prefs = await freshPrefs();
    const s = prefs.getState();
    expect(s.edgeWidth3d).toBe(8);
    expect(s.smoothAngle3d).toBe(1);
    expect(s.faceStyle3d).toBe('by-material');
  });
});

describe('3D wheel zoom pref', () => {
  it('is the zoom to the orbit point by default', async () => {
    const prefs = await freshPrefs();
    expect(prefs.getState().zoom3d).toBe('orbit');
  });

  it('round-trips through localStorage', async () => {
    const prefs = await freshPrefs();
    prefs.getState().setZoom3d('cursor');
    expect(prefs.getState().zoom3d).toBe('cursor');
    expect(localStorage.getItem('cadd.zoom3d')).toBe('cursor');

    vi.resetModules(); // simulate a reload: state rebuilt from storage
    expect((await freshPrefs()).getState().zoom3d).toBe('cursor');
  });

  it('loads an unknown stored value as the default', async () => {
    localStorage.setItem('cadd.zoom3d', 'nonsense');
    expect((await freshPrefs()).getState().zoom3d).toBe('orbit');
  });

  it('rejects an unknown value on set', async () => {
    const prefs = await freshPrefs();
    prefs.getState().setZoom3d('cursor');
    prefs.getState().setZoom3d('nonsense' as never);
    expect(prefs.getState().zoom3d).toBe('cursor');
    expect(localStorage.getItem('cadd.zoom3d')).toBe('cursor');
  });
});
