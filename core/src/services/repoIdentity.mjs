// Which repository a file belongs to, the same way for edits and for commits.
// A linked worktree counts as its main repository: its git directory names a
// common directory (`commondir`, what `git rev-parse --git-common-dir` reports),
// and the main top level is the folder holding that common directory. Any other
// checkout whose `.git` is a file, such as a submodule, is its own repository.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const tops = new Map();

/** The real path of the repository identity for a checkout top level, or null. */
function identityOf(top) {
  const dotGit = join(top, '.git');
  try {
    const stat = statSync(dotGit);
    if (stat.isDirectory()) return realpathSync(top);
    if (!stat.isFile()) return null;
    const line = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!line) return null;
    const gitDir = resolve(top, line[1]);
    let common;
    try { common = readFileSync(join(gitDir, 'commondir'), 'utf8').trim(); } catch { return realpathSync(top); }
    if (!common) return null;
    return realpathSync(dirname(resolve(gitDir, common)));
  } catch { return null; }
}

/** The closest checkout top level at or above a directory, with its identity. */
export function checkoutOf(dir) {
  if (!isAbsolute(dir)) return null;
  let current = resolve(dir);
  const seen = [];
  for (;;) {
    if (tops.has(current)) { const found = tops.get(current); for (const d of seen) tops.set(d, found); return found; }
    seen.push(current);
    let found = null;
    try { statSync(join(current, '.git')); found = undefined; } catch {}
    if (found === undefined) {
      const identity = identityOf(current);
      const result = identity ? { top: current, identity } : null;
      for (const d of seen) tops.set(d, result);
      return result;
    }
    const parent = dirname(current);
    if (parent === current) { for (const d of seen) tops.set(d, null); return null; }
    current = parent;
  }
}

export const fileKey = (identity, path) => createHash('sha256').update(`${identity}\0${path}`).digest('hex');

/** Repository identity and the path relative to its top level, or null when unknown. */
export function locateFile(file, cwd) {
  const p = String(file).replaceAll('\\', '/');
  const absolute = isAbsolute(p) ? resolve(p) : typeof cwd === 'string' && isAbsolute(cwd) ? resolve(cwd, p) : null;
  if (!absolute) return null;
  const checkout = checkoutOf(dirname(absolute));
  if (!checkout) return null;
  const path = relative(checkout.top, absolute).split(sep).join('/');
  if (!path || path.startsWith('../') || path === '..' || isAbsolute(path)) return null;
  return { identity: checkout.identity, path };
}
