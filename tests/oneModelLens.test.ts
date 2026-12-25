// @vitest-environment jsdom
/**
 * One-model lens (doc workspace S3; K-01, OM-02..05, A1). The host Space is
 * the model; every other Space is a project item (2D drawing, sheet template,
 * definition) opened in place with `openItem` and left with `closeItem` or
 * Esc. Covered here:
 * - `projectItems` on the demo, and host detection;
 * - opening the Reference drawing: no 3D, the model's views and sheets still
 *   read through `hostModel` (A1), the model's layer state does not leak in;
 * - leaving it (back crumb or Esc) restores the model's working copy;
 * - opening a model view or sheet, or running a document command, while a
 *   drawing is open returns to the model first;
 * - no visible "Space" word in the UI's label literals.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hostSpaceIdOf, projectItemsOf, makeId, type Space } from '@core/index';
import {
  useStore,
  canShow3D,
  effectiveViewportLayout,
  currentItem,
  hostModel,
  hostSpaceId,
  isHostActive,
  itemBackTarget,
  projectItems,
} from '@state/store';
import { handleGlobalKey } from '@ui/globalKeys';

/** The Reference drawing's views: in the model's view list, tagged with the drawing (v115). */
const refViews = () => Object.values(hostModel(useStore.getState()).views).filter((v) => v.itemId === 'space_reference');
import { getCommand } from '@ui/commands';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();

/** Load the bundled demo (Model + the Reference 2D drawing). */
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

const REFERENCE = 'space_reference';

const pressEscape = (): KeyboardEvent => {
  const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  handleGlobalKey(s(), e);
  return e;
};

describe('one-model lens: host and project items', () => {
  it('projectItems on the demo lists Reference as the one 2D drawing', () => {
    loadDemo();
    expect(hostSpaceId(s())).toBe('space_model');
    const items = projectItems(s());
    expect(items.drawings2d.map((i) => i.name)).toEqual(['Reference']);
    expect(items.sheetTemplates).toEqual([]);
    expect(items.definitions).toEqual([]);
    expect(items.otherModels).toEqual([]);
  });

  it('sheet templates and definitions are listed by their flags, never as the host', () => {
    loadDemo();
    const tpl = s().addItem('sheet-template');
    s().closeItem();
    const rev = s().addRevolveSpace();
    s().closeItem();
    const obj = s().addObjectSpace();
    s().closeItem();
    expect(hostSpaceId(s())).toBe('space_model');
    const items = projectItems(s());
    expect(items.sheetTemplates.map((i) => i.id)).toEqual([tpl]);
    expect(items.sheetTemplates[0].name).toBe('Sheet template 1');
    expect(items.definitions.map((i) => [i.id, i.editor])).toEqual([
      [rev, 'revolve'],
      [obj, 'object'],
    ]);
  });

  it('the host is the first plain 2D+3D Space, wherever it sits in the order', () => {
    const spaces: Record<string, Space> = {
      a: { id: 'a', name: 'Survey', kind: '2d' },
      b: { id: 'b', name: 'Revolve 1', kind: '2d3d', revolve: { sweepAngleDeg: 360 } },
      c: { id: 'c', name: 'Model', kind: '2d3d' },
    };
    const lens = { spaces, spaceOrder: ['a', 'b', 'c'], activeSpaceId: 'a' };
    expect(hostSpaceIdOf(lens)).toBe('c');
    const items = projectItemsOf(lens);
    expect(items.drawings2d.map((i) => i.id)).toEqual(['a']);
    expect(items.definitions.map((i) => i.id)).toEqual(['b']);
  });

  it('a new 2D drawing takes a neutral default name and opens', () => {
    loadDemo();
    const id = s().addItem('drawing-2d');
    expect(s().activeSpaceId).toBe(id);
    expect(s().spaces[id].name).toBe('2D drawing 2');
    expect(currentItem(s())).toEqual({ kind: 'drawing-2d', id });
  });
});

