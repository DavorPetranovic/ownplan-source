/**
 * Guard: every drei <Html> label in a 2D tile carries wrapperClass "plan-html"
 * (global.css pins its z-index). Without it drei derives a z-index from the
 * camera distance over the plan camera's 1000 mm far range, which goes
 * negative a metre from the view centre and hides the label behind the canvas.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(__dirname, '..', 'src', 'render', 'scene2d');

describe('2D Html labels', () => {
  it('every <Html> in src/render/scene2d uses wrapperClass="plan-html"', () => {
    const missing: string[] = [];
    for (const name of fs.readdirSync(DIR)) {
      // The label layer itself forwards its callers' wrapper class (stage 17).
      if (!name.endsWith('.tsx') || name === 'PlanHtmlLayer.tsx') continue;
      const src = fs.readFileSync(path.join(DIR, name), 'utf8');
      src.split('\n').forEach((line, i) => {
        // drei's Html, and the stage 17 label layer's HtmlLabel and SinkLabel.
        if (/<(Html|HtmlLabel|SinkLabel)\b/.test(line) && !line.includes('wrapperClass="plan-html"')) missing.push(`${name}:${i + 1}`);
      });
    }
    expect(missing).toEqual([]);
  });

  it('the stylesheet pins the plan-html stacking order', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'styles', 'global.css'), 'utf8');
    expect(css).toMatch(/\.plan-html\s*\{\s*z-index:\s*1\s*!important;\s*\}/);
  });
});
