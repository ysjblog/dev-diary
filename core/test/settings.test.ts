import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import { createServer } from '../src/server.js';
import {
  DEFAULT_DAILY_HIGHLIGHT_PROMPT,
  getSettings,
  recordScanOperation,
  startScanOperationHeartbeat,
  updateCanonicalAgentSources,
  updateSettings,
  SettingsValidationError,
} from '../src/services/settings.js';
import { createConfiguredScanProvider } from '../src/services/scans.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

const roots: string[] = [];
const sourceRuntime = { activeDbPath: '/tmp/settings-sources.sqlite', projectRoots: [] };
// Immutable release tag; unlike a commit SHA it survives history rewrites.
const V0_1_3_REVISION = 'v0.1.3^{commit}';
// The public repository starts from a single commit and may not have old tags.
const HAS_V0_1_3 = (() => {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', V0_1_3_REVISION], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'devdiary-settings-'));
  roots.push(root);
  return root;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initRepo(root: string, name: string): string {
  const repo = join(root, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'main']);
  writeFileSync(join(repo, 'README.md'), `# ${name}\n`);
  git(repo, ['add', 'README.md']);
  git(repo, ['-c', 'user.name=DevDiary Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Initial commit']);
  return repo;
}

async function closeServer(server: ReturnType<ReturnType<typeof createServer>['listen']>): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('Settings backend', () => {
  describe('function 邏輯', () => {
    it('legacy settings migrate canonical sources and revision without changing existing agent preferences', () => {
      const db = openDb(':memory:');
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        'core',
        JSON.stringify({ agents: [{ id: 'codex-cli', enabled: false, model: 'GPT-5.4', reasoning: 'high' }] }),
        '2026-07-12T00:00:00.000Z',
      );

      const settings = getSettings(db, sourceRuntime);
      const codex = settings.agents.find((agent) => agent.id === 'codex-cli')!;
      expect(settings.revision).toBe(0);
      expect(codex.enabled).toBe(false);
      expect(codex.sources).toEqual({
        executable: { mode: 'auto', configured_path: null },
        activity_logs: { mode: 'auto', configured_data_roots: [] },
      });
    });

    it('targeted canonical source update is revision guarded and does not overwrite scheduler settings', () => {
      const db = openDb(':memory:');
      const first = updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '21:30' } }, sourceRuntime);
      const updated = updateCanonicalAgentSources(
        db,
        'codex-cli',
        {
          executable: { mode: 'custom', configured_path: '/tmp/codex' },
          activity_logs: { mode: 'custom', configured_data_roots: ['/tmp/codex-data'] },
        },
        sourceRuntime,
        first.revision,
      );
      expect(updated.revision).toBe(first.revision + 1);
      expect(updated.daily_scheduler).toMatchObject({ enabled: true, run_time_local: '21:30' });
      expect(updated.agents.find((agent) => agent.id === 'codex-cli')?.sources.activity_logs).toEqual({
        mode: 'custom',
        configured_data_roots: ['/tmp/codex-data'],
      });
      expect(() => updateCanonicalAgentSources(db, 'codex-cli', updated.agents[1]!.sources, sourceRuntime, first.revision)).toThrow('Settings changed');
    });
    it('GET settings defaults include runtime metadata and canonical agents', () => {
      const db = openDb(':memory:');
      const settings = getSettings(db, {
        activeDbPath: '/tmp/DevDiary.sqlite',
        projectRoots: ['/tmp/projects'],
      });

      expect(settings.project_roots).toEqual(['/tmp/projects']);
      expect(settings.excluded_paths).toEqual([]);
      expect(settings.project_doc_filenames).toEqual([
        'README.md',
        'docs/specs/MASTER.md',
        'docs/specs/dev-diary-macos-app.md',
        'MASTER.md',
        'master.md',
        'spec.md',
      ]);
      expect(settings.project_doc_folders).toEqual([]);
      expect(settings.scan_interval_minutes).toBe(60);
      expect(settings.default_diary_agent).toBe('claude-code');
      expect(settings.appearance).toBe('system');
      expect(settings.data_storage).toEqual({
        active_db_path: '/tmp/DevDiary.sqlite',
        desired_db_path: '/tmp/DevDiary.sqlite',
        restart_required: false,
      });
      expect(settings.scan_provider.provider).toBe('cli-logs');
      expect(settings.daily_scheduler).toEqual({
        enabled: false,
        run_time_local: '18:00',
        timezone: 'Asia/Taipei',
        last_run_date: null,
        last_run_at: null,
        last_status: 'idle',
        last_error: null,
        last_project_count: 0,
        semantics_version: null,
      });
      expect(settings.agents.map((agent) => [agent.id, agent.enabled])).toEqual([
        ['claude-code', true],
        ['codex-cli', true],
        ['antigravity-cli', true],
      ]);
      expect(settings.agents.map((agent) => [agent.id, agent.model, agent.reasoning])).toEqual([
        ['claude-code', 'Default (CLI config)', 'default'],
        ['codex-cli', 'Default (CLI config)', 'default'],
        ['antigravity-cli', 'Default (CLI config)', 'default'],
      ]);
      expect(settings.custom_agents).toEqual([]);
      expect(settings.ai_prompts).toEqual({
        daily_highlight: DEFAULT_DAILY_HIGHLIGHT_PROMPT,
      });
      expect(DEFAULT_DAILY_HIGHLIGHT_PROMPT).toContain('STRUCTURED_DATA');
      expect(DEFAULT_DAILY_HIGHLIGHT_PROMPT).not.toContain('整理今天');
    });

    it('GET settings defaults ignore runtime mock policy for app-facing settings', () => {
      const db = openDb(':memory:');
      const settings = getSettings(db, {
        activeDbPath: ':memory:',
        projectRoots: [],
        scanProviderPolicy: { provider: 'mock', fallback: 'mock' },
      });

      expect(settings.scan_provider).toEqual({ provider: 'cli-logs', fallback: 'none' });
    });

    it('Ollama provider settings use bounded defaults and persist outside legacy custom_agents', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      const updated = updateSettings(db, {
        custom_agents: [{
          id: 'custom-ollama', display_name: 'Ollama', model: 'qwen3:8b', reasoning: 'default',
          executable_path: '/usr/local/bin/ollama', probe_arg: '--version', enabled: true,
          status: 'connected', version: '0.20.0', checked_at: null, error_message: null,
          provider_kind: 'ollama',
          ollama: { endpoint: 'http://127.0.0.1:11434', thinking: false, num_predict: 128 },
        }],
      }, runtime);

      expect(updated.custom_agents[0]?.provider_kind).toBe('ollama');
      expect(updated.custom_agents[0]?.ollama).toMatchObject({ model: 'qwen3:8b', thinking: false, num_predict: 128, timeout_ms: 120000 });
      const legacy = JSON.parse((db.prepare(`SELECT value FROM app_settings WHERE key = 'core'`).get() as { value: string }).value);
      expect(legacy.custom_agents[0].provider_kind).toBeUndefined();
      expect(db.prepare(`SELECT value FROM app_settings WHERE key = 'custom_agent_providers_v1'`).get()).toBeTruthy();
    });

    it.skipIf(!HAS_V0_1_3)('real 0.1.3 settings reader can read and write the upgraded database without erasing provider settings', () => {
      const root = tempRoot();
      const dbPath = join(root, 'upgraded.sqlite');
      const runtime = { activeDbPath: dbPath, projectRoots: [] };
      const db = openDb(dbPath);
      const updated = updateSettings(db, {
        custom_agents: [{
          id: 'custom-ollama', display_name: 'Ollama', model: 'qwen3:8b', reasoning: 'default',
          executable_path: '/usr/local/bin/ollama', probe_arg: '--version', enabled: true,
          status: 'connected', version: '0.20.0', checked_at: null, error_message: null,
          provider_kind: 'ollama',
          ollama: { endpoint: 'http://127.0.0.1:11434', thinking: false, num_predict: 128 },
        }],
      }, runtime);
      expect(updated.custom_agents[0]?.provider_kind).toBe('ollama');
      db.close();

      const fixtureRoot = join(root, 'v0.1.3');
      const archivePath = join(root, 'v0.1.3.tar');
      mkdirSync(fixtureRoot);
      expect(JSON.parse(git(process.cwd(), ['show', `${V0_1_3_REVISION}:package.json`])).version).toBe('0.1.3');
      execFileSync('git', ['archive', '--format=tar', `--output=${archivePath}`, V0_1_3_REVISION, ':(top)core'], { cwd: process.cwd() });
      execFileSync('tar', ['-xf', archivePath, '-C', fixtureRoot]);
      symlinkSync(join(process.cwd(), 'node_modules'), join(fixtureRoot, 'node_modules'), 'dir');
      const resultPath = join(root, 'v0.1.3-result.json');
      const runnerPath = join(fixtureRoot, 'read-and-write.mts');
      writeFileSync(runnerPath, [
        "import { writeFileSync } from 'node:fs';",
        "import { openDb } from './src/db/index.ts';",
        "import { getSettings, updateSettings } from './src/services/settings.ts';",
        "const [dbPath, resultPath] = process.argv.slice(2);",
        "if (!dbPath || !resultPath) throw new Error('database and result paths are required');",
        "const runtime = { activeDbPath: dbPath, projectRoots: [] };",
        "const db = openDb(dbPath);",
        "const before = getSettings(db, runtime);",
        "const after = updateSettings(db, { appearance: 'dark' }, runtime);",
        "writeFileSync(resultPath, JSON.stringify({ before: before.custom_agents, after: after.custom_agents, appearance: after.appearance }));",
        "db.close();",
      ].join('\n'));
      execFileSync(join(process.cwd(), 'node_modules', '.bin', 'tsx'), [runnerPath, dbPath, resultPath], {
        cwd: fixtureRoot,
        stdio: 'pipe',
      });
      const legacyResult = JSON.parse(readFileSync(resultPath, 'utf8'));
      expect(legacyResult).toMatchObject({
        before: [{ id: 'custom-ollama', model: 'qwen3:8b' }],
        after: [{ id: 'custom-ollama', model: 'qwen3:8b' }],
        appearance: 'dark',
      });

      const reopened = openDb(dbPath);
      const current = getSettings(reopened, runtime);
      expect(current.appearance).toBe('dark');
      expect(current.custom_agents[0]).toMatchObject({
        id: 'custom-ollama',
        provider_kind: 'ollama',
        ollama: { endpoint: 'http://127.0.0.1:11434', model: 'qwen3:8b', thinking: false, num_predict: 128 },
      });
      expect(reopened.prepare(`SELECT value FROM app_settings WHERE key = 'custom_agent_providers_v1'`).get()).toBeTruthy();
      reopened.close();
    });

    it('Ollama provider settings reject public endpoints, unknown keys and out-of-range values atomically', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      const base = {
        id: 'custom-ollama', display_name: 'Ollama', model: 'qwen3:8b', reasoning: 'default',
        executable_path: '/usr/local/bin/ollama', probe_arg: '--version', enabled: true,
        status: 'connected', version: null, checked_at: null, error_message: null, provider_kind: 'ollama',
      };
      for (const ollama of [
        { endpoint: 'https://example.com' },
        { endpoint: 'http://127.0.0.1:11434/path' },
        { endpoint: 'http://user:pass@127.0.0.1:11434' },
        { endpoint: 'http://127.0.0.1:11434?next=public' },
        { endpoint: 'http://127.0.0.1:11434#fragment' },
        { endpoint: 'http://127.0.0.1:11434', model: '' },
        { endpoint: 'http://127.0.0.1:11434', thinking: 'false' },
        { endpoint: 'http://127.0.0.1:11434', timeout_ms: 999 },
        { endpoint: 'http://127.0.0.1:11434', timeout_ms: 300001 },
        { endpoint: 'http://127.0.0.1:11434', num_ctx: 511 },
        { endpoint: 'http://127.0.0.1:11434', num_ctx: 32769 },
        { endpoint: 'http://127.0.0.1:11434', num_predict: 31 },
        { endpoint: 'http://127.0.0.1:11434', num_predict: 4097 },
        { endpoint: 'http://127.0.0.1:11434', temperature: -0.01 },
        { endpoint: 'http://127.0.0.1:11434', temperature: 2.01 },
        { endpoint: 'http://127.0.0.1:11434', top_k: -1 },
        { endpoint: 'http://127.0.0.1:11434', top_k: 201 },
        { endpoint: 'http://127.0.0.1:11434', top_p: -0.01 },
        { endpoint: 'http://127.0.0.1:11434', top_p: 1.01 },
        { endpoint: 'http://127.0.0.1:11434', min_p: -0.01 },
        { endpoint: 'http://127.0.0.1:11434', min_p: 1.01 },
        { endpoint: 'http://127.0.0.1:11434', repeat_last_n: -2 },
        { endpoint: 'http://127.0.0.1:11434', repeat_last_n: 32769 },
        { endpoint: 'http://127.0.0.1:11434', repeat_penalty: -0.01 },
        { endpoint: 'http://127.0.0.1:11434', repeat_penalty: 2.01 },
        { endpoint: 'http://127.0.0.1:11434', seed: -2 },
        { endpoint: 'http://127.0.0.1:11434', seed: 2147483648 },
        { endpoint: 'http://127.0.0.1:11434', seed: '1' },
        { endpoint: 'http://127.0.0.1:11434', num_thread: 0 },
        { endpoint: 'http://127.0.0.1:11434', num_thread: 257 },
        { endpoint: 'http://127.0.0.1:11434', num_gpu: -1 },
        { endpoint: 'http://127.0.0.1:11434', num_gpu: 257 },
        { endpoint: 'http://127.0.0.1:11434', keep_alive: '25h' },
        { endpoint: 'http://127.0.0.1:11434', keep_alive: 'forever' },
        { endpoint: 'http://127.0.0.1:11434', stop: Array(9).fill('stop') },
        { endpoint: 'http://127.0.0.1:11434', stop: [''] },
        { endpoint: 'http://127.0.0.1:11434', stop: ['bad\nstop'] },
        { endpoint: 'http://127.0.0.1:11434', stop: ['x'.repeat(129)] },
        { endpoint: 'http://127.0.0.1:11434', stop: Array(8).fill('x'.repeat(65)) },
        { endpoint: 'http://127.0.0.1:11434', temperature: Number.NaN },
        { endpoint: 'http://127.0.0.1:11434', top_p: Number.POSITIVE_INFINITY },
        { endpoint: 'http://127.0.0.1:11434', unknown: true },
      ]) {
        expect(() => updateSettings(db, { custom_agents: [{ ...base, ollama }] }, runtime)).toThrow(SettingsValidationError);
      }
      expect(db.prepare(`SELECT value FROM app_settings WHERE key = 'core'`).get()).toBeUndefined();
    });

    it('Ollama provider settings accept loopback and private IPv4/IPv6 origins', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      const base = {
        id: 'custom-ollama', display_name: 'Ollama', model: 'qwen3:8b', reasoning: 'default',
        executable_path: '/usr/local/bin/ollama', probe_arg: '--version', enabled: true,
        status: 'connected', version: null, checked_at: null, error_message: null, provider_kind: 'ollama',
      };
      for (const endpoint of ['http://localhost:11434', 'http://192.168.1.20:11434', 'http://[::1]:11434', 'http://[fd00::1]:11434', 'http://[fe80::1]:11434']) {
        const saved = updateSettings(db, { custom_agents: [{ ...base, ollama: { endpoint } }] }, runtime);
        expect(saved.custom_agents[0]?.ollama?.endpoint).toBe(endpoint);
      }
    });

    it('PATCH settings normalizes and persists configurable fields', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };

      const updated = updateSettings(
        db,
        {
          project_roots: [' /tmp/a ', '/tmp/a', '/tmp/b'],
          excluded_paths: [' node_modules ', '', 'dist'],
          project_doc_filenames: [' README.md ', 'docs/specs/MASTER.md', 'README.md'],
          project_doc_folders: [' docs ', 'docs', 'notes/research'],
          scan_interval_minutes: 120,
          default_diary_agent: 'codex',
          appearance: 'dark',
          privacy: { redact_sensitive_values: false, include_comments_in_exports: true },
          data_storage: { desired_db_path: '/tmp/next.sqlite' },
          scan_provider: { provider: 'cli-logs', fallback: 'none' },
          daily_scheduler: { enabled: true, run_time_local: '21:30' },
          agents: [
            { id: 'claude', enabled: false, model: 'Opus 4.8', reasoning: 'extra_high' },
            { id: 'codex-cli', enabled: true, model: 'GPT-5.5', reasoning: 'high' },
            { id: 'antigravity', enabled: false, model: 'Gemini 3.5 Flash (Low)', reasoning: 'light' },
          ],
          custom_agents: [
            {
              id: 'custom-local-test',
              display_name: 'Local Test Agent',
              model: 'custom-cli',
              reasoning: 'medium',
              executable_path: '/tmp/local-agent',
              probe_arg: '--version',
              enabled: true,
              status: 'connected',
              version: 'local-agent 1.0',
              checked_at: '2026-07-01T00:00:00.000Z',
              error_message: null,
            },
          ],
          ai_prompts: {
            daily_highlight: '自訂 daily highlight prompt',
          },
        },
        runtime,
      );
      const restarted = getSettings(db, runtime);

      expect(updated.project_roots).toEqual(['/tmp/a', '/tmp/b']);
      expect(updated.excluded_paths).toEqual(['node_modules', 'dist']);
      expect(updated.project_doc_filenames).toEqual(['README.md', 'docs/specs/MASTER.md']);
      expect(updated.project_doc_folders).toEqual(['docs', 'notes/research']);
      expect(updated.default_diary_agent).toBe('codex-cli');
      expect(updated.agents.find((agent) => agent.id === 'codex-cli')?.diary_capability).toEqual({
        supported: true,
        unsupported_reason: null,
      });
      expect(updated.data_storage.restart_required).toBe(true);
      expect(updated.scan_provider).toEqual({ provider: 'cli-logs', fallback: 'none' });
      expect(updated.daily_scheduler.enabled).toBe(true);
      expect(updated.daily_scheduler.run_time_local).toBe('21:30');
      expect(updated.agents.find((agent) => agent.id === 'claude-code')?.model).toBe('Opus 4.8');
      expect(updated.agents.find((agent) => agent.id === 'claude-code')?.reasoning).toBe('extra_high');
      expect(updated.custom_agents[0]?.id).toBe('custom-local-test');
      expect(updated.custom_agents[0]?.reasoning).toBe('medium');
      expect(updated.ai_prompts.daily_highlight).toBe('自訂 daily highlight prompt');
      expect(restarted).toEqual(updated);
    });

    it('PATCH settings can select a configured custom agent as diary agent', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };

      const updated = updateSettings(
        db,
        {
          custom_agents: [
            {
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
            },
          ],
          default_diary_agent: 'custom-ollama',
        },
        runtime,
      );

      expect(updated.default_diary_agent).toBe('custom-ollama');
      expect(getSettings(db, runtime).default_diary_agent).toBe('custom-ollama');
    });

    it('PATCH settings rejects an unknown custom diary agent id', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };

      expect(() => updateSettings(db, { default_diary_agent: 'custom-missing' }, runtime)).toThrow(SettingsValidationError);
    });

    it('PATCH settings rejects app-facing mock scan policy', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };

      expect(() => updateSettings(db, { scan_provider: { provider: 'mock', fallback: 'none' } }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { scan_provider: { provider: 'cli-logs', fallback: 'mock' } }, runtime)).toThrow(SettingsValidationError);
      expect(getSettings(db, runtime).scan_provider).toEqual({ provider: 'cli-logs', fallback: 'none' });
    });

    it('GET settings normalizes legacy reasoning names to current picker values', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        'core',
        JSON.stringify({
          agents: [
            { id: 'claude-code', enabled: true, model: 'Claude Sonnet 4.6 (Thinking)', reasoning: 'thinking' },
            { id: 'codex-cli', enabled: true, model: 'GPT-5.5 (Medium)', reasoning: 'low' },
          ],
        }),
        '2026-07-01T00:00:00.000Z',
      );

      const settings = getSettings(db, runtime);

      expect(settings.agents.find((agent) => agent.id === 'claude-code')?.reasoning).toBe('high');
      expect(settings.agents.find((agent) => agent.id === 'codex-cli')?.reasoning).toBe('light');
    });

    it('GET settings sanitizes old persisted mock scan policy', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        'core',
        JSON.stringify({ scan_provider: { provider: 'mock', fallback: 'mock' } }),
        '2026-06-29T00:00:00.000Z',
      );

      expect(getSettings(db, runtime).scan_provider).toEqual({ provider: 'cli-logs', fallback: 'none' });
    });

    it('scan operation recorder keeps the newest completion as the next background due base', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      updateSettings(db, { scan_interval_minutes: 5 }, runtime);
      const background = recordScanOperation(db, runtime, { phase: 'start', scope: 'background', started_at: '2026-07-13T00:00:00.000Z' }).operation;
      const manual = recordScanOperation(db, runtime, { phase: 'start', scope: 'global', started_at: '2026-07-13T00:01:00.000Z' }).operation;
      recordScanOperation(db, runtime, { phase: 'finish', operation: manual, completed_at: '2026-07-13T00:02:00.000Z', status: 'success', scanned_projects: 2, inserted_sessions: 3 });
      recordScanOperation(db, runtime, { phase: 'finish', operation: background, completed_at: '2026-07-13T00:01:30.000Z', status: 'success' });

      const state = getSettings(db, runtime).background_scan;
      expect(state.running_operations).toEqual([]);
      expect(state.last_completed_operation?.operation_id).toBe(manual.operation_id);
      expect(state.last_completed_at).toBe('2026-07-13T00:02:00.000Z');
      expect(state.next_due_at).toBe('2026-07-13T00:07:00.000Z');
      expect(state.last_scanned_projects).toBe(2);
    });

    it('scan operation state recovers invalid owners while preserving a live concurrent operation', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      const live = recordScanOperation(db, runtime, {
        phase: 'start',
        scope: 'background',
        started_at: new Date().toISOString(),
      }).operation;
      const persisted = JSON.parse(
        (db.prepare(`SELECT value FROM app_settings WHERE key = 'core'`).get() as { value: string }).value,
      ) as Record<string, unknown> & { background_scan: Record<string, unknown> };
      const invalid = [
        { ...live, operation_id: '11111111-1111-4111-8111-111111111111', owner_pid: 2_147_483_647 },
        { ...live, operation_id: '22222222-2222-4222-8222-222222222222', deadline_at: '2000-01-01T00:00:00.000Z' },
        { ...live, operation_id: '33333333-3333-4333-8333-333333333333', owner_pid: 'not-a-pid' },
        {
          operation_id: '44444444-4444-4444-8444-444444444444',
          scope: 'global',
          project_id: null,
          started_at: '2026-07-13T00:00:00.000Z',
        },
      ];
      db.prepare(`UPDATE app_settings SET value = ? WHERE key = 'core'`).run(JSON.stringify({
        ...persisted,
        background_scan: {
          ...persisted.background_scan,
          running_operations: [live, ...invalid],
        },
      }));

      const state = getSettings(db, runtime).background_scan;

      expect(state.running_operations).toEqual([live]);
      expect(state.last_recovered_operation).toMatchObject({
        operation_id: invalid[3]!.operation_id,
        reason: 'legacy_unowned',
      });
      expect(state.last_completed_at).toBeNull();
      expect(state.next_due_at).toBeNull();
      const persistedAfterRecovery = JSON.parse(
        (db.prepare(`SELECT value FROM app_settings WHERE key = 'core'`).get() as { value: string }).value,
      ) as { background_scan: { running_operations: unknown[] } };
      expect(persistedAfterRecovery.background_scan.running_operations).toEqual([live]);
    });

    it('scan operations reuse one UUID owner id for the current process', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      const first = recordScanOperation(db, runtime, {
        phase: 'start',
        scope: 'global',
        started_at: '2026-07-13T00:00:00.000Z',
      }).operation;
      const second = recordScanOperation(db, runtime, {
        phase: 'start',
        scope: 'background',
        started_at: '2026-07-13T00:01:00.000Z',
      }).operation;

      expect(first.owner_instance_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect(second.owner_instance_id).toBe(first.owner_instance_id);
    });

    it('legacy completed scan metadata does not prevent Core startup and is reconciled', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      recordScanOperation(db, runtime, { phase: 'start', scope: 'background', started_at: '2026-07-13T00:00:00.000Z' });
      const persistedBefore = JSON.parse((db.prepare(`SELECT value FROM app_settings WHERE key = 'core'`).get() as { value: string }).value) as Record<string, unknown> & {
        background_scan: Record<string, unknown>;
      };
      db.prepare(`UPDATE app_settings SET value = ? WHERE key = 'core'`).run(JSON.stringify({
        ...persistedBefore,
        background_scan: {
          ...persistedBefore.background_scan,
          running_operations: [],
          last_completed_operation: {
            operation_id: 'legacy-operation',
            scope: 'background',
            project_id: null,
            started_at: '2026-07-13T00:00:00.000Z',
            completed_at: '2026-07-13T00:01:00.000Z',
          },
        },
      }));

      expect(getSettings(db, runtime).background_scan.last_completed_operation).toBeNull();
      const persisted = JSON.parse((db.prepare(`SELECT value FROM app_settings WHERE key = 'core'`).get() as { value: string }).value) as {
        background_scan: { last_completed_operation: unknown };
      };
      expect(persisted.background_scan.last_completed_operation).toBeNull();
    });

    it('scan operation heartbeat renews every 30 seconds and stops without leaving a timer', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-13T00:00:00.000Z'));
      try {
        const db = openDb(':memory:');
        const runtime = { activeDbPath: ':memory:', projectRoots: [] };
        const operation = recordScanOperation(db, runtime, {
          phase: 'start',
          scope: 'global',
          started_at: '2026-07-13T00:00:00.000Z',
        }).operation;
        const stop = startScanOperationHeartbeat(db, runtime, operation);

        await vi.advanceTimersByTimeAsync(30_000);
        const renewed = getSettings(db, runtime).background_scan.running_operations[0]!;
        expect(renewed.heartbeat_at).toBe('2026-07-13T00:00:30.000Z');
        expect(renewed.deadline_at).toBe('2026-07-13T00:10:30.000Z');

        stop();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('GET settings replaces legacy custom prompt overrides with upgraded defaults', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        'core',
        JSON.stringify({
          ai_prompts: {
            project_diary: '舊版 project prompt',
            daily_diary_entry: '舊版 daily prompt',
            daily_highlight: '舊版 highlight prompt',
          },
        }),
        '2026-07-01T00:00:00.000Z',
      );

      expect(getSettings(db, runtime).ai_prompts).toEqual({ daily_highlight: DEFAULT_DAILY_HIGHLIGHT_PROMPT });
    });

    it('ignores retired values in stored settings and rejects them in new patches', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: ':memory:', projectRoots: [] };
      db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').run('core', JSON.stringify({
        ai_prompts_version: 4,
        ai_prompts: { project_diary: 'kept', kanban_cards: { malformed: true } },
        kanban_ai_auto_add: { enabled: 'invalid', allowed_statuses: null },
      }), '2026-07-01T00:00:00.000Z');
      const settings = getSettings(db, runtime);
      expect(settings).not.toHaveProperty('kanban_ai_auto_add');
      expect(settings.ai_prompts).not.toHaveProperty('kanban_cards');
      expect(settings.ai_prompts).not.toHaveProperty('project_diary');
      expect(() => updateSettings(db, { kanban_ai_auto_add: {} }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { ai_prompts: { kanban_cards: 'retired' } }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { ai_prompts: { project_diary: 'retired' } }, runtime)).toThrow(SettingsValidationError);
      expect(getSettings(db, runtime)).toEqual(settings);
      db.close();
    });

    it('GET settings migrates ai_prompts_version 2 by preserving diary prompts', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        'core',
        JSON.stringify({
          ai_prompts_version: 2,
          ai_prompts: {
            project_diary: 'v2 project prompt',
            daily_diary_entry: 'v2 daily prompt',
            daily_highlight: 'v2 highlight prompt',
          },
        }),
        '2026-07-01T00:00:00.000Z',
      );

      expect(getSettings(db, runtime).ai_prompts).toEqual({ daily_highlight: 'v2 highlight prompt' });
    });

    it('GET settings replaces the old v3 diary templates with the plain-language defaults', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };
      db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).run(
        'core',
        JSON.stringify({
          ai_prompts_version: 3,
          ai_prompts: {
            project_diary: '你是 DevDiary 的本機 AI Diary Agent，負責把開發活動整理成可交接的專案摘要。\n### 本次整理範圍\n### 已完成 / 進行中',
            daily_diary_entry: '你是 DevDiary 的本機 Daily Diary Agent，負責整理單一日期的開發日記。\n### 當日重點\n### 決策與脈絡',
            daily_highlight: '你是 DevDiary 的本機 Daily Highlight Agent，負責整理單日跨專案開發重點。\n- 達成：一句話說明最重要成果。\n- 阻礙：一句話說明阻塞。\n- 下一步：一句話說明最適合接續的行動。',
          },
        }),
        '2026-10-16T00:00:00.000Z',
      );

      expect(getSettings(db, runtime).ai_prompts).toEqual({ daily_highlight: DEFAULT_DAILY_HIGHLIGHT_PROMPT });
    });

    it('invalid PATCH throws before partial writes', () => {
      const db = openDb(':memory:');
      const runtime = { activeDbPath: '/tmp/current.sqlite', projectRoots: [] };
      const before = updateSettings(db, { appearance: 'light', scan_interval_minutes: 30 }, runtime);

      expect(() => updateSettings(db, { appearance: 'sepia' }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { scan_interval_minutes: 0 }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { agents: [{ id: 'unknown-agent', enabled: true }] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '25:00' } }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { daily_scheduler: { last_status: 'success' } }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { project_roots: ['/tmp/' + 'x'.repeat(2000)] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { project_doc_filenames: ['../secret.md'] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { project_doc_filenames: ['/tmp/README.md'] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { project_doc_folders: ['/tmp/docs'] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { project_doc_folders: ['../private'] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { agents: [{ id: 'claude-code', enabled: true, reasoning: 'maximum' }] }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { ai_prompts: { daily_highlight: 'x'.repeat(6000) } }, runtime)).toThrow(SettingsValidationError);
      expect(() => updateSettings(db, { custom_agents: [{ id: 'custom-bad', display_name: 'Bad', executable_path: 'echo hello', enabled: true, status: 'connected' }] }, runtime)).toThrow(SettingsValidationError);
      expect(getSettings(db, runtime)).toEqual(before);
    });
  });

  describe('Mock API', () => {
    it('GET /api/settings and PATCH /api/settings persist across server restart', async () => {
      const root = tempRoot();
      const dbPath = join(root, 'DevDiary.sqlite');
      let db: DB = openDb(dbPath);
      let app = createServer(db, { dbPath, projectRoots: [] });
      let server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const getDefault = await fetch(`${base}/api/settings`);
        expect(getDefault.status).toBe(200);
        const defaultBody = (await getDefault.json()) as { data_storage: { active_db_path: string } };
        expect(defaultBody.data_storage.active_db_path).toBe(dbPath);

        const patch = await fetch(`${base}/api/settings`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            project_roots: ['/tmp/settings-api-root'],
            appearance: 'dark',
            scan_provider: { provider: 'cli-logs', fallback: 'none' },
            agents: [{ id: 'claude-code', enabled: false }],
          }),
        });
        expect(patch.status).toBe(200);
        const patchBody = (await patch.json()) as { appearance: string; agents: Array<{ id: string; enabled: boolean }> };
        expect(patchBody.appearance).toBe('dark');
        expect(patchBody.agents.find((agent) => agent.id === 'claude-code')?.enabled).toBe(false);
      } finally {
        await closeServer(server);
        db.close();
      }

      db = openDb(dbPath);
      app = createServer(db, { dbPath, projectRoots: [] });
      server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const response = await fetch(`http://127.0.0.1:${address.port}/api/settings`);
        const body = (await response.json()) as { project_roots: string[]; appearance: string; agents: Array<{ id: string; enabled: boolean }> };

        expect(response.status).toBe(200);
        expect(body.project_roots).toEqual(['/tmp/settings-api-root']);
        expect(body.appearance).toBe('dark');
        expect(body.agents.find((agent) => agent.id === 'claude-code')?.enabled).toBe(false);
      } finally {
        await closeServer(server);
        db.close();
      }
    });

    it('invalid PATCH /api/settings returns 400 and keeps previous settings', async () => {
      const db = openDb(':memory:');
      const app = createServer(db, { dbPath: ':memory:', projectRoots: [] });
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const valid = await fetch(`${base}/api/settings`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appearance: 'light', scan_interval_minutes: 30 }),
        });
        expect(valid.status).toBe(200);

        const invalid = await fetch(`${base}/api/settings`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appearance: 'sepia' }),
        });
        expect(invalid.status).toBe(400);

        const after = (await (await fetch(`${base}/api/settings`)).json()) as { appearance: string; scan_interval_minutes: number };
        expect(after.appearance).toBe('light');
        expect(after.scan_interval_minutes).toBe(30);
      } finally {
        await closeServer(server);
      }
    });

    it('PATCH project_roots 後 global scan 使用 persisted roots', async () => {
      const root = tempRoot();
      const scanRoot = join(root, 'projects');
      const repo = initRepo(scanRoot, 'Settings Scan Repo');
      const db = openDb(':memory:');
      const app = createServer(db, {
        dbPath: ':memory:',
        projectRoots: [],
        scanProvider: createConfiguredScanProvider({ DEVDIARY_SCAN_PROVIDER: 'mock', DEVDIARY_DB: ':memory:' }),
      });
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const patch = await fetch(`${base}/api/settings`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ project_roots: [scanRoot] }),
        });
        expect(patch.status).toBe(200);

        const scan = await fetch(`${base}/api/scan?range=all`, { method: 'POST' });
        expect(scan.status).toBe(200);
        const body = (await scan.json()) as {
          scan: { status: string; inserted_sessions: number };
          projects: Array<{ root_path: string }>;
        };

        expect(body.scan.status).toBe('success');
        expect(body.scan.inserted_sessions).toBe(1);
        expect(body.projects.map((project) => project.root_path)).toContain(repo);
      } finally {
        await closeServer(server);
      }
    });
  });
});
