import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileKey } from '../src/services/repoIdentity.mjs';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'edited-files-')));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'pipe' });
function repo(dir: string) {
  mkdirSync(join(dir, 'src'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main'); writeFileSync(join(dir, 'src/index.ts'), '1'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const main = repo(join(base, 'main'));
git(main, 'worktree', 'add', '-q', join(base, 'wt'), '-b', 'topic');
const lib = repo(join(base, 'lib'));
git(main, 'submodule', 'add', '-q', lib, 'sub');
const nested = repo(join(main, 'vendor', 'nested'));
const outside = join(base, 'plain'); mkdirSync(outside);

const date = '2026-12-12T12:00:00.000Z';
function files(kind: 'claude' | 'codex', rows: unknown[]) {
  const file = join(base, `${Math.random()}.jsonl`);
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n'));
  const out = spawnSync(process.execPath, [resolve(`src/services/${kind}TurnWorker.mjs`), file, '100000', '2026-01-01T00:00:00Z', JSON.stringify([main])], { encoding: 'utf8' });
  return JSON.parse(out.stdout).turns[0].edited_files as Record<string, string> | null;
}
const ask = { type: 'user', sessionId: 's', uuid: 'u', timestamp: date, message: { role: 'user', content: 'work' } };
const claudeEdit = (path: string, cwd = main) => files('claude', [ask, { type: 'assistant', sessionId: 's', timestamp: date, cwd, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Edit', input: { file_path: path } }] } }]);
const codexEdit = (paths: string[], cwd: string) => files('codex', [
  { timestamp: date, type: 'session_meta', payload: { id: 'c', cwd } },
  { timestamp: date, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', text: 'work' } } },
  { timestamp: date, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', changes: Object.fromEntries(paths.map(p => [p, {}])) } } }]);
const key = (identity: string, path = 'src/index.ts') => fileKey(identity, path);

describe('edited file records', () => {
  it('counts a linked worktree as its main repository', () => {
    expect(claudeEdit(join(base, 'wt/src/index.ts'))).toEqual({ [key(main)]: date });
    expect(claudeEdit(join(main, 'src/index.ts'))).toEqual({ [key(main)]: date });
  });
  it('keeps a submodule and a nested repository as their own repositories', () => {
    expect(claudeEdit(join(main, 'sub/src/index.ts'))).toEqual({ [key(join(main, 'sub'))]: date });
    expect(claudeEdit(join(nested, 'src/index.ts'))).toEqual({ [key(nested)]: date });
    expect(key(join(main, 'sub'))).not.toBe(key(main));
  });
  it('resolves a Codex relative path against its working directory', () => {
    expect(codexEdit(['src/index.ts'], join(base, 'wt'))).toEqual({ [key(main)]: date });
    expect(codexEdit(['src/index.ts'], 'relative/dir')).toBeNull();
  });
  it('marks the record unreadable when a code file has no repository or a masked path', () => {
    expect(claudeEdit(join(outside, 'a.ts'))).toBeNull();
    expect(claudeEdit('src/a.ts', 'not-absolute')).toBeNull();
    expect(claudeEdit(join(main, `src/sk-${'a'.repeat(30)}.ts`))).toBeNull();
  });
  it('stores an empty record for documentation only or no edits', () => {
    expect(claudeEdit(join(outside, 'notes.md'))).toEqual({});
    expect(codexEdit(['docs/a.ts', 'openspec/x.ts'], main)).toEqual({});
    expect(files('claude', [ask])).toEqual({});
  });
});
