/**
 * The annotation kit (v97, gaps G17 and G18): the project keynote list, tag
 * templates, and one placement tool (`annoTool`) with five modes:
 *
 * - `leader`: clicks add the bends and the end point of a leader on the
 *   selected note, keynote or tag; Enter (or Done) adds it.
 * - `keynote`: a click places a keynote tag for the keynote picked in the HUD.
 * - `cloud`: clicks add the corners of a revision cloud; Enter closes it.
 * - `legend`: a click places a legend table.
 * - `tag`: a click on an element tags it at the click point; in a section or
 *   elevation view (and on empty plan) the click tags the element that was
 *   selected when the tool started.
 *
 * A click in a section or elevation tile hosts the annotation on that view.
 * "Tag all" tags every opening of the active storey that has no
 * plan tag yet.
 */
import {
  makeId,
  withReno,
  isHostView,
  hostOf,
  nextRevision,
  registerRevisions,
  revisionTagPoint,
  tagAllPoint,
  tagAllTargets,
  tagTargetAt,
  tagTargetExists,
  nextKeynoteCode,
  keynoteLegendRows,
  compareKeynoteCodes,
  type Annotation,
  type Id,
  type Keynote,
  type Leader,
  type LeaderEnd,
  type LegendEntry,
  type SceneModel,
  type TagTarget,
  type TagTargetKind,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer } from './toolDefaults';
import { useDisplayPrefs } from '../displayPrefs';

type Pt = [number, number];

export type AnnoToolMode = 'leader' | 'keynote' | 'cloud' | 'legend' | 'tag';

export interface AnnoToolState {
  mode: AnnoToolMode;
  /** Leader bends or cloud corners picked so far. */
  points: Pt[];
  /** The section or elevation view the picked points belong to (absent = the plan). */
  hostViewId?: Id;
  cursor: Pt | null;
  /** leader: the annotation the leader is added to. */
  annoId?: Id;
  /** leader: the end mark. */
  leaderEnd: LeaderEnd;
  /** keynote: the keynote a click places. */
  keynoteId?: Id;
  /** cloud: the revision code its tag shows. */
  revision: string;
  /** tag: the element selected when the tool started. */
  target: TagTarget | null;
}

export interface AnnoKitSlice {
  annoTool: AnnoToolState | null;
  startAnnoTool: (mode: AnnoToolMode) => void;
  setAnnoTool: (patch: Partial<Pick<AnnoToolState, 'leaderEnd' | 'keynoteId' | 'revision'>>) => void;
  annoToolCursor: (p: Pt) => void;
  /** A click of the tool; `hostViewId` = the section or elevation view clicked in. */
  annoToolClick: (p: Pt, hostViewId?: Id) => void;
  /** Enter / Done: add the leader, or close the cloud. */
  finishAnnoTool: () => void;
  /** Escape: drop the picked points first (when `stepBack`), else end the tool. */
  cancelAnnoTool: (stepBack?: boolean) => void;

  addKeynote: (code?: string, text?: string) => Id;
  updateKeynote: (id: Id, patch: Partial<Pick<Keynote, 'code' | 'text'>>) => void;
  /** Delete a keynote and every keynote tag that shows it. */
  deleteKeynote: (id: Id) => void;
  setTagTemplate: (kind: TagTargetKind, template: string | null) => void;

  addKeynoteTag: (keynoteId: Id, p: Pt, hostViewId?: Id) => Id | null;
  setKeynoteOfTag: (annoId: Id, keynoteId: Id) => void;
  addLeader: (annoId: Id, leader: Leader) => void;
  clearLeaders: (annoId: Id) => void;
  setLeaderEnd: (annoId: Id, end: LeaderEnd) => void;
  addRevisionCloud: (points: Pt[], revision: string, hostViewId?: Id) => Id | null;
  setCloudRevision: (annoId: Id, revision: string) => void;
  addLegend: (p: Pt, hostViewId?: Id) => Id;
  /** Picked rows; null = back to the auto set (the fills and line types the storey uses). */
  setLegendEntries: (annoId: Id, entries: LegendEntry[] | null) => void;
  setLegendTitle: (annoId: Id, title: string) => void;
  addElementTag: (target: TagTarget, p: Pt, hostViewId?: Id) => Id | null;
  /** Tag every opening and room of the active storey that has no plan tag; returns how many. */
  tagAllInView: () => number;
}

