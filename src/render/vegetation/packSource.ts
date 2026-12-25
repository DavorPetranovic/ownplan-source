/**
 * Where a species gets its picture: the plant packs this server hands out,
 * the species that may stand in, then a tree or shrub built in code. A pack
 * the server does not have is missing for the rest of the session; one that
 * gets no answer is until it comes after all, or the next view asks again
 * (state/packRequests.ts).
 *
 * Packs from the Worker come small (meshCoding.ts) and in two steps, a file
 * each: what is nearest first, each with its light mesh, then the full meshes
 * of all.
 */
import type { PlantForm } from '@core/index';
import { FIRST_BUNDLE, FULL_BUNDLE } from '@core/planting/packBundle';
import type { Count } from '@state/loadingBar';
import { orGivenUp, packQuiet, wantPack } from '@state/packRequests';
import { PHONE } from '@state/phone';
import { listName, packBundle, packFile, packList, packsFor } from '@state/plantPacks';
import { createSyntheticPlant, loadPlant, parseManifest, readyLeaves, type PlantAsset, type PlantManifest } from './engine';
import { CODED, decodeMesh } from './meshCoding';

/** A pack as it arrives: what draws it, and the same with its full mesh. */
interface Pack {
  first: Promise<unknown>;
  full: () => Promise<unknown>;
  /** The best there is so far. */
  now: PlantAsset | null;
  /** `now` has its full mesh. */
  whole: boolean;
}
const packs = new Map<string, Pack>();

const loadPack = async (id: string, bundled: boolean): Promise<{ first: PlantAsset; full: () => Promise<PlantAsset> }> => {
  const first = bundled ? await packBundle(id, FIRST_BUNDLE) : null;
  let second: Promise<Map<string, ArrayBuffer>> | null = null;
  const bytes = async (file: string): Promise<ArrayBuffer> => {
    if (!first) return packFile(id, file);
    const b = first.get(file) ?? (await (second ??= packBundle(id, FULL_BUNDLE))).get(file);
    if (!b) throw new Error(`plant pack ${id}: no ${file}`);
    return b;
  };
  const noLight = (): Promise<ArrayBuffer> => Promise.reject(new Error(`plant pack ${id}: no light mesh`));
  const m = parseManifest(JSON.parse(new TextDecoder().decode(await bytes('manifest.json'))));
  const light = m.meshes.find((x) => x.lod === 1);
  let lightRaw: Promise<ArrayBuffer> | null = null;
  const asked = new Map<string, Promise<ArrayBuffer>>();
  const raw = async (file: string): Promise<ArrayBuffer> => {
    if (!file.endsWith(CODED)) {
      // Textures that are alike share a file.
      const was = asked.get(file) ?? bytes(file);
      asked.set(file, was);
      return was;
    }
    if (file === light?.file) return (lightRaw ??= bytes(file).then((b) => decodeMesh(b, noLight, 0)));
    return decodeMesh(await bytes(file), () => (light ? raw(light.file) : noLight()), light?.vertexCount ?? 0);
  };
  if (!light?.file.endsWith(CODED) || m.meshes.length < 2) {
    const whole = await readyLeaves(await loadPlant(raw, m));
    return { first: whole, full: () => Promise.resolve(whole) };
  }
  const shown = await readyLeaves(await loadPlant(raw, { ...m, meshes: [light] }));
  asked.clear();
  // Read: only the full mesh is still to come.
  first?.clear();
  // The meshes alone: voxels and leaf pictures are here already.
  const rest: PlantManifest = { ...m, textures: [], materials: m.materials.map((x) => ({ ...x, texture: -1 })), meshes: m.meshes.filter((x) => x !== light) };
  return {
    first: shown,
    full: async () => {
      const more = await loadPlant((file) => (file === m.voxels.file ? Promise.resolve(shown.voxels) : raw(file)), rest);
      return readyLeaves({ ...shown, manifest: m, meshes: [...more.meshes, ...shown.meshes] });
    },
  };
};

const leftOut = (e: unknown): void => console.warn(`Plant picture left out: ${e instanceof Error ? e.message : String(e)}`);
const packOf = (id: string, bundled: boolean): Pack => {
  let p = packs.get(id);
  if (!p) {
    const loading = loadPack(id, bundled);
    let full: Promise<unknown> | null = null;
    const made: Pack = {
      now: null,
      whole: false,
      first: loading.then((l) => void (made.now ??= l.first), leftOut),
      // Without its full mesh a plant stays as it is.
      full: () =>
        (full ??= made.first
          .then(async () => {
            if (!made.now) return;
            made.now = await (await loading).full();
            made.whole = true;
          })
          .catch(leftOut)),
    };
    packs.set(id, (p = made));
  }
  return p;
};

const built = new Map<string, PlantAsset[]>();
/** Two trees or shrubs built in code. Low plants and grasses have none: their simple body reads better. */
const builtFor = (form: PlantForm): PlantAsset[] => {
  if (form !== 'tree' && form !== 'shrub') return [];
  let list = built.get(form);
  if (!list) {
    list = [3, 11].map((seed) => createSyntheticPlant({ id: `${form}-${seed}`, kind: form, heightMm: form === 'tree' ? 12000 : 1800, seed, cards: form === 'tree' ? 3200 : 900 }));
    built.set(form, list);
  }
  return list;
};

/** Packs on their way at once, but for those that have gone quiet. */
const AT_ONCE = 4;
/** A pack from which nothing has come for this long gives its place to the next, ms. */
const QUIET_MS = 4000;
/** The first look at what has come, ms; each one after it in a round waits twice as long, for a look costs a frame or two. */
const FIRST_LOOK_MS = 2500;
/** A look at a pack that comes late waits this long for the next one, ms. */
const LATE_LOOK_MS = 500;

