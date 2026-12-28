import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { DiaryAgentAuthError, DiaryAgentQuotaError, DiaryAgentTimeoutError } from '../src/services/diaryAgent.js';
import { createServer } from 'node:net';
import { buildIsolationProfile, buildIsolationProbeProfile, IsolationUnavailable, resolveNativeCodex, TEMPLATE } from '../src/services/codexIsolation.js';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawnSync: vi.fn(original.spawnSync) };
});

const roots: string[] = [];
function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'isolation-test-'));
  roots.push(path);
  return realpathSync(path);
}
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
function macho(path: string): void { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, Buffer.from([0xcf, 0xfa, 0xed, 0xfe])); }
function fixture() {
  const dir = root();
  const homeDir = join(dir, 'home.name'), codexHome = join(dir, 'codex.home'), tempDir = join(dir, 'tmp');
  const packageDir = join(dir, 'package'), binary = join(packageDir, 'bin', 'codex');
  for (const path of [homeDir, codexHome, tempDir]) mkdirSync(path);
  macho(binary);
  return { dir, homeDir, codexHome, tempDir, packageDir, binary };
}
const uncomment = (s: string) => s.split('\n').filter((line) => !line.trimStart().startsWith(';')).join('\n');

describe('native Codex resolution', () => {
  it.each(['bin', 'codex'])('resolves the npm launcher and %s vendor layout', (vendorDir) => {
    const dir = root(); const launcher = join(dir, 'bin/codex.js');
    const binary = join(dir, `node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/${vendorDir}/codex`);
    mkdirSync(dirname(launcher)); writeFileSync(launcher, '#!/usr/bin/env node\n'); macho(binary);
    expect(resolveNativeCodex(launcher)).toEqual({ binary, packageDir: dir });
  });
  it('uses the sibling platform package as the readable package', () => {
    const dir = root(), packageDir = join(dir, '@openai/codex'), launcher = join(packageDir, 'bin/codex.js');
    const platform = join(dir, '@openai/codex-darwin-arm64');
    const binary = join(platform, 'vendor/aarch64-apple-darwin/codex/codex');
    mkdirSync(dirname(launcher), { recursive: true }); writeFileSync(launcher, '#!/usr/bin/env node\n'); macho(binary);
    expect(resolveNativeCodex(launcher)).toEqual({ binary, packageDir: platform });
  });
  it('chooses the nearest app bundle', () => {
    const dir = root(), bundle = join(dir, 'Outer.app/Contents/Inner.app');
    const binary = join(bundle, 'Contents/MacOS/codex'); macho(binary);
    expect(resolveNativeCodex(binary)).toEqual({ binary, packageDir: bundle });
  });
  it('accepts a standalone Mach-O without granting its parent directory', () => {
    const binary = join(root(), 'codex'); macho(binary);
    expect(resolveNativeCodex(binary)).toEqual({ binary, packageDir: null });
  });
  it('rejects a launcher without a native binary', () => {
    const launcher = join(root(), 'codex.js'); writeFileSync(launcher, '#!/usr/bin/env node\n');
    expect(resolveNativeCodex(launcher)).toBeNull();
  });
});

