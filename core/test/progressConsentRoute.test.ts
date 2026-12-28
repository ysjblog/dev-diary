import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/index.js';
import { createServer, type CreateServerOptions } from '../src/server.js';
import { consentFingerprint, describeProgressProvider, runProgressPrompt } from '../src/services/progressProviders.js';
import { addCustomAgent, getSettings, updateCanonicalAgentSources, updateSettings } from '../src/services/settings.js';
import { Duplex } from 'node:stream';
import { IncomingMessage, ServerResponse } from 'node:http';
import type { Express, Request, Response } from 'express';
import type { Socket } from 'node:net';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';

async function withApi(run: (ctx: { base: Express; input: { enabled: boolean; agent_id: string; consent_fingerprint: string }; check: ReturnType<typeof vi.fn>; db: ReturnType<typeof openDb>; env: NodeJS.ProcessEnv }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'progress-consent-route-'));
  const bin = join(dir, 'fake-claude');
  writeFileSync(bin, '#!/bin/sh\nexit 1\n'); chmodSync(bin, 0o755);
  const db = openDb(':memory:');
  const runtime = { activeDbPath: ':memory:', projectRoots: [] };
  const first = getSettings(db, runtime);
  updateCanonicalAgentSources(db, 'claude-code', { executable: { mode: 'custom', configured_path: bin }, activity_logs: { mode: 'custom', configured_data_roots: [dir] } }, runtime, first.revision);
  updateCanonicalAgentSources(db, 'codex-cli', { executable: { mode: 'custom', configured_path: bin }, activity_logs: { mode: 'custom', configured_data_roots: [dir] } }, runtime, getSettings(db, runtime).revision);
  updateSettings(db, { default_diary_agent: 'claude-code' }, runtime);
  const env = { HOME: dir, PATH: dir };
  const provider = describeProgressProvider(getSettings(db, runtime), env)!;
  const input = { enabled: true, agent_id: provider.agent_id, consent_fingerprint: consentFingerprint(provider) };
  const check = vi.fn(async (..._args: any[]) => ({ status: 'ok' as const, text: 'OK', agent_id: provider.agent_id }));
  const opts: CreateServerOptions = { dbPath: ':memory:', projectRoots: [], progressProviderEnv: env, runProgressPrompt: check };
  try { await run({ base: createServer(db, opts), input, check, db, env }); }
  finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
}
async function request(app: Express, path: string, method: string, body: unknown, raw = false) {
  const payload = raw ? String(body) : JSON.stringify(body);
  let output = '';
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
  const req = new IncomingMessage(socket as Socket);
  req.method = method; req.url = path;
  req.headers = { host: 'localhost', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), origin: 'tauri://localhost' };
  const res = new ServerResponse(req);
  res.assignSocket(socket as Socket);
  const finished = new Promise<void>((resolve) => res.on('finish', resolve));
  req.complete = true; req.push(payload); req.push(null);
  app(req as Request, res as Response, () => { res.statusCode = 404; res.end(); });
  await finished;
  const json = output.slice(output.indexOf('\r\n\r\n') + 4);
  return { status: res.statusCode, json: async () => JSON.parse(json) };
}