/** Every placement command stood down, the selection kept (the leader names it). */
const standDown = (): Partial<AppState> => ({
  annoDim: null,
  alignDim: null,
  textTool: null,
  draw: null,
  measure: null,
  move: null,
  split: null,
  pushpull: null,
  moveDim: null,
  crop: null,
  setOrigin: null,
  rotateRef: null,
  contour: null,
  spot: null,
  palette: null,
  sectionTool: null,
  openingTool: null,
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  lampTool: null,
  roomTool: null,
  roofTool: null,
  datumTool: null,
  linkSourceId: null,
});

/** The element the selection names, when it is a taggable kind. */
const selectedTarget = (s: AppState): TagTarget | null => {
  if (s.selectedOpeningId) return { kind: 'opening', id: s.selectedOpeningId };
  if (s.selectedWallId) return { kind: 'wall', id: s.selectedWallId };
  if (s.selectedRoomId) return { kind: 'room', id: s.selectedRoomId };
  if (s.selectedRoofId) return { kind: 'roof', id: s.selectedRoofId };
  if (s.selectedStairId) return { kind: 'stair', id: s.selectedStairId };
  if (s.selectedStructuralId) return { kind: 'structural', id: s.selectedStructuralId };
  return null;
};

/** Where a new annotation lives: hosted on a section view, else on the active storey. */
const placement = (m: SceneModel, s: AppState, hostViewId?: Id): { hostViewId: Id } | { levelId: Id } =>
  hostViewId && isHostView(m, hostViewId) ? { hostViewId } : { levelId: s.activeLevelId };

/** The drawing scale tag positions are laid out at (the plan's display scale). */
const planScale = (): number => {
  const v = useDisplayPrefs.getState().planScale;
  return Number.isFinite(v) && v > 0 ? v : 100;
};

const leaderHolder = (a: Annotation | undefined): boolean => !!a && (a.kind === 'text' || a.kind === 'keynote' || a.kind === 'elementTag');

