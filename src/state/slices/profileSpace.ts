/**
 * Profile editor (Dev Note 0994667d): a section profile's cross-section drawn
 * in 2D with the ordinary tools. "Edit outline" in the Profiles window opens a
 * 2D Space (a definition item, `Space.profile`) seeded with the profile's
 * outline as one filled region, holes included; parametric fillets and round
 * sections seed as arc edges. Node and edge selection, push-pull, add node,
 * fillet and Move all work there unchanged, because it is a plain 2D model.
 *
 * Leaving the editor for its host (the back crumb, Esc, a Navigator row)
 * writes the outline back as one undoable 'profile.edit' commit in the host:
 * the profile becomes custom (dimensions and catalogue key dropped) and every
 * beam and column using it re-derives, its body held in place (the reference
 * point follows the reshaped outline: `holdMembersInPlace`). The write-back flattens arcs at the
 * profile tolerance, as "From selection" does; keeping arcs is a later slice.
 *
 * Nothing is written when the outline did not change: the editor's outline
 * fingerprint (`Space.profile.syncedKey`) matches the last seed or write, or
 * its rings match the profile within a tolerance (a parametric profile opened
 * and closed stays parametric, with no undo step). An editor holding no closed
 * outline, several, or one that crosses itself leaves the profile as it was
 * and says so. Opening an editor whose outline is unchanged since its last
 * sync shows the profile as the host has it now (a dims edit or an undo there
 * since), so a stale outline never writes over a newer profile.
 */
import {
  DEFAULT_SECTION_PROFILE_ID,
  createFilledRegion,
  createPolygonProfile,
  customSectionFromRings,
  emptyModel,
  holdMembersInPlace,
  makeId,
  profileEdges,
  ringCrossesItself,
  sectionProfileOutline,
  sectionProfileRings,
  sectionProfileUsers,
  sectionRingsMatch,
  type Id,
  type SceneModel,
  type SectionProfile,
  type SectionRings,
  type SpaceProfile,
} from '@core/index';
import { endGesture } from '../gesture';
import { closedRingsOf } from './sectionProfiles';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type ProfileSpaceSlice = Pick<AppState, 'editSectionProfile' | 'syncEditedProfiles'>;

/** The notice when the editor holds no single closed outline. */
export const PROFILE_ONE_OUTLINE_NOTICE = 'A profile is one closed outline: combine the regions, then go back to the model.';
/** The notice when the editor's outline crosses itself. */
export const PROFILE_CROSSING_NOTICE = 'The profile outline crosses itself: it was left as it was.';

/** 32-bit FNV-1a over a string, as hex. */
const fnv = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
};

const r4 = (v: number): string => (Math.round(v * 1e4) / 1e4).toString();

/** Fingerprint of every closed outline in an editor model (edge starts and sweeps, by element). */
export const profileOutlineKey = (m: SceneModel): string => {
  const parts: string[] = [];
  const els = [...Object.values(m.filledRegions ?? {}), ...Object.values(m.extrusions ?? {})].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  for (const el of els) {
    parts.push(el.id);
    for (const pid of [el.outerProfileId, ...(el.holeProfileIds ?? [])]) {
      parts.push(profileEdges(m, pid).map((e) => `${r4(e.start[0])},${r4(e.start[1])},${r4(e.sweep ?? 0)}`).join(';'));
    }
  }
  return fnv(parts.join('|'));
};

/**
 * An editor model holding the profile's outline as one filled region in the
 * profile frame (holes as hole profiles), or null when the profile cannot be
 * drawn. `parameters` are the project's (global since v58).
 */
export const seedProfileModel = (
  rec: SectionProfile,
  parameters: SceneModel['parameters'],
  textStyles?: SceneModel['textStyles'],
): SceneModel | null => {
  const outline = sectionProfileOutline(rec);
  if (!outline || outline.outer.points.length < 3) return null;
  const base = emptyModel();
  const m: SceneModel = { ...base, parameters, textStyles: textStyles ?? base.textStyles };
  const frId = createFilledRegion(m, outline.outer.points, rec.name, { sweeps: outline.outer.sweeps });
  for (const h of outline.holes) {
    if (h.points.length < 3) continue;
    m.filledRegions[frId].holeProfileIds.push(createPolygonProfile(m, h.points, `${rec.name} hole`, undefined, h.sweeps));
  }
  return m;
};

type Outcome =
  | { kind: 'same' }
  | { kind: 'changed'; rec: SectionProfile; rings: SectionRings }
  | { kind: 'refused'; notice: string };

/** What an editor model's outline means for the profile `rec`. */
const readOutline = (em: SceneModel, rec: SectionProfile): Outcome => {
  const regions = closedRingsOf(em);
  if (regions.length !== 1) return { kind: 'refused', notice: PROFILE_ONE_OUTLINE_NOTICE };
  const r = regions[0];
  if (ringCrossesItself(r.outer) || r.holes.some((h) => ringCrossesItself(h))) return { kind: 'refused', notice: PROFILE_CROSSING_NOTICE };
  const next = customSectionFromRings(r.outer, r.holes, rec.id, rec.name);
  const nextRings = next ? sectionProfileRings(next) : null;
  if (!next || !nextRings) return { kind: 'refused', notice: PROFILE_CROSSING_NOTICE };
  const cur = sectionProfileRings(rec);
  if (cur && sectionRingsMatch(nextRings, cur)) return { kind: 'same' };
  // The editor's rings before the recentring: the profile's own frame, so members can be held in place.
  const rings = sectionProfileRings({ shape: 'custom', outer: r.outer, holes: r.holes }) ?? nextRings;
  return { kind: 'changed', rec: next, rings };
};

