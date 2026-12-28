import { afterEach, describe, expect, it } from 'vitest';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { readRelaunchSnapshot } from '../src/services/claudeDesktopRelaunch.js';
import { parseClaudeQuotaResetMs, readClaudeTailState } from '../src/services/claudeQuotaEvidence.js';
import { createBackgroundSingleFlight, createClaudeCliDispatcher, createClaudeLoginProbe, createClaudeQuotaProbe, createClaudeResumeEngine, createClaudeResumeRepository, type ClaudeDispatcher } from '../src/services/claudeSessionResume.js';

const SID = '11111111-1111-4111-8111-111111111111';
const DID = `local_${SID.replace('1111111', '2222222')}`;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const LIMIT = (uuid: string, ts: string, text = "You've hit your session limit · resets 9am (Asia/Taipei)") => JSON.stringify({
  type: 'assistant', uuid, timestamp: ts, error: 'rate_limit', isApiErrorMessage: true,
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] },
});
const USER = (ts: string) => JSON.stringify({ type: 'user', uuid: 'u-' + ts, timestamp: ts, message: { role: 'user', content: '繼續' } });

function fixture(onDisk = false) {
  const root = mkdtempSync(join(tmpdir(), 'claude-resume-'));
  roots.push(root);
  const projects = join(root, 'projects');
  mkdirSync(join(projects, '-proj'), { recursive: true });
  const transcript = join(projects, '-proj', `${SID}.jsonl`);
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  const desktop = join(root, 'desktop', 'acct', 'ws');
  mkdirSync(desktop, { recursive: true });
  writeFileSync(join(desktop, `${DID}.json`), JSON.stringify({ sessionId: DID, cliSessionId: SID, cwd, title: '測試任務', permissionMode: 'acceptEdits', lastActivityAt: 1, isArchived: false }));
  const sources = { projectRoots: () => [projects], desktopSessionsDir: join(root, 'desktop') };
  const db = openDb(onDisk ? join(root, 'resume.sqlite') : ':memory:');
  const repo = createClaudeResumeRepository(db, sources);
  return { transcript, cwd, sources, db, repo };
}