describe('one-model lens: opening and leaving an item', () => {
  /** Demo with a sheet, a plan view and a hidden layer on the model. */
  const demoWithDocs = () => {
    loadDemo();
    const sheetId = s().addSheet('A1', 'Plans');
    const viewId = s().addView('plan', 'Ground plan');
    const layerId = Object.keys(s().model.layers)[0];
    s().setActiveView(viewId);
    useStore.setState({ hiddenLayerIds: { [layerId]: true }, viewportLayout: 'split-h' });
    return { sheetId, viewId, layerId };
  };

  it('opens the Reference drawing in place: 2D only, the model still reads through hostModel (A1)', () => {
    const { sheetId, viewId } = demoWithDocs();
    expect(s().openItem({ kind: 'drawing-2d', id: REFERENCE })).toBe(true);
    expect(s().activeSpaceId).toBe(REFERENCE);
    expect(isHostActive(s())).toBe(false);
    expect(currentItem(s())).toEqual({ kind: 'drawing-2d', id: REFERENCE });
    // No 3D in a 2D drawing: it opens in one 2D drawing tile of its own; the
    // model's tiles (and their split layout) are parked in its working copy (S5).
    expect(canShow3D(s())).toBe(false);
    expect(effectiveViewportLayout(s())).toBe('2d');
    expect(s().viewportLayout).toBe('2d');
    expect(Object.values(s().tiles.tiles).map((t) => t.item)).toEqual([{ kind: 'drawing2d', refId: REFERENCE }]);
    expect(s().workingCopies.space_model.viewportLayout).toBe('split-h');
    // The drawing's views sit in the model's one view list, tagged with the drawing (v115) ...
    expect(refViews().map((v) => v.name).sort()).toEqual(['B+', 'Boundaries']);
    expect(s().model.sheets[sheetId]).toBeUndefined();
    // ... while the Navigator's model rows still read the host's views and sheets.
    expect(Object.keys(hostModel(s()).sheets)).toEqual([sheetId]);
    expect(hostModel(s()).views[viewId]?.name).toBe('Ground plan');
  });

  it("the model's layer and view state does not leak into the drawing", () => {
    demoWithDocs();
    s().openItem({ id: REFERENCE });
    expect(s().hiddenLayerIds).toEqual({});
    expect(s().activeViewId).toBeNull();
    expect(s().activeRenovationFilterId).toBeNull();
    expect(s().activeStyle3dId).toBeNull();
  });

  it('closeItem restores the model working copy: view, layers, storey, layout', () => {
    const { viewId, layerId } = demoWithDocs();
    const levelId = s().activeLevelId;
    s().openItem({ id: REFERENCE });
    // Inside the drawing the user changes the layout; leaving restores the model's.
    s().setViewportLayout('2d');
    s().closeItem();
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().activeViewId).toBe(viewId);
    expect(s().hiddenLayerIds).toEqual({ [layerId]: true });
    expect(s().activeLevelId).toBe(levelId);
    expect(s().viewportLayout).toBe('split-h');
    expect(currentItem(s())).toBeNull();
  });

  it("re-entering the drawing finds the drawing's own working copy", () => {
    loadDemo();
    s().openItem({ id: REFERENCE });
    const own = refViews().find((v) => v.name === 'Boundaries')!;
    s().openView(own.id); // a view of the open item opens in place
    expect(s().activeSpaceId).toBe(REFERENCE);
    expect(s().activeViewId).toBe(own.id);
    s().closeItem();
    expect(s().activeViewId).toBeNull();
    s().openItem({ id: REFERENCE });
    expect(s().activeViewId).toBe(own.id);
  });

  it('Esc with nothing else to leave returns to the model', () => {
    const { viewId } = demoWithDocs();
    s().openItem({ id: REFERENCE });
    const e = pressEscape();
    expect(e.defaultPrevented).toBe(true);
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().activeViewId).toBe(viewId);
    // On the model, a further Esc does nothing to the lens.
    pressEscape();
    expect(s().activeSpaceId).toBe('space_model');
  });

  it('Esc clears a selection inside the drawing before leaving it', () => {
    loadDemo();
    s().openItem({ id: REFERENCE });
    useStore.setState({ selectedSectionLineId: 'x' });
    pressEscape();
    expect(s().activeSpaceId).toBe(REFERENCE);
    pressEscape();
    expect(s().activeSpaceId).toBe('space_model');
  });

  it('opening a model view or sheet while a drawing is open returns to the model first', () => {
    const { sheetId, viewId } = demoWithDocs();
    s().setActiveView(null);
    s().openItem({ id: REFERENCE });
    s().openView(viewId);
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().activeViewId).toBe(viewId);

    s().openItem({ id: REFERENCE });
    s().openSheet(sheetId);
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().activeSheetId).toBe(sheetId);
  });

  it('an unknown id or a kind that does not match opens nothing', () => {
    loadDemo();
    expect(s().openItem({ id: makeId('space') })).toBe(false);
    expect(s().openItem({ kind: 'sheet-template', id: REFERENCE })).toBe(false);
    expect(s().activeSpaceId).toBe('space_model');
    s().openView('no-such-view');
    s().openSheet('no-such-sheet');
    expect(s().activeSpaceId).toBe('space_model');
  });

  it('document commands act on the model even while a drawing is open', () => {
    loadDemo();
    s().openItem({ id: REFERENCE });
    const id = getCommand('document.addViewFolder')!.run(s(), { name: 'Plans' }) as string;
    expect(s().activeSpaceId).toBe('space_model');
    expect(hostModel(s()).viewFolders[id]?.name).toBe('Plans');
    s().openItem({ id: REFERENCE });
    const sheetId = getCommand('document.addSheet')!.run(s()) as string;
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().model.sheets[sheetId]).toBeDefined();
  });

  it('a definition keeps its 3D view and leaving it returns to the model', () => {
    loadDemo();
    const rev = s().addRevolveSpace();
    expect(currentItem(s())).toEqual({ kind: 'definition', id: rev });
    expect(canShow3D(s())).toBe(true);
    s().closeItem();
    expect(s().activeSpaceId).toBe('space_model');
  });
});

