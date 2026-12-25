/**
 * The CI workflows (.github/workflows): which pull requests may skip the test
 * steps, which permissions the build needs and how it handles concurrent runs.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASH } from './helpers/bash';

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/health/docs-only.sh');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

describe.skipIf(!BASH)('docs-only.sh', { timeout: 60_000 }, () => {
  let repo = '';
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  /** A commit on top of the base touching these paths; the script's exit code for it. */
  const verdict = (paths: string[], base = 'base') => {
    git('checkout', '-q', '--detach', 'base');
    for (const p of paths) {
      fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
      fs.writeFileSync(path.join(repo, p), `${Math.random()}\n`);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'change');
    return spawnSync(BASH!, [SCRIPT, base, 'HEAD'], { cwd: repo, encoding: 'utf8' }).status;
  };

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-only-'));
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('tag', 'base');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('skips for docs and Markdown outside the code', () => {
    expect(verdict(['docs/health/reviews/261205.md'])).toBe(0);
    expect(verdict(['docs/guides/a plan with spaces.md', 'README.md', 'CONTRIBUTING.md'])).toBe(0);
    expect(verdict(['SECURITY.md'])).toBe(0);
  });

  it('runs everything for code, tests, scripts, package files, fixtures and the files tests read', () => {
    for (const p of [
      'src/ui/whatsnew.ts',
      'src/vendor/three-edge-projection/README-VENDOR.md',
      'tests/fixtures/save-v81.json',
      'scripts/health/docs-only.sh',
      'package-lock.json',
      '.github/workflows/ci.yml',
      'THIRD-PARTY-NOTICES.md',
    ]) {
      expect(verdict(['docs/a.md', p]), p).not.toBe(0);
    }
  });

  it('runs everything for a docs file moved into the code, an empty diff or a bad commit', () => {
    git('checkout', '-q', '--detach', 'base');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    git('mv', 'README.md', 'src/README.md');
    git('commit', '-q', '-m', 'move');
    expect(spawnSync(BASH!, [SCRIPT, 'base', 'HEAD'], { cwd: repo }).status).not.toBe(0);
    expect(verdict([])).not.toBe(0);
    expect(verdict(['docs/a.md'], 'no-such-ref')).not.toBe(0);
  });
});

describe('ci.yml', () => {
  const ci = read('.github/workflows/ci.yml');

  it('cancels a PR run only for a newer push to that PR; main runs each get a group of their own', () => {
    expect(ci).toMatch(/group: ci-\$\{\{ github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| github\.run_id \}\}/);
    expect(ci).toMatch(/cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' && github\.event\.action == 'synchronize' \}\}/);
  });

  it('builds pull requests on hosted machines without write access or stored credentials', () => {
    expect(ci).toContain('runs-on: ubuntu-latest');
    expect(ci).toMatch(/^permissions:\n  contents: read\n\n/m);
    expect(ci).toContain('persist-credentials: false');
    expect(ci).not.toMatch(/CI_RUNNER|self-hosted|pull_request_target|secrets\.|: write/);
    expect(ci.indexOf('run: node scripts/health/leak-check.mjs')).toBeGreaterThan(0);
    expect(ci.indexOf('run: node scripts/health/leak-check.mjs')).toBeLessThan(ci.indexOf('Docs only?'));
  });

  it('keeps a check for docs-only changes and gates all the work steps', () => {
    expect(ci).not.toMatch(/paths-ignore/);
    const lines = ci.split('\n').map((l) => l.trim());
    const actions = lines.filter((l) => l.startsWith('- uses: '));
    expect(actions).toHaveLength(2);
    expect(actions[0]).toMatch(/actions\/checkout@[a-f0-9]{40} /);
    expect(actions[1]).toMatch(/actions\/setup-node@[a-f0-9]{40} /);
    const work = lines.filter((l) => /^- (run|uses): /.test(l) && !l.includes('actions/checkout'));
    expect(work).toEqual([
      actions[1],
      '- run: npm ci',
      '- run: npm run typecheck',
      '- run: npm test',
      '- run: npm run build',
      '- run: npm run notices:check',
      '- run: npm run schema:check',
    ]);
    for (const step of work) expect(lines[lines.indexOf(step) + 1], step).toBe("if: steps.scope.outputs.docs != 'true'");
    expect(ci).toContain('fetch-depth: 0');
  });

  describe.skipIf(!BASH)('the Docs only? step on a PR merge commit', { timeout: 60_000 }, () => {
    const step = /- name: Docs only\?[\s\S]*?run: \|\n([\s\S]*?)\n\n/.exec(ci)![1].replace(/^ {10}/gm, '');
    let repo = '';
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (file: string, msg: string) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), `${msg}\n`);
      git('add', '-A');
      git('commit', '-q', '-m', msg);
      return git('rev-parse', 'HEAD');
    };
    /** Base on main, PR head on a branch, then GitHub's merge commit checked out: the step's output. */
    const scope = (withScript: boolean, prFile: string, headSha?: string) => {
      repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-scope-'));
      try {
        git('init', '-q', '-b', 'main');
        git('config', 'user.email', 't@t');
        git('config', 'user.name', 't');
        if (withScript) {
          fs.mkdirSync(path.join(repo, 'scripts/health'), { recursive: true });
          fs.copyFileSync(path.join(ROOT, 'scripts/health/docs-only.sh'), path.join(repo, 'scripts/health/docs-only.sh'));
        }
        commit('README.md', 'base');
        git('checkout', '-q', '-b', 'pr');
        const head = commit(prFile, 'pr');
        git('checkout', '-q', 'main');
        commit('docs/other.md', 'main moved on');
        git('merge', '-q', '--no-ff', '-m', 'merge', 'pr');
        const out = path.join(repo, 'out.txt');
        fs.writeFileSync(out, '');
        const r = spawnSync(BASH!, ['-eo', 'pipefail', '-c', step], {
          cwd: repo,
          env: { ...process.env, HEAD_SHA: headSha ?? head, GITHUB_OUTPUT: out, RUNNER_TEMP: repo },
        });
        expect(r.status, String(r.stderr)).toBe(0);
        return fs.readFileSync(out, 'utf8');
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    };

    it('skips the work for a docs-only PR, using the base commit copy of the script', () => {
      expect(scope(true, 'docs/plan.md')).toBe('docs=true\n');
    });

    it('runs everything for code, for a base without the script, or for a merge commit of another head', () => {
      expect(scope(true, 'src/a.ts')).toBe('');
      expect(scope(false, 'docs/plan.md')).toBe('');
      expect(scope(true, 'docs/plan.md', '0'.repeat(40))).toBe('');
    });
  });
});
