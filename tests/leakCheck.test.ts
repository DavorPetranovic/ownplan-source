import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it('checks the Git index even if a sensitive file is edited after staging, without printing the secret', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ownplan-check-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd });
  const check = () => spawnSync(process.execPath, [path.resolve('scripts/health/leak-check.mjs')], { cwd, encoding: 'utf8' });
  try {
    git('init', '-q');
    fs.writeFileSync(path.join(cwd, 'README.md'), 'Use a private AGENT_TOKEN');
    git('add', 'README.md');
    expect(check().status).toBe(0);
    const token = 'x'.repeat(32);
    fs.writeFileSync(path.join(cwd, 'README.md'), "AGENT_TOKEN='" + token + "'");
    fs.writeFileSync(path.join(cwd, '.dev.vars.preview'), '');
    fs.writeFileSync(path.join(cwd, 'house.ifc'), '');
    git('add', '-f', '.');
    fs.writeFileSync(path.join(cwd, 'README.md'), 'redacted');
    const result = check();
    expect(result.status).toBe(1);
    for (const file of ['README.md', '.dev.vars.preview', 'house.ifc']) expect(result.stderr).toContain(file);
    expect(result.stderr + result.stdout).not.toContain(token);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
