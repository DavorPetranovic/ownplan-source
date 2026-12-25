// @vitest-environment jsdom
/**
 * Dev Note d026177b: Tab over a placed revolve on a site plan listed
 * "Link parallel" first, then the revolve, then the terrain. The link belongs
 * to the revolve's definition: placing a revolve copies its editor links onto
 * the section-profile edges it carries in the host model, and those edges are
 * authoring geometry (radius / height), never plan geometry. The plan does not
 * draw them or their link markers (LinkMarkers2D scopes links to the storey's
 * edges), so the hover must not offer them either. The link stays pickable in
 * the revolve editor, where it is drawn and editable, and an ordinary link
 * between plan edges stays pickable in the plan.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { linkDimSegment, pickCandidatesAt, profileEdges, type RevolveSolid } from '@core/index';

type Vec2 = [number, number];
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));
const s = () => useStore.getState();

/** Draw a closed region through the real draw pipeline; returns its extrusion id. */
const drawRegion = (pts: [number, number][]): string => {
  const before = new Set(Object.keys(s().model.extrusions));
  s().startDrawRegion('polygon');
  pts.forEach((p) => s().addDrawPoint(p));
  s().closeDraw();
  const added = Object.keys(s().model.extrusions).filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  return added[0];
};

/** Link the left and right sides of a region with a parallel link; returns the link id. */
const linkSides = (exId: string, left: number, right: number, id: string): string => {
  const edges = profileEdges(s().model, s().model.extrusions[exId].outerProfileId);
  const l = edges.find((e) => e.start[0] === left && e.end[0] === left)!;
  const r = edges.find((e) => e.start[0] === right && e.end[0] === right)!;
  const m = structuredClone(s().model);
  m.links[id] = { id, type: 'parallelOffset', referenceEdgeId: l.id, dependentEdgeId: r.id, distance: right - left, side: 'left' };
  useStore.setState({ model: m });
  return id;
};

/** The midpoint of a link's drawn dimension line in the current model. */
const linkMid = (linkId: string): Vec2 => {
  const seg = linkDimSegment(s().model, s().model.links[linkId])!;
  expect(seg).toBeTruthy();
  return [(seg.p1[0] + seg.p2[0]) / 2, (seg.p1[1] + seg.p2[1]) / 2];
};

const hoverKinds = (p: Vec2): string[] => {
  s().updateHoverAt(p, 50, [0, 0]);
  return (s().hover?.candidates ?? []).map((c) => c.kind);
};

/** A trunk section with a parallel link in a revolve editor, placed into the source plan. */
const placeLinkedRevolve = (): RevolveSolid => {
  s().addRevolveSpace();
  const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
  linkSides(ex, 500, 1500, 'lk-src');
  // In the editor the link is drawn and editable: Tab offers it.
  expect(hoverKinds(linkMid('lk-src'))).toContain('link');
  s().placeRevolve();
  const revs = Object.values(s().model.revolves) as RevolveSolid[];
  expect(revs).toHaveLength(1);
  return revs[0];
};

/** The placed revolve's carried link (on its section-profile edges). */
const placedLinkId = (rev: RevolveSolid): string => {
  const sectionEdges = new Set(rev.sections.flatMap((sec) => s().model.profiles[sec.profileId]?.edgeIds ?? []));
  const id = Object.values(s().model.links).find((l) => sectionEdges.has(l.referenceEdgeId))?.id;
  expect(id).toBeTruthy();
  return id!;
};

describe('a placed revolve does not offer its definition links (Dev Note d026177b)', () => {
  it('Tab over a placed revolve lists the revolve but not its internal link', () => {
    const rev = placeLinkedRevolve();
    const p = linkMid(placedLinkId(rev));
    const kinds = hoverKinds(p);
    expect(kinds).toContain('revolve');
    expect(kinds).not.toContain('link');
  });

  it('the pick itself skips section-edge links, also with no storey filter', () => {
    const rev = placeLinkedRevolve();
    const p = linkMid(placedLinkId(rev));
    const kinds = pickCandidatesAt(s().model, p, 50, null, null, null).map((r) => r.candidate.kind);
    expect(kinds).not.toContain('link');
  });

  it('a revolve grouped in the host plan does not leak its link at the top level either', () => {
    const rev = placeLinkedRevolve();
    const linkId = placedLinkId(rev);
    expect(s().selectedRevolveId).toBe(rev.id);
    s().createGroupFromSelection();
    const gid = s().selectedGroupId!;
    expect(gid).toBeTruthy();
    useStore.setState({ selectedGroupId: null });
    expect(hoverKinds(linkMid(linkId))).not.toContain('link');
  });

  it('an ordinary link between plan edges stays pickable', () => {
    const ex = drawRegion([[500, 0], [1500, 0], [1500, 2000], [500, 2000]]);
    const id = linkSides(ex, 500, 1500, 'lk-plan');
    expect(hoverKinds(linkMid(id))).toContain('link');
  });
});
