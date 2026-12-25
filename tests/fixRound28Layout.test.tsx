// @vitest-environment jsdom
/**
 * Browser-test round 28, layout group:
 * 1. The issue set editor's narrow Documents column stacks each field's label
 *    over a full-width input (a fixed 88 px label left the input about 55 px).
 * 2. The Issue viewer's Technical block shows the publish time as the History
 *    rows do (YYYY-MM-DD HH:MM), never the locale's long form with seconds.
 * 3. Menus size to their longest item and keep each label on one line.
 * 4. A view folder picked in the Navigator gets its own Properties rail:
 *    name, View preset (with the row options' question) and view count.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { useStore } from '@state/store';
import { railFollowsRow } from '@ui/navigator/navActions';
import { issueStamp } from '@ui/navigator/navModel';
import { DocRail, folderViewCount, railItemLive, railItemWord } from '@ui/panels/DocRail';
import { publishedStamp } from '@ui/issues/IssueViewer';

const ROOT = join(__dirname, '..');
const css = (file: string) => readFileSync(join(ROOT, file), 'utf8');
/** The declarations of the first rule whose selector is exactly `selector`. */
const block = (text: string, selector: string): string => {
  const at = text.indexOf(`${selector} {`);
  expect(at, `${selector} not found`).toBeGreaterThanOrEqual(0);
  return text.slice(at, text.indexOf('}', at));
};

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('issue set editor fields in a narrow column', () => {
  it('each grid card is a size container, and a narrow one stacks label over input', () => {
    const text = css('src/ui/issues/issues.css');
    expect(block(text, '.is-grid > .is-card')).toMatch(/container:\s*is-card\s*\/\s*inline-size/);
    const q = text.match(/@container is-card \(max-width:\s*(\d+)px\)\s*\{([^}]*)\}/);
    expect(q).not.toBeNull();
    // Wide enough to cover the Documents column at 1600 px (about 165 px).
    expect(Number(q![1])).toBeGreaterThanOrEqual(240);
    expect(q![2]).toMatch(/\.is-field\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    // The wide layout keeps the label column beside the input.
    expect(block(text, '.is-field')).toMatch(/grid-template-columns:\s*88px 1fr/);
  });
});

describe('Issue viewer publish time', () => {
  it('reads YYYY-MM-DD HH:MM, the same as the History row of the same issue', () => {
    const at = new Date(2026, 9, 31, 14, 7, 42).toISOString();
    expect(publishedStamp(at)).toBe('2026-10-31 14:07');
    expect(publishedStamp(at)).toBe(issueStamp('2026-10-31', at));
  });

  it('pads single digits and passes an unreadable value through', () => {
    expect(publishedStamp(new Date(2026, 0, 5, 3, 4, 0).toISOString())).toBe('2026-01-05 03:04');
    expect(publishedStamp('not a date')).toBe('not a date');
  });

  it('no longer formats with the locale', () => {
    const src = readFileSync(join(ROOT, 'src/ui/issues/IssueViewer.tsx'), 'utf8');
    expect(src).not.toMatch(/toLocaleString\(/);
    expect(src).toMatch(/publishedStamp\(issue\.publishedAt\)/);
  });
});

describe('menu dropdown width', () => {
  it('sizes to its content between 220 and about 360 px', () => {
    const b = block(css('src/styles/global.css'), '.menu-dropdown');
    expect(b).toMatch(/width:\s*max-content/);
    expect(b).toMatch(/min-width:\s*220px/);
    expect(b).toMatch(/max-width:\s*3[4-8]\dpx/);
  });

  it('keeps a menu label on one line', () => {
    expect(block(css('src/styles/global.css'), '.menu-item-label')).toMatch(/white-space:\s*nowrap/);
  });
});

describe('view folder Properties rail', () => {
  const setup = () => {
    const v1 = s().addView('plan', 'GROUND FLOOR', { levelId: s().activeLevelId })!;
    const v2 = s().addView('plan', 'ROOF', { levelId: s().activeLevelId })!;
    const folder = s().addViewFolder('Working plans')!;
    const sub = s().addViewFolder('Details', folder)!;
    s().moveViewToFolder(v1, folder);
    s().moveViewToFolder(v2, sub);
    const preset = s().addViewPreset('Plans 1:100', undefined, v1)!;
    return { v1, v2, folder, sub, preset };
  };

  it('a folder row takes the rail instead of emptying it', () => {
    const { folder } = setup();
    s().setRailItem(null);
    railFollowsRow({ action: 'toggle', target: { t: 'folder', id: folder } });
    expect(s().railItem).toEqual({ kind: 'folder', id: folder });
    expect(railItemLive(s(), s().railItem)).toBe(true);
    expect(railItemWord({ kind: 'folder', id: folder })).toBe('view folder');
    s().deleteFolder(folder);
    expect(railItemLive(s(), { kind: 'folder', id: folder })).toBe(false);
  });

  it('counts the views of the folder and its subfolders', () => {
    const { folder, sub } = setup();
    expect(folderViewCount(s().model, folder)).toBe(2);
    expect(folderViewCount(s().model, sub)).toBe(1);
  });

  it('shows the name, the View preset picker and the view count; renames and sets the preset', () => {
    const { folder, sub, preset } = setup();
    render(<DocRail item={{ kind: 'folder', id: folder }} />);
    expect(screen.getByText('2 views')).toBeInTheDocument();
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    expect(name.value).toBe('Working plans');
    act(() => {
      fireEvent.change(name, { target: { value: 'Plans' } });
      fireEvent.blur(name);
    });
    expect(s().model.viewFolders[folder].name).toBe('Plans');

    const pick = screen.getByLabelText('View preset') as HTMLSelectElement;
    expect([...pick.options].map((o) => o.text)).toEqual(['None', 'Plans 1:100']);
    expect(pick.value).toBe('');
    // A preset both Manual views differ from: as in the row options, the rail
    // asks first (round 33: one shared rule, nothing is asked when no view would change).
    act(() => s().updateViewPreset(preset, { settings: { scale: 250 } }));
    act(() => {
      fireEvent.change(pick, { target: { value: preset } });
    });
    expect(s().model.viewFolders[folder].viewPresetId).toBeUndefined();
    expect(screen.getByRole('alert')).toHaveTextContent(/Make 2 manual views inherit Plans 1:100\?/);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(s().model.views[s().model.viewFolders[folder].items[0]].settingsMode).toBe('inherit');
    expect(s().model.viewFolders[folder].viewPresetId).toBe(preset);
    expect((screen.getByLabelText('View preset') as HTMLSelectElement).value).toBe(preset);
    expect(s().model.viewFolders[sub]).toBeDefined();
  });
});
