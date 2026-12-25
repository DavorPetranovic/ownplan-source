/**
 * Top-level layout: menu bar and the thin standard toolbar across the top, then
 * the work area — the vertical toolbox at the left edge, the view tiles (S5:
 * plans, cuts, 3D views and sheets, split and picked per tile; their shared
 * settings in the View settings card each tile's link badge opens, S7), and
 * the navigator side panel on the right — and the status bar (coords, the
 * editing storey and works status, the prompt) at the bottom.
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { MenuBar } from '@ui/MenuBar';
import { Toolbar } from '@ui/Toolbar';
import { Toolbox } from '@ui/Toolbox';
import { ViewSettingsCard } from '@ui/tiles/ViewSettingsCard';
import { StatusBar } from '@ui/StatusBar';
import { CommandPalette } from '@ui/CommandPalette';
import { ShortcutsSheet } from '@ui/ShortcutsSheet';
import { AboutSheet } from '@ui/AboutSheet';
import { DemoUnread } from '@ui/DemoUnread';
import { OpeningCover } from '@ui/OpeningCover';
import { WelcomeOverlay } from '@ui/WelcomeOverlay';
import { useCommandShortcuts } from '@ui/commands/useCommandShortcuts';
import { handleGlobalKey } from '@ui/globalKeys';
import { SidePanel } from '@ui/SidePanel';
import { SelectionSettingsPanel } from '@ui/panels/SelectionSettingsPanel';
import { ResourceWindows } from '@ui/panels/ResourceWindows';
import { StoreyVisibilityPanel } from '@ui/panels/StoreyVisibilityPanel';
import { ViewspacesPanel } from '@ui/panels/ViewspacesPanel';
import { SettingsWindow } from '@ui/panels/SettingsWindow';
import { ProjectInfoWindow } from '@ui/panels/ProjectInfoWindow';
import { LoginWindow } from '@ui/panels/LoginWindow';
import { ProjectsPage } from '@ui/ProjectsPage';
import { PublishDemoDialog } from '@ui/PublishDemoDialog';
import { canTakeOut, demoOf, isLookedAt } from '@state/lookOnly';
import { demoStarted, openDemoOrSay, sayDemoUnread, useDemoUnread } from '@state/demoUnread';
import { beginOpening } from '@state/opening';
import { exampleFromUrl, openExample, openStartProject } from '@state/projects';
import { AgentWindow } from '@ui/panels/AgentWindow';
import { ContextPalette } from '@ui/ContextPalette';
import { CopyArrayHud } from '@ui/CopyArrayHud';
import { ItemBar } from '@ui/ContextBar';
import { HoverPickList } from '@ui/HoverPickList';
import { PdfPageDialog } from '@ui/PdfPageDialog';
import { ViewTiles } from '@ui/tiles/ViewTiles';
import { PhoneApp } from '@ui/phone/PhoneApp';
import { PublishDialog } from '@ui/issues/PublishDialog';
import { ViewPresetDialog } from '@ui/navigator/ViewPresetDialog';
import { PerfHud } from '@render/perf/PerfHud';
import { WarmView3D } from '@render/WarmView3D';
import { useStore } from '@state/store';
import { PHONE } from '@state/phone';
import { isDemoWall } from '@state/slices/openingLibrary';
import { catalogDemoOnly } from '@state/slices/openingCatalog'; // importing it registers the door and window catalog with the store
import '@state/slices/objectCatalog'; // registers the fixtures, furniture and fittings catalog with the store
import {
  emptyModel,
  insertAnnoKitDemo,
  insertFinishDemo,
  insertRailingsDemo,
  insertRoofSkeletonDemo,
  insertSectionQualityDemo,
  insertSchedulesDemo,
  insertSheetPrintDemo,
  insertSurfacesDemo,
  insertSweepOffsetDemo,
  insertWallHeightsDemo,
  insertWallTypesDemo,
  serializeModel,
} from '@core/index';
import { requestFit } from '@render/fitRequest';
import { modelBox3 } from '@render/cameraBridge';
import { configureActionLog, startActionLogFlush } from '@state/actionLog';
import { keyOf, setSaveBase, versionOfResponse } from '@state/saveBase';
import { answerOf, loadAccept, loadReadSave, readSaveResponse } from '@state/saveParts';
import { registerCoreAgentTools } from './agent/coreTools';

export const App = () => {
  const setAuth = useStore((s) => s.setAuth);
  const demoTries = useDemoUnread((s) => s.tries);

  // Startup (see the account effect below): live, a signed-in account
  // reopens its last project and a visitor gets the demo (state/projects.ts);
  // with no account server (dev), the newest dev save opens, else the
  // bundled demo scene. A 204 from the dev server means it has no save yet:
  // a deliberate empty start.
  const restoreDevSave = async (cancelled: () => boolean): Promise<void> => {
    const loadJsonResponse = async (res: Response): Promise<boolean> => {
      if (!res.ok) return false;
      if (!res.headers.get('content-type')?.includes('application/json')) return false;
      const text = await res.text();
      if (cancelled()) return false;
      useStore.getState().loadJson(text);
      return true;
    };
    // The live server is there but cannot answer, for who is signed in and for the demo alike.
    let down = false;
    try {
      const res = await answerOf('/api/load-latest', { Accept: loadAccept() });
      if (cancelled()) return;
      down = !res.ok && res.status !== 404;
      if (res.status === 204) {
        // dev server present, intentionally empty: a first Save expects no save
        setSaveBase(null, 0);
        return;
      }
      // A parts save (stage 14) arrives as a frame and is assembled part by part.
      const save = res.ok ? await readSaveResponse(res, keyOf(null)) : null;
      if (cancelled()) return;
      if (save) {
        loadReadSave(save);
        setSaveBase(null, versionOfResponse(res));
        // The live server answered although it did not say who is signed in: its demo may be look only.
        const demo = demoOf(res);
        if (demo.kind === 'demo' && demo.lookOnly) useStore.getState().setCurrentProject(demo);
        return;
      }
    } catch {
      // Cut off, or a save this version cannot read.
      down = true;
    }
    if (cancelled()) return;
    // Bundled demo scene. BASE_URL honours a non-root deployment base.
    try {
      if (await loadJsonResponse(await fetch(`${import.meta.env.BASE_URL}demo.json`))) return;
    } catch {
      // No demo shipped: start empty.
    }
    if (down && !cancelled()) sayDemoUnread();
  };

  // The room the app starts on is not for drawing: covered until what is to be opened is there.
  const opened = useRef(() => {});
  useLayoutEffect(() => {
    opened.current = beginOpening('start');
  }, [demoTries]);

  // Owner login state (gates the online Save — worker/index.ts): mirror the
  // server's session cookie check once on startup. Absent in dev (no
  // /api/auth/* middleware there), so this silently no-ops locally.
  useEffect(() => {
    let cancelled = false;
    // P1 trajectory log: capture commits from startup (idempotent under
    // StrictMode double-invoke); the actor follows the login state below.
    startActionLogFlush();
    // M1/M2 agent tools (idempotent — the registry replaces by name).
    registerCoreAgentTools();
    // An invite link (`?invite=<token>`): keep the token, take it out of the
    // address bar (so it is not bookmarked or shared on), and open the Account
    // window on its join form.
    const invite = new URLSearchParams(window.location.search).get('invite');
    if (invite) {
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      window.history.replaceState(null, '', url.toString());
      useStore.setState({ inviteToken: invite, showLoginWindow: true });
    }
    (async () => {
      type Me = { loggedIn: boolean; username?: string; role?: 'owner' | 'member'; requests?: boolean; registration?: boolean; needsSetup: boolean };
      let data: Me | null = null;
      try {
        const res = await answerOf('/api/auth/me');
        // Dev serves the app page here (no account server): not JSON, so data stays null.
        if (res.ok) data = (await res.json()) as Me;
      } catch {
        data = null;
      }
      if (cancelled) return;
      if (!data) {
        // `?stress=<name>` (dev): open a generated stress model from stress/out/<name>.json
        // (npm run stress:generate), e.g. `?stress=large-x10`, on plan beside 3D.
        const stress = new URLSearchParams(window.location.search).get('stress');
        if (stress && /^[a-z0-9-]+$/.test(stress)) {
          try {
            const res = await fetch(`/stress/out/${stress}.json`);
            if (!res.ok) throw new Error(`stress/out/${stress}.json: HTTP ${res.status}`);
            const text = await res.text();
            if (cancelled) return;
            useStore.getState().loadJson(text);
            useStore.getState().setViewportLayout('split-h');
            window.setTimeout(() => {
              requestFit('2d');
              requestFit('3d');
            }, 2500);
          } catch (err) {
            alert(`Failed to open the stress model: ${(err as Error).message}`);
          }
          return;
        }
        // `?demo=catalog` (dev): an empty new model with every catalog door
        // and window added and laid out on the four demo walls, on plan
        // beside 3D (openingCatalog/slice.ts catalogDemoLayout). `&only=a,b`
        // builds just those catalog ids, nominal and stretched (catalogDemoPlan).
        if (new URLSearchParams(window.location.search).get('demo') === 'catalog') {
          const only = catalogDemoOnly(window.location.search);
          useStore.getState().loadJson(serializeModel(emptyModel()));
          if (!only) useStore.getState().addAllCatalogTypes();
          useStore.getState().insertCatalogDemo(only);
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 2500);
          return;
        }
        // `?demo=fixtures` (dev): an empty new model with a 10 x 7 m room and
        // every object catalog entry placed in it, the wall-mount ones hosted
        // on its walls (objectCatalog/slice.ts insertFixturesDemo), on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'fixtures') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertFixturesDemo();
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 2000);
          return;
        }
        // `?demo=rooms` (dev): an empty new model with a plan of walls, two
        // rooms placed, one left for the Room tool, and a room schedule.
        if (new URLSearchParams(window.location.search).get('demo') === 'rooms') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertRoomsDemo();
          window.setTimeout(() => requestFit('2d'), 1500);
          return;
        }
        // `?demo=stairs` (dev): an empty new model with two storeys and a
        // straight, an L (landing, winders) and a U stair, on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'stairs') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertStairsDemo();
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=wallTypes` (dev): a brick veneer plan with a stud partition,
        // a window and a door, and the wall type schedule.
        if (new URLSearchParams(window.location.search).get('demo') === 'wallTypes') {
          const m = emptyModel();
          insertWallTypesDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          window.setTimeout(() => requestFit('2d'), 1500);
          return;
        }
        // `?demo=finishes` (dev): every material finish side by side in 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'finishes') {
          const m = emptyModel();
          insertFinishDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          window.setTimeout(() => requestFit('3d'), 1500);
          return;
        }
        // `?demo=railings` (dev): a deck with a railing on its edge, a stair
        // with railings on both sides, a solid balustrade and a railing that
        // fails the gap check, on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'railings') {
          const m = emptyModel();
          insertRailingsDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=roof` (dev): an empty new model with an L-shaped house of
        // walls under a hip roof with one gable end, on plan beside 3D.
        // `?demo=roofplan` opens the same house on a roof plan with its RLs.
        // `?demo=shadows` (dev): the roof demo house with the 21 June shadow
        // diagrams (9 am, 12 noon, 3 pm) made and their sheet open.
        if (new URLSearchParams(window.location.search).get('demo') === 'shadows') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertRoofDemo();
          useStore.getState().makeShadowDiagrams();
          return;
        }
        // `?demo=roof-trim`: the same house with its walls trimmed to the roof
        // and the four elevations placed (roof stage 5).
        const roofDemo = new URLSearchParams(window.location.search).get('demo');
        if (roofDemo === 'roof' || roofDemo === 'roofplan' || roofDemo === 'roof-trim') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          const roofId = useStore.getState().insertRoofDemo();
          if (roofDemo === 'roofplan') {
            useStore.getState().addRoofPlanView({ rl: true });
          }
          if (roofDemo === 'roof-trim') {
            useStore.getState().trimWallsToRoof(roofId);
            useStore.getState().createElevations();
          }
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=roofparts` (dev): the roof demo house with fascia, a quad
        // gutter, eave lining, two downpipes, the starter skylight and the
        // roof catchment schedule, on plan beside 3D (v101, gap G04).
        if (roofDemo === 'roofparts') {
          const st = useStore.getState();
          st.loadJson(serializeModel(emptyModel()));
          const roofId = useStore.getState().insertRoofDemo();
          useStore.getState().updateRoof(roofId, {
            fascia: { depth: 200, thickness: 25 },
            gutter: { profile: 'quad', size: 125 },
            soffit: { thickness: 9 },
          });
          useStore.getState().addRoofDownpipe(roofId, [-450, -450]);
          useStore.getState().addRoofDownpipe(roofId, [12450, 6450]);
          useStore.getState().addRoofSkylight(roofId, [9000, 1500]);
          useStore.getState().addSchedule([14000, 0], 'Roof catchment', 'roofCatchment');
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=roofskeleton` (dev, roof stage 7): a house with a splayed bay
        // under a hip roof and a gabled house with a 40 degree front and a 20
        // degree back, both solved by the straight skeleton, on plan beside 3D.
        if (roofDemo === 'roofskeleton') {
          const m = emptyModel();
          insertRoofSkeletonDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=view3d` (dev): the roof demo house with two 3D views, one
        // perspective and one parallel, placed on a new sheet that opens.
        // `?demo=view3dsite` does the same over the surfaces demo's sloping
        // site, whose terrain runs under the perspective camera.
        if (roofDemo === 'view3d' || roofDemo === 'view3dsite') {
          if (roofDemo === 'view3dsite') {
            const sm = emptyModel();
            insertSurfacesDemo(sm);
            useStore.getState().loadJson(serializeModel(sm));
          } else {
            useStore.getState().loadJson(serializeModel(emptyModel()));
            useStore.getState().insertRoofDemo();
          }
          const box = modelBox3(useStore.getState().model);
          const c: [number, number, number] = box
            ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
            : [0, 0, 0];
          const r = box ? Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) : 10000;
          const at = (k: number): [number, number, number] => [c[0] + 1.1 * r * k, c[1] - 1.4 * r, c[2] + 0.9 * r];
          const st = useStore.getState();
          const persp = st.addView('3d', '3D Perspective', { scale: 200 });
          const axo = st.addView('3d', '3D Axonometric', { scale: 200 });
          st.updateView(persp, { camera3d: { position: at(1), target: c } });
          st.updateView(axo, { camera3d: { position: at(-1), target: c }, projection3d: 'parallel' });
          const sheetId = st.placeViewOnNewSheet(persp, null);
          if (sheetId) {
            useStore.getState().addDrawing(sheetId, axo);
            useStore.getState().openSheet(sheetId);
          }
          return;
        }
        // `?demo=levels` (dev): the roof demo house on a sloping site with
        // spot levels on the plan, level markers and a level dimension on the
        // South elevation and an angular dimension on the East one (v94).
        if (new URLSearchParams(window.location.search).get('demo') === 'levels') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertLevelsDemo();
          window.setTimeout(() => requestFit('2d'), 1500);
          return;
        }
        // `?demo=envelope` (dev): the roof demo house on a sloping skewed lot
        // with a height limit, setbacks, a finished pad and four elevations.
        if (new URLSearchParams(window.location.search).get('demo') === 'envelope') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertEnvelopeDemo();
          window.setTimeout(() => requestFit('2d'), 1500);
          return;
        }
        // `?demo=surfaces` (dev): the roof demo house on a sloping site with
        // classed regions and slabs, and the area, roof catchment and cut and
        // fill schedules beside it, on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'surfaces') {
          const m = emptyModel();
          insertSurfacesDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=sectionhatch` (dev): the slab demo with hatched materials, a
        // brick wall, a block with a subtracted void and an imported cube,
        // opened on its section view (G23).
        if (new URLSearchParams(window.location.search).get('demo') === 'sectionhatch') {
          const m = emptyModel();
          const { viewId } = insertSectionQualityDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().openView(viewId);
          return;
        }
        // `?demo=site` (dev, v104): the surfaces demo house on its sloping site with
        // contours and spot levels, a grid, a driveway gradient, stormwater pits,
        // downpipes and pipes, a fence, a retaining wall and trees, a section
        // through the grid, and a Site Plan view with its levels on.
        if (new URLSearchParams(window.location.search).get('demo') === 'site') {
          useStore.getState().insertSiteDemo();
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 2000);
          return;
        }
        // `?demo=annotations` (dev, v97): a plan with keynotes, leaders, tags,
        // a legend, a revision cloud and the keynote legend, and Section A
        // carrying a hosted keynote and cloud.
        if (new URLSearchParams(window.location.search).get('demo') === 'annotations') {
          const m = emptyModel();
          insertAnnoKitDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          window.setTimeout(() => requestFit('2d'), 1500);
          return;
        }
        // `?demo=schedules` (dev): the rooms demo plan with typed doors and
        // windows, planted beds, three sheets and product data, and the door
        // and window, finishes, drawing index, planting and materials tables.
        if (new URLSearchParams(window.location.search).get('demo') === 'schedules') {
          const m = emptyModel();
          insertSchedulesDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          window.setTimeout(() => requestFit('2d'), 1500);
          return;
        }
        // `?demo=sweep` (dev, G34): a sweep, a loft, offset targets and two
        // overlapping fills, on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'sweep') {
          const m = emptyModel();
          insertSweepOffsetDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=wallheights` (dev): wall junctions of different heights
        // (crossing, both T's, an L, a raised wall), on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'wallheights') {
          const m = emptyModel();
          insertWallHeightsDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=slabs` (dev): an empty new model with two slabs carrying
        // layer build-ups, a hole, a stair cutting its stairwell and a
        // section through the flight, on plan beside 3D.
        if (new URLSearchParams(window.location.search).get('demo') === 'slabs') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          useStore.getState().insertSlabDemo();
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 1500);
          return;
        }
        // `?demo=parts` (dev): an empty new model with the rooms demo under a
        // first floor, ceilings over the rooms, an entry ramp, strip and pad
        // footings, a curtain wall on the north wall, a reflected ceiling
        // plan, a footing plan and a section, on plan beside 3D.
        // `?demo=parts&plan=ceiling` or `&plan=footing` opens that plan.
        if (new URLSearchParams(window.location.search).get('demo') === 'parts') {
          useStore.getState().loadJson(serializeModel(emptyModel()));
          const views = useStore.getState().insertPartsDemo();
          const plan = new URLSearchParams(window.location.search).get('plan');
          if (plan === 'ceiling' || plan === 'footing') useStore.getState().setActiveView(views[plan]);
          useStore.getState().setViewportLayout('split-h');
          window.setTimeout(() => {
            requestFit('2d');
            requestFit('3d');
          }, 2500);
          return;
        }
        // `?demo=sheets` (dev): a room with a section and four elevations, true
        // north at 20°, and sheets A-101 (plan) and A-201 (section, elevation);
        // opens A-101 to show the printed markers, scale bar and north point.
        if (new URLSearchParams(window.location.search).get('demo') === 'sheets') {
          const m = emptyModel();
          const sheetId = insertSheetPrintDemo(m);
          useStore.getState().loadJson(serializeModel(m));
          useStore.getState().openSheet(sheetId);
          return;
        }
        // No account server (dev): stay logged out; Save writes dev-saves/.
        await restoreDevSave(() => cancelled);
        if (!cancelled) void useStore.getState().loadIssues();
        // `?demo=openings` (dev): the starter doors and windows and their demo
        // room, inserted once over whatever opened (a second visit finds the room).
        if (!cancelled && new URLSearchParams(window.location.search).get('demo') === 'openings') {
          useStore.getState().ensureHostActive();
          const s = useStore.getState();
          if (!Object.values(s.model.walls).some(isDemoWall)) s.insertOpeningDemo();
          // Give the house's own plain openings a starter type too (wide
          // doors stay plain: the single hinged leaf does not suit them),
          // then open on plan beside 3D, looking at the demo room.
          const st = useStore.getState();
          const typeOf = (name: string) => Object.values(st.spaces).find((x) => x.name === name)?.id;
          const door = typeOf('Door - Single Hinged');
          const fixed = typeOf('Window - Fixed');
          const casement = typeOf('Window - Casement');
          let n = 0;
          for (const o of Object.values(st.model.openings ?? {})) {
            if (o.typeId || (o.kind === 'door' && o.width > 1200)) continue;
            const t = o.kind === 'door' ? door : n++ % 2 ? casement : fixed;
            if (t) useStore.getState().setOpeningType(o.id, t);
          }
          useStore.getState().setViewportLayout('split-h');
          // The library's Space switches leave fit requests queued; frame the
          // panes after the new tiles have mounted.
          window.setTimeout(() => {
            requestFit('2d');
            useStore.setState({ pendingCamera3d: { position: [36500, -4500, 35200], target: [41000, 3000, 32900] } });
          }, 2500);
        }
        return;
      }
      {
        useStore.setState({ accountServer: true });
        setAuth({
          loggedIn: data.loggedIn,
          username: data.username ?? null,
          role: data.role ?? null,
          requests: data.requests,
          registration: data.registration,
          needsSetup: data.needsSetup,
          // Already signed in: an invite link opened here is not for this account.
          ...(data.loggedIn ? { inviteToken: null } : {}),
        });
        configureActionLog({ actor: data.loggedIn && data.username ? data.username : 'anonymous' });
      }
      // A link from a project workspace page (`?project=pool&sheet=A-100`)
      // opens that example model on that sheet, signed in or not.
      const example = exampleFromUrl(window.location.search);
      if (example && (await openExample(example.slug, example.sheet))) return;
      if (cancelled) return;
      // Live: the account's last project, or the demo for a visitor.
      try {
        if (data.loggedIn) await openStartProject();
        else await openDemoOrSay();
      } catch {
        if (!cancelled) await openDemoOrSay();
      }
    })().finally(() => {
      if (cancelled) return;
      opened.current();
      demoStarted();
    });
    return () => {
      cancelled = true;
    };
  }, [setAuth, demoTries]);

  return PHONE ? <PhoneApp /> : <Desktop />;
};

/** The whole app, with its tools. A phone has the views and sheets alone (ui/phone/PhoneApp.tsx). */
const Desktop = () => {
  const showSettingsPanel = useStore((s) => s.showSettingsPanel);
  const showViewspaces = useStore((s) => s.showViewspaces);
  const toggleViewspaces = useStore((s) => s.toggleViewspaces);
  const showSettingsWindow = useStore((s) => s.showSettingsWindow);
  const toggleSettingsWindow = useStore((s) => s.toggleSettingsWindow);
  const showProjectInfo = useStore((s) => s.showProjectInfo);
  const toggleProjectInfo = useStore((s) => s.toggleProjectInfo);
  const storeyVisibilityOpen = useStore((s) => s.storeyVisibilityOpen);
  const closeStoreyVisibility = useStore((s) => s.closeStoreyVisibility);
  const showLoginWindow = useStore((s) => s.showLoginWindow);
  const toggleLoginWindow = useStore((s) => s.toggleLoginWindow);
  const agentWindowOpen = useStore((s) => s.agentWindowOpen);
  const toggleAgentWindow = useStore((s) => s.toggleAgentWindow);
  const takeOut = useStore(canTakeOut);
  const lookedAt = useStore(isLookedAt);
  const publishSetId = useStore((s) => s.publishSetId);
  const presetEditorId = useStore((s) => s.presetEditorId);

  // Global keyboard shortcuts dispatched from the command registry (PU-T10).
  useCommandShortcuts();

  // Delete/Backspace removes the current selection (edges, a link, or a group).
  // Escape cancels the active command / selection, then steps out of the open
  // group. Routing lives in `handleGlobalKey` (src/ui/globalKeys.ts) so the
  // precedence order is unit-testable.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleGlobalKey(useStore.getState(), e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <MenuBar />
      <Toolbar />
      <CommandPalette />
      <div className={`work-area${lookedAt ? ' looked-at' : ''}`}>
        <Toolbox />
        {showSettingsPanel && <SelectionSettingsPanel />}
        <div className="work-center">
          {/* An open project item (2D drawing, sheet template, definition)
              fills the work area under this breadcrumb with tiles of its own;
              the model's tiles are parked and come back on exit (A1). */}
          <ItemBar />
          <ViewTiles />
          <ViewSettingsCard />
        </div>
        <SidePanel />
        <DemoUnread />
        <OpeningCover />
      </div>
      <WarmView3D />
      <StatusBar />
      <ContextPalette />
      <CopyArrayHud />
      <ResourceWindows />
      <HoverPickList />
      {storeyVisibilityOpen && <StoreyVisibilityPanel onClose={closeStoreyVisibility} />}
      {showViewspaces && <ViewspacesPanel onClose={toggleViewspaces} />}
      {showSettingsWindow && <SettingsWindow onClose={toggleSettingsWindow} />}
      {showProjectInfo && <ProjectInfoWindow onClose={toggleProjectInfo} />}
      {showLoginWindow && <LoginWindow onClose={toggleLoginWindow} />}
      <ProjectsPage />
      <PublishDemoDialog />
      {agentWindowOpen && takeOut && <AgentWindow onClose={toggleAgentWindow} />}
      <ShortcutsSheet />
      <AboutSheet />
      {publishSetId && <PublishDialog setId={publishSetId} />}
      {presetEditorId && <ViewPresetDialog key={presetEditorId} presetId={presetEditorId} />}
      <WelcomeOverlay />
      <PdfPageDialog />
      <PerfHud />
    </div>
  );
};