export const createAnnoKitSlice: StoreSlice<AnnoKitSlice> = (set, get, commit) => ({
  annoTool: null,

  startAnnoTool: (mode) => {
    const s = get();
    const base: AnnoToolState = { mode, points: [], cursor: null, leaderEnd: 'arrow', revision: '', target: null };
    if (mode === 'leader') {
      const id = s.selectedAnnotationId;
      const a = id ? s.model.annotations[id] : undefined;
      if (!id || !leaderHolder(a)) return;
      set({ ...standDown(), annoTool: { ...base, annoId: id, hostViewId: hostOf(a) } });
      return;
    }
    if (mode === 'keynote') {
      const first = Object.values(s.model.keynotes ?? {}).sort((a, b) => compareKeynoteCodes(a.code, b.code))[0];
      set({ ...standDown(), ...clearedSelection(), annoTool: { ...base, keynoteId: first?.id } });
      return;
    }
    if (mode === 'cloud') {
      const revs = registerRevisions(s.issues);
      const revision = nextRevision(revs[revs.length - 1] ?? '', s.model.docSettings?.revisionScheme);
      set({ ...standDown(), ...clearedSelection(), annoTool: { ...base, revision } });
      return;
    }
    if (mode === 'tag') {
      set({ ...standDown(), annoTool: { ...base, target: selectedTarget(s) } });
      return;
    }
    set({ ...standDown(), ...clearedSelection(), annoTool: base });
  },

  setAnnoTool: (patch) => {
    const t = get().annoTool;
    if (t) set({ annoTool: { ...t, ...patch } });
  },

  annoToolCursor: (p) => {
    const t = get().annoTool;
    if (t) set({ annoTool: { ...t, cursor: [p[0], p[1]] } });
  },

  annoToolClick: (p, hostViewId) => {
    const s = get();
    const t = s.annoTool;
    if (!t) return;
    const pt: Pt = [p[0], p[1]];
    const host = hostViewId && isHostView(s.model, hostViewId) ? hostViewId : undefined;
    // The second click of a double-click (Done) lands on the last point: ignore it.
    const last = t.points[t.points.length - 1];
    if (last && Math.hypot(last[0] - pt[0], last[1] - pt[1]) < 1e-6) return;
    switch (t.mode) {
      case 'leader': {
        // A leader stays in its note's frame.
        if ((t.hostViewId ?? null) !== (host ?? null)) return;
        set({ annoTool: { ...t, points: [...t.points, pt] } });
        return;
      }
      case 'cloud': {
        // Corners picked in another view start the outline over there.
        const same = (t.hostViewId ?? null) === (host ?? null);
        set({ annoTool: { ...t, hostViewId: host, points: same ? [...t.points, pt] : [pt] } });
        return;
      }
      case 'keynote':
        if (t.keynoteId) get().addKeynoteTag(t.keynoteId, pt, host);
        return;
      case 'legend': {
        get().addLegend(pt, host);
        // The tool stays armed, as the Keynote and Tag tools do.
        set({ annoTool: t, ...clearedSelection() });
        return;
      }
      case 'tag': {
        const hit = host ? null : tagTargetAt(s.model, pt, s.activeLevelId, 150);
        const target = hit ?? t.target;
        if (target) get().addElementTag(target, pt, host);
        return;
      }
    }
  },

  finishAnnoTool: () => {
    const t = get().annoTool;
    if (!t) return;
    if (t.mode === 'leader') {
      if (t.annoId && t.points.length) get().addLeader(t.annoId, { points: t.points, ...(t.leaderEnd !== 'arrow' ? { end: t.leaderEnd } : {}) });
      set({ annoTool: null });
      return;
    }
    if (t.mode === 'cloud') {
      if (t.points.length >= 3) get().addRevisionCloud(t.points, t.revision, t.hostViewId);
      set({ annoTool: { ...t, points: [], hostViewId: undefined } });
      return;
    }
    set({ annoTool: null });
  },

  cancelAnnoTool: (stepBack) => {
    const t = get().annoTool;
    if (!t) return;
    if (stepBack && t.points.length && t.mode === 'cloud') {
      set({ annoTool: { ...t, points: [], hostViewId: undefined } });
      return;
    }
    set({ annoTool: null });
  },

  addKeynote: (code, text) => {
    const id = makeId('kn');
    commit((m) => {
      m.keynotes = { ...(m.keynotes ?? {}), [id]: { id, code: code?.trim() || nextKeynoteCode(m), text: text ?? '' } };
      return m;
    }, 'keynote.add');
    return id;
  },

  updateKeynote: (id, patch) =>
    commit((m) => {
      const k = m.keynotes?.[id];
      if (k) {
        if (patch.code !== undefined && patch.code.trim()) k.code = patch.code.trim();
        if (patch.text !== undefined) k.text = patch.text;
      }
      return m;
    }, 'keynote.update'),

  deleteKeynote: (id) => {
    commit((m) => {
      if (!m.keynotes?.[id]) return m;
      delete m.keynotes[id];
      for (const [aid, a] of Object.entries(m.annotations)) if (a.kind === 'keynote' && a.keynoteId === id) delete m.annotations[aid];
      return m;
    }, 'keynote.delete');
    const t = get().annoTool;
    if (t?.keynoteId === id) set({ annoTool: { ...t, keynoteId: keynoteLegendRows(get().model)[0]?.id } });
  },

  setTagTemplate: (kind, template) =>
    commit((m) => {
      const next = { ...(m.tagTemplates ?? {}) };
      if (template === null || !template.trim()) delete next[kind];
      else next[kind] = template;
      if (Object.keys(next).length) m.tagTemplates = next;
      else delete m.tagTemplates;
      return m;
    }, 'tag.template'),

  addKeynoteTag: (keynoteId, p, hostViewId) => {
    const s = get();
    if (!s.model.keynotes?.[keynoteId]) return null;
    const id = makeId('keynote');
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'keynote',
        keynoteId,
        position: [p[0], p[1]],
        ...placement(m, s, hostViewId),
        ...withReno(s.workingRenovationStatus),
        ...newElementLayer(s),
      };
      return m;
    }, 'annotation.keynote');
    return id;
  },

  setKeynoteOfTag: (annoId, keynoteId) =>
    commit((m) => {
      const a = m.annotations[annoId];
      if (a?.kind === 'keynote' && m.keynotes?.[keynoteId]) a.keynoteId = keynoteId;
      return m;
    }, 'annotation.keynote'),

  addLeader: (annoId, leader) => {
    if (!leader.points.length) return;
    commit((m) => {
      const a = m.annotations[annoId];
      if (a && (a.kind === 'text' || a.kind === 'keynote' || a.kind === 'elementTag')) {
        const l: Leader = { points: leader.points.map((q): Pt => [q[0], q[1]]), ...(leader.end && leader.end !== 'arrow' ? { end: leader.end } : {}) };
        a.leaders = [...(a.leaders ?? []), l];
      }
      return m;
    }, 'annotation.leader');
  },

  clearLeaders: (annoId) =>
    commit((m) => {
      const a = m.annotations[annoId];
      if (a && (a.kind === 'text' || a.kind === 'keynote' || a.kind === 'elementTag')) delete a.leaders;
      return m;
    }, 'annotation.leader'),

  setLeaderEnd: (annoId, end) =>
    commit((m) => {
      const a = m.annotations[annoId];
      if (a && (a.kind === 'text' || a.kind === 'keynote' || a.kind === 'elementTag'))
        for (const l of a.leaders ?? []) {
          if (end === 'arrow') delete l.end;
          else l.end = end;
        }
      return m;
    }, 'annotation.leader'),

  addRevisionCloud: (points, revision, hostViewId) => {
    if (points.length < 3) return null;
    const s = get();
    const id = makeId('cloud');
    const pts = points.map((q): Pt => [q[0], q[1]]);
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'revisionCloud',
        points: pts,
        revision: revision.trim(),
        position: revisionTagPoint(pts, planScale()),
        ...placement(m, s, hostViewId),
        ...withReno(s.workingRenovationStatus),
        ...newElementLayer(s),
      };
      return m;
    }, 'annotation.revisionCloud');
    return id;
  },

  setCloudRevision: (annoId, revision) =>
    commit((m) => {
      const a = m.annotations[annoId];
      if (a?.kind === 'revisionCloud') a.revision = revision.trim();
      return m;
    }, 'annotation.revisionCloud'),

  addLegend: (p, hostViewId) => {
    const s = get();
    const id = makeId('legend');
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'legend',
        position: [p[0], p[1]],
        ...placement(m, s, hostViewId),
        ...withReno(s.workingRenovationStatus),
        ...newElementLayer(s),
      };
      return m;
    }, 'annotation.legend');
    return id;
  },

  setLegendEntries: (annoId, entries) =>
    commit((m) => {
      const a = m.annotations[annoId];
      if (a?.kind === 'legend') {
        if (entries === null) delete a.entries;
        else a.entries = entries.map((e) => ({ kind: e.kind, ref: e.ref, ...(e.label?.trim() ? { label: e.label.trim() } : {}) }));
      }
      return m;
    }, 'annotation.legend'),

  setLegendTitle: (annoId, title) =>
    commit((m) => {
      const a = m.annotations[annoId];
      if (a?.kind === 'legend') {
        if (title.trim()) a.title = title.trim();
        else delete a.title;
      }
      return m;
    }, 'annotation.legend'),

  addElementTag: (target, p, hostViewId) => {
    const s = get();
    if (!tagTargetExists(s.model, target)) return null;
    const id = makeId('etag');
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'elementTag',
        target: { kind: target.kind, id: target.id },
        position: [p[0], p[1]],
        ...placement(m, s, hostViewId),
        ...withReno(s.workingRenovationStatus),
        ...newElementLayer(s),
      };
      return m;
    }, 'annotation.elementTag');
    return id;
  },

  tagAllInView: () => {
    const s = get();
    const levelId = s.activeLevelId;
    const tagged = new Set(
      Object.values(s.model.annotations).flatMap((a) =>
        a.kind === 'elementTag' && !a.hostViewId && (!a.levelId || a.levelId === levelId) ? [`${a.target.kind}:${a.target.id}`] : [],
      ),
    );
    const scale = planScale();
    const todo = tagAllTargets(s.model, levelId).filter((t) => !tagged.has(`${t.kind}:${t.id}`));
    if (!todo.length) return 0;
    commit((m) => {
      for (const t of todo) {
        const at = tagAllPoint(m, t, scale);
        if (!at) continue;
        const id = makeId('etag');
        m.annotations[id] = {
          id,
          kind: 'elementTag',
          target: { kind: t.kind, id: t.id },
          position: at,
          levelId,
          ...withReno(s.workingRenovationStatus),
          ...newElementLayer(s),
        };
      }
      return m;
    }, 'annotation.tagAll');
    return todo.length;
  },
});
