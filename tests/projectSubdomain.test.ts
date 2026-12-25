/**
 * Project subdomains (concept demo): which hostnames name a project, where its
 * workspace page lives, and that the page and the Worker routing are in place.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectPagePath, projectSlugFromHost } from '../worker/logic';
import { exampleFromUrl, sheetIdForDrawingNo } from '../src/state/exampleLink';

const ROOT = join(__dirname, '..');

describe('project subdomains', () => {
  it('reads the slug from a project host and nothing from the main domain', () => {
    const D = 'example.com';
    expect(projectSlugFromHost('pool.example.com', D)).toBe('pool');
    expect(projectSlugFromHost('POOL.Example.Com', D)).toBe('pool');
    expect(projectSlugFromHost('8-sample-st.example.com', D)).toBe('8-sample-st');
    expect(projectSlugFromHost('pool.example.com')).toBeNull();
    expect(projectSlugFromHost('pool.localhost')).toBe('pool');
    expect(projectSlugFromHost('example.com', D)).toBeNull();
    expect(projectSlugFromHost('localhost')).toBeNull();
    expect(projectSlugFromHost('www.example.com', D)).toBeNull();
    expect(projectSlugFromHost('api.example.com', D)).toBeNull();
    expect(projectSlugFromHost('a.b.example.com', D)).toBeNull();
    expect(projectSlugFromHost('pool.example.com.evil.example', D)).toBeNull();
    expect(projectSlugFromHost('-pool.example.com', D)).toBeNull();
    expect(projectSlugFromHost('ownplan.someone.workers.dev', D)).toBeNull();
  });

  it('publishes the page under /project/<slug>/', () => {
    expect(projectPagePath('pool')).toBe('/project/pool/');
  });

  it('ships the pool demo page with the marker the Worker checks, labelled as fictional', () => {
    const html = readFileSync(join(ROOT, 'public', 'project', 'pool', 'index.html'), 'utf8');
    expect(html).toContain('data-project-page');
    expect(html).toContain('fictional data');
  });

  it('ships the pool model with a sheet for every drawing the page links, and every linked document', () => {
    const dir = join(ROOT, 'public', 'project', 'pool');
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    const project = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8')) as {
      models: Record<string, { sheets: Record<string, { id: string; name: string; titleBlock?: { drawingNo?: string } }> }>;
    };
    const sheets = Object.values(project.models)[0].sheets;
    const linked = [...html.matchAll(/\['(A-\d{3})',/g)].map((m) => m[1]);
    expect(linked.length).toBeGreaterThanOrEqual(5);
    for (const no of linked) expect(sheetIdForDrawingNo(sheets, no), no).not.toBeNull();
    const docs = [...html.matchAll(/'(docs\/[a-z-]+\.html)'/g)].map((m) => m[1]);
    expect(docs.length).toBeGreaterThanOrEqual(5);
    for (const d of docs) expect(readFileSync(join(dir, d), 'utf8'), d).toContain('Mock document, fictional data');
  });

  it('reads an example link and finds the sheet it names', () => {
    expect(exampleFromUrl('?project=pool&sheet=A-100')).toEqual({ slug: 'pool', sheet: 'A-100' });
    expect(exampleFromUrl('?project=POOL')).toEqual({ slug: 'pool', sheet: null });
    expect(exampleFromUrl('?sheet=A-100')).toBeNull();
    expect(exampleFromUrl('?project=../etc')).toBeNull();
    const sheets = {
      a: { id: 'a', name: 'A-001 Site plan', titleBlock: { drawingNo: 'A-001' } },
      b: { id: 'b', name: 'A-100 Pool and deck plan' },
    };
    expect(sheetIdForDrawingNo(sheets, 'a-001')).toBe('a');
    expect(sheetIdForDrawingNo(sheets, 'A-100')).toBe('b');
    expect(sheetIdForDrawingNo(sheets, 'A-999')).toBeNull();
    expect(sheetIdForDrawingNo(sheets, '')).toBeNull();
  });

  it('routes "/" through the Worker first, beside the API paths', () => {
    const cfg = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8');
    const m = /"run_worker_first":\s*(\[[^\]]*\])/.exec(cfg);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1]) as string[]).toEqual(expect.arrayContaining(['/', '/api/*']));
  });
});