describe('claude quota evidence', () => {
  it('resolves bare clock time to the next occurrence in the named timezone', () => {
    expect(parseClaudeQuotaResetMs("You've hit your session limit · resets 9am (Asia/Taipei)", Date.parse('2026-09-24T23:44:59Z'))).toBe(Date.parse('2026-09-25T01:00:00Z'));
    expect(parseClaudeQuotaResetMs('You’ve hit your session limit · resets 4:30pm (Asia/Taipei)', Date.parse('2026-08-28T05:45:27Z'))).toBe(Date.parse('2026-08-28T08:30:00Z'));
    // Observed 2026-11-10: the real message names the window "5-hour", not "session".
    expect(parseClaudeQuotaResetMs("You've hit your 5-hour limit · resets 2:50am (Asia/Taipei)", Date.parse('2026-11-09T16:07:25Z'))).toBe(Date.parse('2026-11-09T18:50:00Z'));
    expect(parseClaudeQuotaResetMs("You've hit your limit · resets 9am (Asia/Taipei)", Date.parse('2026-09-25T03:00:00Z'))).toBe(Date.parse('2026-09-26T01:00:00Z'));
    expect(parseClaudeQuotaResetMs("You've hit your weekly limit · resets Nov 12, 9am (Asia/Taipei)", Date.parse('2026-11-09T03:00:00Z'))).toBe(Date.parse('2026-11-12T01:00:00Z'));
  });
  it('rejects look-alike text', () => {
    expect(parseClaudeQuotaResetMs('Usage credits are required for long context requests.', 0)).toBeNull();
    expect(parseClaudeQuotaResetMs("You've hit your session limit · resets 13am (Asia/Taipei)", 0)).toBeNull();
    expect(parseClaudeQuotaResetMs("You've hit your session limit · resets 9am (Not/AZone)", Date.now())).toBeNull();
  });
  it('is stalled only while the limit line is the last conversation entry', () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-09-24T23:00:00.000Z'), LIMIT('L1', '2026-09-24T23:44:59.000Z'), '{"type":"last-prompt","lastPrompt":"x"}'].join('\n') + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('stalled');
    appendFileSync(f.transcript, USER('2026-09-25T02:00:00.000Z') + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('active');
  });
  it('stays stalled when Claude Code appends session-owner and other metadata after the limit line', () => {
    // Real tail order observed 2026-11-11 (Vlog session): the session-owner record hid the limit line.
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-11T03:00:00.000Z'), LIMIT('L1', '2026-11-11T04:06:56.161Z', "You've hit your 5-hour limit · resets 3:10pm (Asia/Taipei)"),
      '{"type":"last-prompt"}', '{"type":"custom-title"}', '{"type":"agent-name"}', '{"type":"mode"}',
      '{"type":"session-owner","accountUuid":"a","organizationUuid":"o","sessionId":"s"}',
      '{"type":"atis-latch"}', '{"type":"bridge-session"}', '{"type":"cost-state"}', '{"type":"tools-used"}'].join('\n') + '\n');
    expect(readClaudeTailState(f.transcript)).toMatchObject({ kind: 'stalled', evidence: { uuid: 'L1', resetAtMs: Date.parse('2026-11-11T07:10:00.000Z') } });
  });
  it('stays stalled when a background agent fails on the same limit and Claude Code queues its task-notification', () => {
    // Real tail order observed 2026-12-09 (a registered project): the subagent hit the 5-hour limit too, its
    // task-notification was written as a user row 3s after the limit line, then newer metadata types followed.
    const f = fixture();
    const NOTE = JSON.stringify({ type: 'user', uuid: 'N1', timestamp: '2026-12-09T12:35:32.795Z', promptSource: 'system', origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: '<task-notification>\n<status>failed</status>\n</task-notification>' } });
    writeFileSync(f.transcript, [USER('2026-12-09T12:00:00.000Z'), LIMIT('L1', '2026-12-09T12:35:29.881Z', "You've hit your 5-hour limit · resets 11:30pm (Asia/Taipei)"),
      '{"type":"queue-operation","operation":"enqueue"}', '{"type":"queue-operation","operation":"dequeue"}', NOTE,
      '{"type":"data-flow-records","v":1,"records":[]}', '{"type":"last-prompt"}', '{"type":"data-flow-incomplete","v":1,"codes":[11]}',
      '{"type":"file-history-delta"}', '{"type":"frame-link"}', '{"type":"api-request-shape"}', '{"type":"api-request-route"}',
      '{"type":"derived-from","v":1,"sessions":[]}', '{"type":"artifact-comment-monitor","v":1}', '{"type":"cost-state"}'].join('\n') + '\n');
    expect(readClaudeTailState(f.transcript)).toMatchObject({ kind: 'stalled', evidence: { uuid: 'L1', resetAtMs: Date.parse('2026-12-09T15:30:00.000Z') } });
    // Once Claude actually answers the notification (quota back), the session is live again.
    appendFileSync(f.transcript, JSON.stringify({ type: 'assistant', uuid: 'A9', timestamp: '2026-12-09T15:31:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }) + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('active');
  });
  it('ignores other rate_limit errors', () => {
    const f = fixture();
    writeFileSync(f.transcript, LIMIT('L1', '2026-09-24T23:44:59.000Z', 'API Error: Usage credits required for 1M context') + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('active');
  });
});

describe('claude resume engine', () => {
  const RESET = Date.parse('2026-09-25T01:00:00Z');
  function setup(afterSend?: (f: ReturnType<typeof fixture>) => void, onDisk = false) {
    const f = fixture(onDisk);
    writeFileSync(f.transcript, USER('2026-09-24T23:00:00.000Z') + '\n' + LIMIT('L1', '2026-09-24T23:44:59.000Z') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const sent: unknown[] = [];
    const dispatcher: ClaudeDispatcher = (req) => { sent.push(req); afterSend?.(f); return { accepted: true, code: 'spawned' }; };
    let clock = RESET - 3_600_000;
    const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {} });
    return { f, sent, engine, setClock: (v: number) => { clock = v; } };
  }
  const state = (f: ReturnType<typeof fixture>) => f.repo.snapshot().targets[0]!;

  it('registers from Desktop metadata and waits for the reset time', async () => {
    const { f, sent, engine } = setup();
    expect(state(f)).toMatchObject({ session_id: SID, display_name: '測試任務', permission_mode: 'acceptEdits' });
    expect(await engine.tick()).toBe('idle');
    expect(state(f)).toMatchObject({ state: 'waiting', reset_at_ms: RESET });
    expect(sent).toHaveLength(0);
  });

  it('sends exactly once after reset and confirms from the transcript', async () => {
    const { f, sent, engine, setClock } = setup((fx) => appendFileSync(fx.transcript, USER('2026-09-25T01:02:00.500Z') + '\n'));
    setClock(RESET + 120_000);
    expect(await engine.tick()).toBe('dispatched');
    expect(sent).toEqual([{ sessionId: SID, cwd: f.cwd, permissionMode: 'acceptEdits' }]);
    expect(state(f).state).toBe('resumed');
    await engine.tick(); await engine.tick();
    expect(sent).toHaveLength(1);
  });

  it('stops for review when Claude answers the resume with an API error such as an expired login', async () => {
    const failed = JSON.stringify({ type: 'assistant', uuid: 'E1', timestamp: '2026-09-25T01:02:01.000Z', error: 'authentication_failed', isApiErrorMessage: true, message: { role: 'assistant', content: [{ type: 'text', text: 'Failed to authenticate' }] } });
    const { f, sent, engine, setClock } = setup((fx) => appendFileSync(fx.transcript, USER('2026-09-25T01:02:00.500Z') + '\n' + failed + '\n'));
    setClock(RESET + 120_000);
    await engine.tick();
    expect(state(f)).toMatchObject({ state: 'needs_review', last_error_code: 'claude_error_authentication_failed' });
    await engine.tick();
    expect(sent).toHaveLength(1);
  });

  it('stops for review instead of retrying when the send is unconfirmed', async () => {
    const { f, sent, engine, setClock } = setup();
    setClock(RESET + 120_000);
    await engine.tick();
    expect(state(f)).toMatchObject({ state: 'needs_review', last_error_code: 'dispatch_unconfirmed' });
    await engine.tick();
    expect(sent).toHaveLength(1);
    f.repo.patchTarget(SID, { enabled: false }); f.repo.patchTarget(SID, { enabled: true });
    await engine.tick();
    expect(sent).toHaveLength(1);
  });

  it('a busy database while recording the outcome is retried, not reported as an interrupted send', async () => {
    // Observed 2026-12-10: the "繼續" landed and Claude replied, but writing 'resumed' hit SQLITE_BUSY (the app's
    // first scan held the lock), the tick threw, and the next tick turned the leftover 'dispatching' into review.
    const { f, sent, engine, setClock } = setup((fx) => appendFileSync(fx.transcript, USER('2026-09-25T01:02:00.500Z') + '\n'));
    const realPrepare = f.db.prepare.bind(f.db);
    let busyLeft = 2;
    (f.db as any).prepare = (sql: string) => {
      const stmt = realPrepare(sql);
      if (!/^UPDATE claude_resume_targets SET state=\?,last_error_code=\?,last_outcome=\?/.test(sql)) return stmt;
      return { run: (...args: unknown[]) => {
        if (busyLeft > 0) { busyLeft -= 1; throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }); }
        return stmt.run(...(args as never[]));
      } };
    };
    setClock(RESET + 120_000);
    expect(await engine.tick()).toBe('dispatched');
    expect(busyLeft).toBe(0);
    expect(state(f)).toMatchObject({ state: 'resumed', last_outcome: 'sent', last_error_code: null });
    await engine.tick();
    expect(state(f).state).toBe('resumed');
    expect(sent).toHaveLength(1);
  });

  it('a database locked by another process before the send only delays the resume, and it is still sent once', async () => {
    const { f, sent, engine, setClock } = setup((fx) => appendFileSync(fx.transcript, USER('2026-09-25T01:02:00.500Z') + '\n'), true);
    await engine.tick();
    expect(state(f).state).toBe('waiting');
    setClock(RESET + 120_000);
    f.db.pragma('busy_timeout = 0');
    const scan = openDb(f.db.name);
    try {
      scan.exec('BEGIN IMMEDIATE');
      for (let i = 0; i < 3; i += 1) await expect(engine.tick()).rejects.toMatchObject({ code: 'SQLITE_BUSY' });
      expect(sent).toHaveLength(0);
      expect(state(f)).toMatchObject({ state: 'waiting', reset_at_ms: RESET, last_error_code: null });
      scan.exec('COMMIT');
      expect(await engine.tick()).toBe('dispatched');
      expect(state(f)).toMatchObject({ state: 'resumed', last_outcome: 'sent' });
      await engine.tick();
      expect(sent).toHaveLength(1);
    } finally { scan.close(); f.db.close(); }
  });

  it('a background task-notification landing after the send does not count as our "繼續" arriving', async () => {
    const note = JSON.stringify({ type: 'user', uuid: 'N2', timestamp: '2026-09-25T01:02:00.500Z', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification></task-notification>' } });
    const { f, sent, engine, setClock } = setup((fx) => appendFileSync(fx.transcript, note + '\n'));
    setClock(RESET + 120_000);
    await engine.tick();
    expect(state(f)).toMatchObject({ state: 'needs_review', last_error_code: 'dispatch_unconfirmed' });
    expect(sent).toHaveLength(1);
  });

  it('does nothing when globally disabled and treats a mid-send crash as review', async () => {
    const { f, sent, engine, setClock } = setup();
    setClock(RESET + 120_000);
    f.repo.setGlobalEnabled(false);
    expect(await engine.tick()).toBe('disabled');
    expect(sent).toHaveLength(0);
    f.repo.setGlobalEnabled(true);
    f.db.prepare("UPDATE claude_resume_targets SET state='dispatching'").run();
    await engine.tick();
    expect(state(f)).toMatchObject({ state: 'needs_review', last_error_code: 'dispatch_interrupted' });
    expect(sent).toHaveLength(0);
  });

  it('resumes again on a brand-new limit event', async () => {
    const { f, sent, engine, setClock } = setup((fx) => appendFileSync(fx.transcript, USER('2026-09-25T01:02:00.500Z') + '\n'));
    setClock(RESET + 120_000);
    await engine.tick();
    appendFileSync(f.transcript, LIMIT('L2', '2026-09-25T04:00:00.000Z', "You've hit your session limit · resets 2pm (Asia/Taipei)") + '\n');
    setClock(Date.parse('2026-09-25T06:05:00Z'));
    await engine.tick();
    expect(sent).toHaveLength(2);
  });

  it('rejects unknown sessions and duplicates', () => {
    const f = fixture();
    expect(() => f.repo.register('not-an-id', '')).toThrow('invalid_claude_session_ref');
    expect(() => f.repo.register('99999999-9999-4999-8999-999999999999', '')).toThrow('claude_transcript_not_found');
    writeFileSync(f.transcript, '');
    f.repo.register(SID, 'a');
    expect(() => f.repo.register(DID, 'b')).toThrow('duplicate_claude_resume_target');
  });
});