describe('one-model lens: the back crumb walks the opened-from trail (M7 A)', () => {
  it('a revolve opened from an object editor: Esc returns to the object editor, then the model', () => {
    loadDemo();
    const obj = s().addObjectSpace();
    const rev = s().addRevolveSpace(); // opened from the object editor
    expect(s().activeSpaceId).toBe(rev);
    expect(itemBackTarget(s())).toBe(obj);
    pressEscape();
    expect(s().activeSpaceId).toBe(obj);
    expect(itemBackTarget(s())).toBe('space_model');
    pressEscape();
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().itemTrail).toEqual([]);
  });

  it('reopening the revolve from the object editor (the pencil) leads back to it again', () => {
    loadDemo();
    const obj = s().addObjectSpace();
    const rev = s().addRevolveSpace();
    s().closeItem();
    s().switchSpace(rev);
    s().closeItem();
    expect(s().activeSpaceId).toBe(obj);
  });

  it('with no trail (a file reopened in an editor) a definition falls back to its placement target, never looping', () => {
    loadDemo();
    const obj = s().addObjectSpace();
    const rev = s().addRevolveSpace();
    s().setSpaceRevolveTarget(rev, obj);
    expect(s().spaces[rev].revolve?.targetSpaceId).toBe(obj);
    useStore.setState({ itemTrail: [] });
    s().closeItem();
    expect(s().activeSpaceId).toBe(obj);
    s().closeItem();
    expect(s().activeSpaceId).toBe('space_model');
  });

  it('opening a model view jumps straight to the model, clearing the trail', () => {
    loadDemo();
    const viewId = s().addView('plan', 'Ground plan');
    s().addObjectSpace();
    s().addRevolveSpace();
    s().openView(viewId);
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().itemTrail).toEqual([]);
  });
});

describe('one-model lens: saving with an item open', () => {
  it("the file stores the model's working copy and reopens inside the item, the model behind it (S10)", () => {
    loadDemo();
    const viewId = s().addView('plan', 'Ground plan');
    const layerId = Object.keys(s().model.layers)[0];
    s().setActiveView(viewId);
    useStore.setState({ hiddenLayerIds: { [layerId]: true } });
    s().setViewportLayout('split-h'); // builds the matching tiles; the default is one 2D pane
    s().openItem({ id: REFERENCE });
    const json = s().exportJson();
    const saved = JSON.parse(json) as { activeSpaceId: string };
    expect(saved.activeSpaceId).toBe('space_model');
    s().loadJson(json);
    expect(s().activeSpaceId).toBe(REFERENCE);
    s().closeItem();
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().activeViewId).toBe(viewId);
    expect(s().hiddenLayerIds).toEqual({ [layerId]: true });
    expect(s().viewportLayout).toBe('split-h');
    // The drawing's model came through intact.
    s().openItem({ id: REFERENCE });
    expect(refViews().map((v) => v.name).sort()).toEqual(['B+', 'Boundaries']);
  });

  it('a file saved inside an item (before S3) opens on the model, keeping only the window arrangement', () => {
    loadDemo();
    s().openItem({ id: REFERENCE });
    const raw = JSON.parse(s().exportJson()) as { activeSpaceId: string; session?: Record<string, unknown> };
    raw.activeSpaceId = REFERENCE;
    raw.session = { ...raw.session, layout: '2d', hiddenLayers: ['whatever'], viewId: 'gone' };
    s().loadJson(JSON.stringify(raw));
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().viewportLayout).toBe('2d');
    expect(s().activeViewId).toBeNull();
  });
});

