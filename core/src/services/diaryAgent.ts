import { execFile as nodeExecFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSafeChildEnv, resolveCanonicalAgentExecutable } from './agentDetection.js';
import type { CanonicalAgentId } from '../domain/types.js';
import {
  normalizeOllamaEndpoint as normalizeConfiguredOllamaEndpoint,
  type AppSettings,
  type CustomAgentSettings,
} from './settings.js';
import { maskOrDrop, maskAndTruncate } from './maskConversationText.mjs';

const DEFAULT_PRINT_TIMEOUT = '90s';
const DEFAULT_EXEC_TIMEOUT_MS = 100_000;
const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL = 'qwen3:8b';
// Settings accepts a 5,000-character override. Keep enough bounded headroom for
// safety constraints and generated evidence so valid overrides cannot truncate
// STRUCTURED_DATA from the tail of the provider prompt.
const MAX_PROMPT_CHARS = 16_000;
const MAX_DRAFT_CHARS = 20_000;
const AUTH_MARKER = 'you are not logged into antigravity';

export type DiaryFailureCategory =
  | 'auth'
  | 'timeout'
  | 'quota'
  | 'empty_output'
  | 'tool_flow'
  | 'provider_unavailable'
  | 'provider_error';

export type ProviderOutcomeSurface = 'preflight' | 'daily_highlight' | 'progress';

export interface ProviderOutcomeMetadata {
  surface: ProviderOutcomeSurface;
  project_id?: number;
}

export interface DiaryDraftResult {
  markdown: string;
  agent_id: CanonicalAgentId | `custom-${string}` | 'fallback';
  fallback_report: string | null;
  failure_category?: DiaryFailureCategory | null;
}

export interface ProviderRunContext {
  signal?: AbortSignal;
  assertLease?: () => void;
  recordOutcome?: (result: DiaryDraftResult, metadata?: ProviderOutcomeMetadata) => void;
  shouldSkipAntigravity?: () => boolean;
  onAntigravityAuthFailure?: () => void;
}

export type DailySummaryDraftGenerator = (prompt: string, context?: ProviderRunContext) => Promise<DiaryDraftResult>;

export interface ExecFileResult {
  stdout: string;
  stderr: string;
}

export type ExecFileImpl = (
  file: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeout: number;
    maxBuffer: number;
    shell: false;
    signal?: AbortSignal;
  },
) => Promise<ExecFileResult>;

export interface AntigravityDiaryAgentOptions {
  cliPath?: string;
  model?: string;
  systemPrompt?: string;
  printTimeout?: string;
  execTimeoutMs?: number;
  homeDir?: string;
  runDir?: string;
  execFileImpl?: ExecFileImpl;
}

export interface ClaudeDiaryAgentOptions {
  cliPath?: string;
  model?: string;
  systemPrompt?: string;
  execTimeoutMs?: number;
  homeDir?: string;
  runDir?: string;
  execFileImpl?: ExecFileImpl;
  sources?: AppSettings['agents'][number]['sources'];
}

export interface CodexDiaryAgentOptions extends Omit<ClaudeDiaryAgentOptions, 'sources'> {
  sources?: AppSettings['agents'][number]['sources'];
}

export interface OllamaDiaryAgentOptions {
  agentId?: `custom-${string}`;
  endpoint?: string;
  model?: string;
  systemPrompt?: string;
  execTimeoutMs?: number;
  thinking?: boolean;
  numCtx?: number;
  numPredict?: number;
  temperature?: number;
  topK?: number;
  topP?: number;
  minP?: number;
  repeatLastN?: number;
  repeatPenalty?: number;
  seed?: number | null;
  numThread?: number | null;
  numGpu?: number | null;
  keepAlive?: string;
  stop?: string[];
  fetchImpl?: (url: string, init: RequestInit) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
    text?: () => Promise<string>;
  }>;
}

export class DiaryAgentError extends Error {
  code = 'diary_agent_failed';
  /** Raw CLI stdout/stderr of a failed run, kept so provider-specific runners can explain it. */
  cliOutput?: string;
}

export class DiaryAgentAuthError extends DiaryAgentError {
  code = 'diary_agent_auth_failed';
}

export class DiaryAgentQuotaError extends DiaryAgentError {
  code = 'diary_agent_quota_exhausted';
}

