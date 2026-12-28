import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSafeChildEnv } from './agentDetection.js';
import { DiaryAgentError, DiaryAgentTimeoutError, DiaryAgentAuthError, DiaryAgentQuotaError, DiaryAgentEmptyOutputError } from './diaryAgent.js';
import { checkCodexIsolation, isolationCheckStillValid, runIsolatedCodex, IsolationToolCallError, resolveNativeCodex, type IsolationToolCheck, type IsolationCheckDeps } from './codexIsolation.js';
import { isIP } from 'node:net';
import type { DB } from '../db/index.js';
import { resolveCanonicalAgentExecutable } from './agentDetection.js';
import type { AppSettings } from './settings.js';
import { maskConversationText } from './maskConversationText.mjs';

export interface ProgressProvider {
  agent_id: string;
  kind: 'claude' | 'codex' | 'ollama' | 'unsupported';
  display_name: string;
  executable: string | null;
  endpoint_origin: string | null;
  custom_model: string | null;
  cloud: boolean;
  remote_host: string | null;
}

type Dependencies = { loadSettings: () => AppSettings; env?: NodeJS.ProcessEnv; verification?: { fingerprint: string; verified: boolean; reason?: string } };
type Consent = { enabled: boolean; consent_fingerprint: string | null; consented_at: string | null; tool_check: unknown | null };
const defaultConsent = (): Consent => ({ enabled: false, consent_fingerprint: null, consented_at: null, tool_check: null });

function loopback(host: string): boolean {
  const hostname = host.toLowerCase().replace(/^\[|\]$/g, '');
  return hostname === 'localhost' || hostname === '::1' || (isIP(hostname) === 4 && hostname.startsWith('127.'));
}

export function describeProgressProvider(settings: AppSettings, env: NodeJS.ProcessEnv): ProgressProvider | null {
  const id = settings.default_diary_agent;
  if (!id) return null;
  const custom = settings.custom_agents.find((agent) => agent.id === id && agent.enabled);
  if (custom) {
    if (custom.provider_kind !== 'ollama' || !custom.ollama) {
      return { agent_id: id, kind: 'unsupported', display_name: custom.display_name, executable: null, endpoint_origin: null, custom_model: custom.model || null, cloud: false, remote_host: null };
    }
    let endpoint: URL;
    try { endpoint = new URL(custom.ollama.endpoint); } catch { return null; }
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') return null;
    const model = custom.ollama.model;
    return { agent_id: id, kind: 'ollama', display_name: custom.display_name, executable: null, endpoint_origin: endpoint.origin, custom_model: model, cloud: /(?:^|[:\-_])cloud(?:$|[:\-_])/i.test(model), remote_host: loopback(endpoint.hostname) ? null : endpoint.hostname };
  }
  const agent = settings.agents.find((item) => item.id === id && item.enabled);
  if (!agent) return null;
  const executable = resolveCanonicalAgentExecutable(agent.id, agent.sources, { env, ...(env.HOME ? { homeDir: env.HOME } : {}) }).path;
  if (!executable) return null;
  const kind = id === 'claude-code' ? 'claude' : id === 'codex-cli' ? 'codex' : 'unsupported';
  return { agent_id: id, kind, display_name: agent.display_name, executable, endpoint_origin: null, custom_model: null, cloud: kind !== 'unsupported', remote_host: null };
}

export function consentFingerprint(provider: ProgressProvider): string {
  return createHash('sha256').update(JSON.stringify([provider.agent_id, provider.executable, provider.endpoint_origin, provider.custom_model])).digest('hex');
}

