import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

/**
 * A linked worktree has a `.git` *file* pointing at `<main>/.git/worktrees/<name>`.
 * Submodules also use a `.git` file, but point into `.git/modules/`.
 * Returns `<main>` for a linked worktree, otherwise null.
 */
export function mainRepositoryRoot(path: string): string | null {
  try {
    const pointer = join(path, '.git');
    if (!statSync(pointer).isFile()) return null;
    const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(pointer, 'utf8'))?.[1];
    if (!gitDir) return null;
    const registry = dirname(resolve(path, gitDir));
    return registry.endsWith(`${sep}.git${sep}worktrees`) ? dirname(dirname(registry)) : null;
  } catch {
    return null;
  }
}

export function isLinkedWorktree(path: string): boolean {
  return mainRepositoryRoot(path) !== null;
}

/** Working directories of every linked worktree the repository at `repoRoot` still has on record. */
export function linkedWorktreePaths(repoRoot: string): string[] {
  const registry = join(repoRoot, '.git', 'worktrees');
  let names: string[];
  try {
    names = readdirSync(registry);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    try {
      const gitFile = readFileSync(join(registry, name, 'gitdir'), 'utf8').trim();
      return gitFile ? [dirname(resolve(registry, name, gitFile))] : [];
    } catch {
      return [];
    }
  });
}