export class DiaryAgentTimeoutError extends DiaryAgentError {
  code = 'diary_agent_timeout';
}

export class DiaryAgentEmptyOutputError extends DiaryAgentError {
  code = 'diary_agent_empty_output';
}

export class DiaryAgentToolFlowError extends DiaryAgentError {
  code = 'diary_agent_tool_flow_failed';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

export function classifyDiaryAgentFailure(error: unknown): DiaryFailureCategory {
  if (error instanceof DiaryAgentQuotaError) return 'quota';
  if (error instanceof DiaryAgentAuthError) return 'auth';
  if (error instanceof DiaryAgentTimeoutError) return 'timeout';
  if (error instanceof DiaryAgentEmptyOutputError) return 'empty_output';
  if (error instanceof DiaryAgentToolFlowError) return 'tool_flow';
  const text = errorText(error).toLowerCase();
  if (text.includes('resource_exhausted') || text.includes('individual quota reached') || text.includes('quota exceeded')) return 'quota';
  if (isAntigravityAuthFailureText(text)) return 'auth';
  if (text.includes('runcommand') || text.includes('tool confirmation') || /tool\s+\S*denied/.test(text) || text.includes('soft-deny') || text.includes('soft denying')) return 'tool_flow';
  if (text.includes('timeout') || text.includes('timed out') || text.includes('etimedout') || text.includes('aborted')) return 'timeout';
  if (text.includes('empty') && text.includes('output')) return 'empty_output';
  return 'provider_error';
}

export function isAntigravityAuthFailureText(value: string): boolean {
  const text = value.toLowerCase();
  if (text.includes('resource_exhausted') || text.includes('individual quota reached') || text.includes('quota exceeded')) return false;
  return text.includes(AUTH_MARKER) || text.includes('authentication required') ||
    text.includes('not logged in') || text.includes('please sign in to continue');
}

function safeFailureError(category: DiaryFailureCategory, fallback = 'AI provider failed'): DiaryAgentError {
  if (category === 'quota') return new DiaryAgentQuotaError('AI provider 額度已用完。');
  if (category === 'auth') return new DiaryAgentAuthError('AI provider 尚未登入。');
  if (category === 'timeout') return new DiaryAgentTimeoutError('AI provider 逾時。');
  if (category === 'empty_output') return new DiaryAgentEmptyOutputError('AI provider 回傳空內容。');
  if (category === 'tool_flow') return new DiaryAgentToolFlowError('AI provider 工具流程失敗。');
  return new DiaryAgentError(fallback);
}

function normalizeProviderError(error: unknown, fallback: string): DiaryAgentError {
  if (error instanceof DiaryAgentError) return error;
  return safeFailureError(classifyDiaryAgentFailure(error), fallback);
}

/** Only fixed diagnostics cross the CLI boundary; raw output may contain secrets. */
export function antigravityFailure(output: string, fallback = 'Antigravity CLI exited unsuccessfully'): DiaryAgentError {
  const text = output.toLowerCase();
  if (text.includes('resource_exhausted') || text.includes('individual quota reached') || text.includes('quota exceeded')) {
    return new DiaryAgentQuotaError('Antigravity CLI 額度已用完，請等待額度恢復後重試。');
  }
  if (isAntigravityAuthFailureText(text)) {
    return new DiaryAgentAuthError('Antigravity CLI 尚未登入；請在 Terminal 執行 `agy` 完成登入後重試。');
  }
  if (text.includes('runcommand') || text.includes('tool confirmation') || text.includes('soft-deny') || text.includes('soft denying')) {
    return new DiaryAgentToolFlowError('Antigravity CLI 工具流程失敗；已停止要求執行工具。');
  }
  if (text.includes('timeout') || text.includes('timed out') || text.includes('etimedout')) {
    return new DiaryAgentTimeoutError('Antigravity CLI 逾時。');
  }
  return new DiaryAgentError(fallback);
}

export function antigravityTimeoutFailure(output: string): DiaryAgentError {
  const failure = antigravityFailure(output);
  const category = classifyDiaryAgentFailure(failure);
  if (category === 'auth' || category === 'quota') return failure;
  return new DiaryAgentTimeoutError('Antigravity CLI 逾時。');
}

function defaultExecFile(file: string, args: string[], options: Parameters<ExecFileImpl>[2]): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    const child = nodeExecFile(file, args, options, (error, stdout, stderr) => {
      const result = { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
      if (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
        if (options.signal?.aborted) {
          reject(new DiaryAgentTimeoutError('Antigravity CLI 逾時。'));
          return;
        }
        const killedByTimeout = 'killed' in error && error.killed === true &&
          'signal' in error && error.signal === 'SIGTERM' && Number(options.timeout) > 0;
        const output = `${result.stdout}\n${result.stderr}`;
        const failure = code === 'ETIMEDOUT' || code === 'ABORT_ERR' || error.name === 'AbortError' || killedByTimeout
          ? antigravityTimeoutFailure(output)
          : antigravityFailure(output);
        failure.cliOutput = output;
        reject(failure);
        return;
      }
      resolve(result);
    });
    // `agy --print` also watches stdin; closing it makes print mode see EOF under Node execFile.
    child.stdin?.end();
  });
}