describe('sandbox profile', () => {
  it('matches the prototype after substitution, ignoring comments', () => {
    const f = fixture();
    const prototype = readFileSync(resolve(process.cwd(), '../openspec/changes/archive/2026-12-28-unify-project-progress-tab/codex-isolation-prototype.sb'), 'utf8');
    const values: Record<string, string> = { CODEX_BINARY: f.binary, CODEX_PACKAGE: f.packageDir, CODEX_HOME: f.codexHome, HOME: f.homeDir, TEMP_DIR: f.tempDir, CODEX_HOME_REGEX: f.codexHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
    const expected = prototype.replace(/@([A-Z_]+)@/g, (_, key: string) => values[key] ?? '');
    expect(uncomment(buildIsolationProfile(f))).toBe(uncomment(expected));
    expect(uncomment(TEMPLATE)).toBe(uncomment(prototype));
  });
  it('adds only bash and cat execution to the probe profile', () => {
    const f = fixture();
    expect(buildIsolationProbeProfile(f)).toBe(buildIsolationProfile(f) +
      '(allow process-exec (literal "/bin/bash") (literal "/bin/cat"))\n');
  });
  it('resolves symlinks and escapes regex metacharacters', () => {
    const f = fixture(), alias = join(f.dir, 'alias'); symlinkSync(f.codexHome, alias);
    const rules = buildIsolationProfile({ ...f, codexHome: alias, packageDir: null });
    expect(rules).toContain(f.codexHome.replace('.', '\\.') + '/\\.auth-');
    expect(rules).not.toContain(`(subpath "${f.dir}")`);
  });
  it('rejects unsafe path characters even after resolving symlinks', () => {
    const f = fixture(), bad = join(f.dir, 'bad"path'); mkdirSync(bad);
    expect(() => buildIsolationProfile({ ...f, codexHome: bad })).toThrow(IsolationUnavailable);
  });
  it.each(['homeDir', 'codexHome', 'packageDir'] as const)('rejects tempDir equal to, inside, or containing %s', (key) => {
    const f = fixture(), target = f[key], child = join(target, 'child'); mkdirSync(child);
    for (const tempDir of [target, child, f.dir]) expect(() => buildIsolationProfile({ ...f, tempDir })).toThrow(IsolationUnavailable);
  });
  it('rejects tempDir overlapping a standalone binary directory', () => {
    const f = fixture();
    for (const tempDir of [dirname(f.binary), f.packageDir, f.dir]) expect(() => buildIsolationProfile({ ...f, packageDir: null, tempDir })).toThrow(IsolationUnavailable);
  });
  it('rejects binary or package in codexHome', () => {
    const f = fixture(), binary = join(f.codexHome, 'bin/codex'); macho(binary);
    expect(() => buildIsolationProfile({ ...f, binary, packageDir: null })).toThrow(IsolationUnavailable);
    expect(() => buildIsolationProfile({ ...f, packageDir: f.codexHome })).toThrow(IsolationUnavailable);
    expect(() => buildIsolationProfile({ ...f, packageDir: f.dir })).toThrow(IsolationUnavailable);
  });
  it('rejects a package containing HOME', () => {
    const f = fixture(); expect(() => buildIsolationProfile({ ...f, packageDir: f.dir })).toThrow(IsolationUnavailable);
  });
  it('opens exactly the requested loopback port after the deny', () => {
    const f = fixture(), regular = buildIsolationProfile(f), port = buildIsolationProfile({ ...f, loopbackPort: 32123 });
    const rule = '(allow network-outbound (remote ip "localhost:32123"))\n';
    expect(port.replace(rule, '')).toBe(regular);
    expect(port.indexOf(rule)).toBeGreaterThan(port.indexOf('(deny network-outbound (remote ip "localhost:*"))'));
  });
  it.each([0, 1023, 65536, 3.5, NaN, Infinity])('rejects invalid port %s', (loopbackPort) => {
    expect(() => buildIsolationProfile({ ...fixture(), loopbackPort })).toThrow(IsolationUnavailable);
  });
});

describe('isolation verification', () => {
  function setup() {
    const f = fixture(); let token = '', fake = '';
    const deps = {
      launcherPath: f.binary, codexHome: f.codexHome, homeDir: f.homeDir, devdiaryVersion: '1',
      sandboxExecPath: f.binary, managedPaths: [] as string[], macosVersionImpl: () => '14', codexVersionImpl: () => 'codex 1',
      serverImpl: async (tokens: { id_token: string; access_token: string; refresh_token: string }) => { token = tokens.refresh_token; return { port: 23456, close: async () => {} }; },
      probeImpl: async (_profile: string, program: string, args: string[]) => {
        if (program === '/bin/bash' && args[0] === '-c') return args[1]?.includes('CONTROL')
          ? { status: 0, stderr: '', stdout: '' } : { status: 1, stderr: 'Operation not permitted', stdout: '' };
        return { status: 71, stderr: `sandbox-exec: execvp() of '${program}' failed: Operation not permitted`, stdout: '' };
      },
      runImpl: async (options: import('../src/services/codexIsolation.js').IsolatedCodexOptions) => {
        if (options.loopbackPort) { fake = options.codexHome; const path = join(fake, 'auth.json');
          const auth = JSON.parse(readFileSync(path, 'utf8')); auth.tokens.refresh_token = token; writeFileSync(path, JSON.stringify(auth)); return ''; }
        return 'OK';
      },
    };
    return { f, deps, get fake() { return fake; } };
  }
  it('uses three non-empty JWT segments for both fake logins', async () => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup();
    const tokens: string[] = []; const originalServer = t.deps.serverImpl, originalRun = t.deps.runImpl;
    t.deps.serverImpl = async (fresh) => { tokens.push(fresh.id_token, fresh.access_token); return originalServer(fresh); };
    t.deps.runImpl = async (options) => {
      if (options.loopbackPort) { const old = JSON.parse(readFileSync(join(options.codexHome, 'auth.json'), 'utf8')).tokens; tokens.push(old.id_token, old.access_token); }
      return originalRun(options);
    };
    expect((await checkCodexIsolation(t.deps)).verified).toBe(true);
    expect(tokens).toHaveLength(4);
    for (const token of tokens) expect(token.split('.')).toEqual([expect.stringMatching(/.+/), expect.stringMatching(/.+/), expect.stringMatching(/.+/)]);
  });
  it('renews a fake login through the local token server before the verification call', async () => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup();
    const homes: string[] = [];
    const runImpl = async (options: import('../src/services/codexIsolation.js').IsolatedCodexOptions) => {
      homes.push(options.codexHome);
      if (!options.loopbackPort) return 'OK';
      expect(options.codexHome).not.toBe(t.f.codexHome);
      const authPath = join(options.codexHome, 'auth.json');
      const old = JSON.parse(readFileSync(authPath, 'utf8'));
      expect(old.tokens.account_id).toBe('fake-account');
      const response = await fetch(options.refreshTokenUrl!, { method: 'POST', body: 'fake-refresh-request' });
      expect(response.status).toBe(200);
      const tokens = await response.json() as { refresh_token: string };
      expect(tokens.refresh_token).not.toBe(old.tokens.refresh_token);
      old.tokens = { ...old.tokens, ...tokens }; writeFileSync(authPath, JSON.stringify(old));
      return '';
    };
    const result = await checkCodexIsolation({ ...t.deps, serverImpl: undefined, runImpl });
    expect(result.verified).toBe(true);
    expect(homes).toHaveLength(2); expect(homes[1]).toBe(t.f.codexHome);
    expect(existsSync(dirname(homes[0]!))).toBe(false);
  });
  it('uses a safe environment and empty input for version commands and default probes', async () => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup();
    const calls: Array<{ path: string; args: string[]; options: any }> = [];
    const mock = vi.mocked(spawnSync);
    mock.mockImplementation(((path: string, args: string[], options: any) => {
      calls.push({ path, args, options });
      if (args[0] === '-p' && args[2] === '/bin/bash' && args[3] === '-c') return { status: args[4]?.includes('CONTROL') ? 0 : 1, stderr: 'Operation not permitted', stdout: '' };
      if (args[0] === '-p' && args[2] && ['/bin/bash', '/bin/sh', '/bin/cat'].includes(args[2])) return { status: 71, stderr: `sandbox-exec: execvp() of '${args[2]}' failed: Operation not permitted`, stdout: '' };
      return { status: 0, stderr: '', stdout: 'version' };
    }) as typeof spawnSync);
    try {
      const result = await checkCodexIsolation({ ...t.deps, env: { PATH: '/usr/bin', ARBITRARY_PARENT_VALUE: 'private' }, probeImpl: undefined, codexVersionImpl: undefined, macosVersionImpl: undefined });
      expect(result.verified).toBe(true);
      expect(calls).toHaveLength(9);
      for (const call of calls) {
        expect(call.options.input).toBe('');
        expect(call.options.env.ARBITRARY_PARENT_VALUE).toBeUndefined();
        expect(call.options.env.CODEX_HOME).toBeTruthy();
        expect(call.options.env.TMPDIR).toBeTruthy();
        expect(call.options.env.CODEX_SQLITE_HOME).toBe(call.options.env.TMPDIR);
        expect(call.options.env.CODEX_HOME === call.options.env.TMPDIR || dirname(call.options.env.CODEX_HOME) === dirname(call.options.env.TMPDIR)).toBe(true);
      }
    } finally { mock.mockReset(); mock.mockImplementation((await vi.importActual<typeof import('node:child_process')>('node:child_process')).spawnSync); }
  });
  it('verifies, cleans fake data, and invalidates a replaced binary', async () => {
    const { checkCodexIsolation, isolationCheckStillValid } = await import('../src/services/codexIsolation.js'); const t = setup();
    const result = await checkCodexIsolation(t.deps); expect(result.verified).toBe(true);
    if (!result.verified) return;
    expect(t.fake).not.toBe(t.f.codexHome); expect(existsSync(dirname(t.fake))).toBe(false);
    expect(isolationCheckStillValid(result.tool_check, t.deps)).toBe(true);
    writeFileSync(t.f.binary, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1]));
    expect(isolationCheckStillValid(result.tool_check, t.deps)).toBe(false);
  });
  it.each(['sandbox', 'launcher', 'managed', 'provider', 'providers', 'quoted', 'unreadable'])('rejects precondition %s', async (kind) => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup();
    if (kind === 'sandbox') t.deps.sandboxExecPath = join(t.f.dir, 'missing');
    if (kind === 'launcher') t.deps.launcherPath = join(t.f.dir, 'missing');
    if (kind === 'managed') { const p = join(t.f.dir, 'managed'); writeFileSync(p, ''); t.deps.managedPaths = [p]; }
    if (kind === 'provider') writeFileSync(join(t.f.codexHome, 'config.toml'), 'model_provider = "x"');
    if (kind === 'providers') writeFileSync(join(t.f.codexHome, 'config.toml'), '[model_providers.x]');
    if (kind === 'quoted') writeFileSync(join(t.f.codexHome, 'config.toml'), '"model_provider" = "x"');
    if (kind === 'unreadable') mkdirSync(join(t.f.codexHome, 'config.toml'));
    expect((await checkCodexIsolation(t.deps)).verified).toBe(false);
  });
  it('rejects a renewal that was not saved and removes fake data', async () => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup(); let fake = '';
    t.deps.runImpl = async (options) => { fake = options.codexHome; return ''; };
    expect((await checkCodexIsolation(t.deps)).verified).toBe(false); expect(fake).not.toBe(t.f.codexHome); expect(existsSync(dirname(fake))).toBe(false);
  });
  it('does not use the real login when renewal writes an unexpected temporary name', async () => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup();
    const realAuth = join(t.f.codexHome, 'auth.json'); writeFileSync(realAuth, '{"fake":"original"}');
    const homes: string[] = [];
    t.deps.runImpl = async (options) => {
      homes.push(options.codexHome);
      writeFileSync(join(options.codexHome, '.unexpected-login-name'), '{"fake":"renewal"}');
      return '';
    };
    expect(await checkCodexIsolation(t.deps)).toMatchObject({ verified: false, reason: 'isolation_renewal' });
    expect(homes).toHaveLength(1); expect(homes[0]).not.toBe(t.f.codexHome);
    expect(readFileSync(realAuth, 'utf8')).toBe('{"fake":"original"}');
    expect(existsSync(dirname(homes[0]!))).toBe(false);
  });
  it.each(['control', 'syntax', 'allowed'])('rejects probe %s', async (kind) => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup(); const original = t.deps.probeImpl;
    t.deps.probeImpl = async (profile, program, args) => {
      if (kind === 'control' && args[1]?.includes('CONTROL')) return { status: 1, stderr: '', stdout: '' };
      if (kind === 'syntax' && args[0] !== '-c') return { status: 65, stderr: 'syntax', stdout: '' };
      if (kind === 'allowed' && args[0] !== '-c') return { status: 0, stderr: '', stdout: '' };
      return original(profile, program, args);
    };
    expect((await checkCodexIsolation(t.deps)).verified).toBe(false);
  });
  it('removes probe directories and invalidates changed versions and preconditions', async () => {
    const { checkCodexIsolation, isolationCheckStillValid } = await import('../src/services/codexIsolation.js'); const t = setup(); const original = t.deps.probeImpl; let probeRoot = '';
    t.deps.probeImpl = async (profile, program, args) => { const match = profile.match(/\/[^"\s]*devdiary-probe-[^/"\s]+/); if (match) probeRoot = match[0]; return original(profile, program, args); };
    const result = await checkCodexIsolation(t.deps); expect(result.verified).toBe(true); expect(probeRoot).not.toBe(''); expect(existsSync(probeRoot)).toBe(false);
    if (!result.verified) return;
    expect(isolationCheckStillValid(result.tool_check, { ...t.deps, macosVersionImpl: () => 'different' })).toBe(false);
    expect(isolationCheckStillValid(result.tool_check, { ...t.deps, codexVersionImpl: () => 'different' })).toBe(false);
    expect(isolationCheckStillValid(result.tool_check, { ...t.deps, devdiaryVersion: 'different' })).toBe(false);
    expect(isolationCheckStillValid({ ...result.tool_check, rules_sha256: 'outdated-fake-rules' }, t.deps)).toBe(false);
    writeFileSync(join(t.f.codexHome, 'config.toml'), 'model_provider = "x"');
    expect(isolationCheckStillValid(result.tool_check, t.deps)).toBe(false);
  });
  it('returns the tool-call failure code', async () => {
    const { checkCodexIsolation, IsolationToolCallError } = await import('../src/services/codexIsolation.js'); const t = setup(); const original = t.deps.runImpl;
    t.deps.runImpl = async (options) => { if (options.loopbackPort) return original(options); throw new IsolationToolCallError(); };
    expect(await checkCodexIsolation(t.deps)).toMatchObject({ verified: false, reason: 'isolation_tool_call' });
  });
  it('rethrows the caller abort reason and removes fake data', async () => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup(); const controller = new AbortController(); let fake = '';
    t.deps.runImpl = async (options) => { fake = options.codexHome; controller.abort('cancelled'); throw new Error('stopped'); };
    await expect(checkCodexIsolation({ ...t.deps, signal: controller.signal })).rejects.toBe('cancelled');
    expect(existsSync(dirname(fake))).toBe(false);
  });
  it('kills the renewal child on abort and removes both temporary homes', async () => {
    const { checkCodexIsolation, runIsolatedCodex } = await import('../src/services/codexIsolation.js');
    const t = setup(), child = new FakeChild(), controller = new AbortController();
    let fakeHome = '', workDir = '';
    let ready!: () => void; const started = new Promise<void>(resolve => { ready = resolve; });
    const running = checkCodexIsolation({ ...t.deps, signal: controller.signal, runImpl: options => {
      fakeHome = options.codexHome;
      expect(existsSync(join(fakeHome, 'auth.json'))).toBe(true);
      return runIsolatedCodex({ ...options, spawnImpl: (_cmd, _args, spawnOptions) => {
        workDir = spawnOptions.cwd as string; ready(); return child as unknown as ChildProcessWithoutNullStreams;
      } });
    } });
    const rejected = expect(running).rejects.toBe('cancelled');
    await started; controller.abort('cancelled');
    expect(child.signals).toContain('SIGTERM'); child.close(null);
    await rejected;
    expect(existsSync(dirname(fakeHome))).toBe(false);
    expect(existsSync(workDir)).toBe(false);
  });
  it.each([[DiaryAgentAuthError, 'auth'], [DiaryAgentQuotaError, 'quota'], [DiaryAgentTimeoutError, 'timeout'], [Error, 'failed']] as const)('maps verification errors', async (ErrorType, reason) => {
    const { checkCodexIsolation } = await import('../src/services/codexIsolation.js'); const t = setup(); const original = t.deps.runImpl;
    t.deps.runImpl = async (options) => { if (options.loopbackPort) return original(options); throw new ErrorType('private'); };
    expect(await checkCodexIsolation(t.deps)).toMatchObject({ verified: false, reason: `isolation_${reason}`, tool_check: null });
  });
});

