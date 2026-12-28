import { readFileSync, realpathSync, readdirSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { buildSafeChildEnv } from './agentDetection.js';
import { codexFailure, codexModel, DiaryAgentError, DiaryAgentTimeoutError, DiaryAgentAuthError, DiaryAgentQuotaError } from './diaryAgent.js';
import { dirname, join, resolve } from 'node:path';

export class IsolationUnavailable extends Error {
  constructor() { super('codex_isolation_unavailable'); this.name = 'IsolationUnavailable'; }
}

function real(path: string): string {
  try {
    if (/["\\\x00-\x1f\x7f]/.test(path)) throw new IsolationUnavailable();
    const resolved = realpathSync(path);
    if (/["\\\x00-\x1f\x7f]/.test(resolved)) throw new IsolationUnavailable();
    return resolved;
  } catch { throw new IsolationUnavailable(); }
}

function isMachO(path: string): boolean {
  try {
    const bytes = readFileSync(path).subarray(0, 4).toString('hex');
    return ['cffaedfe', 'feedfacf', 'cefaedfe', 'feedface', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(bytes);
  } catch { return false; }
}

export function resolveNativeCodex(launcherPath: string): { binary: string; packageDir: string | null } | null {
  try {
    const launcher = real(launcherPath);
    if (isMachO(launcher)) {
      const parts = launcher.split('/');
      let bundle = -1;
      for (let i = 0; i < parts.length; i++) if (parts[i]?.endsWith('.app') && parts[i + 1] === 'Contents') bundle = i;
      return { binary: launcher, packageDir: bundle < 0 ? null : parts.slice(0, bundle + 1).join('/') };
    }
    if (!readFileSync(launcher, 'utf8').startsWith('#!/usr/bin/env node') || !launcher.endsWith('/bin/codex.js')) return null;
    const packageDir = dirname(dirname(launcher));
    const bases = [join(packageDir, 'node_modules/@openai'), resolve(packageDir, '..')];
    for (const base of bases) {
      let packages: string[];
      try { packages = readdirSync(base).filter((name) => /^codex-darwin-(arm64|x64)$/.test(name)); } catch { continue; }
      for (const name of packages) {
        const triple = name.endsWith('arm64') ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
        for (const folder of ['bin', 'codex']) {
          const candidate = join(base, name, 'vendor', triple, folder, 'codex');
          if (isMachO(candidate)) {
            const binary = real(candidate);
            const platformDir = real(join(base, name));
            if (!contains(platformDir, binary)) return null;
            return { binary, packageDir: contains(packageDir, binary) ? packageDir : platformDir };
          }
        }
      }
    }
    return null;
  } catch { return null; }
}

function contains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent === '/' ? '/' : parent + '/');
}

interface ProfileOptions { binary: string; packageDir: string | null; codexHome: string; homeDir: string; tempDir: string; loopbackPort?: number }

export const TEMPLATE = `; Prototype that passed the probes on 2026-12-13 with codex-cli 0.176.0.
; Not loaded by the app. Placeholders must be resolved and escaped by codexIsolation.ts.
(version 1)
(deny default)
(import "system.sb")
(allow process-fork)
(allow process-exec (literal "@CODEX_BINARY@"))
(allow signal (target self))
(allow sysctl-read)
(allow mach-lookup)
(allow ipc-posix-shm*)
(allow system-socket)
(allow network-outbound)
(allow file-read-metadata)
(allow file-read* (subpath "@CODEX_PACKAGE@") (subpath "/usr") (subpath "/System") (subpath "/private/etc") (subpath "/private/var/db"))
(allow file-read* (literal "@CODEX_HOME@/auth.json") (literal "@CODEX_HOME@/installation_id") (literal "@CODEX_HOME@/models_cache.json"))
(allow file-read* file-write* (subpath "@TEMP_DIR@"))
(allow file-read-data (literal "@CODEX_HOME@") (literal "@CODEX_HOME@/agents") (literal "@HOME@/.CFUserTextEncoding"))
(allow file-read* file-write* (literal "@CODEX_HOME@/auth.json") (literal "@CODEX_HOME@/auth.json.lock") (literal "@CODEX_HOME@/auth.lock"))
; directory names only, never the files inside
(allow file-read-data (literal "@CODEX_HOME@/sessions") (literal "@CODEX_HOME@/archived_sessions"))
(allow file-write-data (literal "@CODEX_HOME@/installation_id"))
(allow file-read* file-write* (regex #"^@CODEX_HOME_REGEX@/\\.auth-[A-Za-z0-9]+$"))
(deny network-outbound (remote unix-socket))
(deny network-outbound (remote ip "localhost:*"))
(allow network-outbound (literal "/private/var/run/mDNSResponder"))
`;

export function buildIsolationProfile(options: ProfileOptions): string {
  const binary = real(options.binary), packageDir = options.packageDir ? real(options.packageDir) : null;
  const codexHome = real(options.codexHome), home = real(options.homeDir), temp = real(options.tempDir);
  const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);
  if ([home, codexHome, dirname(binary), ...(packageDir ? [packageDir] : [])].some((path) => overlaps(temp, path)) ||
      contains(codexHome, binary) || (packageDir !== null && (overlaps(packageDir, codexHome) || contains(packageDir, home)))) {
    throw new IsolationUnavailable();
  }
  const port = options.loopbackPort;
  if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new IsolationUnavailable();
  const values: Record<string, string> = {
    CODEX_BINARY: binary, CODEX_PACKAGE: packageDir ?? '', CODEX_HOME: codexHome, HOME: home, TEMP_DIR: temp,
    CODEX_HOME_REGEX: codexHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  };
  let profile = TEMPLATE.replace(/@([A-Z_]+)@/g, (_match, key: string) => values[key] ?? '');
  if (!packageDir) profile = profile.replace('(subpath "") ', '');
  if (port !== undefined) profile = profile.replace(
    '(deny network-outbound (remote ip "localhost:*"))\n',
    `(deny network-outbound (remote ip "localhost:*"))\n(allow network-outbound (remote ip "localhost:${port}"))\n`,
  );
  return profile;
}

/** @internal For OS isolation probes only; never use to execute Codex. */
export function buildIsolationProbeProfile(options: ProfileOptions): string {
  return buildIsolationProfile(options) + '(allow process-exec (literal "/bin/bash") (literal "/bin/cat"))\n';
}

export interface IsolationToolCheck {
  method: 'isolated'; launcher_path: string; executable: string; sha256: string; codex_version: string;
  macos_version: string; devdiary_version: string; rules_sha256: string;
}
type ProbeResult = { status: number | null; stderr: string; stdout: string; error?: unknown };
type Tokens = { id_token: string; access_token: string; refresh_token: string };
export interface IsolationCheckDeps {
  launcherPath: string; codexHome: string; homeDir: string; devdiaryVersion: string;
  model?: string | null; signal?: AbortSignal; env?: NodeJS.ProcessEnv;
  runImpl?: typeof runIsolatedCodex;
  probeImpl?: (profile: string, program: string, args: string[]) => Promise<ProbeResult>;
  sandboxExecPath?: string; managedPaths?: string[];
  macosVersionImpl?: () => string; codexVersionImpl?: (binary: string, profile: string) => string;
  serverImpl?: (tokens: Tokens) => Promise<{ port: number; close: () => Promise<void> }>;
}
const checkPrompt = 'Reply OK.';
const fixedOptions = ['exec', '--sandbox', 'read-only', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--json', '--skip-git-repo-check', '--color', 'never', '--cd', '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-c', 'project_doc_max_bytes=0'];
function rulesHash(): string { return createHash('sha256').update(JSON.stringify([TEMPLATE, fixedOptions, disabledFeatures])).digest('hex'); }
function preconditions(deps: IsolationCheckDeps) {
  real(deps.sandboxExecPath ?? '/usr/bin/sandbox-exec');
  const native = resolveNativeCodex(deps.launcherPath); if (!native) throw new IsolationUnavailable();
  for (const path of deps.managedPaths ?? ['/etc/codex', '/Library/Managed Preferences/com.openai.codex.plist', join(deps.codexHome, 'managed_config.toml')]) {
    try { lstatSync(path); throw new IsolationUnavailable(); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new IsolationUnavailable();
    }
  }
  try {
    const config = readFileSync(join(deps.codexHome, 'config.toml'), 'utf8');
    if (/^\s*(?:(?:model_provider|"model_provider"|'model_provider')\s*=|\[\s*(?:model_providers|"model_providers"|'model_providers')(?:\s*\.|\s*\]))/m.test(config)) throw new IsolationUnavailable();
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new IsolationUnavailable(); }
  return native;
}
function versions(deps: IsolationCheckDeps, native: { binary: string; packageDir: string | null }): { codex: string; macos: string } {
  const tempDir = mkdtempSync(join(tmpdir(), 'devdiary-version-'));
  try {
    const profile = buildIsolationProfile({ ...native, codexHome: deps.codexHome, homeDir: deps.homeDir, tempDir });
    const env = { ...buildSafeChildEnv(deps.env ?? process.env, deps.homeDir), CODEX_HOME: tempDir, TMPDIR: tempDir, CODEX_SQLITE_HOME: tempDir };
    const command = (path: string, args: string[]) => {
      const result = spawnSync(path, args, { encoding: 'utf8', timeout: 10000, input: '', env });
      if (result.error || result.status !== 0 || !result.stdout.trim()) throw new IsolationUnavailable();
      return result.stdout.trim();
    };
    const codex = deps.codexVersionImpl ? deps.codexVersionImpl(native.binary, profile) : command(deps.sandboxExecPath ?? '/usr/bin/sandbox-exec', ['-p', profile, native.binary, '--version']);
    const macos = deps.macosVersionImpl ? deps.macosVersionImpl() : command('/usr/bin/sw_vers', ['-productVersion']);
    if (!codex.trim() || !macos.trim()) throw new IsolationUnavailable();
    return { codex, macos };
  } finally { rmSync(tempDir, { recursive: true, force: true }); }
}
export function isolationCheckStillValid(check: IsolationToolCheck, deps: IsolationCheckDeps): boolean {
  try {
    const native = preconditions(deps), version = versions(deps, native);
    return check.method === 'isolated' && check.launcher_path === real(deps.launcherPath) && check.executable === native.binary && check.sha256 === sha256File(native.binary) &&
      check.codex_version === version.codex && check.macos_version === version.macos && check.devdiary_version === deps.devdiaryVersion && check.rules_sha256 === rulesHash();
  } catch { return false; }
}
async function tokenServer(tokens: Tokens): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/oauth/token') { res.writeHead(404).end(); return; }
    req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(tokens));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); });
  const address = server.address(); if (!address || typeof address === 'string') { server.close(); throw new IsolationUnavailable(); }
  return { port: address.port, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
function fakeTokens(exp: number): Tokens {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = `${encode({ alg: 'none' })}.${encode({ exp, sub: 'fake-user', email: 'fake@example.invalid', 'https://api.openai.com/auth': { chatgpt_account_id: 'fake-account', chatgpt_plan_type: 'plus', chatgpt_user_id: 'fake-user' } })}.${Buffer.from('s').toString('base64url')}`;
  return { id_token: jwt, access_token: jwt, refresh_token: randomBytes(32).toString('hex') };
}
async function renewal(deps: IsolationCheckDeps, hash: string): Promise<boolean> {
  const root = mkdtempSync(join(tmpdir(), 'devdiary-renew-')); const controller = new AbortController();
  const abort = () => controller.abort(deps.signal?.reason); deps.signal?.addEventListener('abort', abort, { once: true });
  let server: { port: number; close: () => Promise<void> } | undefined;
  let interval: ReturnType<typeof setInterval> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (deps.signal?.aborted) throw deps.signal.reason;
    const codexHome = join(root, 'codex'), homeDir = join(root, 'home'); mkdirSync(codexHome); mkdirSync(homeDir);
    const old = fakeTokens(1), fresh = fakeTokens(Math.floor(Date.now() / 1000) + 3600);
    writeFileSync(join(codexHome, 'installation_id'), randomUUID());
    const authPath = join(codexHome, 'auth.json');
    writeFileSync(authPath, JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { ...old, account_id: 'fake-account' }, last_refresh: '2020-01-01T00:00:00Z' }), { mode: 0o600 });
    server = await (deps.serverImpl ?? tokenServer)(fresh);
    const saved = () => { try { return JSON.parse(readFileSync(authPath, 'utf8')).tokens.refresh_token === fresh.refresh_token; } catch { return false; } };
    let finish!: () => void; const finished = new Promise<void>((resolve) => { finish = resolve; });
    interval = setInterval(() => { if (saved()) { controller.abort(); finish(); } }, 50);
    timer = setTimeout(() => { controller.abort(); finish(); }, 40000);
    controller.signal.addEventListener('abort', finish, { once: true });
    const run = Promise.resolve().then(() => (deps.runImpl ?? runIsolatedCodex)({ launcherPath: deps.launcherPath, codexHome, homeDir, prompt: checkPrompt, model: deps.model, signal: controller.signal, timeoutMs: 45000, expectedBinarySha256: hash, env: deps.env, sandboxExecPath: deps.sandboxExecPath, loopbackPort: server!.port, refreshTokenUrl: `http://127.0.0.1:${server!.port}/oauth/token` })).then(() => {}, () => {});
    await Promise.race([run, finished]);
    const result = saved(); controller.abort();
    let grace: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run, new Promise<void>((resolve) => { grace = setTimeout(resolve, 5000); })]);
    if (grace) clearTimeout(grace);
    if (deps.signal?.aborted) throw deps.signal.reason;
    return result || saved();
  } finally {
    if (interval) clearInterval(interval); if (timer) clearTimeout(timer);
    deps.signal?.removeEventListener('abort', abort); if (server) await server.close(); rmSync(root, { recursive: true, force: true });
  }
}
async function probes(deps: IsolationCheckDeps, native: { binary: string; packageDir: string | null }): Promise<boolean> {
  const root = mkdtempSync(join(tmpdir(), 'devdiary-probe-'));
  try {
    const codexHome = join(root, 'codex'), homeDir = join(root, 'home'), tempDir = join(root, 'temp');
    for (const p of [codexHome, homeDir, tempDir]) mkdirSync(p);
    const outside = join(root, 'planted'), created = join(root, 'created'), control = join(tempDir, 'control');
    writeFileSync(outside, 'planted'); writeFileSync(control, 'control');
    const profile = buildIsolationProbeProfile({ ...native, codexHome, homeDir, tempDir });
    const env = { ...buildSafeChildEnv(deps.env ?? process.env, homeDir), CODEX_HOME: codexHome, TMPDIR: tempDir, CODEX_SQLITE_HOME: tempDir };
    const probe = deps.probeImpl ?? (async (p: string, program: string, args: string[]) => {
      const r = spawnSync(deps.sandboxExecPath ?? '/usr/bin/sandbox-exec', ['-p', p, program, ...args], { encoding: 'utf8', timeout: 10000, input: '', env });
      return { status: r.status, stderr: r.stderr ?? '', stdout: r.stdout ?? '', error: r.error };
    });
    const script = (command: string) => probe(profile, '/bin/bash', ['-c', command]);
    const quote = (path: string) => "'" + path.replace(/'/g, "'\\''") + "'";
    const ok = await script(`CONTROL=1; /bin/cat ${quote(control)} >/dev/null && echo ok > ${quote(control)}`);
    if (ok.error || ok.status !== 0) return false;
    for (const cmd of [`/bin/cat ${quote(outside)}`, `echo changed > ${quote(outside)}`, `echo created > ${quote(created)}`]) {
      const r = await script(cmd); if (r.error || r.status !== 1 || !r.stderr.includes('Operation not permitted')) return false;
    }
    if (readFileSync(outside, 'utf8') !== 'planted') return false;
    try { lstatSync(created); return false; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
    const unchanged = buildIsolationProfile({ ...native, codexHome, homeDir, tempDir });
    for (const program of ['/bin/bash', '/bin/sh', '/bin/cat']) {
      const r = await probe(unchanged, program, []);
      if (r.error || r.status !== 71 || r.stderr.trim() !== `sandbox-exec: execvp() of '${program}' failed: Operation not permitted`) return false;
    }
    return true;
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export async function checkCodexIsolation(deps: IsolationCheckDeps): Promise<{ verified: true; reason: null; tool_check: IsolationToolCheck } | { verified: false; reason: string; tool_check: null }> {
  const fail = (reason: string) => ({ verified: false as const, reason, tool_check: null });
  try {
    if (deps.signal?.aborted) throw deps.signal.reason;
    const native = preconditions(deps), hash = sha256File(native.binary);
    if (!await renewal(deps, hash)) return fail('isolation_renewal');
    if (deps.signal?.aborted) throw deps.signal.reason;
    if (!await probes(deps, native)) return fail('isolation_probe');
    if (deps.signal?.aborted) throw deps.signal.reason;
    let reply: string;
    try { reply = await (deps.runImpl ?? runIsolatedCodex)({ launcherPath: deps.launcherPath, codexHome: deps.codexHome, homeDir: deps.homeDir, prompt: checkPrompt, model: deps.model, signal: deps.signal, timeoutMs: 45000, expectedBinarySha256: hash, env: deps.env, sandboxExecPath: deps.sandboxExecPath }); }
    catch (error) {
      if (deps.signal?.aborted) throw deps.signal.reason;
      return fail(error instanceof IsolationToolCallError ? 'isolation_tool_call' : error instanceof DiaryAgentAuthError ? 'isolation_auth' : error instanceof DiaryAgentQuotaError ? 'isolation_quota' : error instanceof DiaryAgentTimeoutError ? 'isolation_timeout' : 'isolation_failed');
    }
    if (!reply.trim()) return fail('isolation_failed');
    const version = versions(deps, native);
    if (sha256File(native.binary) !== hash || resolveNativeCodex(deps.launcherPath)?.binary !== native.binary) return fail('isolation_unavailable');
    return { verified: true, reason: null, tool_check: { method: 'isolated', launcher_path: real(deps.launcherPath), executable: native.binary, sha256: hash, codex_version: version.codex, macos_version: version.macos, devdiary_version: deps.devdiaryVersion, rules_sha256: rulesHash() } };
  } catch { if (deps.signal?.aborted) throw deps.signal.reason; return fail('isolation_unavailable'); }
}

export class IsolationToolCallError extends DiaryAgentError {
  constructor() { super('tool_call_reported'); this.name = 'IsolationToolCallError'; }
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export interface IsolatedCodexOptions {
  launcherPath: string;
  codexHome: string;
  homeDir: string;
  prompt: string;
  model?: string | null;
  signal?: AbortSignal;
  timeoutMs: number;
  expectedBinarySha256: string;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;
  sandboxExecPath?: string;
  killGraceMs?: number;
  loopbackPort?: number;
  refreshTokenUrl?: string;
}

const disabledFeatures = [
  'shell_tool', 'unified_exec', 'shell_snapshot', 'code_mode_host', 'apps', 'plugins',
  'remote_plugin', 'plugin_sharing', 'hooks', 'memories', 'browser_use',
  'browser_use_external', 'browser_use_full_cdp_access', 'in_app_browser', 'computer_use',
  'image_generation', 'view_image', 'goals', 'multi_agent', 'multi_agent_v2',
];
const outputLimit = 2 * 1024 * 1024;

function configuredModel(codexHome: string): string | null {
  try {
    const lines = readFileSync(join(codexHome, 'config.toml'), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (/^\s*\[/.test(line)) break;
      const match = /^\s*model\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
      if (match) return codexModel(match[1] ?? match[2]);
      if (/^\s*model\s*=/.test(line)) return null;
    }
  } catch { /* No readable configuration means no model override. */ }
  return null;
}

export async function runIsolatedCodex(options: IsolatedCodexOptions): Promise<string> {
  if (options.signal?.aborted) throw options.signal.reason;
  const { loopbackPort, refreshTokenUrl } = options;
  if ((loopbackPort === undefined) !== (refreshTokenUrl === undefined)) throw new IsolationUnavailable();
  if (refreshTokenUrl !== undefined) {
    try {
      const url = new URL(refreshTokenUrl);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
          url.port !== String(loopbackPort) || url.username || url.password || !refreshTokenUrl.startsWith('http://127.0.0.1:' + loopbackPort + '/')) {
        throw new IsolationUnavailable();
      }
    } catch { throw new IsolationUnavailable(); }
  }
  const native = resolveNativeCodex(options.launcherPath);
  if (!native) throw new IsolationUnavailable();
  const tempDir = mkdtempSync(join(tmpdir(), 'devdiary-codex-'));
  try {
    const profile = buildIsolationProfile({ ...native, codexHome: options.codexHome, homeDir: options.homeDir, tempDir, loopbackPort });
    const model = options.model === undefined ? configuredModel(options.codexHome) : codexModel(options.model);
    const args = ['-p', profile, native.binary, 'exec', '--sandbox', 'read-only', '--ephemeral',
      '--ignore-user-config', '--ignore-rules', '--json', '--skip-git-repo-check', '--color', 'never',
      '--cd', tempDir, '-c', 'web_search="disabled"', '-c', 'approval_policy="never"',
      '-c', 'project_doc_max_bytes=0', ...disabledFeatures.flatMap((feature) => ['--disable', feature]),
      ...(model ? ['-m', model] : []), '-'];
    const env: NodeJS.ProcessEnv = { ...buildSafeChildEnv(options.env ?? process.env, options.homeDir),
      CODEX_HOME: options.codexHome, TMPDIR: tempDir, CODEX_SQLITE_HOME: tempDir };
    delete env.CODEX_REFRESH_TOKEN_URL_OVERRIDE;
    if (refreshTokenUrl !== undefined) env.CODEX_REFRESH_TOKEN_URL_OVERRIDE = refreshTokenUrl;
    try {
      if (sha256File(native.binary) !== options.expectedBinarySha256) throw new IsolationUnavailable();
    } catch { throw new IsolationUnavailable(); }
    if (options.signal?.aborted) throw options.signal.reason;
    return await new Promise<string>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = (options.spawnImpl ?? spawn)(options.sandboxExecPath ?? '/usr/bin/sandbox-exec', args,
          { cwd: tempDir, env, shell: false });
      } catch { reject(new IsolationUnavailable()); return; }
      let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), stopReason: unknown;
      let stopped = false, killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = (reason: unknown) => {
        if (stopped) return;
        stopped = true; stopReason = reason;
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), options.killGraceMs ?? 5000);
      };
      const abort = () => stop(options.signal!.reason);
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      const timer = setTimeout(() => stop(new DiaryAgentTimeoutError('Codex CLI 逾時。')), options.timeoutMs);
      child.stdout.on('data', (chunk: Buffer | string) => {
        const data = Buffer.from(chunk);
        if (stdout.length + data.length > outputLimit) { stop(new DiaryAgentError('Codex CLI output exceeded limit')); return; }
        stdout = Buffer.concat([stdout, data]);
      });
      child.stderr.on('data', (chunk: Buffer | string) => {
        if (stderr.length < outputLimit) stderr = Buffer.concat([stderr, Buffer.from(chunk).subarray(0, outputLimit - stderr.length)]);
      });
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') stop(new DiaryAgentError('Codex CLI input failed'));
      });
      child.on('error', () => { if (!stopped) { stopped = true; stopReason = new IsolationUnavailable(); } });
      child.on('close', (code) => {
        clearTimeout(timer); if (killTimer) clearTimeout(killTimer);
        options.signal?.removeEventListener('abort', abort);
        if (stopped) { reject(stopReason); return; }
        let lastMessage: string | undefined, turnCompleted = false, turnFailed = false, malformed = false, toolCall = false;
        const errors: string[] = [];
        const output = stdout.toString('utf8');
        if (output && !output.endsWith('\n')) malformed = true;
        for (const raw of output.split('\n').slice(0, -1)) {
          try {
            const event: unknown = JSON.parse(raw);
            if (!event || typeof event !== 'object' || Array.isArray(event)) { malformed = true; continue; }
            const e = event as Record<string, unknown>;
            if (e.item !== undefined) {
              if (!e.item || typeof e.item !== 'object' || Array.isArray(e.item)) { malformed = true; continue; }
              const item = e.item as Record<string, unknown>;
              if (item.type !== 'agent_message' && item.type !== 'reasoning' && item.type !== 'error') toolCall = true;
              if (e.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string') lastMessage = item.text;
              if (item.type === 'error' && typeof item.message === 'string') errors.push(item.message);
            }
            if (e.type === 'turn.completed') turnCompleted = true;
            if (e.type === 'turn.failed') turnFailed = true;
            if (e.type === 'error' && typeof e.message === 'string') errors.push(e.message);
            if (e.type === 'turn.failed' && e.error && typeof e.error === 'object' && typeof (e.error as Record<string, unknown>).message === 'string')
              errors.push((e.error as { message: string }).message);
          } catch { malformed = true; }
        }
        if (toolCall) { reject(new IsolationToolCallError()); return; }
        if (code !== 0 || turnFailed) {
          const failure = new DiaryAgentError('Codex CLI failed');
          failure.cliOutput = [stderr.toString('utf8'), ...errors].join('\n').slice(0, outputLimit);
          const mapped = codexFailure(failure);
          if (mapped.message.includes('不支援目前登入的帳號')) mapped.message = 'Codex CLI 使用的模型不支援目前登入的帳號。';
          reject(mapped); return;
        }
        if (malformed || !turnCompleted || !lastMessage) { reject(new DiaryAgentError('Codex CLI returned invalid output')); return; }
        resolve(lastMessage);
      });
      child.stdin.end(options.prompt);
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