function safeEnv(homeDir: string): NodeJS.ProcessEnv {
  return buildSafeChildEnv({ ...process.env, PATH: `${join(homeDir, '.local', 'bin')}:${process.env.PATH ?? ''}` }, homeDir);
}

function defaultAgyPath(homeDir: string): string {
  const local = join(homeDir, '.local', 'bin', 'agy');
  return existsSync(local) ? local : 'agy';
}

function normalizeMarkdown(raw: string): string {
  const markdown = raw.trim();
  if (!markdown) throw new DiaryAgentEmptyOutputError('Antigravity CLI returned an empty diary draft');
  return maskAndTruncate(markdown, MAX_DRAFT_CHARS);
}

export function summarizeDiaryAgentFailure(err: unknown): string {
  const category = classifyDiaryAgentFailure(err);
  if (category === 'quota') return 'AI 額度已用完，今天先保留白話備援摘要。';
  if (category === 'auth') return 'AI 尚未登入，今天先保留白話備援摘要。';
  if (category === 'timeout') return 'AI 回應太久，今天先保留白話備援摘要。';
  if (category === 'empty_output') return 'AI 沒有回傳內容，今天先保留白話備援摘要。';
  if (category === 'tool_flow') return 'AI 嘗試走工具流程但未完成，今天先保留白話備援摘要。';
  if (category === 'provider_unavailable') return '目前沒有可用的 AI，今天先保留白話備援摘要。';
  return 'AI 產生摘要失敗，今天先保留白話備援摘要。';
}

function isDefaultCliModel(model: string | null | undefined): boolean {
  return !model || model.trim() === '' || model.trim() === 'Default (CLI config)';
}

function claudeModel(model: string | null | undefined): string | null {
  if (isDefaultCliModel(model)) return null;
  const value = model!.trim().toLowerCase();
  if (value.includes('opus')) return 'opus';
  if (value.includes('sonnet')) return 'sonnet';
  if (value.includes('haiku')) return 'haiku';
  return null;
}

export function createClaudePromptRunner(options: ClaudeDiaryAgentOptions = {}): (prompt: string, context?: ProviderRunContext) => Promise<string> {
  const homeDir = options.homeDir ?? homedir();
  const resolution = options.sources
    ? resolveCanonicalAgentExecutable('claude-code', options.sources, { homeDir })
    : { path: null };
  const cliPath = options.cliPath ?? resolution.path ?? 'claude';
  const model = claudeModel(options.model);
  const execTimeoutMs = options.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
  const runDir = options.runDir ?? join(tmpdir(), 'devdiary-claude-runner');
  const execFileImpl = options.execFileImpl ?? defaultExecFile;
  mkdirSync(runDir, { recursive: true });
  return async (prompt: string, context: ProviderRunContext = {}) => {
    context.assertLease?.();
    const args = ['-p', maskAndTruncate(prompt, MAX_PROMPT_CHARS), '--output-format', 'text', '--max-turns', '1'];
    if (model) args.push('--model', model);
    try {
      const result = await execFileImpl(cliPath, args, {
        cwd: runDir,
        env: safeEnv(homeDir),
        timeout: execTimeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        shell: false,
        signal: context.signal,
      });
      context.assertLease?.();
      return normalizeMarkdown(result.stdout);
    } catch {
      context.assertLease?.();
      throw new DiaryAgentError('Claude Code CLI exited unsuccessfully');
    }
  };
}

