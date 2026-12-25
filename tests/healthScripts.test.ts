/**
 * Health scripts (scripts/health): the bundle size limit.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');

describe('bundle-check.mjs', () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/blocks/bundle-baseline.json'), 'utf8')) as { index: number };
  const check = (bytes: number) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-'));
    try {
      fs.mkdirSync(path.join(dir, 'assets'));
      fs.writeFileSync(path.join(dir, 'index.html'), '<script src="/assets/index-abc123.js"></script>');
      fs.writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), randomBytes(bytes)); // random: gzip keeps the size
      fs.writeFileSync(path.join(dir, 'assets', 'index-stale.js'), randomBytes(bytes * 2));
      execFileSync(process.execPath, ['scripts/health/bundle-check.mjs', dir], { cwd: ROOT, stdio: 'pipe' });
      return true;
    } catch {
      return false;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('passes at the baseline and fails more than 5 % over it', () => {
    expect(check(baseline.index)).toBe(true);
    expect(check(Math.round(baseline.index * 1.06))).toBe(false);
  });
});
