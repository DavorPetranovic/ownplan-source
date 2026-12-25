import fs from 'node:fs';

/**
 * A bash to run the repo's shell scripts with. On Windows only Git's own: the
 * `bash` on PATH may be WSL, which sees other paths. Null when there is none.
 */
const FOUND = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
export const BASH: string | null = fs.existsSync(FOUND) ? FOUND : null;