export function codexModel(model: string | null | undefined): string | null {
  if (isDefaultCliModel(model)) return null;
  const value = model!.trim().toLowerCase().replace(/\s+/g, '-');
  return /^[a-z0-9][a-z0-9._-]{0,80}$/.test(value) ? value : null;
}

/** Turns Codex CLI failure output into an actionable, plain-language error. */
export function codexFailure(error: unknown): DiaryAgentError {
  if (error instanceof DiaryAgentTimeoutError) return error;
  const output = error instanceof DiaryAgentError ? error.cliOutput ?? '' : '';
  const text = output.toLowerCase();
  if (text.includes('model_not_found') || text.includes('model is not supported')) {
    const model = /the '([^']{1,80})' model/i.exec(output)?.[1];
    return new DiaryAgentError(`Codex CLI 使用的模型${model ? `（${model}）` : ''}不支援目前登入的帳號；請到「設定 → Agents → Codex CLI」選一個可用模型，或修改 ~/.codex/config.toml 的 model。`);
  }
  if (/usage limit|rate limit|quota|purchase more credits/.test(text)) {
    return new DiaryAgentQuotaError('Codex CLI 額度已用完，請等待額度恢復後重試。');
  }
  if (/not logged in|login required|unauthori[sz]ed|codex login/.test(text)) {
    return new DiaryAgentAuthError('Codex CLI 尚未登入；請在 Terminal 執行 `codex login` 後重試。');
  }
  return new DiaryAgentError('Codex CLI exited unsuccessfully');
}

export function createCodexPromptRunner(options: CodexDiaryAgentOptions = {}): (prompt: string, context?: ProviderRunContext) => Promise<string> {
  const homeDir = options.homeDir ?? homedir();
  const resolution = options.sources
    ? resolveCanonicalAgentExecutable('codex-cli', options.sources, { homeDir })
    : { path: null };
  const cliPath = options.cliPath ?? resolution.path;
  const execTimeoutMs = options.execTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
  const parent = options.runDir ?? join(tmpdir(), 'devdiary-codex-runner');
  const execFileImpl = options.execFileImpl ?? defaultExecFile;
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  return async (prompt: string, context: ProviderRunContext = {}) => {
    context.assertLease?.();
    if (!cliPath) throw new DiaryAgentError('Codex CLI executable is unavailable');
    const temporaryCwd = mkdtempSync(join(parent, 'run-'));
    try {
      const args = ['exec', '--sandbox', 'read-only', '--ephemeral', '--cd', temporaryCwd, '--skip-git-repo-check', '--color', 'never'];
      const model = codexModel(options.model);
      if (model) args.push('-m', model);
      args.push(maskAndTruncate(prompt, MAX_PROMPT_CHARS));
      const result = await execFileImpl(cliPath, args, {
        cwd: temporaryCwd,
        env: safeEnv(homeDir),
        timeout: execTimeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        shell: false,
        signal: context.signal,
      });
      context.assertLease?.();
      return normalizeMarkdown(result.stdout);
    } catch (error) {
      context.assertLease?.();
      throw codexFailure(error);
    } finally {
      rmSync(temporaryCwd, { recursive: true, force: true });
    }
  };
}