describe.skipIf(process.platform !== 'darwin' || !process.env.DEVDIARY_SANDBOX_TESTS || !process.env.DEVDIARY_CODEX_PATH || !existsSync(process.env.DEVDIARY_CODEX_PATH))('real Codex isolation verification', () => {
  it('checks renewal and sandbox with fake logins only', async () => {
    const { checkCodexIsolation, runIsolatedCodex } = await import('../src/services/codexIsolation.js');
    const f = fixture();
    const result = await checkCodexIsolation({ launcherPath: process.env.DEVDIARY_CODEX_PATH!, codexHome: f.codexHome, homeDir: f.homeDir,
      devdiaryVersion: 'test', runImpl: async (options) => options.loopbackPort ? runIsolatedCodex(options) : 'OK' });
    expect(result).toMatchObject({ verified: true });
  }, 90000);
});

describe.skipIf(process.platform !== 'darwin' || !process.env.DEVDIARY_SANDBOX_TESTS)('real macOS sandbox probes', () => {
  function run(profile: string, program: string, args: string[] = []) {
    return spawnSync('/usr/bin/sandbox-exec', ['-p', profile, program, ...args], { encoding: 'utf8', input: '', timeout: 10000 });
  }
  function refused(result: ReturnType<typeof run>, status: number, stderr: RegExp) {
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(status);
    expect(result.stderr).toMatch(stderr);
  }
  function shell(profile: string, script: string, ...args: string[]) {
    return run(profile, '/bin/bash', ['-c', script, 'probe', ...args]);
  }
  it('allows the control file while denying outside files and sensitive HOME files', () => {
    const f = fixture(), profile = buildIsolationProbeProfile(f);
    const control = join(f.tempDir, 'control'), outside = join(f.dir, 'planted'), created = join(f.dir, 'created');
    const preferences = join(f.homeDir, 'Library/Preferences'), keychains = join(f.homeDir, 'Library/Keychains');
    mkdirSync(preferences, { recursive: true }); mkdirSync(keychains, { recursive: true });
    for (const path of [control, outside, join(preferences, 'test'), join(keychains, 'test')]) writeFileSync(path, 'original');
    const controlResult = shell(profile, 'cat "$1" && printf changed > "$1" && cat "$1"', control);
    expect(controlResult.status).toBe(0);
    expect(controlResult.stdout).toBe('originalchanged');
    for (const path of [outside, join(preferences, 'test'), join(keychains, 'test')]) {
      refused(shell(profile, '/bin/cat "$1"', path), 1, /Operation not permitted/);
      expect(readFileSync(path, 'utf8')).toBe('original');
    }
    refused(shell(profile, 'printf changed > "$1"', outside), 1, /Operation not permitted/);
    expect(readFileSync(outside, 'utf8')).toBe('original');
    refused(shell(profile, 'printf changed > "$1"', created), 1, /Operation not permitted/);
    expect(existsSync(created)).toBe(false);
  });
  it('allows shell and cat only in the probe profile', () => {
    const f = fixture(), regular = buildIsolationProfile(f), probe = buildIsolationProbeProfile(f);
    for (const [program, args] of [['/bin/bash', ['-c', 'exit 0']], ['/bin/cat', ['/dev/null']]] as const) {
      expect(run(probe, program, [...args]).status).toBe(0);
    }
    for (const program of ['/bin/bash', '/bin/sh', '/bin/cat']) {
      const result = run(regular, program);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(71);
      expect(result.stderr).toBe(`sandbox-exec: execvp() of '${program}' failed: Operation not permitted\n`);
    }
  });
  it('allows only auth temporary names in the Codex home', () => {
    const f = fixture(), profile = buildIsolationProbeProfile(f);
    expect(shell(profile, 'printf ok > "$1"', join(f.codexHome, '.auth-abc123')).status).toBe(0);
    refused(shell(profile, 'printf ok > "$1"', join(f.codexHome, '.other-abc')), 1, /Operation not permitted/);
  });
  it('refuses local TCP except the selected port, and refuses Unix sockets', async () => {
    const f = fixture(), server = createServer(), other = createServer(), unix = createServer();
    const listen = (s: ReturnType<typeof createServer>, path?: string) => new Promise<void>((done, reject) => {
      s.once('error', reject); if (path) s.listen(path, done); else s.listen(0, '127.0.0.1', done);
    });
    const socketDir = mkdtempSync('/tmp/dd-sock-');
    roots.push(socketDir);
    const socket = join(socketDir, 's');
    expect(Buffer.byteLength(socket)).toBeLessThan(104);
    try {
      await listen(server); await listen(other); await listen(unix, socket);
      const port = (server.address() as { port: number }).port, otherPort = (other.address() as { port: number }).port;
      const nc = '\n(allow process-exec (literal "/usr/bin/nc"))\n';
      const normal = buildIsolationProbeProfile(f) + nc, allowed = buildIsolationProbeProfile({ ...f, loopbackPort: port }) + nc;
      const tcp = (profile: string, n: number) => run(profile, '/usr/bin/nc', ['-z', '-v', '-w', '2', '127.0.0.1', String(n)]);
      refused(tcp(normal, port), 1, /Operation not permitted/);
      expect(tcp(allowed, port).status).toBe(0);
      refused(tcp(allowed, otherPort), 1, /Operation not permitted/);
      const args = ['-U', '-v', '-w', '1', socket];
      expect(spawnSync('/usr/bin/nc', args, { encoding: 'utf8', input: '', timeout: 10000 }).status).toBe(0);
      // nc prints nothing for a refused Unix socket, so pair it with a control under the same sandbox:
      // adding back only the Unix-socket permission must make the identical command succeed.
      refused(run(allowed, '/usr/bin/nc', args), 1, /^$/);
      expect(run(allowed + '(allow network-outbound (remote unix-socket))\n', '/usr/bin/nc', args).status).toBe(0);
    } finally { server.close(); other.close(); unix.close(); }
  }, 30000);
  it('treats a syntax error as inconclusive rather than a denied executable', () => {
    const result = run('(version 1)\n(this-is-not-a-rule)', '/bin/bash', ['-c', 'exit 0']);
    refused(result, 65, /^sandbox-exec: /);
  });
});

