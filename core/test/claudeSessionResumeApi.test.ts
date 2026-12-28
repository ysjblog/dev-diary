import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { createServer } from '../src/server.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

const SID = '33333333-3333-4333-8333-333333333333';
const ARCHIVED_SID = '55555555-5555-4555-8555-555555555555';
const DID = 'local_44444444-4444-4444-8444-444444444444';
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

async function withApi(run: (call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'claude-resume-api-'));
  roots.push(root);
  const projects = join(root, 'projects');
  mkdirSync(join(projects, '-p'), { recursive: true });
  writeFileSync(join(projects, '-p', `${SID}.jsonl`), '');
  const desktop = join(root, 'desktop', 'a', 'w');
  mkdirSync(desktop, { recursive: true });
  writeFileSync(join(desktop, `${DID}.json`), JSON.stringify({ sessionId: DID, cliSessionId: SID, cwd: root, title: 'API 任務', permissionMode: 'acceptEdits', lastActivityAt: 1, isArchived: false }));
  writeFileSync(join(desktop, 'local_66666666-6666-4666-8666-666666666666.json'), JSON.stringify({ sessionId: 'local_66666666-6666-4666-8666-666666666666', cliSessionId: ARCHIVED_SID, cwd: root, title: '已封存', lastActivityAt: 2, isArchived: true }));
  const db = openDb(':memory:');
  const app = createServer(db, { dbPath: ':memory:', claudeResumeSources: { projectRoots: () => [projects], desktopSessionsDir: join(root, 'desktop') } });
  const server = await listenOnLoopback(app);
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('listen failed');
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method, headers: { origin: 'tauri://localhost', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    await run(call);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
    db.close();
  }
}

describe('Claude session resume API', () => {
  it('lists candidates, registers, pauses, and unregisters a session', async () => {
    await withApi(async (call) => {
      const initial = await call('GET', '/api/claude/session-resume');
      expect(initial.body.claude_session_resume).toMatchObject({ enabled: false, targets: [] });

      const candidates = await call('GET', '/api/claude/session-resume/candidates');
      expect(candidates.body.candidates).toEqual([expect.objectContaining({ session_id: SID, title: 'API 任務' })]);
      expect(candidates.body.candidates.map((c: any) => c.session_id)).not.toContain(ARCHIVED_SID);

      expect((await call('PATCH', '/api/claude/session-resume', { enabled: true })).body.claude_session_resume.enabled).toBe(true);

      const created = await call('POST', '/api/claude/session-resume/targets', { session_ref: DID, display_name: '' });
      expect(created.status).toBeLessThan(300);
      expect(created.body.claude_session_resume.targets[0]).toMatchObject({ session_id: SID, display_name: 'API 任務', enabled: true });

      const dup = await call('POST', '/api/claude/session-resume/targets', { session_ref: SID, display_name: 'x' });
      expect(dup.status).toBe(409);

      const paused = await call('PATCH', `/api/claude/session-resume/targets/${SID}`, { enabled: false });
      expect(paused.body.claude_session_resume.targets[0].enabled).toBe(false);

      const removed = await call('DELETE', `/api/claude/session-resume/targets/${SID}`);
      expect(removed.body.claude_session_resume.targets).toEqual([]);
      expect((await call('DELETE', `/api/claude/session-resume/targets/${SID}`)).status).toBe(404);
    });
  });

  it('rejects malformed input with a readable error', async () => {
    await withApi(async (call) => {
      expect((await call('PATCH', '/api/claude/session-resume', { enabled: 'yes' })).status).toBe(400);
      const bad = await call('POST', '/api/claude/session-resume/targets', { session_ref: 'nope', display_name: '' });
      expect(bad.status).toBe(400);
      expect(typeof bad.body.message).toBe('string');
    });
  });

  it('exposes the relaunch status and accepts exactly one of the two switches', async () => {
    await withApi(async (call) => {
      const initial = await call('GET', '/api/claude/session-resume');
      expect(initial.body.claude_session_resume.desktop_relaunch).toEqual({
        enabled: true, phase: 'idle', waiting_reason: null, pending_runs: 0, last_result: null, last_result_at_ms: null,
      });
      const off = await call('PATCH', '/api/claude/session-resume', { relaunch_desktop: false });
      expect(off.status).toBe(200);
      expect(off.body.claude_session_resume).toMatchObject({ enabled: false, desktop_relaunch: { enabled: false } });
      for (const bad of [{}, { relaunch_desktop: 'no' }, { enabled: true, relaunch_desktop: true }, { other: true }, []]) {
        const res = await call('PATCH', '/api/claude/session-resume', bad);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('invalid_claude_global_patch');
      }
      const after = await call('GET', '/api/claude/session-resume');
      expect(after.body.claude_session_resume).toMatchObject({ enabled: false, desktop_relaunch: { enabled: false } });
    });
  });
});