export function createAntigravityPromptRunner(options: AntigravityDiaryAgentOptions = {}): (prompt: string, context?: ProviderRunContext) => Promise<string> {
  const homeDir = options.homeDir ?? homedir();
  const cliPath = options.cliPath ?? process.env.DEVDIARY_ANTIGRAVITY_BIN ?? process.env.AGY_CLI_PATH ?? defaultAgyPath(homeDir);
  // An explicit CLI-default choice must not revive a retired environment pin.
  // Unconfigured callers may still opt into the legacy environment override.
  const configuredModel = options.model?.trim();
  const automaticGemini = configuredModel === 'Auto (Gemini)';
  const model = configuredModel === 'Default (CLI config)'
    ? null
    : configuredModel || process.env.DEVDIARY_ANTIGRAVITY_MODEL?.trim() || null;
  const printTimeout = options.printTimeout ?? process.env.DEVDIARY_ANTIGRAVITY_PRINT_TIMEOUT ?? DEFAULT_PRINT_TIMEOUT;
  const execTimeoutMs = options.execTimeoutMs ?? Number(process.env.DEVDIARY_ANTIGRAVITY_EXEC_TIMEOUT_MS ?? DEFAULT_EXEC_TIMEOUT_MS);
  const runDir = options.runDir ?? join(tmpdir(), 'devdiary-antigravity-runner');
  const execFileImpl = options.execFileImpl ?? defaultExecFile;
  mkdirSync(runDir, { recursive: true });

  let discoveredModel: string | null = null;
  return async (prompt: string, context: ProviderRunContext = {}) => {
    context.assertLease?.();
    context.signal?.throwIfAborted();
    if (context.shouldSkipAntigravity?.()) {
      throw new DiaryAgentAuthError('Antigravity CLI 尚未登入；本輪已停止重複呼叫。');
    }
    let selectedModel = model;
    if (automaticGemini) {
      if (!discoveredModel) {
        try {
          const catalog = await execFileImpl(cliPath, ['models'], {
            cwd: runDir, env: safeEnv(homeDir), timeout: Math.min(execTimeoutMs, 30_000),
            maxBuffer: 256 * 1024, shell: false, signal: context.signal,
          });
          context.assertLease?.();
          context.signal?.throwIfAborted();
          discoveredModel = catalog.stdout.split(/\r?\n/)
            .map((line) => line.trim().split(/\s+/)[0] ?? '')
            .find((id) => /^gemini-[a-z0-9][a-z0-9.-]{0,120}$/.test(id)) ?? null;
          if (!discoveredModel) throw antigravityFailure(`${catalog.stdout}\n${catalog.stderr}`, 'Antigravity CLI 沒有可用的 Gemini 模型。');
        } catch (error) {
          discoveredModel = null;
          context.assertLease?.();
          context.signal?.throwIfAborted();
          if (classifyDiaryAgentFailure(error) === 'auth') context.onAntigravityAuthFailure?.();
          if (error instanceof DiaryAgentError) throw error;
          throw new DiaryAgentError('Antigravity CLI 無法取得 Gemini 模型清單。');
        }
      }
      selectedModel = discoveredModel;
    }
    context.assertLease?.();
    context.signal?.throwIfAborted();
    if (context.shouldSkipAntigravity?.()) {
      throw new DiaryAgentAuthError('Antigravity CLI 尚未登入；本輪已停止重複呼叫。');
    }
    const args = ['--sandbox', '--disable-slash-commands', ...(selectedModel ? ['--model', selectedModel] : []), '--print-timeout', printTimeout, '--print', maskAndTruncate(prompt, MAX_PROMPT_CHARS)];
    let result: ExecFileResult;
    try {
      result = await execFileImpl(cliPath, args, {
        cwd: runDir,
        env: safeEnv(homeDir),
        timeout: execTimeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        shell: false,
        signal: context.signal,
      });
      context.assertLease?.();
    } catch (err) {
      context.assertLease?.();
      if (classifyDiaryAgentFailure(err) === 'auth') context.onAntigravityAuthFailure?.();
      if (err instanceof DiaryAgentError) throw err;
      throw normalizeProviderError(err, 'Antigravity CLI exited unsuccessfully');
    }

    const combined = `${result.stdout}\n${result.stderr}`.toLowerCase();
    if (isAntigravityAuthFailureText(combined) || combined.includes('resource_exhausted') || combined.includes('individual quota reached') || combined.includes('quota exceeded') || combined.includes('runcommand') || combined.includes('tool confirmation') || combined.includes('soft-deny') || combined.includes('soft denying')) {
      const failure = antigravityFailure(combined);
      if (classifyDiaryAgentFailure(failure) === 'auth') context.onAntigravityAuthFailure?.();
      throw failure;
    }
    return normalizeMarkdown(result.stdout);
  };
}

function normalizeOllamaEndpoint(endpoint: string | undefined): string {
  try {
    return normalizeConfiguredOllamaEndpoint(endpoint || process.env.DEVDIARY_OLLAMA_ENDPOINT || DEFAULT_OLLAMA_ENDPOINT);
  } catch {
    throw new DiaryAgentError('Ollama endpoint must use an origin-only local or private host');
  }
}

function ollamaModel(model: string | null | undefined): string {
  const value = model?.trim();
  if (!value || value === 'custom' || value === 'Default (CLI config)') {
    return process.env.DEVDIARY_OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL;
  }
  return value;
}