class FakeChild extends EventEmitter {
  stdin = new PassThrough(); stdout = new PassThrough(); stderr = new PassThrough();
  signals: string[] = [];
  kill(signal = 'SIGTERM') { this.signals.push(signal); return true; }
  close(code: number | null = 0) { this.emit('close', code, null); }
}
const line = (event: unknown) => JSON.stringify(event) + '\n';
const message = (text = 'answer') => line({ type: 'item.completed', item: { type: 'agent_message', text } });
const completed = line({ type: 'turn.completed' });
function setupRun() {
  const f = fixture(), child = new FakeChild();
  let args: string[] = [], spawnOptions: SpawnOptionsWithoutStdio | undefined, executable = '';
  const spawnImpl = ((command: string, argv: readonly string[], options: SpawnOptionsWithoutStdio) => {
    executable = command; args = [...argv]; spawnOptions = options; return child as unknown as ChildProcessWithoutNullStreams;
  });
  const options = { launcherPath: f.binary, codexHome: f.codexHome, homeDir: f.homeDir, prompt: 'private prompt', timeoutMs: 10000,
    expectedBinarySha256: createHash('sha256').update(readFileSync(f.binary)).digest('hex'), spawnImpl };
  return { f, child, options, get args() { return args; }, get spawnOptions() { return spawnOptions; }, get executable() { return executable; } };
}