describe('claude resume candidates ordering', () => {
  it('hides archived, groups by folder A→Z, newest created first', () => {
    const f = fixture();
    const desktop = join(f.sources.desktopSessionsDir, 'acct', 'ws');
    const add = (n: number, folder: string, createdAt: number, isArchived = false) => {
      const sid = `${n}`.repeat(8) + '-aaaa-4aaa-8aaa-' + `${n}`.repeat(12);
      const cwd = join('/x', folder);
      writeFileSync(join(desktop, `local_${sid}.json`), JSON.stringify({ sessionId: `local_${sid}`, cliSessionId: sid, cwd, title: `${folder}-${createdAt}`, createdAt, lastActivityAt: 999 - createdAt, isArchived }));
    };
    add(3, 'beta', 10); add(4, 'alpha', 5); add(5, 'alpha', 20); add(6, 'alpha', 30, true);
    const titles = f.repo.candidates().map((c) => c.title);
    expect(titles).toEqual(['alpha-20', 'alpha-5', 'beta-10', '測試任務']);
  });
  it('lists only the account with the newest activity (stale logins are hidden)', () => {
    const f = fixture();
    const other = join(f.sources.desktopSessionsDir, 'old-acct', 'ws');
    mkdirSync(other, { recursive: true });
    const sid = 'abababab-aaaa-4aaa-8aaa-abababababab';
    writeFileSync(join(other, `local_${sid}.json`), JSON.stringify({ sessionId: `local_${sid}`, cliSessionId: sid, cwd: '/x/old', title: '舊帳號', createdAt: 1, lastActivityAt: 0, isArchived: false }));
    expect(f.repo.candidates().map((c) => c.title)).toEqual(['測試任務']);
  });
});