function createOllamaPromptRunner(options: OllamaDiaryAgentOptions = {}): (prompt: string, context?: ProviderRunContext) => Promise<string> {
  const endpoint = normalizeOllamaEndpoint(options.endpoint);
  const model = ollamaModel(options.model);
  const execTimeoutMs = options.execTimeoutMs ?? Number(process.env.DEVDIARY_OLLAMA_EXEC_TIMEOUT_MS ?? DEFAULT_EXEC_TIMEOUT_MS);
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as OllamaDiaryAgentOptions['fetchImpl']);
  if (!fetchImpl) throw new DiaryAgentError('Ollama fetch runtime is unavailable');

  return async (prompt: string, context: ProviderRunContext = {}) => {
    context.assertLease?.();
    const controller = new AbortController();
    const abortFromParent = () => controller.abort(context.signal?.reason);
    if (context.signal?.aborted) abortFromParent();
    else context.signal?.addEventListener('abort', abortFromParent, { once: true });
    const timer = setTimeout(() => controller.abort(), execTimeoutMs);
    try {
      const res = await fetchImpl(`${endpoint}/api/generate`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: maskAndTruncate(prompt, MAX_PROMPT_CHARS),
          stream: false,
          think: options.thinking ?? false,
          keep_alive: options.keepAlive ?? '5m',
          options: {
            temperature: options.temperature ?? 0.2,
            num_ctx: options.numCtx ?? 4096,
            num_predict: options.numPredict ?? 1024,
            top_k: options.topK ?? 40,
            top_p: options.topP ?? 0.9,
            min_p: options.minP ?? 0,
            repeat_last_n: options.repeatLastN ?? 64,
            repeat_penalty: options.repeatPenalty ?? 1.1,
            ...(options.seed == null ? {} : { seed: options.seed }),
            ...(options.numThread == null ? {} : { num_thread: options.numThread }),
            ...(options.numGpu == null ? {} : { num_gpu: options.numGpu }),
            ...(options.stop?.length ? { stop: options.stop } : {}),
          },
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new DiaryAgentError(`Ollama generate failed with HTTP ${res.status}`);
      const body = await res.json();
      context.assertLease?.();
      if (!body || typeof body !== 'object' || typeof (body as { response?: unknown }).response !== 'string') {
        throw new DiaryAgentError('Ollama returned an invalid diary draft');
      }
      return normalizeMarkdown((body as { response: string }).response);
    } catch (err) {
      context.assertLease?.();
      if (err instanceof DiaryAgentError) throw err;
      if (err instanceof Error && err.name === 'AbortError') throw new DiaryAgentError('Ollama generate timeout');
      throw new DiaryAgentError('Ollama generate failed');
    } finally {
      clearTimeout(timer);
      context.signal?.removeEventListener('abort', abortFromParent);
    }
  };
}

export function createAntigravityDailySummaryAgent(options: AntigravityDiaryAgentOptions = {}): DailySummaryDraftGenerator {
  const runPrompt = createAntigravityPromptRunner(options);
  return async (prompt, context) => ({
    markdown: await runPrompt(prompt, context),
    agent_id: 'antigravity-cli',
    fallback_report: null,
  });
}

export function createClaudeDailySummaryAgent(options: ClaudeDiaryAgentOptions = {}): DailySummaryDraftGenerator {
  const runPrompt = createClaudePromptRunner(options);
  return async (prompt, context) => ({ markdown: await runPrompt(prompt, context), agent_id: 'claude-code', fallback_report: null });
}

export function createCodexDailySummaryAgent(options: CodexDiaryAgentOptions = {}): DailySummaryDraftGenerator {
  const runPrompt = createCodexPromptRunner(options);
  return async (prompt, context) => ({ markdown: await runPrompt(prompt, context), agent_id: 'codex-cli', fallback_report: null });
}

export function createOllamaDailySummaryAgent(options: OllamaDiaryAgentOptions = {}): DailySummaryDraftGenerator {
  const runPrompt = createOllamaPromptRunner(options);
  const agentId = options.agentId ?? 'custom-ollama';
  return async (prompt, context) => ({
    markdown: await runPrompt(prompt, context),
    agent_id: agentId,
    fallback_report: null,
  });
}

function isOllamaCustomAgent(agent: CustomAgentSettings | undefined): agent is CustomAgentSettings {
  if (!agent || agent.enabled === false) return false;
  const haystack = [
    agent.id,
    agent.display_name,
    agent.model,
    agent.executable_path,
    agent.version ?? '',
  ].join(' ').toLowerCase();
  return haystack.includes('ollama');
}

