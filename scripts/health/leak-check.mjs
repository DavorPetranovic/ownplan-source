// Inspect staged blobs, including files added with git add -f. Report names and
// categories only. Review project provenance separately before publishing.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const paths = git('ls-files', '-z').split('\0').filter(Boolean);
const local = /(^|\/)(?:\.agent-knowledge|\.claude|\.codex|\.wrangler|dev-saves|veg-packs|heldout|CLAUDE\.md)(?:\/|$)/i;
const credentials = /(^|\/)(?:\.env|\.dev\.vars)(?:\..*)?$|\.(?:key|p12|pfx|pem)$/i;
const projects = /(^|\/)save-\d+\.json$|\.(?:pln|pla|ifc|dwg|dxf|rvt|glb|fbx|sqlite|zip)$/i;
const examples = new Set(['src/state/dxf/example/SURVEY.dxf', 'src/state/dxf/example/floor-plan.dxf']);
const report = (file, issue) => {
  console.error('%s — %s', JSON.stringify(file), issue);
  process.exitCode = 1;
};
for (const file of paths) {
  if (local.test(file)) report(file, 'local files');
  if (credentials.test(file) && !file.endsWith('.example')) report(file, 'credential file');
  if (projects.test(file) && !examples.has(file)) report(file, 'review project or asset provenance');
}

// Git uses extended regular expressions here. Keep the check independent of npm ci.
const patterns = [
  '-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----',
  '(gh[pousr]_|github_pat_|npm_|sk-ant-|sk-proj-|xox[baprs]-)[a-zA-Z0-9_-]{24,}',
  '(AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}',
  'https?://[^/[:space:]:@]+:[^/[:space:]@]+@',
  '(AUTH_SECRET|AGENT_TOKEN|ANTHROPIC_API_KEY|CLOUDFLARE_API_TOKEN)["\']?[[:space:]]*[:=][[:space:]]*["\']?[a-zA-Z0-9_+/=-]{20,}',
  '[A-Za-z]:[/\\\\]+Users[/\\\\]+[^/\\\\[:space:]]+[/\\\\]|[/]Users[/][^/[:space:]]+/',
];
try {
  const hits = git('grep', '--cached', '-IlzE', ...patterns.flatMap((p) => ['-e', p]), '--');
  for (const file of hits.split('\0').filter(Boolean)) report(file, 'possible credential or personal path');
} catch (err) {
  if (err.status !== 1) throw err; // git grep exits 1 for no matches
}
if (paths.length === 0) throw new Error('No staged files to check');
if (!process.exitCode) console.log('Leak check passed for %d tracked files.', paths.length);
