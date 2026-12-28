import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCodexDesktopCliPath } from '../src/backgroundRunner.js';
import { createCodexCliResumeDispatcher } from '../src/services/codexDesktopResumeEngine.js';

const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'devdiary cli discovery ')));
  roots.push(root);
  const current = join(root, 'ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
  const legacy = join(root, 'ChatGPT.app/Contents/Resources/codex');
  return { root, current, legacy, configured: join(root, 'configured'), fallback: join(root, 'fallback') };
}
function executable(path: string, body = '#!/bin/sh\nexit 0\n') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, { mode: 0o700 });
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('Codex Desktop executable discovery', () => {
  it('prefers a current Desktop bundle over legacy, configured and fallback binaries', () => {
    const f = fixture();
    for (const p of [f.current, f.legacy, f.configured, f.fallback]) executable(p);
    expect(resolveCodexDesktopCliPath(f.configured, [f.current, f.legacy], [f.fallback])).toBe(f.current);
  });
  it('keeps legacy bundles working when the current layout is absent', () => {
    const f = fixture(); executable(f.legacy); executable(f.configured);
    expect(resolveCodexDesktopCliPath(f.configured, [f.current, f.legacy], [])).toBe(f.legacy);
  });
  it('uses configured then fallback binaries only when no bundle candidate is executable', () => {
    const f = fixture(); executable(f.current); chmodSync(f.current, 0o600);
    mkdirSync(f.legacy); executable(f.configured); executable(f.fallback);
    expect(resolveCodexDesktopCliPath(f.configured, [f.current, f.legacy], [f.fallback])).toBe(f.configured);
    chmodSync(f.configured, 0o600);
    expect(resolveCodexDesktopCliPath(f.configured, [f.current, f.legacy], [f.fallback])).toBe(f.fallback);
  });
  it('rejects missing files, executable directories and dangling links without inventing a command', () => {
    const f = fixture(); mkdirSync(f.legacy, { recursive: true });
    symlinkSync(join(f.root, 'absent'), f.configured);
    expect(resolveCodexDesktopCliPath(f.configured, [f.current, f.legacy], [f.fallback])).toBeUndefined();
    expect(resolveCodexDesktopCliPath(null, [], [])).toBeUndefined();
  });
  it('supports the original injected single bundle path and a valid executable symlink', () => {
    const f = fixture(); executable(f.fallback); symlinkSync(f.fallback, f.configured);
    expect(resolveCodexDesktopCliPath(null, f.configured, [])).toBe(f.configured);
  });
  it('executes the selected path with spaces through the real queue dispatcher and preserves exact argv and store', async () => {
    const f = fixture();
    const thread = '11111111-1111-4111-8111-111111111111';
    const message = '22222222-2222-4222-8222-222222222222';
    executable(f.current, `#!/bin/sh\nprintf '%s\\n' "$@" > "$CODEX_HOME/argv"\nprintf 'Queued message ${message} for thread ${thread}.\\n'\n`);
    const selected = resolveCodexDesktopCliPath(null, [f.current, f.legacy], []);
    expect(selected).toBe(f.current);
    expect(await createCodexCliResumeDispatcher(selected!)(thread, { codexHome: f.root })).toEqual({ accepted: true, code: 'queued' });
    expect(readFileSync(join(f.root, 'argv'), 'utf8')).toBe(`queue\n--thread\n${thread}\n--message\n繼續\n`);
  });
});