function readConsent(db: DB): Consent {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('progress_ai') as { value: string } | undefined;
  if (!row) return defaultConsent();
  try {
    const value: unknown = JSON.parse(row.value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultConsent();
    const data = value as Record<string, unknown>;
    if (typeof data.enabled !== 'boolean' || !(data.consent_fingerprint === null || typeof data.consent_fingerprint === 'string') || !(data.consented_at === null || typeof data.consented_at === 'string') || !('tool_check' in data) || (data.enabled && (!data.consent_fingerprint || !data.consented_at))) return defaultConsent();
    return { enabled: data.enabled, consent_fingerprint: data.consent_fingerprint, consented_at: data.consented_at, tool_check: data.tool_check ?? null };
  } catch { return defaultConsent(); }
}

export function saveProgressConsent(db: DB, input: { enabled: boolean; agent_id?: string; consent_fingerprint?: string }, deps: Dependencies): void {
  let next = defaultConsent();
  if (input.enabled) {
    const provider = describeProgressProvider(deps.loadSettings(), deps.env ?? process.env);
    const fingerprint = provider && consentFingerprint(provider);
    if (!provider || provider.kind === 'unsupported' || provider.agent_id !== input.agent_id || fingerprint !== input.consent_fingerprint) {
      throw Object.assign(new Error('Progress provider consent changed'), { code: 'progress_consent_changed' });
    }
    const previous = readConsent(db);
    next = { enabled: true, consent_fingerprint: fingerprint!, consented_at: new Date().toISOString(), tool_check: previous.consent_fingerprint === fingerprint ? previous.tool_check : null };
  }
  db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run('progress_ai', JSON.stringify(next), new Date().toISOString());
}

export function resetChangedProgressConsent(db: DB, provider: ProgressProvider | null): boolean {
  const consent = readConsent(db);
  if (!consent.enabled || (provider && consent.consent_fingerprint === consentFingerprint(provider))) return false;
  db.prepare('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(defaultConsent()), new Date().toISOString(), 'progress_ai');
  return true;
}

export function progressAiState(db: DB, deps: Dependencies) {
  const settings = deps.loadSettings();
  const provider = describeProgressProvider(settings, deps.env ?? process.env);
  resetChangedProgressConsent(db, provider);
  const consent = readConsent(db);
  const fingerprint = provider ? consentFingerprint(provider) : null;
  const consented = Boolean(consent.enabled && provider && provider.kind !== 'unsupported' && fingerprint === consent.consent_fingerprint);
  const names = [...settings.agents, ...settings.custom_agents].flatMap((agent) => {
    if (!agent.enabled) return [];
    const candidate = describeProgressProvider({ ...settings, default_diary_agent: agent.id as AppSettings['default_diary_agent'] }, deps.env ?? process.env);
    return candidate && candidate.kind !== 'unsupported' ? [candidate.display_name] : [];
  });
  // A persisted check alone cannot establish that the current environment is still isolated.
  const verified = consented && deps.verification?.fingerprint === fingerprint ? deps.verification.verified : null;
  const reason = !provider ? 'provider_unavailable' : provider.kind === 'unsupported' ? 'provider_not_contained' : !consent.enabled ? 'disabled' : !consented ? 'progress_consent_changed' : verified === true ? null : verified === false ? deps.verification?.reason ?? 'provider_not_contained' : 'verification_required';
  return {
    enabled: consent.enabled, consented, verified, reason,
    provider: provider ? { agent_id: provider.agent_id, kind: provider.kind, display_name: provider.display_name, fingerprint, cloud: provider.cloud, remote_host: provider.remote_host } : null,
    usable_providers: names,
    notes: { cloud: provider?.cloud ?? false, remote_host: provider?.remote_host ?? null, not_all_masked: true },
  };
}

type ToolFreeCheck = { method: 'tool_free'; executable: string; sha256: string; version: string; macos_version: string; devdiary_version: string; result: true; time: string };
type StoredIsolationCheck = IsolationToolCheck & { result: true; time: string };
type GateOptions = {
  prompt: string; loadSettings: () => AppSettings; env?: NodeJS.ProcessEnv; homeDir?: string; codexHome?: string;
  devdiaryVersion?: string; macosVersion?: string; signal?: AbortSignal; assertLease?: () => void;
  /** Model for the built-in Claude Code agent only; other agents keep their own. */
  claudeModel?: string;
  fetchImpl?: typeof fetch;
  codex?: { check?: typeof checkCodexIsolation; valid?: typeof isolationCheckStillValid; run?: typeof runIsolatedCodex };
};
type GateResult = { status: 'ok'; text: string; agent_id: string } | { status: 'skipped'; reason: string };
const failures = new Map<string, { until: number; reason: string }>();
const skip = (reason: string): GateResult => ({ status: 'skipped', reason });
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
function version(command: string, args: string[], env: NodeJS.ProcessEnv): string {
  const result = spawnSync(command, args, { encoding: 'utf8', env, timeout: 10000, maxBuffer: 1024 * 1024, input: '' });
  if (result.error || result.status !== 0 || !result.stdout.trim()) throw new Error('version unavailable');
  return result.stdout.trim();
}
function containsTool(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsTool);
  const record = value as Record<string, unknown>;
  return record.type === 'tool_use' || record.type === 'tool_result' || Object.values(record).some(containsTool);
}
function parseClaude(output: string): { safe: boolean; text: string | null } {
  let init = false, text: string | null = null;
  try {
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const record: unknown = JSON.parse(line);
      if (!record || typeof record !== 'object' || Array.isArray(record) || containsTool(record)) return { safe: false, text: null };
      const item = record as Record<string, unknown>;
      if (item.type === 'system' && item.subtype === 'init') {
        if (init || !Array.isArray(item.tools) || item.tools.length || !Array.isArray(item.mcp_servers) || item.mcp_servers.length) return { safe: false, text: null };
        init = true;
      }
      if (item.type === 'result') {
        if (!init || item.subtype !== 'success' || item.is_error !== false || typeof item.result !== 'string' || text !== null) return { safe: false, text: null };
        text = item.result;
      }
    }
  } catch { return { safe: false, text: null }; }
  return { safe: init, text };
}
async function claudeRun(executable: string, model: string | null, prompt: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<{ safe: boolean; text: string | null }> {
  const dir = mkdtempSync(join(tmpdir(), 'devdiary-progress-'));
  try {
    const args = ['-p', '--tools', '', '--strict-mcp-config', '--safe-mode', '--no-session-persistence', '--output-format', 'stream-json', '--verbose', '--max-turns', '1'];
    if (model && model !== 'Default (CLI config)') args.push('--model', model);
    const output = await new Promise<string>((resolve, reject) => {
      if (signal?.aborted) { reject(new DiaryAgentError('Provider call cancelled')); return; }
      const child = spawn(executable, args, { cwd: dir, env, stdio: 'pipe' });
      let data = '', size = 0, settled = false;
      const finish = (error?: Error) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(data); };
      const abort = () => { child.kill('SIGKILL'); finish(new DiaryAgentError('Provider call cancelled')); };
      const timer = setTimeout(() => { child.kill('SIGKILL'); finish(new DiaryAgentTimeoutError('Provider call timed out')); }, 120000);
      signal?.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 2 * 1024 * 1024) { child.kill('SIGKILL'); finish(new DiaryAgentError('Provider output exceeded limit')); } else data += chunk.toString('utf8'); });
      child.stderr.resume(); child.on('error', () => finish(new DiaryAgentError('Provider execution failed')));
      child.on('close', (code) => finish(code === 0 ? undefined : new DiaryAgentError('Provider execution failed')));
      child.stdin.on('error', () => {}); child.stdin.end(prompt);
    });
    return parseClaude(output);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
