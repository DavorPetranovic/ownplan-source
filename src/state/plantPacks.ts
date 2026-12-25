/**
 * The plant packs this server hands out: their list, their files, and the
 * packs a demo will want, asked for before its 3D view is built. No drawing
 * code: render/vegetation/packSource.ts makes plants of them, and is loaded
 * with the first 3D view that has any.
 */
import { plantSpecies, speciesOr, type PlantForm, type SceneModel } from '@core/index';
import { FIRST_BUNDLE, readBundle } from '@core/planting/packBundle';
import { packSpeciesFor } from '@core/planting/packsFor';
import type { Vec2 } from '@core/geometry/vec2';
import { useStore } from './store';
import { askFile, packLacks, wantPack } from './packRequests';
import { useVegetation3d } from './vegetation3d';

export const PACKS_URL = '/api/plant-packs';

export interface PackList {
  species: Record<string, string[]>;
  /** Packs come as two files (core/planting/packBundle.ts); the dev server hands out the files of a folder. */
  bundled: boolean;
}
const NO_PACKS: PackList = { species: {}, bundled: false };

/** Reads the server's answer; anything else is an empty list. */
export const parsePackList = (v: unknown): PackList => {
  const raw = (v as { species?: unknown } | null)?.species;
  if (!raw || typeof raw !== 'object') return NO_PACKS;
  const species: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(raw)) {
    const packs = Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string' && /^[A-Za-z0-9_-]+$/.test(p)) : [];
    if (packs.length) species[id] = packs;
  }
  return { species, bundled: (v as { bundled?: unknown }).bundled === true };
};

/** The packs of the nearest species that has any: the species itself, also one the app has no record of, then those that may stand in for it. */
export const packsFor = (list: Pick<PackList, 'species'>, speciesId: string, form: PlantForm): string[] => {
  const id = packSpeciesFor(list.species, speciesId, form);
  return id === undefined ? [] : list.species[id];
};

let listing: { owner: boolean; list: Promise<PackList> } | null = null;

const isOwner = (): boolean => {
  const { loggedIn, role } = useStore.getState();
  return loggedIn && role === 'owner';
};
/** What the list goes by among the requests (packRequests.ts). No pack has such a name. */
export const listName = (): string => (isOwner() ? 'list/owner' : 'list/');

/**
 * What the server hands out, asked for once. The owner sees more than a
 * visitor, so signing in or out asks again; so does an answer that is no list.
 * Without an answer it waits, like a pack.
 */
export const packList = (): Promise<PackList> => {
  const owner = isOwner();
  if (listing?.owner === owner) return listing.list;
  const mine = {
    owner,
    list: askFile(listName(), PACKS_URL)
      .then(({ status, type, bytes }) => {
        if (status !== 200) throw new Error(String(status));
        return type.includes('json') ? parsePackList(JSON.parse(new TextDecoder().decode(bytes))) : NO_PACKS;
      })
      .catch(() => {
        if (listing === mine) listing = null;
        return NO_PACKS;
      }),
  };
  listing = mine;
  return mine.list;
};

/** A file of a pack. Fails when the server says it has none, and waits for as long as it says nothing. */
export const packFile = async (id: string, file: string, early = false): Promise<ArrayBuffer> => {
  const { status, bytes } = await askFile(id, `${PACKS_URL}/${id}/${file}`, early);
  if (status !== 200) throw new Error(`plant pack ${id}: ${status}`);
  return bytes;
};

/** First files on their way or here, until a 3D view takes them. */
const ahead = new Map<string, Promise<ArrayBuffer>>();
/** Packs whose first file was asked for, ahead or by a view. */
const asked = new Set<string>();

/** One of the two files of a pack, unpacked. */
export const packBundle = async (id: string, file: string): Promise<Map<string, ArrayBuffer>> => {
  const early = file === FIRST_BUNDLE ? ahead.get(id) : undefined;
  ahead.delete(id);
  asked.add(id);
  wantPack(id);
  return readBundle(await (early ?? packFile(id, file)));
};

const askFirst = (ids: readonly string[]): void => {
  for (const id of ids) {
    if (packLacks(id)) wantPack(id);
    if (asked.has(id)) continue;
    asked.add(id);
    const coming = packFile(id, FIRST_BUNDLE, true);
    // One that the server does not have is told of when a view wants it.
    coming.catch(() => {});
    ahead.set(id, coming);
  }
};

/** The species of a model, nearest first from where its 3D view stands. */
export const speciesNearest = (m: SceneModel, eye: Vec2): { id: string; form: PlantForm }[] => {
  const near = new Map<string, { id: string; form: PlantForm; d: number }>();
  const see = (id: string, form: PlantForm, at: readonly Vec2[]): void => {
    const d = Math.min(...at.map((p) => Math.hypot(p[0] - eye[0], p[1] - eye[1])));
    const was = near.get(id);
    if (!was) near.set(id, { id, form, d });
    else was.d = Math.min(was.d, d);
  };
  for (const p of Object.values(m.plants ?? {})) see(p.speciesId, p.form, [p.position]);
  for (const a of Object.values(m.plantingAreas ?? {}))
    for (const e of a.mix ?? []) see(e.speciesId, (plantSpecies(e.speciesId) ?? speciesOr(e.speciesId, 'plant')).form, a.boundary);
  return [...near.values()].sort((a, b) => a.d - b.d);
};

/**
 * Ask for the packs of the model on the canvas, nearest first from its 3D
 * view: building that view keeps the page busy for seconds, in which they come.
 */
export const askPacks = (list: PackList): void => {
  const { model, activeView3dId } = useStore.getState();
  if (!list.bundled || !useVegetation3d.getState().detailed) return;
  const here = activeView3dId ? model.views[activeView3dId]?.camera3d : undefined;
  const eye = (here ?? Object.values(model.views).find((v) => v.kind === '3d' && v.camera3d)?.camera3d)?.position ?? [0, 0, 0];
  askFirst([...new Set(speciesNearest(model, [eye[0], eye[1]]).flatMap((s) => packsFor(list, s.id, s.form)))]);
};

/** The same where the list is still to come; another project may be on the canvas by then. */
export const askPacksAhead = async (): Promise<void> => {
  const { model, currentProject } = useStore.getState();
  if (!useVegetation3d.getState().detailed || !(Object.keys(model.plants ?? {}).length || Object.keys(model.plantingAreas ?? {}).length)) return;
  const list = await packList();
  if (useStore.getState().currentProject === currentProject) askPacks(list);
};