describe('progress AI consent route', () => {
  it('uses the earlier date evidence during recovery without passing it to base generators', async () => withApi(async ({ base, input, check, db, env }) => {
    db.exec(`INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'fixture','/fixture','active','2026-01-01');
      INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'fixture','m','2026-06-29T01:00:00Z','fixture');
      INSERT INTO progress_turns(session_id,turn_key,started_at,request_text,text_state,finished,edit_state,origin_key,is_work) VALUES
      (1,'a','2026-06-29T01:00:00Z','RECOVERY_SENTINEL','ok',1,'unknown','a',1),
      (1,'b','2026-06-30T01:00:00Z','OTHER_DAY_SENTINEL','ok',1,'unknown','b',1);`);
    expect((await request(base, '/api/settings/progress-ai', 'PUT', input)).status).toBe(200);
    check.mockClear();
    const basePrompts: string[] = [];
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      progressProviderEnv: env, runProgressPrompt: check, progressReader: async () => {},
      globalSummaryAgent: async prompt => { basePrompts.push(prompt); return { markdown: 'base', agent_id: 'fallback', fallback_report: null }; },
    });
    const result = await (scheduler as any).runDate('2026-06-29', new Date('2026-06-30T12:00:00Z'), { force: true }, true, true);
    expect(result.status).not.toBe('skipped');
    expect(check.mock.calls.length).toBeGreaterThan(0);
    for (const call of check.mock.calls) { expect(call[1].prompt).toContain('RECOVERY_SENTINEL'); expect(call[1].prompt).not.toContain('OTHER_DAY_SENTINEL'); }
    for (const prompt of basePrompts) expect(prompt).not.toContain('RECOVERY_SENTINEL');
  }));
  it.each(['disable', 'delete'])('permanently disables custom provider consent after %s and restoration', async (action) => withApi(async ({ base, db }) => {
    const runtime = { activeDbPath: ':memory:', projectRoots: [] };
    const agent = { id: 'custom-test', display_name: 'Ollama test', model: 'test', reasoning: 'default' as const, executable_path: 'test', probe_arg: '--version' as const, enabled: true, status: 'connected' as const, version: null, checked_at: null, error_message: null, provider_kind: 'ollama' as const };
    addCustomAgent(db, agent, runtime);
    updateSettings(db, { default_diary_agent: agent.id }, runtime);
    const provider = describeProgressProvider(getSettings(db, runtime), {})!;
    expect((await request(base, '/api/settings/progress-ai', 'PUT', { enabled: true, agent_id: agent.id, consent_fingerprint: consentFingerprint(provider) })).status).toBe(200);
    const path = `/api/agents/custom/${agent.id}`;
    expect((await request(base, path, action === 'disable' ? 'PATCH' : 'DELETE', action === 'disable' ? { enabled: false } : {})).status).toBe(200);
    if (action === 'disable') {
      expect((await request(base, path, 'PATCH', { enabled: true })).status).toBe(200);
    } else {
      addCustomAgent(db, agent, runtime);
      updateSettings(db, { default_diary_agent: agent.id }, runtime);
    }
    const consent = JSON.parse((db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get() as { value: string }).value);
    expect(consent.enabled).toBe(false);
  }));
  it('permanently disables consent when switching A to B and back through PATCH', async () => withApi(async ({ base, input, db }) => {
    await request(base, '/api/settings/progress-ai', 'PUT', input);
    expect((await request(base, '/api/settings', 'PATCH', { default_diary_agent: 'codex-cli' })).status).toBe(200);
    expect((await request(base, '/api/settings', 'PATCH', { default_diary_agent: 'claude-code' })).status).toBe(200);
    const consent = JSON.parse((db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get() as { value: string }).value);
    expect(consent.enabled).toBe(false);
    const settings = () => getSettings(db, { activeDbPath: ':memory:', projectRoots: [] });
    expect(await runProgressPrompt(db, { prompt: 'test', loadSettings: settings, env: { HOME: '/nonexistent', PATH: '' } })).toMatchObject({ reason: 'consent_off' });
  }));
  it.each(['isolation_renewal', 'isolation_probe', 'isolation_auth', 'context_too_small'])('returns verification reason %s', async (reason) => withApi(async ({ base, input, check }) => {
    check.mockResolvedValueOnce({ status: 'skipped', reason } as never);
    expect(await (await request(base, '/api/settings/progress-ai', 'PUT', input)).json()).toMatchObject({ verified: false, reason });
  }));
  it('saves consent then uses the injected check and returns its result', async () => withApi(async ({ base, input, check, db }) => {
    check.mockImplementationOnce(async () => {
      const row = db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get() as { value: string };
      expect(JSON.parse(row.value).enabled).toBe(true);
      return { status: 'ok', text: 'OK', agent_id: input.agent_id };
    });
    const response = await request(base, '/api/settings/progress-ai', 'PUT', input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ enabled: true, consented: true, verified: true, reason: null });
    expect(check).toHaveBeenCalledOnce();
    expect(check.mock.calls[0]?.[1]).toMatchObject({ prompt: 'Reply OK.' });
  }));
  it('reports a failed containment check in the state', async () => withApi(async ({ base, input, check }) => {
    check.mockResolvedValueOnce({ status: 'skipped', reason: 'provider_not_contained' } as never);
    const response = await request(base, '/api/settings/progress-ai', 'PUT', input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ enabled: true, verified: false, reason: 'provider_not_contained' });
  }));
  it('returns 409 for stale provider consent without changing state', async () => withApi(async ({ base, input, check, db }) => {
    const response = await request(base, '/api/settings/progress-ai', 'PUT', { ...input, consent_fingerprint: 'stale' });
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: 'progress_consent_changed', message: expect.any(String) });
    expect(db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get()).toBeUndefined(); expect(check).not.toHaveBeenCalled();
  }));
  it.each([{}, { enabled: 'yes' }, { enabled: true }, { enabled: true, agent_id: 1, consent_fingerprint: 'a' }, { enabled: false, agent_id: 1 }, { enabled: false, extra: true }])('rejects invalid body %#', async (body) => withApi(async ({ base, check }) => {
    const response = await request(base, '/api/settings/progress-ai', 'PUT', body);
    expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ message: expect.any(String) }); expect(check).not.toHaveBeenCalled();
  }));
  it('returns a readable error for malformed JSON', async () => withApi(async ({ base, check }) => {
    const response = await request(base, '/api/settings/progress-ai', 'PUT', '{', true);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_body', message: expect.any(String) });
    expect(check).not.toHaveBeenCalled();
  }));
  it('disables without running a check', async () => withApi(async ({ base, input, check }) => {
    await request(base, '/api/settings/progress-ai', 'PUT', input); check.mockClear();
    const response = await request(base, '/api/settings/progress-ai', 'PUT', { enabled: false });
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ enabled: false, consented: false }); expect(check).not.toHaveBeenCalled();
  }));
  it('does not report verification when consent is disabled during the check', async () => withApi(async ({ base, input, check }) => {
    check.mockImplementationOnce(async () => {
      const disabled = await request(base, '/api/settings/progress-ai', 'PUT', { enabled: false });
      expect(disabled.status).toBe(200);
      return { status: 'ok', text: 'OK', agent_id: input.agent_id };
    });
    const response = await request(base, '/api/settings/progress-ai', 'PUT', input);
    expect(await response.json()).toMatchObject({ enabled: false, consented: false, verified: null });
  }));
  it('rejects general settings writes and stale forms cannot re-enable consent', async () => withApi(async ({ base, input, db }) => {
    await request(base, '/api/settings/progress-ai', 'PUT', input);
    const stale = { progress_ai: { enabled: true }, scan_interval_minutes: 60 };
    await request(base, '/api/settings/progress-ai', 'PUT', { enabled: false });
    const before = db.prepare('SELECT key, value FROM app_settings ORDER BY key').all();
    const response = await request(base, '/api/settings', 'PATCH', stale);
    expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: 'dedicated_route_required', message: expect.any(String) });
    expect(db.prepare('SELECT key, value FROM app_settings ORDER BY key').all()).toEqual(before);
  }));
});