function sanitizedFailure(error: unknown): DiaryAgentError {
  if (error instanceof DiaryAgentTimeoutError) return new DiaryAgentTimeoutError('Provider call timed out');
  if (error instanceof DiaryAgentAuthError) return new DiaryAgentAuthError('Provider authentication failed');
  if (error instanceof DiaryAgentQuotaError) return new DiaryAgentQuotaError('Provider quota exhausted');
  if (error instanceof DiaryAgentEmptyOutputError) return new DiaryAgentEmptyOutputError('Provider returned no text');
  return new DiaryAgentError('Provider call failed');
}
function saveCheck(db: DB, fingerprint: string, check: ToolFreeCheck | StoredIsolationCheck): void {
  const consent = readConsent(db);
  if (!consent.enabled || consent.consent_fingerprint !== fingerprint) return;
  consent.tool_check = check;
  db.prepare('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(consent), new Date().toISOString(), 'progress_ai');
}

export async function runProgressPrompt(db: DB, options: GateOptions): Promise<GateResult> {
  const env = options.env ?? process.env, homeDir = options.homeDir ?? env.HOME ?? homedir();
  const safeEnv = buildSafeChildEnv(env, homeDir);
  const current = () => { const settings = options.loadSettings(); const provider = describeProgressProvider(settings, env); const changed = resetChangedProgressConsent(db, provider); const consent = readConsent(db); return { consent, settings, provider, changed }; };
  const first = current();
  if (first.changed) return skip(first.provider ? 'consent_changed' : 'no_provider');
  if (!first.consent.enabled) return skip('consent_off');
  if (!first.provider) return skip('no_provider');
  const provider = first.provider, fingerprint = consentFingerprint(provider);
  if (first.consent.consent_fingerprint !== fingerprint) return skip('consent_changed');
  if (provider.kind === 'unsupported') return skip('provider_not_contained');
  if (options.prompt.length > 48000) return skip('prompt_too_long');
  let maskedPrompt: ReturnType<typeof maskConversationText>;
  try { maskedPrompt = maskConversationText(options.prompt); } catch { return skip('masking_failed'); }
  if (!maskedPrompt.ok) return skip('masking_failed');
  const prompt = maskedPrompt.value;
  const agent = first.settings.agents.find((a) => a.id === provider.agent_id);
  const model = (provider.kind === 'claude' ? options.claudeModel : undefined) ?? agent?.model ?? null;
  let isolationCheck: StoredIsolationCheck | undefined;
  let checkedHash: string | undefined;
  if (provider.kind === 'claude' || provider.kind === 'codex') {
    const executable = provider.executable!;
    const devdiaryVersion = options.devdiaryVersion ?? (() => { try { return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version; } catch { return 'unknown'; } })();
    let macosVersion: string, hash: string, binaryVersion: string;
    try {
      macosVersion = options.macosVersion ?? version('/usr/bin/sw_vers', ['-productVersion'], safeEnv);
      hash = digest(executable);
      checkedHash = hash;
      binaryVersion = provider.kind === 'claude' ? version(executable, ['--version'], safeEnv) : '';
    } catch { return skip(provider.kind === 'codex' ? 'isolation_unavailable' : 'provider_not_contained'); }
    const native = provider.kind === 'codex' ? resolveNativeCodex(executable) : null;
    let nativeHash: string | null = null;
    try { if (native) nativeHash = digest(native.binary); } catch { return skip('isolation_unavailable'); }
    const identity = JSON.stringify([provider.kind, executable, hash, native?.binary, nativeHash, binaryVersion, macosVersion, devdiaryVersion]);
    const previous = first.consent.tool_check as Partial<ToolFreeCheck> | Partial<StoredIsolationCheck> | null;
    const isolationDeps: IsolationCheckDeps = { launcherPath: executable, codexHome: options.codexHome ?? join(homeDir, '.codex'), homeDir, devdiaryVersion, model, env, signal: options.signal };
    let valid = provider.kind === 'claude'
      ? !!previous && previous.method === 'tool_free' && previous.result === true && previous.executable === executable && previous.sha256 === hash && 'version' in previous && previous.version === binaryVersion && previous.macos_version === macosVersion && previous.devdiary_version === devdiaryVersion
      : !!previous && previous.method === 'isolated' && previous.result === true && (options.codex?.valid ?? isolationCheckStillValid)(previous as IsolationToolCheck, isolationDeps);
    if (valid && provider.kind === 'codex') isolationCheck = previous as StoredIsolationCheck;
    if (!valid) {
      const failed = failures.get(identity);
      if (failed && failed.until > Date.now()) return skip(failed.reason);
      let reason = 'provider_not_contained';
      if (provider.kind === 'claude') {
        try {
          const result = await claudeRun(executable, model, 'Reply OK.', safeEnv, options.signal);
          valid = result.safe && result.text !== null && result.text.trim().length > 0 && digest(executable) === hash && version(executable, ['--version'], safeEnv) === binaryVersion;
          if (valid) saveCheck(db, fingerprint, { method: 'tool_free', executable, sha256: hash, version: binaryVersion, macos_version: macosVersion, devdiary_version: devdiaryVersion, result: true, time: new Date().toISOString() });
        } catch { valid = false; }
      } else {
        const check = await (options.codex?.check ?? checkCodexIsolation)(isolationDeps);
        valid = check.verified;
        if (check.verified) { isolationCheck = { ...check.tool_check, result: true, time: new Date().toISOString() }; saveCheck(db, fingerprint, isolationCheck); }
        else reason = check.reason;
      }
      if (!valid) {
        const latest = readConsent(db);
        if (latest.enabled && latest.consent_fingerprint === fingerprint && JSON.stringify(latest.tool_check) === JSON.stringify(first.consent.tool_check) && latest.tool_check !== null) {
          latest.tool_check = null;
          db.prepare('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(latest), new Date().toISOString(), 'progress_ai');
        }
        failures.set(identity, { until: Date.now() + 600000, reason }); return skip(reason);
      }
      failures.delete(identity);
    }
  }
  if (provider.kind === 'claude') {
    try { if (digest(provider.executable!) !== checkedHash) return skip('provider_not_contained'); }
    catch { return skip('provider_not_contained'); }
  }
  const stillConsented = () => { const state = current(); return state.consent.enabled && !!state.provider && consentFingerprint(state.provider) === fingerprint && state.consent.consent_fingerprint === fingerprint; };
  if (!stillConsented()) return skip('consent_changed');
  options.assertLease?.();
  let text: string;
  try {
    if (provider.kind === 'claude') {
      const result = await claudeRun(provider.executable!, model, prompt, safeEnv, options.signal);
      if (!stillConsented()) return skip('consent_changed');
      if (!result.safe) return skip('tool_call');
      if (result.text === null || !result.text.trim()) throw new DiaryAgentEmptyOutputError('Provider returned no text');
      text = result.text;
    } else if (provider.kind === 'codex') {
      try { text = await (options.codex?.run ?? runIsolatedCodex)({ launcherPath: provider.executable!, codexHome: options.codexHome ?? join(homeDir, '.codex'), homeDir, prompt, model, signal: options.signal, timeoutMs: 120000, expectedBinarySha256: isolationCheck!.sha256, env }); }
      catch (error) { if (error instanceof IsolationToolCallError) return skip(stillConsented() ? 'tool_call' : 'consent_changed'); throw error; }
    } else {
      const config = first.settings.custom_agents.find((a) => a.id === provider.agent_id)?.ollama;
      if (!config) return skip('no_provider');
      const numCtx = config.num_ctx ?? 4096, numPredict = config.num_predict ?? 1024;
      if (Math.ceil(Buffer.byteLength(prompt, 'utf8') / 2) > numCtx - numPredict - 256) return skip('context_too_small');
      const response = await (options.fetchImpl ?? fetch)(`${provider.endpoint_origin}/api/generate`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, signal: AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(config.timeout_ms ?? 120000)]), body: JSON.stringify({ model: config.model, prompt, stream: false, think: config.thinking ?? false, keep_alive: config.keep_alive ?? '5m', options: { temperature: config.temperature ?? 0.2, num_ctx: numCtx, num_predict: numPredict, top_k: config.top_k ?? 40, top_p: config.top_p ?? 0.9, min_p: config.min_p ?? 0, repeat_last_n: config.repeat_last_n ?? 64, repeat_penalty: config.repeat_penalty ?? 1.1, ...(config.seed == null ? {} : { seed: config.seed }), ...(config.num_thread == null ? {} : { num_thread: config.num_thread }), ...(config.num_gpu == null ? {} : { num_gpu: config.num_gpu }), ...(config.stop?.length ? { stop: config.stop } : {}) } }) });
      if (!response.ok) throw new DiaryAgentError('Provider request failed');
      const body: unknown = await response.json();
      if (!body || typeof body !== 'object') throw new DiaryAgentError('Provider response invalid');
      const result = body as { response?: unknown; done_reason?: unknown; prompt_eval_count?: unknown; eval_count?: unknown };
      if (!stillConsented()) return skip('consent_changed');
      if (result.done_reason === 'length' || (typeof result.prompt_eval_count === 'number' && typeof result.eval_count === 'number' && result.prompt_eval_count + result.eval_count >= numCtx)) return skip('context_too_small');
      if (typeof result.response !== 'string' || !result.response.trim()) throw new DiaryAgentEmptyOutputError('Provider returned no text');
      text = result.response;
    }
  } catch (error) { throw sanitizedFailure(error); }
  options.assertLease?.();
  if (!stillConsented()) return skip('consent_changed');
  try {
    const masked = maskAnswer(text);
    return masked !== null ? { status: 'ok', text: masked, agent_id: provider.agent_id } : skip('masking_failed');
  } catch { return skip('masking_failed'); }
}
// Masking raw JSON can swallow a closing quote (for example `"...KEY=[redacted-secret]"`),
// which turned valid grouping answers into invalid_batch. A JSON answer that whole-text
// masking breaks is masked string by string, and values under sensitive keys are replaced.
function maskAnswer(text: string): string | null {
  const whole = maskConversationText(text);
  if (!whole.ok) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return whole.value; }
  try { JSON.parse(whole.value); return whole.value; } catch { /* masking broke the JSON structure */ }
  const one = (value: string): string => { const result = maskConversationText(value); if (!result.ok) throw new Error('masking_failed'); return result.value; };
  const sensitive = (key: string) => one(`${key}=x`) !== `${key}=x`;
  const walk = (value: unknown, key?: string): unknown => {
    if (key !== undefined && value !== null && typeof value !== 'object' && sensitive(key)) return '[redacted-secret]';
    if (typeof value === 'string') return one(value);
    if (Array.isArray(value)) return value.map((entry) => walk(entry));
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, entry]) => [one(name), walk(entry, name)]));
    return value;
  };
  return JSON.stringify(walk(parsed));
}