describe('claude Desktop usage-limit wrap-up', () => {
  const MARK = (ts: string) => JSON.stringify({ type: 'user', uuid: 'W1', timestamp: ts, isMeta: true, turnCompanion: true, usageLimitNote: 'wrap_up', message: { role: 'user', content: '[Usage limit reached; ...]' } });
  const WRAP = (ts: string) => JSON.stringify({ type: 'assistant', uuid: 'A1', timestamp: ts, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '用量上限到了，請等額度恢復後叫我繼續' }] } });
  const TOOL = (ts: string) => JSON.stringify({ type: 'user', uuid: 'T1', timestamp: ts, message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } });
  const T0 = Date.parse('2026-11-09T05:47:50.000Z');

  it('treats the wrap-up note plus the tidy-up reply as stalled, with an estimated reset', () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z'), '{"type":"system","subtype":"stop_hook_summary"}', '{"type":"cost-state"}', '{"type":"bridge-session"}'].join('\n') + '\n');
    const tail = readClaudeTailState(f.transcript);
    expect(tail).toMatchObject({ kind: 'stalled', evidence: { uuid: 'W1', estimated: true, resetAtMs: T0 + 5 * 3_600_000 } });
  });
  it('still finds the note when the wrap-up turn used tools, and is active once the user continues', () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), TOOL('2026-11-09T05:47:55.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('stalled');
    appendFileSync(f.transcript, USER('2026-11-09T09:00:00.000Z') + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('active');
  });
  it('a normal finished conversation without the note stays active', () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    expect(readClaudeTailState(f.transcript).kind).toBe('active');
  });

  it('records monitoring time, shows next attempt, and "resume now" sends once', async () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const sent: unknown[] = [];
    const dispatcher: ClaudeDispatcher = (req) => { sent.push(req); appendFileSync(f.transcript, USER('2026-11-09T08:00:00.000Z') + '\n'); return { accepted: true, code: 'spawned' }; };
    let clock = T0 + 3_600_000;
    const repo = createClaudeResumeRepository(f.db, f.sources, () => clock);
    const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {} });
    expect(f.repo.snapshot().targets[0]!.last_checked_at_ms).toBeNull();
    await engine.tick();
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'waiting', last_checked_at_ms: clock, reset_estimated: true, next_attempt_at_ms: T0 + 5 * 3_600_000 + 90_000 });
    expect(sent).toHaveLength(0);
    repo.resumeNow(SID);
    expect(await engine.tick()).toBe('dispatched');
    expect(sent).toHaveLength(1);
    expect(f.repo.snapshot().targets[0]!.state).toBe('resumed');
    expect(() => repo.resumeNow(SID)).toThrow('claude_resume_not_waiting');
  });
  it('keeps the monitoring time moving for needs_review rows and holds the send while the CLI is logged out', async () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const sent: unknown[] = [];
    const dispatcher: ClaudeDispatcher = (req) => { sent.push(req); return { accepted: true, code: 'spawned' }; };
    let clock = T0 + 6 * 3_600_000;
    let loggedIn = false;
    const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {}, loginProbe: async () => loggedIn });
    await engine.tick();
    expect(sent).toHaveLength(0);
    expect(f.repo.snapshot().cli_login).toMatchObject({ state: 'logged_out', checked_at_ms: clock });
    expect(f.repo.snapshot().targets[0]!.state).toBe('waiting');
    loggedIn = true;
    clock += 60_000;
    expect(await engine.tick()).toBe('dispatched');
    expect(f.repo.snapshot().cli_login.state).toBe('logged_in');
    f.db.prepare(`UPDATE claude_resume_targets SET state='needs_review' WHERE session_id=?`).run(SID);
    clock += 120_000;
    await engine.tick();
    expect(f.repo.snapshot().targets[0]!.last_checked_at_ms).toBe(clock);
  });
  it('probes quota before sending: while the quota is still out the real session is not touched, then one send after the real reset', async () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const before = readFileSync(f.transcript, 'utf8');
    const sent: unknown[] = [];
    const dispatcher: ClaudeDispatcher = (req) => { sent.push(req); appendFileSync(f.transcript, USER('2099-01-01T00:00:00.000Z') + '\n'); return { accepted: true, code: 'spawned' }; };
    let clock = T0 + 6 * 3_600_000;
    let probeCalls = 0;
    let probe: { available: boolean | null; resetAtMs: number | null } = { available: false, resetAtMs: clock + 3_600_000 };
    const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {}, quotaProbe: async () => { probeCalls += 1; return probe; } });
    expect(await engine.tick()).toBe('idle');
    expect(sent).toHaveLength(0);
    expect(readFileSync(f.transcript, 'utf8')).toBe(before);
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'waiting', quota_probe_state: 'limited', quota_probe_at_ms: clock, reset_estimated: false, next_attempt_at_ms: clock + 3_600_000 + 90_000, dispatch_count: 0 });
    clock += 30 * 60_000;
    await engine.tick();
    expect(probeCalls).toBe(1);
    clock += 31 * 60_000 + 90_000;
    probe = { available: true, resetAtMs: null };
    expect(await engine.tick()).toBe('dispatched');
    expect(probeCalls).toBe(2);
    expect(sent).toHaveLength(1);
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'resumed', quota_probe_state: 'available', dispatch_count: 1, last_outcome: 'sent' });
  });
  it('falls back to the old behaviour when the probe cannot tell, and retries later when it gives no reset time', async () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const sent: unknown[] = [];
    const dispatcher: ClaudeDispatcher = (req) => { sent.push(req); appendFileSync(f.transcript, USER('2099-01-01T00:00:00.000Z') + '\n'); return { accepted: true, code: 'spawned' }; };
    let clock = T0 + 6 * 3_600_000;
    let probe: { available: boolean | null; resetAtMs: number | null } = { available: false, resetAtMs: null };
    const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {}, quotaProbe: async () => probe });
    await engine.tick();
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'waiting', reset_estimated: true, next_attempt_at_ms: clock + 15 * 60_000 + 90_000 });
    probe = { available: null, resetAtMs: null };
    clock += 15 * 60_000 + 90_000;
    expect(await engine.tick()).toBe('dispatched');
    expect(sent).toHaveLength(1);
  });
  it('records a send that hit a still-exhausted quota, then waits for the real reset time and sends once more', async () => {
    const f = fixture();
    const first = LIMIT('l1', '2026-11-09T05:48:00.000Z');
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), first].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const sent: unknown[] = [];
    let stillLimited = true;
    const dispatcher: ClaudeDispatcher = (req) => {
      sent.push(req);
      const ts = new Date(clock + 500).toISOString();
      appendFileSync(f.transcript, USER(ts) + '\n');
      appendFileSync(f.transcript, (stillLimited
        ? LIMIT('l' + sent.length + 1, new Date(clock + 1500).toISOString(), "You've hit your session limit · resets 12pm (Asia/Taipei)")
        : JSON.stringify({ type: 'assistant', uuid: 'ok', timestamp: new Date(clock + 1500).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } })) + '\n');
      return { accepted: true, code: 'spawned' };
    };
    let clock = Date.parse('2026-11-10T01:05:00.000Z');
    const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {} });
    expect(await engine.tick()).toBe('dispatched');
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'resumed', last_outcome: 'quota_still_limited', dispatch_count: 1 });
    await engine.tick();
    expect(sent).toHaveLength(1);
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'waiting', reset_estimated: false, reset_at_ms: Date.parse('2026-11-10T04:00:00.000Z'), last_outcome: 'quota_still_limited' });
    stillLimited = false;
    clock = Date.parse('2026-11-10T04:02:00.000Z');
    expect(await engine.tick()).toBe('dispatched');
    expect(sent).toHaveLength(2);
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'resumed', last_outcome: 'sent', dispatch_count: 2 });
    clock += 600_000;
    await engine.tick();
    expect(sent).toHaveLength(2);
  });
  it('wrap-up stalls: the model\'s own tidy-up reply is not taken for the reply to our message', async () => {
    const run = (after: (f: ReturnType<typeof fixture>, clock: number) => void) => {
      const f = fixture();
      writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
      f.repo.register(DID, '');
      f.repo.setGlobalEnabled(true);
      const clock = T0 + 6 * 3_600_000;
      const dispatcher: ClaudeDispatcher = () => { after(f, clock); return { accepted: true, code: 'spawned' }; };
      return { f, engine: createClaudeResumeEngine(f.db, f.sources, dispatcher, () => clock, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {} }) };
    };
    const reply = (ts: number, error?: string) => JSON.stringify({ type: 'assistant', uuid: 'r' + ts, timestamp: new Date(ts).toISOString(), ...(error ? { error, isApiErrorMessage: true } : {}), message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] } });
    const auth = run((f, c) => appendFileSync(f.transcript, USER(new Date(c + 500).toISOString()) + '\n' + reply(c + 1000, 'authentication_failed') + '\n'));
    await auth.engine.tick();
    expect(auth.f.repo.snapshot().targets[0]).toMatchObject({ state: 'needs_review', last_error_code: 'claude_error_authentication_failed' });
    const limited = run((f, c) => appendFileSync(f.transcript, USER(new Date(c + 500).toISOString()) + '\n' + reply(c + 1000, 'rate_limit') + '\n'));
    await limited.engine.tick();
    expect(limited.f.repo.snapshot().targets[0]).toMatchObject({ state: 'resumed', last_outcome: 'quota_still_limited' });
    // a tool result written after the marker (but before our send) is not our "繼續": nothing was written => unconfirmed, not "sent"
    const lost = run(() => {});
    appendFileSync(lost.f.transcript, JSON.stringify({ type: 'user', uuid: 'tr', timestamp: new Date(T0 + 6 * 3_600_000 + 500).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }) + '\n');
    await lost.engine.tick();
    expect(lost.f.repo.snapshot().targets[0]).toMatchObject({ state: 'needs_review', last_error_code: 'dispatch_unconfirmed' });
  });
  it('returns an auth-failed needs_review target to monitoring by itself once the CLI is logged in', async () => {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    f.db.prepare(`UPDATE claude_resume_targets SET state='needs_review', last_error_code='claude_error_authentication_failed' WHERE session_id=?`).run(SID);
    let loggedIn = false;
    const engine = createClaudeResumeEngine(f.db, f.sources, () => ({ accepted: true, code: 'spawned' }), () => T0, { loginProbe: async () => loggedIn });
    await engine.tick();
    expect(f.repo.snapshot().targets[0]!.state).toBe('needs_review');
    loggedIn = true;
    await engine.tick();
    // 5 minutes later the login is re-checked
    const engine2 = createClaudeResumeEngine(f.db, f.sources, () => ({ accepted: true, code: 'spawned' }), () => T0 + 400_000, { loginProbe: async () => loggedIn });
    await engine2.tick();
    expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'monitoring', last_error_code: null });
  });
  describe('the user acts while the probe is running (it can take ~60s)', () => {
    const setup = (during: (f: ReturnType<typeof fixture>) => void) => {
      const f = fixture();
      writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
      f.repo.register(DID, '');
      f.repo.setGlobalEnabled(true);
      const sent: unknown[] = [];
      const clock = T0 + 6 * 3_600_000;
      const engine = createClaudeResumeEngine(f.db, f.sources, (req) => { sent.push(req); return { accepted: true, code: 'spawned' }; }, () => clock, {
        confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {},
        quotaProbe: async () => { during(f); return { available: true, resetAtMs: null }; },
      });
      return { f, sent, engine };
    };
    it('does not send when the user already continued in Desktop', async () => {
      const { sent, engine } = setup((f) => appendFileSync(f.transcript, USER('2026-11-09T11:00:00.000Z') + '\n'));
      await engine.tick();
      expect(sent).toHaveLength(0);
    });
    it('does not send when the target or the whole feature was switched off', async () => {
      const a = setup((f) => f.repo.patchTarget(SID, { enabled: false }));
      await a.engine.tick();
      expect(a.sent).toHaveLength(0);
      const b = setup((f) => f.repo.setGlobalEnabled(false));
      await b.engine.tick();
      expect(b.sent).toHaveLength(0);
    });
    it('does not send when the user continued while the login check was running', async () => {
      const f = fixture();
      writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
      f.repo.register(DID, '');
      f.repo.setGlobalEnabled(true);
      const sent: unknown[] = [];
      const engine = createClaudeResumeEngine(f.db, f.sources, (req) => { sent.push(req); return { accepted: true, code: 'spawned' }; }, () => T0 + 6 * 3_600_000, {
        confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {},
        loginProbe: async () => { appendFileSync(f.transcript, USER('2026-11-09T11:00:00.000Z') + '\n'); return true; },
      });
      await engine.tick();
      expect(sent).toHaveLength(0);
    });
    it('does not burn the stall event when the dispatcher refuses before starting anything; re-watching then sends it', async () => {
      const f = fixture();
      writeFileSync(f.transcript, [USER('2026-11-09T05:00:00.000Z'), MARK('2026-11-09T05:47:50.000Z'), WRAP('2026-11-09T05:48:00.000Z')].join('\n') + '\n');
      f.repo.register(DID, '');
      f.repo.setGlobalEnabled(true);
      const sent: unknown[] = [];
      let refuse = true;
      const dispatcher: ClaudeDispatcher = (req) => {
        if (refuse) return { accepted: false, code: 'claude_cli_not_found' };
        sent.push(req); appendFileSync(f.transcript, USER('2099-01-01T00:00:00.000Z') + '\n'); return { accepted: true, code: 'spawned' };
      };
      const engine = createClaudeResumeEngine(f.db, f.sources, dispatcher, () => T0 + 6 * 3_600_000, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {} });
      await engine.tick();
      expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'needs_review', last_error_code: 'claude_cli_not_found', dispatch_count: 0 });
      refuse = false;
      f.repo.patchTarget(SID, { enabled: true });
      await engine.tick();
      expect(sent).toHaveLength(1);
      expect(f.repo.snapshot().targets[0]).toMatchObject({ state: 'resumed', dispatch_count: 1 });
    });
    it('does not send when the target was unregistered', async () => {
      const { sent, engine } = setup((f) => f.repo.deleteTarget(SID));
      await engine.tick();
      expect(sent).toHaveLength(0);
    });
  });
});

