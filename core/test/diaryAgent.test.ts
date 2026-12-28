import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import {
  classifyDiaryAgentFailure,
  createAntigravityDailySummaryAgent,
  createAntigravityPromptRunner,
  createClaudeDailySummaryAgent,
  createCodexDailySummaryAgent,
  createConfiguredDailySummaryAgent,
  createOllamaDailySummaryAgent,
  DiaryAgentError,
  generateDailySummaryDraft,
  type ExecFileImpl,
} from '../src/services/diaryAgent.js';
import { updateCanonicalAgentSources, updateSettings } from '../src/services/settings.js';

const TODAY = '2026-06-28';
const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'devdiary-diary-agent-'));
  roots.push(root);
  return root;
}

const PROMPT = 'fixture prompt';
const FALLBACK = '## 備援摘要';

function freshDb() {
  const db = openDb(':memory:');
  seedDatabase(db, { today: TODAY, days: 15, seed: 1337 });
  return db;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('AI summary provider', () => {
  describe('function 邏輯', () => {
    it('Antigravity summary agent invokes agy with argv, temp cwd, and --print prompt', async () => {
      const runDir = tempRoot();
      const calls: Array<{ file: string; args: string[]; cwd: string; shell: false }> = [];
      const execFileImpl: ExecFileImpl = async (file, args, options) => {
        calls.push({ file, args, cwd: options.cwd, shell: options.shell });
        return { stdout: '## 測試撮要\n- 已整理今日進展。', stderr: '' };
      };

      const agent = createAntigravityDailySummaryAgent({
        cliPath: '/tmp/fake-agy',
        model: 'Gemini 3.5 Flash (High)',
        printTimeout: '10s',
        execTimeoutMs: 1000,
        homeDir: tempRoot(),
        runDir,
        execFileImpl,
      });
      const result = await agent(PROMPT);

      expect(result.agent_id).toBe('antigravity-cli');
      expect(result.markdown).toContain('測試撮要');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.file).toBe('/tmp/fake-agy');
      expect(calls[0]!.args.slice(0, 7)).toEqual([
        '--sandbox',
        '--disable-slash-commands',
        '--model',
        'Gemini 3.5 Flash (High)',
        '--print-timeout',
        '10s',
        '--print',
      ]);
      expect(calls[0]!.args.at(-1)).toBe(PROMPT);
      expect(calls[0]!.cwd).toBe(runDir);
      expect(calls[0]!.shell).toBe(false);
    });

    it('Antigravity CLI default omits model while explicit and environment overrides are preserved', async () => {
      const previous = process.env.DEVDIARY_ANTIGRAVITY_MODEL;
      const cases = [
        { model: undefined, env: undefined, expected: null },
        { model: '', env: undefined, expected: null },
        { model: '   ', env: '   ', expected: null },
        { model: 'Default (CLI config)', env: 'retired-model', expected: null },
        { model: '  Default (CLI config)  ', env: 'retired-model', expected: null },
        { model: undefined, env: ' environment-model ', expected: 'environment-model' },
        { model: ' explicit-model ', env: 'environment-model', expected: 'explicit-model' },
      ];
      try {
        for (const item of cases) {
          if (item.env === undefined) delete process.env.DEVDIARY_ANTIGRAVITY_MODEL;
          else process.env.DEVDIARY_ANTIGRAVITY_MODEL = item.env;
          let actual: string[] = [];
          const run = createAntigravityPromptRunner({
            model: item.model, runDir: tempRoot(),
            execFileImpl: async (_file, args) => { actual = args; return { stdout: 'ok', stderr: '' }; },
          });
          await run('safe fixture');
          expect(actual.includes('--model')).toBe(item.expected !== null);
          if (item.expected !== null) expect(actual[actual.indexOf('--model') + 1]).toBe(item.expected);
          expect(actual.slice(-2)).toEqual(['--print', 'safe fixture']);
        }
      } finally {
        if (previous === undefined) delete process.env.DEVDIARY_ANTIGRAVITY_MODEL;
        else process.env.DEVDIARY_ANTIGRAVITY_MODEL = previous;
      }
    });

    it('Antigravity default exec closes stdin so print mode can finish', async () => {
      const cliRoot = tempRoot();
      const cliPath = join(cliRoot, 'fake-agy.js');
      writeFileSync(
        cliPath,
        [
          '#!/usr/bin/env node',
          'process.stdin.resume();',
          "process.stdin.on('end', () => {",
          "  process.stdout.write('## stdin closed\\n- fake summary completed.\\n');",
          '});',
        ].join('\n'),
      );
      chmodSync(cliPath, 0o755);

      // Generous so a cold Node start under full-suite load is not mistaken for a hang;
      // a CLI that never sees stdin EOF still hits this limit and fails the test.
      const agent = createAntigravityDailySummaryAgent({
        cliPath,
        execTimeoutMs: 10_000,
        homeDir: tempRoot(),
        runDir: tempRoot(),
      });

      const result = await agent(PROMPT);

      expect(result.agent_id).toBe('antigravity-cli');
      expect(result.markdown).toContain('stdin closed');
    }, 15_000);

    it('Antigravity auth / empty output falls back to the fallback text', async () => {
      const authAgent = createAntigravityDailySummaryAgent({
        cliPath: '/tmp/fake-agy',
        homeDir: tempRoot(),
        runDir: tempRoot(),
        execFileImpl: async () => ({ stdout: 'You are not logged into Antigravity', stderr: '' }),
      });

      const draft = await generateDailySummaryDraft(PROMPT, FALLBACK, authAgent);

      expect(draft.agent_id).toBe('fallback');
      expect(draft.markdown).toContain('備援摘要');
      expect(draft.fallback_report).toContain('AI 尚未登入');
      expect(draft.failure_category).toBe('auth');
    });

    it('AI 空輸出與工具流程錯誤會留下安全分類', async () => {
      const emptyAgent = createAntigravityDailySummaryAgent({
        cliPath: '/tmp/fake-agy',
        homeDir: tempRoot(),
        runDir: tempRoot(),
        execFileImpl: async () => ({ stdout: '   ', stderr: '' }),
      });
      const emptyDraft = await generateDailySummaryDraft(PROMPT, FALLBACK, emptyAgent);
      expect(emptyDraft.failure_category).toBe('empty_output');

      const toolFlowAgent = createAntigravityDailySummaryAgent({
        cliPath: '/tmp/fake-agy',
        homeDir: tempRoot(),
        runDir: tempRoot(),
        execFileImpl: async () => ({ stdout: '', stderr: 'RunCommand tool confirmation was denied' }),
      });
      const toolFlowDraft = await generateDailySummaryDraft(PROMPT, FALLBACK, toolFlowAgent);
      expect(toolFlowDraft.failure_category).toBe('tool_flow');
      expect(toolFlowDraft.fallback_report).not.toContain('RunCommand');
    });

    it('Ollama summary agent calls local generate API with selected model', async () => {
      const calls: Array<{ url: string; body: { model: string; prompt: string; stream: boolean } }> = [];
      const agent = createOllamaDailySummaryAgent({
        agentId: 'custom-ollama',
        endpoint: 'http://127.0.0.1:11434',
        model: 'qwen3.6:27b',
        fetchImpl: async (url, init) => {
          calls.push({ url, body: JSON.parse(String(init.body)) });
          return {
            ok: true,
            status: 200,
            json: async () => ({ response: '## Ollama 撮要\n- 已透過本機 Qwen 產生。' }),
          };
        },
      });

      const result = await agent(PROMPT);

      expect(result.agent_id).toBe('custom-ollama');
      expect(result.markdown).toContain('Ollama 撮要');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe('http://127.0.0.1:11434/api/generate');
      expect(calls[0]!.body.model).toBe('qwen3.6:27b');
      expect(calls[0]!.body.stream).toBe(false);
      expect(calls[0]!.body.prompt).toBe(PROMPT);
    });

    it('Ollama request forwards bounded thinking/output options and refuses redirects', async () => {
      let captured: RequestInit | undefined;
      const agent = createOllamaDailySummaryAgent({
        endpoint: 'http://127.0.0.1:11434', model: 'qwen3:8b', thinking: false,
        numPredict: 128, numCtx: 4096, keepAlive: '5m',
        fetchImpl: async (_url, init) => {
          captured = init;
          return { ok: true, status: 200, json: async () => ({ response: '## bounded' }) };
        },
      });
      await agent(PROMPT);
      expect(captured?.redirect).toBe('error');
      expect(JSON.parse(String(captured?.body))).toMatchObject({
        model: 'qwen3:8b', think: false, keep_alive: '5m', stream: false,
        options: { num_predict: 128, num_ctx: 4096 },
      });
    });

    it('Ollama runner accepts a normalized private LAN host and still rejects a public host', async () => {
      let requested = '';
      const privateAgent = createOllamaDailySummaryAgent({
        endpoint: 'http://192.168.1.44:11434',
        fetchImpl: async (url) => {
          requested = String(url);
          return { ok: true, status: 200, json: async () => ({ response: '## private host' }) };
        },
      });
      await privateAgent(PROMPT);
      expect(requested).toBe('http://192.168.1.44:11434/api/generate');
      expect(() => createOllamaDailySummaryAgent({ endpoint: 'https://example.com' })).toThrow('local or private host');
    });

    it('Claude summary agent uses print mode, a safe env, and never uses a project cwd', async () => {
      const calls: Array<{ file: string; args: string[]; options: Parameters<ExecFileImpl>[2] }> = [];
      const home = tempRoot();
      const runDir = tempRoot();
      const agent = createClaudeDailySummaryAgent({
        cliPath: '/tmp/claude-fixture',
        model: 'Sonnet 5',
        homeDir: home,
        runDir,
        execFileImpl: async (file, args, options) => {
          calls.push({ file, args, options });
          return { stdout: '## Claude 撮要\n- 安全 print mode。', stderr: '' };
        },
      });

      const result = await agent(PROMPT);

      expect(result.agent_id).toBe('claude-code');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.file).toBe('/tmp/claude-fixture');
      expect(calls[0]!.args).toContain('-p');
      expect(calls[0]!.args).toContain('--output-format');
      expect(calls[0]!.args).toContain('text');
      expect(calls[0]!.args).toContain('--model');
      expect(calls[0]!.args).toContain('sonnet');
      expect(calls[0]!.options.shell).toBe(false);
      expect(calls[0]!.options.cwd).toBe(runDir);
      expect(calls[0]!.options.env.HOME).toBe(home);
      expect(calls[0]!.options.env.USER).toBe(process.env.USER);
      expect(calls[0]!.options.env.TERM).toBe(process.env.TERM);
      expect(calls[0]!.options.env.SHELL).toBe(process.env.SHELL);
      expect(calls[0]!.options.env.PWD).toBeUndefined();
      expect(calls[0]!.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    });

    it('Codex summary agent uses a read-only ephemeral exec contract and cleans its temporary cwd', async () => {
      const calls: Array<{ file: string; args: string[]; options: Parameters<ExecFileImpl>[2] }> = [];
      const parent = tempRoot();
      const agent = createCodexDailySummaryAgent({
        cliPath: '/tmp/codex-fixture', homeDir: tempRoot(), runDir: parent,
        execFileImpl: async (file, args, options) => {
          calls.push({ file, args, options });
          return { stdout: '## Codex 撮要\n- 安全 exec。', stderr: '' };
        },
      });
      const result = await agent(PROMPT);

      expect(result.agent_id).toBe('codex-cli');
      expect(calls[0]!.file).toBe('/tmp/codex-fixture');
      expect(calls[0]!.args.slice(0, 8)).toEqual(['exec', '--sandbox', 'read-only', '--ephemeral', '--cd', calls[0]!.options.cwd, '--skip-git-repo-check', '--color']);
      expect(calls[0]!.args).toContain('never');
      expect(calls[0]!.options.shell).toBe(false);
      expect(calls[0]!.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(() => rmSync(calls[0]!.options.cwd, { recursive: true })).toThrow();
    });

    it('Codex summary agent passes a configured model and surfaces model_not_found in plain language', async () => {
      const calls: Array<{ args: string[] }> = [];
      const rejected = new DiaryAgentError('exit 1');
      rejected.cliOutput = 'ERROR: {"type":"error","status":400,"error":{"message":"The \'gpt-9-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}';
      const agent = createCodexDailySummaryAgent({
        model: 'gpt-6-sol', cliPath: '/tmp/codex-fixture', homeDir: tempRoot(), runDir: tempRoot(),
        execFileImpl: async (_file, args) => {
          calls.push({ args });
          throw rejected;
        },
      });

      const failure = (await agent(PROMPT).catch((error: unknown) => error)) as Error;

      expect(calls[0]!.args).toContain('-m');
      expect(calls[0]!.args[calls[0]!.args.indexOf('-m') + 1]).toBe('gpt-6-sol');
      expect(failure.message).toContain('gpt-9-sol');
      expect(failure.message).toContain('不支援');
    });

    it('Codex summary agent keeps the CLI default model when none is chosen and classifies quota output', async () => {
      const calls: Array<{ args: string[] }> = [];
      const rejected = new DiaryAgentError('exit 1');
      rejected.cliOutput = "You've hit your usage limit. Try again at 3:00 PM.";
      const agent = createCodexDailySummaryAgent({
        model: 'Default (CLI config)', cliPath: '/tmp/codex-fixture', homeDir: tempRoot(), runDir: tempRoot(),
        execFileImpl: async (_file, args) => {
          calls.push({ args });
          throw rejected;
        },
      });

      const failure = await agent(PROMPT).catch((error: unknown) => error);

      expect(calls[0]!.args).not.toContain('-m');
      expect(classifyDiaryAgentFailure(failure)).toBe('quota');
    });

    it('configured Codex summary agent falls back without executing an unresolved binary', () => {
      const db = freshDb();
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      const selected = updateSettings(db, { default_diary_agent: 'codex-cli' }, runtime);
      const settings = updateCanonicalAgentSources(db, 'codex-cli', {
        executable: { mode: 'custom', configured_path: '/tmp/missing-codex' },
        activity_logs: { mode: 'auto', configured_data_roots: [] },
      }, runtime, selected.revision);

      expect(createConfiguredDailySummaryAgent(settings)).toBeNull();
    });

    it('configured custom Ollama agent can generate diary drafts', async () => {
      const db = freshDb();
      const settings = updateSettings(
        db,
        {
          custom_agents: [{
            id: 'custom-ollama',
            display_name: 'Ollama Qwen',
            model: 'qwen3.6:27b',
            reasoning: 'high',
            executable_path: '/usr/local/bin/ollama',
            probe_arg: '--version',
            enabled: true,
            status: 'connected',
            version: 'ollama version 0.20.0',
            checked_at: '2026-07-02T00:00:00.000Z',
            error_message: null,
          }],
          default_diary_agent: 'custom-ollama',
        },
        { activeDbPath: ':memory:', projectRoots: [] },
      );
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ response: '## Qwen 撮要\n- custom agent provider ok.' }),
      })) as unknown as typeof fetch;
      try {
        const generator = createConfiguredDailySummaryAgent(settings);
        const result = await generator!(PROMPT);

        expect(result.agent_id).toBe('custom-ollama');
        expect(result.markdown).toContain('Qwen 撮要');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('CLI failure details are sanitized before fallback draft persistence', async () => {
      const failingAgent = createAntigravityDailySummaryAgent({
        cliPath: '/tmp/fake-agy',
        homeDir: tempRoot(),
        runDir: tempRoot(),
        execFileImpl: async () => {
          throw new Error(`Command failed: /tmp/fake-agy --print /private/project-root SECRET_TOKEN`);
        },
      });

      const draft = await generateDailySummaryDraft(PROMPT, FALLBACK, failingAgent);

      expect(draft.agent_id).toBe('fallback');
      expect(draft.fallback_report).toBe('AI 產生摘要失敗，今天先保留白話備援摘要。');
      expect(draft.markdown).not.toContain('/private/project-root');
      expect(draft.markdown).not.toContain('SECRET_TOKEN');
    });

  });
});
