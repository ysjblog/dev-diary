import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppSettings } from '../src/services/settings.js';
import { consentFingerprint, describeProgressProvider, runProgressPrompt, saveProgressConsent } from '../src/services/progressProviders.js';
import { IsolationToolCallError } from '../src/services/codexIsolation.js';
import * as masking from '../src/services/maskConversationText.mjs';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup(kind: 'claude' | 'codex' | 'ollama' = 'ollama') {
  const dir = mkdtempSync(join(tmpdir(), 'progress-gate-')); dirs.push(dir);
  const executable = join(dir, kind); const output = join(dir, 'output'); const argv = join(dir, 'argv'); const stdin = join(dir, 'stdin');
  writeFileSync(executable, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo fake-v1; exit; fi\nprintf '%s\\n' "$@" > '${argv}'\ncat > '${stdin}'\ncat '${output}'\n`); chmodSync(executable, 0o755);
  const init = { type: 'system', subtype: 'init', tools: [], mcp_servers: [] };
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'OK' };
  const setOutput = (...records: unknown[]) => writeFileSync(output, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  setOutput(init, result);
  const id = kind === 'claude' ? 'claude-code' : 'codex-cli';
  let current = (kind === 'ollama' ? { default_diary_agent: 'custom-fake', agents: [], custom_agents: [{ id: 'custom-fake', enabled: true, display_name: 'Fake', provider_kind: 'ollama', model: 'sample', ollama: { endpoint: 'http://localhost:11434', model: 'sample', num_ctx: 1024, num_predict: 256 } }] } : { default_diary_agent: id, custom_agents: [], agents: [{ id, display_name: id, enabled: true, sources: { executable: { mode: 'custom', configured_path: executable }, activity_logs: { mode: 'auto', configured_data_roots: [] } } }] }) as unknown as AppSettings;
  const db = new Database(':memory:'); db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)');
  const loadSettings = () => current; const env = { HOME: dir, PATH: '/usr/bin:/bin' };
  const enable = () => { const p = describeProgressProvider(current, env)!; saveProgressConsent(db, { enabled: true, agent_id: p.agent_id, consent_fingerprint: consentFingerprint(p) }, { loadSettings, env }); };
  const off = () => saveProgressConsent(db, { enabled: false }, { loadSettings, env });
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ response: 'OK', done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 }), { status: 200 }));
  const options = { prompt: 'private request', loadSettings, env, homeDir: dir, devdiaryVersion: 'test', macosVersion: 'test-os', fetchImpl };
  return { db, dir, argv, stdin, executable, init, result, setOutput, options, fetchImpl, enable, off, change: (s: AppSettings) => { current = s; }, settings: () => current };
}

describe('progress provider containment and consent gate', () => {
  it('does not restore consent after the gate observes B then A', async () => {
    const x = setup(); x.enable(); const original = x.settings();
    x.change({ ...original, custom_agents: original.custom_agents.map(a => ({ ...a, ollama: { ...a.ollama!, model: 'different' } })) });
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'consent_changed' });
    x.change(original);
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'consent_off' });
    expect(x.fetchImpl).not.toHaveBeenCalled();
  });
  it.each(['claude', 'codex', 'ollama'] as const)('masks input and output for %s', async (kind) => {
    const x = setup(kind); x.enable(); const fake = 'abc' + 'DEF123456789xyz';
    const sensitive = `password=${fake}`;
    x.setOutput(x.init, { ...x.result, result: sensitive });
    x.fetchImpl.mockResolvedValue(new Response(JSON.stringify({ response: sensitive })));
    const run = vi.fn(async (_input: { prompt: string }) => sensitive);
    const check = async () => ({ verified: true as const, reason: null, tool_check: { method: 'isolated' as const, launcher_path: x.executable, executable: x.executable, sha256: 'fake', codex_version: 'v', macos_version: 'test-os', devdiary_version: 'test', rules_sha256: 'fake' } });
    const result = await runProgressPrompt(x.db, { ...x.options, prompt: sensitive, codex: { check, valid: () => true, run } });
    expect(result).toMatchObject({ status: 'ok', text: 'password=[redacted-secret]' });
    const sent = kind === 'claude' ? readFileSync(x.stdin, 'utf8') : kind === 'codex' ? run.mock.calls[0]?.[0]?.prompt : JSON.parse(String(x.fetchImpl.mock.calls[0]?.[1]?.body)).prompt;
    expect(sent).toBe('password=[redacted-secret]');
  });
  it('uses the asked model for Claude and leaves another provider alone', async () => {
    const x = setup('claude'); x.enable();
    expect(await runProgressPrompt(x.db, { ...x.options, claudeModel: 'sonnet' })).toMatchObject({ status: 'ok' });
    const args = readFileSync(x.argv, 'utf8').split('\n'); expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'ok' });
    expect(readFileSync(x.argv, 'utf8')).not.toContain('--model');
    const y = setup('ollama'); y.enable(); await runProgressPrompt(y.db, { ...y.options, claudeModel: 'sonnet' });
    expect(JSON.parse(String(y.fetchImpl.mock.calls[0]?.[1]?.body)).model).toBe('sample');
  });
  it.each(['claude', 'codex', 'ollama'] as const)('rejects long prompts before calling %s', async (kind) => {
    const x = setup(kind); x.enable();
    expect(await runProgressPrompt(x.db, { ...x.options, prompt: 'x'.repeat(48001) })).toMatchObject({ reason: 'prompt_too_long' });
    expect(x.fetchImpl).not.toHaveBeenCalled();
  });
  it('fails closed if masking input or output fails', async () => {
    const x = setup(); x.enable(); const spy = vi.spyOn(masking, 'maskConversationText');
    try {
      spy.mockReturnValueOnce({ ok: false });
      expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'masking_failed' });
      expect(x.fetchImpl).not.toHaveBeenCalled();
      spy.mockReturnValueOnce({ ok: true, value: 'safe' }).mockReturnValueOnce({ ok: false });
      expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'masking_failed' });
    } finally { spy.mockRestore(); }
  });
  it('keeps a JSON answer parseable when a masked value ends a string', async () => {
    const x = setup(); x.enable(); const fake = 'abc' + 'DEF123456789xyz';
    const answer = { items: [{ done: '設定 GROQ_API_KEY=[redacted-secret]', next: `password=${fake}`, blocked: 'see "/Users/a/b"', claims: [{ quote: `密碼是 ${fake}` }] }], not_work: [] };
    x.fetchImpl.mockResolvedValue(new Response(JSON.stringify({ response: JSON.stringify(answer) })));
    const result = await runProgressPrompt(x.db, x.options);
    expect(result).toMatchObject({ status: 'ok' });
    const text = (result as { text: string }).text;
    expect(text).not.toContain(fake); expect(text).not.toContain('/Users/a/b');
    expect(JSON.parse(text)).toEqual({ items: [{ done: '設定 GROQ_API_KEY=[redacted-secret]', next: 'password=[redacted-secret]', blocked: 'see "[redacted-path]"', claims: [{ quote: '密碼是 [redacted-secret]' }] }], not_work: [] });
  });
  it('masks a JSON value under a sensitive key even when masking each string alone would not', async () => {
    const x = setup(); x.enable(); const fake = 'abc' + 'DEF123456789xyz';
    x.fetchImpl.mockResolvedValue(new Response(JSON.stringify({ response: JSON.stringify({ note: '尾端 token=[redacted-secret]', api_key: fake }) })));
    const text = (await runProgressPrompt(x.db, x.options) as { text: string }).text;
    expect(text).not.toContain(fake); expect(JSON.parse(text)).toEqual({ note: '尾端 token=[redacted-secret]', api_key: '[redacted-secret]' });
  });
  it('does not call without consent', async () => { const x = setup(); expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'skipped', reason: 'consent_off' }); expect(x.fetchImpl).not.toHaveBeenCalled(); });
  it('stops a second call after consent is switched off', async () => {
    const x = setup(); x.enable();
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'ok' });
    x.off();
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'skipped', reason: 'consent_off' });
    expect(x.fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('rechecks consent before and after a call and detects provider changes', async () => {
    for (const phase of ['before', 'during', 'provider']) {
      const x = setup(); x.enable(); let reads = 0;
      const loadSettings = () => { reads++; if (phase === 'before' && reads === 2) x.off(); if (phase === 'provider' && reads === 2) x.change({ ...x.settings(), default_diary_agent: null }); return x.settings(); };
      if (phase === 'during') x.fetchImpl.mockImplementation(async () => { x.off(); return new Response(JSON.stringify({ response: 'OK' })); });
      expect(await runProgressPrompt(x.db, { ...x.options, loadSettings })).toMatchObject({ status: 'skipped', reason: 'consent_changed' });
      if (phase !== 'during') expect(x.fetchImpl).not.toHaveBeenCalled();
    }
  });
  it('stops Claude after verification when consent is switched off', async () => {
    const x = setup('claude'); x.enable(); let reads = 0;
    const loadSettings = () => { if (++reads === 2) x.off(); return x.settings(); };
    expect(await runProgressPrompt(x.db, { ...x.options, loadSettings })).toMatchObject({ reason: 'consent_changed' });
    expect(readFileSync(x.stdin, 'utf8')).toBe('Reply OK.');
    expect(JSON.parse((x.db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get() as { value: string }).value).enabled).toBe(false);
  });
  it('discards a response when the selected provider changes during the call', async () => {
    const x = setup(); x.enable();
    x.fetchImpl.mockImplementation(async () => { x.change({ ...x.settings(), default_diary_agent: null }); return new Response(JSON.stringify({ response: 'OK' })); });
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'consent_changed' });
  });
  it.each([{ tools: ['Read'], mcp_servers: [] }, { tools: [], mcp_servers: ['server'] }])('refuses Claude init containing tools or MCP', async (bad) => {
    const x = setup('claude'); x.enable(); x.setOutput({ ...x.init, ...bad }, x.result);
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'skipped', reason: 'provider_not_contained' });
  });
  it.each(['tool_use', 'tool_result', 'missing_init'])('discards unsafe later Claude output: %s', async (kind) => {
    const x = setup('claude'); x.enable();
    let reads = 0; const loadSettings = () => { if (++reads === 2) x.setOutput(...(kind === 'missing_init' ? [] : [x.init, { type: 'assistant', message: { content: [{ type: kind }] } }]), x.result); return x.settings(); };
    expect(await runProgressPrompt(x.db, { ...x.options, loadSettings })).toMatchObject({ status: 'skipped', reason: 'tool_call' });
    expect(readFileSync(x.argv, 'utf8')).not.toContain(x.options.prompt);
  });
  it('backs off failed checks and repeats outdated checks', async () => {
    const x = setup('claude'); x.enable(); x.setOutput(x.result);
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'provider_not_contained' });
    x.setOutput(x.init, x.result); expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'provider_not_contained' });
    writeFileSync(x.executable, readFileSync(x.executable, 'utf8') + '\n# changed\n');
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'ok' });
    expect(await runProgressPrompt(x.db, { ...x.options, macosVersion: 'changed' })).toMatchObject({ status: 'ok' });
  });
  it('retries a failed check after ten minutes and invalidates persisted checks when versions change', async () => {
    const x = setup('claude'); x.enable(); x.setOutput(x.result);
    const clock = vi.spyOn(Date, 'now'); let now = 1000000; clock.mockImplementation(() => now);
    try {
      expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'provider_not_contained' });
      const row = () => JSON.parse((x.db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get() as { value: string }).value);
      expect(row().tool_check).toBeNull();
      x.setOutput(x.init, x.result); now += 599999;
      expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'provider_not_contained' });
      now += 1; expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'ok' });
      expect(row().tool_check).toMatchObject({ method: 'tool_free', result: true, macos_version: 'test-os' });
      x.setOutput(x.result);
      expect(await runProgressPrompt(x.db, { ...x.options, macosVersion: 'new-os' })).toMatchObject({ reason: 'provider_not_contained' });
      expect(row().tool_check).toBeNull();
    } finally { clock.mockRestore(); }
  });
  it('never falls back from Codex isolation and discards reported tools', async () => {
    const x = setup('codex'); x.enable(); const check = vi.fn(async () => ({ verified: false as const, reason: 'isolation_probe', tool_check: null })); const run = vi.fn();
    expect(await runProgressPrompt(x.db, { ...x.options, codex: { check, run } })).toMatchObject({ reason: 'isolation_probe' }); expect(run).not.toHaveBeenCalled();
    const y = setup('codex'); y.enable(); const check2 = vi.fn(async () => ({ verified: true as const, reason: null, tool_check: { method: 'isolated' as const, launcher_path: y.executable, executable: y.executable, sha256: 'fake', codex_version: 'v', macos_version: 'test-os', devdiary_version: 'test', rules_sha256: 'fake' } }));
    expect(await runProgressPrompt(y.db, { ...y.options, codex: { check: check2, valid: () => true, run: async () => { throw new IsolationToolCallError(); } } })).toMatchObject({ reason: 'tool_call' });
  });
  it('never includes prompt or provider output in failures', async () => { const x = setup('ollama'); x.enable(); const secret = '/fake/' + 'planted-file'; x.fetchImpl.mockRejectedValue(new Error(secret)); await expect(runProgressPrompt(x.db, { ...x.options, prompt: secret })).rejects.not.toThrow(secret); });
  it('rejects oversized prompts and truncated Ollama responses', async () => {
    const x = setup(); x.enable(); expect(await runProgressPrompt(x.db, { ...x.options, prompt: 'x'.repeat(1025) })).toMatchObject({ reason: 'context_too_small' }); expect(x.fetchImpl).not.toHaveBeenCalled();
    for (const body of [{ response: 'partial', done_reason: 'length' }, { response: 'partial', prompt_eval_count: 800, eval_count: 224 }]) { x.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify(body))); expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ reason: 'context_too_small' }); }
    expect(await runProgressPrompt(x.db, x.options)).toMatchObject({ status: 'ok', text: 'OK' });
    const request = x.fetchImpl.mock.calls.at(-1)?.[1] as RequestInit; expect(request.redirect).toBe('error'); expect(JSON.parse(String(request.body))).not.toHaveProperty('tools');
  });
});