describe('relaunch run tracking', () => {
  const RESET = Date.parse('2026-09-25T01:00:00Z');
  function stalled(dispatcher: ClaudeDispatcher, processStart: (pid: number) => string | null = () => 'start-x', wrap: (db: any) => any = (db) => db) {
    const f = fixture();
    writeFileSync(f.transcript, [USER('2026-09-24T23:00:00.000Z'), LIMIT('L1', '2026-09-24T23:44:59.000Z')].join('\n') + '\n');
    f.repo.register(DID, '');
    f.repo.setGlobalEnabled(true);
    const engine = createClaudeResumeEngine(wrap(f.db), f.sources, dispatcher, () => RESET + 120_000, { confirmTimeoutMs: 0, outcomeTimeoutMs: 0, sleep: async () => {}, processStart });
    const rows = () => f.db.prepare('SELECT session_id,pid,proc_start,started_at_ms,finished_at_ms FROM claude_desktop_relaunch_runs').all() as any[];
    return { f, engine, rows };
  }

  it('records the run before sending, then stores the pid and start time', async () => {
    let atSend: any[] = [];
    let ctx!: ReturnType<typeof stalled>;
    ctx = stalled(() => { atSend = ctx.rows(); return { accepted: true, code: 'spawned', pid: 4242 }; });
    await ctx.engine.tick();
    expect(atSend).toEqual([expect.objectContaining({ session_id: SID, pid: null, proc_start: null })]);
    expect(ctx.rows()).toEqual([expect.objectContaining({ session_id: SID, pid: 4242, proc_start: 'start-x', finished_at_ms: null })]);
    expect(readRelaunchSnapshot(ctx.f.db).pending_runs).toBe(1);
  });

  it('removes the row when the send is refused', async () => {
    const ctx = stalled(() => ({ accepted: false, code: 'claude_cli_not_found' }));
    await ctx.engine.tick();
    expect(ctx.rows()).toEqual([]);
  });

  it('keeps a row without pid or start time when they cannot be read', async () => {
    const noPid = stalled(() => ({ accepted: true, code: 'spawned' }));
    await noPid.engine.tick();
    expect(noPid.rows()).toEqual([expect.objectContaining({ pid: null, proc_start: null })]);
    const noStart = stalled(() => ({ accepted: true, code: 'spawned', pid: 7 }), () => null);
    await noStart.engine.tick();
    expect(noStart.rows()).toEqual([expect.objectContaining({ pid: 7, proc_start: null })]);
  });

  it('waits out a busy database when storing the pid', async () => {
    let failures = 2;
    const busy = (db: any) => new Proxy(db, {
      get(target, prop) {
        if (prop !== 'prepare') { const v = target[prop]; return typeof v === 'function' ? v.bind(target) : v; }
        return (sql: string) => {
          if (/UPDATE claude_desktop_relaunch_runs/.test(sql) && failures > 0) { failures -= 1; throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }); }
          return target.prepare(sql);
        };
      },
    });
    const ctx = stalled(() => ({ accepted: true, code: 'spawned', pid: 9 }), () => 's', busy);
    await ctx.engine.tick();
    expect(failures).toBe(0);
    expect(ctx.rows()).toEqual([expect.objectContaining({ pid: 9, proc_start: 's' })]);
  });

  it('sends nothing when the run row cannot be stored', async () => {
    let sent = 0;
    const ctx = stalled(() => { sent += 1; return { accepted: true, code: 'spawned', pid: 1 }; });
    ctx.f.db.exec('DROP TABLE claude_desktop_relaunch_runs');
    await expect(ctx.engine.tick()).rejects.toThrow();
    expect(sent).toBe(0);
    expect(ctx.f.db.prepare('SELECT state FROM claude_resume_targets').all()).toEqual([{ state: 'waiting' }]);
  });
});

