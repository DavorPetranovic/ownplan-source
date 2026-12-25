// @vitest-environment jsdom
/**
 * Scale stage 17: the plan's room tags share one DOM label layer instead of a
 * drei `Html` each. Oracle: drei `Html` itself, mounted in the same R3F root
 * with the same props. Each label of the layer must land on drei's pixel
 * (camera pans, zooms and a resize included), carry the same wrapper class and
 * the same inner DOM; and the layer must create one container for any number
 * of labels and never re-place labels whose screen position did not change.
 */
import { act, createElement, useState } from 'react';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { advance, createRoot, extend, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { HtmlLabel, PlanHtmlLayer, PlanHtmlSink, SinkLabel, type HtmlLabelRegistry } from '../src/render/scene2d/PlanHtmlLayer';

extend(THREE as unknown as Record<string, unknown>);

const stubGl = (canvas: unknown) =>
  ({
    domElement: canvas,
    setPixelRatio() {},
    setSize() {},
    render() {},
    getPixelRatio: () => 1,
    shadowMap: { enabled: false, type: 0 },
    xr: { enabled: false, isPresenting: false, addEventListener() {}, removeEventListener() {}, setAnimationLoop() {} },
    info: { render: {} },
    outputColorSpace: 'srgb',
    toneMapping: 0,
    dispose() {},
    forceContextLoss() {},
  }) as unknown as THREE.WebGLRenderer;

let actWas: boolean | undefined;
beforeAll(() => {
  // jsdom's CSS parser drops a compound transform ("translate3d(..) scale(1)",
  // what both drei and the layer write), so record what is written instead.
  let proto: object | null = Object.getPrototypeOf(document.createElement('div').style);
  while (proto && !Object.prototype.hasOwnProperty.call(proto, 'transform')) proto = Object.getPrototypeOf(proto);
  Object.defineProperty(proto ?? CSSStyleDeclaration.prototype, 'transform', {
    configurable: true,
    get(this: { _t?: string }) {
      return this._t ?? '';
    },
    set(this: { _t?: string }, v: string) {
      this._t = v;
    },
  });
  actWas = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actWas;
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};

type P3 = [number, number, number];
interface Label {
  id: string;
  at: P3;
  text: string;
  center: boolean;
}

const content = (l: Label) =>
  createElement('div', { className: 'anno-label room-tag' }, createElement('div', { className: 'room-tag-name' }, l.text), createElement('div', null, '12.5 m²'));

let camera: THREE.OrthographicCamera | null = null;
let registry: HtmlLabelRegistry | null = null;
let setLabels: (l: Label[]) => void = () => undefined;
let setOffset: (p: P3) => void = () => undefined;

/** Sink mode: each label made deep inside an R3F component (as the link markers make theirs). */
const SinkLabelOwner = ({ l }: { l: Label }) =>
  createElement('group', null, createElement(SinkLabel, { wrapperClass: 'plan-html', position: l.at, center: l.center, style: { pointerEvents: 'none' }, children: content(l) }));

let mode: 'layer' | 'sink' = 'layer';
const Scene = ({ initial }: { initial: Label[] }) => {
  const [labels, set] = useState(initial);
  const [offset, so] = useState<P3>([0, 0, 0]);
  setLabels = set;
  setOffset = so;
  camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  return createElement(
    'group',
    { position: offset },
    // The oracle: one drei Html per label.
    ...labels.map((l) =>
      createElement(Html, { key: `d-${l.id}`, wrapperClass: 'drei-html', position: l.at, center: l.center, style: { pointerEvents: 'none' } }, content(l)),
    ),
    // The layer: one root for all labels (or the sink in front of it).
    mode === 'sink'
      ? createElement(PlanHtmlSink, { key: 'layer' }, ...labels.map((l) => createElement(SinkLabelOwner, { key: l.id, l })))
      : createElement(
          PlanHtmlLayer,
          { key: 'layer', registryRef: (r: HtmlLabelRegistry) => void (registry = r) },
          ...labels.map((l) => createElement(HtmlLabel, { key: l.id, wrapperClass: 'plan-html', position: l.at, center: l.center, style: { pointerEvents: 'none' } }, content(l))),
        ),
  );
};

const translateOf = (el: HTMLElement): [number, number] => {
  const m = /translate3d\(([-\d.e]+)px,\s*([-\d.e]+)px,\s*0(?:px)?\)/.exec(el.style.transform);
  if (!m) throw new Error(`no translate in "${el.style.transform}" ${el.outerHTML.slice(0, 300)}`);
  return [Number(m[1]), Number(m[2])];
};

/** drei's wrappers and the layer's, in label order. */
const wrappers = (host: HTMLElement) => ({
  drei: [...host.querySelectorAll<HTMLElement>(':scope > .drei-html')],
  layer: [...host.querySelectorAll<HTMLElement>('.plan-html')],
});

const compare = (host: HTMLElement, n: number, step: string) => {
  const { drei, layer } = wrappers(host);
  expect(drei.length, step).toBe(n);
  expect(layer.length, step).toBe(n);
  for (let i = 0; i < n; i++) {
    const [dx, dy] = translateOf(drei[i]);
    const [lx, ly] = translateOf(layer[i]);
    expect(Math.abs(dx - lx), `${step} x ${i}`).toBeLessThan(1e-6);
    expect(Math.abs(dy - ly), `${step} y ${i}`).toBeLessThan(1e-6);
    // Same inner DOM: the styled div and its content.
    expect(layer[i].innerHTML, `${step} dom ${i}`).toBe(drei[i].innerHTML);
    expect(layer[i].style.transformOrigin, step).toBe('0 0');
    expect(layer[i].style.position, step).toBe('absolute');
    expect(layer[i].style.display === 'none', step).toBe(drei[i].style.display === 'none');
  }
};

const grid = (n: number, dx = 0): Label[] =>
  Array.from({ length: n }, (_, i) => ({ id: `r${i}`, at: [(i % 7) * 1300 - 4000 + dx, Math.floor(i / 7) * 900 - 2000, 0.4] as P3, text: `Room ${i}`, center: i % 3 !== 2 }));

describe('PlanHtmlLayer places labels as drei Html does (stage 17)', () => {
  for (const m of ['layer', 'sink'] as const)
  it(`same pixel and DOM through pans, zooms, a resize, label moves, adds and removes (${m})`, async () => {
    mode = m;
    registry = null;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    const root = createRoot(canvas);
    root.configure({ gl: stubGl, frameloop: 'never', orthographic: true, camera: { position: [0, 0, 500], zoom: 0.1, near: 0.1, far: 1000 }, size: { width: 800, height: 600, top: 0, left: 0 } });
    await act(async () => void root.render(createElement(Scene, { initial: grid(20) })));
    await settle();
    const frame = async () => {
      await act(async () => void advance(performance.now()));
    };
    await frame();
    compare(host, 20, 'load');
    // One container for every label.
    const containers = [...host.children].filter((c) => c !== canvas && !c.classList.contains('drei-html'));
    expect(containers.length).toBe(1);

    const steps: [string, () => void, number][] = [
      ['pan', () => camera!.position.set(1234, -567, 500), 20],
      ['zoom', () => ((camera!.zoom = 0.37), camera!.updateProjectionMatrix()), 20],
      ['labels move', () => setLabels(grid(20, 250)), 20],
      ['labels added', () => setLabels(grid(31, 250)), 31],
      ['labels removed', () => setLabels(grid(9, 250)), 9],
      ['parent moves', () => setOffset([500, 700, 0]), 9],
      ['resize', () => root.configure({ size: { width: 1024, height: 700, top: 0, left: 0 } }), 9],
    ];
    for (const [name, step, n] of steps) {
      await act(async () => step());
      await settle();
      await frame();
      compare(host, n, name);
    }

    // A still frame writes nothing.
    if (m === 'layer') {
      const before = registry!.writes;
      await frame();
      await frame();
      expect(registry!.writes).toBe(before);
    }
    await act(async () => void root.unmount());
    await settle();
    expect(host.querySelectorAll('.plan-html').length).toBe(0);
    host.remove();
  });
});

describe('PlanHtmlSink labels take clicks (the link markers\' labels are buttons)', () => {
  it('a button in a sink label reaches its handler', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    const root = createRoot(canvas);
    root.configure({ gl: stubGl, frameloop: 'never', orthographic: true, camera: { position: [0, 0, 500], zoom: 0.1, near: 0.1, far: 1000 }, size: { width: 800, height: 600, top: 0, left: 0 } });
    let clicks = 0;
    const Owner = () => createElement(SinkLabel, { wrapperClass: 'plan-html', position: [0, 0, 0.3], center: true, children: createElement('button', { className: 'link-marker', onClick: () => void clicks++ }, 'L 1200') });
    await act(async () => void root.render(createElement(PlanHtmlSink, null, createElement(Owner))));
    await settle();
    const btn = host.querySelector<HTMLButtonElement>('.plan-html button.link-marker');
    expect(btn?.textContent).toBe('L 1200');
    await act(async () => btn!.click());
    expect(clicks).toBe(1);
    await act(async () => void root.unmount());
    await settle();
    expect(host.querySelectorAll('.plan-html').length).toBe(0);
    host.remove();
  });
});