describe('one-model lens: document commands read the model after the switch', () => {
  it("addLayerPreset fromCurrent captures the model's layers, not the open drawing's", () => {
    loadDemo();
    const layerId = Object.keys(s().model.layers)[0];
    useStore.setState({ hiddenLayerIds: { [layerId]: true } });
    s().openItem({ id: REFERENCE });
    const refLayer = Object.keys(s().model.layers)[0];
    useStore.setState({ hiddenLayerIds: { [refLayer]: true } });
    const id = getCommand('document.addLayerPreset')!.run(s(), { name: 'Current', fromCurrent: true }) as string;
    expect(s().activeSpaceId).toBe('space_model');
    const preset = hostModel(s()).layerPresets[id];
    expect(preset).toBeDefined();
    expect(JSON.stringify(preset)).toContain(layerId);
    if (refLayer !== layerId) expect(JSON.stringify(preset)).not.toContain(refLayer);
  });
});

// --- No "Space" in visible UI text (K-01: one project, one model) ---

/** Every .ts/.tsx file under a directory. */
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(tsx?|ts)$/.test(name) ? [p] : [];
  });

/**
 * String literals in source order, with `${...}` holes blanked (code, not
 * text). A quote or double-quote literal ends at the line end, so an
 * apostrophe in JSX text ("Navigator's") can spoil at most its own line.
 */
const stringLiterals = (code: string): string[] => {
  const out: string[] = [];
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (c !== "'" && c !== '"' && c !== '`') {
      i++;
      continue;
    }
    let j = i + 1;
    let text = '';
    let depth = 0;
    let closed = false;
    while (j < code.length) {
      const d = code[j];
      if (d === '\\') {
        j += 2;
        continue;
      }
      if (c !== '`' && d === '\n') break;
      if (c === '`' && depth === 0 && d === '$' && code[j + 1] === '{') {
        depth = 1;
        text += ' ';
        j += 2;
        continue;
      }
      if (depth > 0) {
        if (d === '{') depth++;
        else if (d === '}') depth--;
        j++;
        continue;
      }
      if (d === c) {
        closed = true;
        break;
      }
      text += d;
      j++;
    }
    if (closed) out.push(text);
    i = j + 1;
  }
  return out;
};

/**
 * The text a user can read: label-like attributes, string literals that read
 * as prose (contain a space: not ids or class names), and JSX text (between
 * tags on one line, or a line of plain words inside markup). Comments and
 * className values are stripped first. Kept phrases where "space" means
 * something else: whitespace, living space, model/paper space as a CAD term.
 */
const visibleTexts = (src: string): string[] => {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/\s.*$/gm, '')
    .replace(/className=(?:"[^"]*"|\{`[^`]*`\}|\{[^}]*\})/g, '');
  const out: string[] = [];
  for (const m of code.matchAll(/\b(?:label|title|placeholder|aria-label|addTitle|removeTitle)=["']([^"'\n]*)["']/g))
    out.push(m[1]);
  for (const t of stringLiterals(code)) if (/\s/.test(t)) out.push(t);
  for (const m of code.matchAll(/>([^<>{}=;()&|?\n]*[A-Za-z][^<>{}=;()&|?\n]*)</g)) out.push(m[1]);
  for (const m of code.matchAll(/^\s*([A-Z][^{}<>=;()&|`"\n]*)$/gm)) out.push(m[1]);
  // A wrapped JSX text line that starts lower-case ("into the model as one
  // object."): three or more plain words, no code punctuation.
  for (const m of code.matchAll(/^\s*([a-z][a-z'-]*(?: [A-Za-z0-9'.,:-]+){2,}[.,:]?)$/gm)) out.push(m[1]);
  return out;
};

const ALLOWED = [/living space/i, /names with spaces/i, /paper[- ]space/i];

describe('one-model lens: no Space word in the UI', () => {
  it('no visible label literal says Space', () => {
    const files = [...sourceFiles(join(ROOT, 'src', 'ui')), join(ROOT, 'src', 'App.tsx')];
    const hits: string[] = [];
    for (const f of files) {
      for (const t of visibleTexts(readFileSync(f, 'utf8'))) {
        if (!/\bspaces?\b/i.test(t)) continue;
        if (ALLOWED.some((re) => re.test(t))) continue;
        hits.push(`${f.slice(ROOT.length + 1)}: ${t.trim().slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