// The three functions below talk to the real `claude` binary; a tiny fake script stands in for it.
describe('claude CLI wrappers (fake binary)', { timeout: 30_000 }, () => {
  const fake = (stdout: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
    roots.push(dir);
    const argvFile = join(dir, 'argv.txt');
    const bin = join(dir, 'claude');
    writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${argvFile}"\ncat <<'EOF_OUT'\n${stdout}\nEOF_OUT\n`);
    chmodSync(bin, 0o755);
    return { dir, bin, argv: () => readFileSync(argvFile, 'utf8').split('\n').slice(0, -1) };
  };
  const waitFor = async (path: string) => { for (let i = 0; i < 100 && !existsSync(path); i += 1) await new Promise((r) => setTimeout(r, 20)); };

  it('login probe reads loggedIn from `auth status` and treats anything else as unknown', async () => {
    expect(await createClaudeLoginProbe(fake('{"loggedIn":true}').bin)()).toBe(true);
    expect(await createClaudeLoginProbe(fake('{"loggedIn":false}').bin)()).toBe(false);
    expect(await createClaudeLoginProbe(fake('not json').bin)()).toBeNull();
    expect(await createClaudeLoginProbe(null)()).toBeNull();
  });

  it('quota probe: available / limited with reset time / unknown, and always runs isolated', async () => {
    const ok = fake('{"is_error":false,"result":"ok"}');
    expect(await createClaudeQuotaProbe(ok.bin)()).toEqual({ available: true, resetAtMs: null });
    const args = ok.argv();
    for (const flag of ['-p', '--no-session-persistence', '--strict-mcp-config', '--disable-slash-commands']) expect(args).toContain(flag);
    expect(args[args.indexOf('--setting-sources') + 1] ?? '').toBe('');
    expect(args[args.indexOf('--model') + 1]).toBe('haiku');

    const limited = await createClaudeQuotaProbe(fake('{"is_error":true,"result":"You\'ve hit your session limit · resets 9am (Asia/Taipei)"}').bin, undefined, () => Date.parse('2026-11-09T05:00:00Z'))();
    expect(limited.available).toBe(false);
    expect(limited.resetAtMs).toBeGreaterThan(Date.parse('2026-11-09T05:00:00Z'));

    expect(await createClaudeQuotaProbe(fake('{"is_error":true,"result":"Invalid API key"}').bin)()).toEqual({ available: null, resetAtMs: null });
    expect(await createClaudeQuotaProbe(fake('garbage').bin)()).toEqual({ available: null, resetAtMs: null });
    expect(await createClaudeQuotaProbe(null)()).toEqual({ available: null, resetAtMs: null });
    // The raw output of any non-available answer is kept (redacted, private) so an unknown format can be studied later.
    const logDir = mkdtempSync(join(tmpdir(), 'probe-log-')); roots.push(logDir);
    const logPath = join(logDir, 'probe.log');
    await createClaudeQuotaProbe(fake('{"is_error":true,"result":"weird new wording sk-abcdefghijklmnop"}').bin, undefined, Date.now, logPath)();
    await createClaudeQuotaProbe(fake('{"is_error":false,"result":"ok"}').bin, undefined, Date.now, logPath)();
    const logged = readFileSync(logPath, 'utf8');
    expect(logged).toContain('verdict=unknown');
    expect(logged).toContain('weird new wording');
    expect(logged).not.toContain('sk-abcdefghijklmnop');
    expect(logged.trim().split('\n')).toHaveLength(1);
    expect(statSync(logPath).mode & 0o777).toBe(0o600);
  });

  it('dispatcher builds `-p --resume <id> [--permission-mode m] -- 繼續`, drops unknown modes and refuses a missing folder', async () => {
    const f = fake('');
    const cwd = mkdtempSync(join(tmpdir(), 'fake-cwd-')); roots.push(cwd);
    const dispatch = createClaudeCliDispatcher(f.bin, { logPath: join(f.dir, 'log.txt') });
    expect(dispatch({ sessionId: SID, cwd, permissionMode: 'acceptEdits' })).toEqual({ accepted: true, code: 'spawned', pid: expect.any(Number) });
    await waitFor(join(f.dir, 'argv.txt')); await new Promise((r) => setTimeout(r, 100));
    expect(f.argv()).toEqual(['-p', '--resume', SID, '--permission-mode', 'acceptEdits', '--', '繼續']);

    rmSync(join(f.dir, 'argv.txt'));
    dispatch({ sessionId: SID, cwd, permissionMode: 'rm -rf /' });
    await waitFor(join(f.dir, 'argv.txt')); await new Promise((r) => setTimeout(r, 100));
    expect(f.argv()).toEqual(['-p', '--resume', SID, '--', '繼續']);

    expect(dispatch({ sessionId: SID, cwd: join(cwd, 'gone'), permissionMode: null })).toEqual({ accepted: false, code: 'claude_cwd_missing' });
    expect(statSync(join(f.dir, 'log.txt')).mode & 0o777).toBe(0o600);
  });
});

describe('background single-flight (slow Claude check must not block the loop)', () => {
  it('returns immediately, skips overlapping starts, and allows a new start after finishing or failing', async () => {
    const start = createBackgroundSingleFlight();
    let release: () => void = () => {};
    let errors = 0;
    const slow = () => new Promise<void>((resolve) => { release = resolve; });
    const began = Date.now();
    expect(start(slow, () => { errors += 1; })).toBe(true);
    expect(Date.now() - began).toBeLessThan(50);
    expect(start(slow, () => { errors += 1; })).toBe(false);
    release();
    await new Promise((r) => setTimeout(r, 10));
    const seen: unknown[] = [];
    const boom = new Error('boom');
    expect(start(async () => { throw boom; }, (err) => { errors += 1; seen.push(err); })).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(errors).toBe(1);
    // The failure reason reaches the handler so the runner log can say why a Claude check failed.
    expect(seen).toEqual([boom]);
    expect(start(async () => {}, () => { errors += 1; })).toBe(true);
  });
});