function customOllamaOptions(agent: CustomAgentSettings, systemPrompt?: string): OllamaDiaryAgentOptions {
  const provider = agent.ollama;
  return {
    agentId: agent.id as `custom-${string}`,
    endpoint: provider?.endpoint,
    model: provider?.model ?? agent.model,
    systemPrompt,
    execTimeoutMs: provider?.timeout_ms,
    thinking: provider?.thinking,
    numCtx: provider?.num_ctx,
    numPredict: provider?.num_predict,
    temperature: provider?.temperature,
    topK: provider?.top_k,
    topP: provider?.top_p,
    minP: provider?.min_p,
    repeatLastN: provider?.repeat_last_n,
    repeatPenalty: provider?.repeat_penalty,
    seed: provider?.seed,
    numThread: provider?.num_thread,
    numGpu: provider?.num_gpu,
    keepAlive: provider?.keep_alive,
    stop: provider?.stop,
  };
}

export function createConfiguredDailySummaryAgent(settings: AppSettings): DailySummaryDraftGenerator | null {
  if (settings.default_diary_agent?.startsWith('custom-')) {
    const custom = settings.custom_agents.find((agent) => agent.id === settings.default_diary_agent);
    if (isOllamaCustomAgent(custom)) return createOllamaDailySummaryAgent(customOllamaOptions(custom));
    return null;
  }
  const claude = settings.agents.find((agent) => agent.id === 'claude-code');
  if (settings.default_diary_agent === 'claude-code' && claude?.enabled !== false) {
    if (!claude || !resolveCanonicalAgentExecutable('claude-code', claude.sources, { homeDir: homedir() }).path) return null;
    return createClaudeDailySummaryAgent({ model: claude?.model, sources: claude?.sources });
  }
  const codex = settings.agents.find((agent) => agent.id === 'codex-cli');
  if (settings.default_diary_agent === 'codex-cli' && codex?.enabled !== false) {
    if (!codex || !resolveCanonicalAgentExecutable('codex-cli', codex.sources, { homeDir: homedir() }).path) return null;
    return createCodexDailySummaryAgent({ model: codex.model, sources: codex.sources });
  }
  const antigravity = settings.agents.find((agent) => agent.id === 'antigravity-cli');
  if (settings.default_diary_agent !== 'antigravity-cli' || antigravity?.enabled === false) return null;
  return createAntigravityDailySummaryAgent({
    model: antigravity?.model,
    cliPath: antigravity?.sources.executable.mode === 'custom' ? antigravity.sources.executable.configured_path ?? undefined : undefined,
  });
}

export async function generateDailySummaryDraft(
  prompt: string,
  fallbackMarkdown: string,
  generator: DailySummaryDraftGenerator | null | undefined,
  context: ProviderRunContext = {},
): Promise<DiaryDraftResult> {
  context.assertLease?.();
  if (!generator) {
    return {
      markdown: maskOrDrop(fallbackMarkdown),
      agent_id: 'fallback',
      fallback_report: '目前沒有可用的 AI，今天先保留白話備援摘要。',
      failure_category: 'provider_unavailable',
    };
  }
  try {
    const result = await generator(maskOrDrop(prompt), context);
    context.assertLease?.();
    if (!result || typeof result.markdown !== 'string' || !result.markdown.trim()) {
      return {
        markdown: maskOrDrop(`${fallbackMarkdown}\n\n> AI provider 回傳空內容，今天先保留白話備援摘要。`),
        agent_id: 'fallback',
        fallback_report: 'AI provider 回傳空內容。',
        failure_category: 'empty_output',
      };
    }
    return { ...result, markdown: maskOrDrop(result.markdown), fallback_report: result.fallback_report ? maskOrDrop(result.fallback_report) : null };
  } catch (err) {
    context.assertLease?.();
    const failureCategory = classifyDiaryAgentFailure(err);
    const reason = summarizeDiaryAgentFailure(err);
    return {
      markdown: maskOrDrop(`${fallbackMarkdown}\n\n> ${reason}`),
      agent_id: 'fallback',
      fallback_report: reason ? maskOrDrop(reason) : null,
      failure_category: failureCategory,
    };
  }
}
