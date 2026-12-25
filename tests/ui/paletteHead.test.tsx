// @vitest-environment jsdom
/**
 * Action palette option 2 (Dev Note fbd7b981, picked 2026-12-06): the selection's name sits in
 * the drag row, between the grip and the close, and a press on it moves the palette as the grip
 * does. The bin is a pill like every action (bin option 1, ribbed glyph).
 */
import './indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { ContextPalette } from '@ui/ContextPalette';
import { PalHead } from '@ui/palette/PalHead';
import { useStore } from '@state/store';
import { createWall, emptyModel } from '@core/index';

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const openWall = () => {
  const m = emptyModel();
  const id = createWall(m, [[0, 0], [4000, 0]], 'North wall', { thickness: 200 });
  useStore.setState({ model: m, palette: { target: { kind: 'wall', id }, x: 100, y: 100 } });
  return render(<ContextPalette />);
};

describe('action palette title row', () => {
  it('puts the name in the header between the grip and the close', () => {
    const { container } = openWall();
    const header = container.querySelector('.palette-header')!;
    expect(header).toBeTruthy();
    const title = header.querySelector('.palette-title');
    expect(title).toHaveTextContent('North wall');
    const kids = Array.from(header.querySelectorAll('.palette-grip, .palette-title, .palette-close'));
    expect(kids.map((k) => k.className)).toEqual(['palette-grip', 'palette-title', 'palette-close']);
    // Nothing is left behind in the body.
    expect(container.querySelector('.palette-body .palette-title')).toBeNull();
  });

  it('drags from the name, and the close and info keep their press', () => {
    const { container } = openWall();
    const box = container.querySelector('.palette') as HTMLElement;
    const at = () => [box.style.left, box.style.top];
    const before = at();
    const title = container.querySelector('.palette-header .palette-title')!;
    act(() => {
      fireEvent.pointerDown(title, { clientX: 120, clientY: 110 });
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 170, clientY: 150 }));
      window.dispatchEvent(new MouseEvent('pointerup'));
    });
    expect(at()).toEqual(['150px', '140px']);
    expect(before).toEqual(['100px', '100px']);

    for (const sel of ['.palette-close', '.wall-pal-info']) {
      const el = container.querySelector(sel)!;
      act(() => {
        fireEvent.pointerDown(el, { clientX: 0, clientY: 0 });
        window.dispatchEvent(new MouseEvent('pointermove', { clientX: 400, clientY: 400 }));
        window.dispatchEvent(new MouseEvent('pointerup'));
      });
      expect(at()).toEqual(['150px', '140px']);
    }
  });

  it('a head rendered outside a palette stays inline', () => {
    const { container } = render(<div className="palette-body"><PalHead><span className="palette-title">Alone</span></PalHead></div>);
    expect(container.querySelector('.palette-body > .pal-head .palette-title')).toHaveTextContent('Alone');
  });

  it('a name cut short in the title row shows in full on hover', () => {
    const { container } = openWall();
    const title = container.querySelector('.palette-header .palette-title') as HTMLElement;
    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 300 });
    Object.defineProperty(title, 'clientWidth', { configurable: true, value: 180 });
    fireEvent.mouseEnter(container.querySelector('.palette-header .pal-head')!);
    expect(title).toHaveAttribute('title', 'North wall');
    Object.defineProperty(title, 'scrollWidth', { configurable: true, value: 100 });
    Object.defineProperty(title, 'clientWidth', { configurable: true, value: 100 });
    fireEvent.mouseEnter(container.querySelector('.palette-header .pal-head')!);
    expect(title).not.toHaveAttribute('title');
  });

  it('command prompts keep the 240 px palette; a long note gives way before the name', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'src', 'styles', 'global.css'), 'utf8');
    expect(css).toMatch(/\.palette:has\(\.pal-row\):not\(:has\(\.pal-prompt, \.move-fields\)\) \{ max-width: min\(480px/);
    expect(css).toMatch(/\.palette-header \.palette-title \{ flex: 0 0 auto; max-width: 180px;/);
    expect(css).toMatch(/\.palette-header \.palette-note \{ flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;/);
  });

  it('every palette title goes through PalHead', () => {
    // A title written straight into a palette body would stay below the drag row.
    const dir = join(__dirname, '..', '..', 'src', 'ui', 'palette');
    const { readdirSync } = require('node:fs') as typeof import('node:fs');
    for (const f of readdirSync(dir).filter((n: string) => n.endsWith('.tsx') && n !== 'PalHead.tsx')) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/<div className="palette-title"/);
      expect(src, f).not.toMatch(/<div className="pal-head"/);
    }
  });
});

describe('palette bin', () => {
  it('is a pill: the outline and fill of every action, the glyph red', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'src', 'styles', 'global.css'), 'utf8');
    const rule = css.match(/\n\.pal-del \{([^}]*)\}/)![1];
    expect(rule).toContain('border: 1px solid var(--border)');
    expect(rule).toContain('background: var(--panel-2)');
    expect(rule).toContain('color: var(--danger)');
  });
});