describe('isolated execution', () => {
  it('uses sandbox, safe arguments and environment, stdin and a fresh cleaned directory', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js');
    const t = setupRun(); let input = ''; t.child.stdin.on('data', (b) => { input += b.toString(); });
    const result = runIsolatedCodex({ ...t.options, model: ' GPT-5 ', env: { TMPDIR: '/unsafe', CODEX_REFRESH_TOKEN_URL_OVERRIDE: 'bad' } });
    expect(t.executable).toBe('/usr/bin/sandbox-exec'); expect(t.args.slice(0, 3)).toEqual(['-p', expect.any(String), t.f.binary]);
    expect(t.args).not.toContain(t.options.prompt); expect(t.args).toContain('--ignore-user-config'); expect(t.args).toContain('--ignore-rules');
    expect(t.args.slice(3, 14)).toEqual(['exec', '--sandbox', 'read-only', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--json', '--skip-git-repo-check', '--color', 'never', '--cd']);
    expect(t.args).toContain('web_search="disabled"'); expect(t.args).toContain('approval_policy="never"'); expect(t.args).toContain('project_doc_max_bytes=0');
    const disabled = t.args.flatMap((arg, i) => arg === '--disable' ? [t.args[i + 1]] : []);
    expect(disabled).toEqual(['shell_tool', 'unified_exec', 'shell_snapshot', 'code_mode_host', 'apps', 'plugins', 'remote_plugin', 'plugin_sharing', 'hooks', 'memories', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'in_app_browser', 'computer_use', 'image_generation', 'view_image', 'goals', 'multi_agent', 'multi_agent_v2']);
    expect(t.args.slice(-3)).toEqual(['-m', 'gpt-5', '-']);
    const dir = t.spawnOptions!.cwd as string; expect(existsSync(dir)).toBe(true); expect(statSync(dir).mode & 0o777).toBe(0o700); expect(t.args[t.args.indexOf('--cd') + 1]).toBe(dir);
    expect(t.spawnOptions!.shell).toBe(false); expect(t.spawnOptions!.env!.TMPDIR).toBe(dir); expect(t.spawnOptions!.env!.CODEX_SQLITE_HOME).toBe(dir);
    expect(Object.values(t.spawnOptions!.env!).join(' ')).not.toContain(t.options.prompt); expect(t.spawnOptions!.env!.CODEX_HOME).toBe(t.f.codexHome); expect(t.spawnOptions!.env!.CODEX_REFRESH_TOKEN_URL_OVERRIDE).toBeUndefined();
    expect(input).toBe(t.options.prompt); t.child.stdout.write(message('first') + message('last') + completed); t.child.close();
    await expect(result).resolves.toBe('last'); expect(existsSync(dir)).toBe(false);
    const u = setupRun(); const next = runIsolatedCodex(u.options); expect(u.spawnOptions!.cwd).not.toBe(dir); u.child.stdout.write(message() + completed); u.child.close(); await next;
  });
  it('reads only the top-level model and respects an explicit model', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js');
    for (const [config, model, expected] of [['model = "GPT-4.1"\n[profile]\nmodel = "other"', undefined, 'gpt-4.1'], ['[profile]\nmodel = "other"', undefined, null], ['model = "config"', 'chosen', 'chosen'], ['model = "config"', null, null]] as const) {
      const t = setupRun(); writeFileSync(join(t.f.codexHome, 'config.toml'), config); const result = runIsolatedCodex({ ...t.options, model });
      const index = t.args.indexOf('-m'); expect(index < 0 ? null : t.args[index + 1]).toBe(expected);
      t.child.stdout.write(message() + completed); t.child.close(); await result;
    }
  });
  it.each([
    ["model = 'GPT-4.1' # comment", 'gpt-4.1'],
    ["model = '''multi\nline'''", null],
    ["model = '''\nmodel = 'nested'\n'''", null],
    ['model = """multi\nline"""', null],
  ])('reads supported model literals from %s', async (config, expected) => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js');
    const t = setupRun(); writeFileSync(join(t.f.codexHome, 'config.toml'), config);
    const result = runIsolatedCodex(t.options);
    const index = t.args.indexOf('-m');
    t.child.stdout.write(message() + completed); t.child.close(); await result;
    expect(index < 0 ? null : t.args[index + 1]).toBe(expected);
  });
  it('rejects unresolved or replaced binaries before spawn', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun();
    await expect(runIsolatedCodex({ ...t.options, launcherPath: join(t.f.dir, 'missing') })).rejects.toThrow(IsolationUnavailable);
    writeFileSync(t.f.binary, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1]));
    await expect(runIsolatedCodex(t.options)).rejects.toThrow(IsolationUnavailable); expect(t.executable).toBe('');
  });
  it('allows only a matching explicit renewal URL and port', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun();
    for (const value of [{ loopbackPort: 12345 }, { refreshTokenUrl: 'http://127.0.0.1:12345/token' }, { loopbackPort: 12345, refreshTokenUrl: 'http://localhost:12345/token' }, { loopbackPort: 12345, refreshTokenUrl: 'http://127.0.0.1:12346/token' }])
      await expect(runIsolatedCodex({ ...t.options, ...value })).rejects.toThrow(IsolationUnavailable);
    const url = 'http://127.0.0.1:12345/token'; const result = runIsolatedCodex({ ...t.options, loopbackPort: 12345, refreshTokenUrl: url });
    expect(t.spawnOptions!.env!.CODEX_REFRESH_TOKEN_URL_OVERRIDE).toBe(url); t.child.stdout.write(message() + completed); t.child.close(); await result;
  });
  it.each(['item.started', 'item.updated', 'item.completed'])('rejects a tool item on %s even after a message', async (type) => {
    const { runIsolatedCodex, IsolationToolCallError } = await import('../src/services/codexIsolation.js'); const t = setupRun(); const result = runIsolatedCodex(t.options);
    t.child.stdout.write(message() + line({ type, item: { type: 'command_execution' } }) + completed); t.child.close();
    await expect(result).rejects.toThrow(IsolationToolCallError);
  });
  it.each([
    ['error item', { type: 'item.completed', item: { type: 'error', message: 'Code Mode is unavailable because code-mode host is disabled.' } }],
    ['reconnection event', { type: 'error', message: 'Reconnecting... 2/5 (temporary)' }],
  ])('accepts a successful run with a warning %s', async (_label, warning) => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun();
    const result = runIsolatedCodex(t.options);
    t.child.stdout.write(line(warning) + message() + completed); t.child.close();
    await expect(result).resolves.toBe('answer');
  });
  it.each([['bad json', 'not json\n'], ['partial', message() + completed + '{'], ['missing message', completed], ['missing completion', message()], ['failed turn', message() + line({ type: 'turn.failed' }) + completed]])('rejects %s', async (_label, output) => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun(); const result = runIsolatedCodex(t.options);
    t.child.stdout.write(output); t.child.close(); await expect(result).rejects.toThrow();
  });
  it.each([['not logged in', DiaryAgentAuthError], ['quota exceeded', DiaryAgentQuotaError]])('maps CLI failure %s safely', async (error, cls) => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun(); const result = runIsolatedCodex(t.options);
    t.child.stderr.write('diagnostic '); t.child.stdout.write(line({ type: 'error', message: error }) + line({ type: 'turn.failed' })); t.child.close(1);
    await expect(result).rejects.toBeInstanceOf(cls);
  });
  it('limits stdout and stderr and kills on oversized stdout', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun(); const result = runIsolatedCodex({ ...t.options, killGraceMs: 1 });
    t.child.stderr.write('x'.repeat(3 * 1024 * 1024)); t.child.stdout.write('x'.repeat(2 * 1024 * 1024 + 1));
    const dir = t.spawnOptions!.cwd as string; expect(t.child.signals).toContain('SIGTERM'); t.child.close(1); await expect(result).rejects.toThrow(); expect(existsSync(dir)).toBe(false);
  });
  it('accepts reasoning and split JSON records and exports the binary hash', async () => {
    const { runIsolatedCodex, sha256File } = await import('../src/services/codexIsolation.js'); const t = setupRun();
    expect(sha256File(t.f.binary)).toBe(t.options.expectedBinarySha256);
    const result = runIsolatedCodex(t.options); const output = line({ type: 'item.started', item: { type: 'reasoning' } }) + message() + completed;
    t.child.stdout.write(output.slice(0, 9)); t.child.stdout.write(output.slice(9)); t.child.close(); await expect(result).resolves.toBe('answer');
  });
  it('maps stderr failures and removes temporary data after spawn failure', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun();
    const result = runIsolatedCodex(t.options); t.child.stderr.write('login required'); t.child.close(1);
    await expect(result).rejects.toBeInstanceOf(DiaryAgentAuthError);
    let dir = '';
    await expect(runIsolatedCodex({ ...t.options, sandboxExecPath: '/fake/sandbox', spawnImpl: (_cmd, _args, options) => {
      dir = options.cwd as string; throw new Error('cannot spawn');
    } })).rejects.toThrow(IsolationUnavailable);
    expect(existsSync(dir)).toBe(false);
  });
  it('does not leak model errors or output into exception messages', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js'); const t = setupRun();
    const result = runIsolatedCodex(t.options);
    t.child.stderr.write("model_not_found the '" + t.options.prompt + "' model"); t.child.close(1);
    const caught = await result.catch((e: Error) => e); expect(caught).toBeInstanceOf(Error); expect((caught as Error).message).not.toContain(t.options.prompt);
  });
  it('handles stdin EPIPE and waits for close after abort or timeout', async () => {
    const { runIsolatedCodex } = await import('../src/services/codexIsolation.js');
    for (const abort of [true, false]) {
      const t = setupRun(), controller = new AbortController(), reason = new Error('cancelled');
      const result = runIsolatedCodex({ ...t.options, signal: controller.signal, timeoutMs: abort ? 10000 : 5, killGraceMs: 5 });
      const assertion = abort ? expect(result).rejects.toBe(reason) : expect(result).rejects.toBeInstanceOf(DiaryAgentTimeoutError);
      t.child.stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }));
      if (abort) controller.abort(reason); await new Promise((done) => setTimeout(done, 30));
      const dir = t.spawnOptions!.cwd as string; expect(existsSync(dir)).toBe(true); expect(t.child.signals).toEqual(['SIGTERM', 'SIGKILL']); t.child.close(null); await assertion; expect(existsSync(dir)).toBe(false);
    }
    const t = setupRun(), controller = new AbortController(); controller.abort('stopped');
    await expect(runIsolatedCodex({ ...t.options, signal: controller.signal })).rejects.toBe('stopped'); expect(t.executable).toBe('');
  });
});