/** `ended`, or the moment its pack goes quiet. */
const orQuiet = (id: string, ended: Promise<unknown>): Promise<void> =>
  new Promise((done) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = (): void => {
      if (packQuiet(id, QUIET_MS)) done();
      else timer = setTimeout(look, 1000);
    };
    look();
    void ended.then(() => {
      clearTimeout(timer);
      done();
    });
  });

/** Loads packs a few at a time. Ends when each is here, given up or quiet, and answers with whether each of them came. */
const inTurn = async (ids: readonly string[], load: (id: string) => Promise<boolean>): Promise<Promise<boolean>[]> => {
  const all: Promise<boolean>[] = [];
  let next = 0;
  const line = async (): Promise<void> => {
    while (next < ids.length) {
      const id = ids[next++];
      const came = load(id);
      all.push(came);
      await orQuiet(id, came);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, line));
  return all;
};

export interface WantedSpecies {
  id: string;
  form: PlantForm;
}

export interface PictureStream {
  /** Another view or project is shown: packs that got no answer are asked for again. */
  again: () => void;
  stop: () => void;
}

/**
 * Loads the pictures of `wanted` in the order given and hands them to `show`:
 * what has come while more is on its way, all of them, all with their full
 * meshes, and what comes late. A pack that keeps it waiting holds nobody back.
 * A species is in the map when all its individuals are, so no plant changes
 * into another; an empty list means the simple body.
 *
 * With `fail`, for a picture that must show every plant: shown once, when
 * everything is here. If a pack of the list does not come, `fail` is told why
 * and nothing is shown. `tell`: how many of the packs are here, or given up.
 */
export const streamPictures = (
  wanted: readonly WantedSpecies[],
  show: (pictures: Map<string, readonly PlantAsset[]>) => void,
  fail?: (why: string) => void,
  tell: (packs: Count) => void = () => {},
): PictureStream => {
  let on = true;
  /** The packs in the order they are wanted; none until the list is here. */
  let order: string[] = [];
  let ids = new Map<string, string[]>();
  let bundled = false;
  const settled = new Set<string>();
  let shown: PlantAsset[] | null = null;
  let count = 0;
  const pack = (id: string): Pack => packOf(id, bundled);
  const look = (): void => {
    if (!on) return;
    const pictures = new Map<string, readonly PlantAsset[]>();
    for (const { id, form } of wanted) {
      const of = ids.get(id) ?? [];
      if (!of.every((p) => settled.has(p))) continue;
      const here = of.flatMap((p) => pack(p).now ?? []);
      pictures.set(id, here.length ? here : builtFor(form));
    }
    const assets = [...pictures.values()].flat();
    if (shown && count === pictures.size && shown.length === assets.length && shown.every((a, i) => a === assets[i])) return;
    shown = assets;
    count = pictures.size;
    show(pictures);
  };
  const giveUp = (why: string): void => {
    if (on) fail?.(why);
    on = false;
  };
  let lateLook: ReturnType<typeof setTimeout> | undefined;
  /** Whether `coming` came before its pack was given up. If not, it is shown when it does. */
  const inTime = async (id: string, coming: Promise<unknown>): Promise<boolean> => {
    const came = await orGivenUp(id, coming);
    if (!came)
      void coming.then(() => {
        clearTimeout(lateLook);
        lateLook = setTimeout(look, LATE_LOOK_MS);
      });
    return came;
  };

  const loadWhole = async (): Promise<void> => {
    const all = await inTurn(order, async (id) => {
      if (!on) return false;
      const came = (await orGivenUp(id, pack(id).full())) && pack(id).whole;
      if (!came) giveUp('A plant did not load');
      settled.add(id);
      return came;
    });
    await Promise.all(all);
    look();
  };
  const load = async (): Promise<void> => {
    // By the clock, not as a pack comes: one that never does holds nobody back.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lookIn = (ms: number): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (settled.size) look();
        if (on) lookIn(2 * ms);
      }, ms);
    };
    lookIn(FIRST_LOOK_MS);
    const firsts = await inTurn(order, async (id) => {
      if (!on) return false;
      const came = await inTime(id, pack(id).first);
      settled.add(id);
      if (on) tell({ ready: settled.size, all: order.length });
      return came;
    });
    look();
    lookIn(2 * FIRST_LOOK_MS);
    // A phone keeps the light meshes: on its screen they look the same, and the full ones are most of the memory.
    const fulls = PHONE ? [] : await inTurn(order, async (id) => on && inTime(id, pack(id).full()));
    look();
    // Those that kept the others waiting.
    await Promise.all([...firsts, ...fulls]);
    clearTimeout(timer);
    look();
  };

  const run = async (): Promise<void> => {
    if (!wanted.length) return look();
    wantPack(listName());
    const coming = packList();
    if (!(await orGivenUp(listName(), coming))) {
      if (fail) return giveUp('The plants did not load');
      // Simple bodies until it comes after all.
      look();
    }
    const list = await coming;
    if (!on) return;
    bundled = list.bundled;
    ids = new Map(wanted.map((w) => [w.id, packsFor(list, w.id, w.form)]));
    order = [...new Set([...ids.values()].flat())];
    order.forEach(wantPack);
    await (fail ? loadWhole() : load());
  };
  void run();
  return {
    again: () => {
      (order.length ? order : [listName()]).forEach(wantPack);
    },
    stop: () => {
      on = false;
    },
  };
};