export const createProfileSpaceSlice: StoreSlice<ProfileSpaceSlice> = (set, get, commit) => {
  /** Record the editor outline as in step with its profile. */
  const markSynced = (spaceId: Id, key: string): void => {
    const sp = get().spaces[spaceId];
    if (!sp?.profile || sp.profile.syncedKey === key) return;
    set({ spaces: { ...get().spaces, [spaceId]: { ...sp, profile: { ...sp.profile, syncedKey: key } } } });
  };

  /** The host (active) takes back one parked editor's outline when it changed. */
  const writeBack = (spaceId: Id, link: SpaceProfile): void => {
    const s = get();
    const em = s.inactiveSpaceData[spaceId]?.model;
    if (!em) return;
    const key = profileOutlineKey(em);
    if (key === link.syncedKey) return;
    const rec = s.model.sectionProfiles?.[link.profileId];
    if (!rec) return;
    const out = readOutline(em, rec);
    if (out.kind === 'refused') {
      // Loud, or the user thinks the edit applied; the editor keeps the edit.
      s.setNotice(`${s.spaces[spaceId]?.name ?? 'Profile'}: ${out.notice}`);
      return;
    }
    if (out.kind === 'changed') {
      const before = sectionProfileRings(rec);
      commit((m) => {
        // Every member drawing this profile keeps its body where it was (the outline's reference point moved).
        const users = sectionProfileUsers(m, rec.id);
        m.sectionProfiles[rec.id] = out.rec;
        if (before) holdMembersInPlace(m, users, before, out.rings);
        return m;
      }, 'profile.edit');
    }
    markSynced(spaceId, key);
  };

  /** The active editor shows its profile as the host has it now, unless it holds edits not written back yet. */
  const refreshEditor = (spaceId: Id, link: SpaceProfile): void => {
    const s = get();
    const host = link.hostSpaceId === s.activeSpaceId ? null : s.inactiveSpaceData[link.hostSpaceId]?.model;
    const rec = host?.sectionProfiles?.[link.profileId];
    if (!rec) return;
    if (link.syncedKey !== undefined && profileOutlineKey(s.model) !== link.syncedKey) return;
    if (readOutline(s.model, rec).kind === 'same') return;
    const seeded = seedProfileModel(rec, s.model.parameters, s.model.textStyles);
    if (!seeded) return;
    set({ model: seeded, history: { past: [], future: [] } });
    markSynced(spaceId, profileOutlineKey(seeded));
  };

  return {
    editSectionProfile: (profileId) => {
      const s = get();
      const hostId = s.activeSpaceId;
      // Profile editors hold no profiles of their own worth editing (no nesting).
      if (s.spaces[hostId]?.profile) return null;
      const rec = s.model.sectionProfiles?.[profileId];
      if (!rec) return null;
      if (profileId === DEFAULT_SECTION_PROFILE_ID) {
        s.setNotice('Duplicate the default profile to edit its outline.');
        return null;
      }
      const existing = s.spaceOrder.find(
        (sid) => s.spaces[sid]?.profile?.hostSpaceId === hostId && s.spaces[sid]?.profile?.profileId === profileId,
      );
      if (existing) return s.openItem({ kind: 'definition', id: existing }) ? existing : null;

      const seeded = seedProfileModel(rec, s.model.parameters, s.model.textStyles);
      if (!seeded) {
        s.setNotice('This profile cannot be drawn, so its outline cannot be edited.');
        return null;
      }
      // A slider or scrub preview lands first (stage 11): the switch parks the model outside commit.
      endGesture(null, { close: true });
      const id = makeId('space');
      const g = get();
      set({
        spaces: {
          ...g.spaces,
          [id]: { id, name: `Profile: ${rec.name}`, kind: '2d', profile: { hostSpaceId: hostId, profileId, syncedKey: profileOutlineKey(seeded) } },
        },
        spaceOrder: [...g.spaceOrder, id],
        inactiveSpaceData: { ...g.inactiveSpaceData, [id]: { model: seeded, history: { past: [], future: [] } } },
      });
      // Opening is not undoable (as a new revolve or object editor); the item trail records where it came from.
      return get().openItem({ kind: 'definition', id }) ? id : null;
    },

    syncEditedProfiles: () => {
      const s = get();
      const active = s.spaces[s.activeSpaceId];
      if (active?.profile) {
        refreshEditor(s.activeSpaceId, active.profile);
        return;
      }
      for (const sid of s.spaceOrder) {
        const link = get().spaces[sid]?.profile;
        if (link && link.hostSpaceId === s.activeSpaceId) writeBack(sid, link);
      }
    },
  };
};
