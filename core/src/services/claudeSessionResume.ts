import { execFile, spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DB } from '../db/index.js';
import { buildSafeChildEnv } from './agentDetection.js';
import { readProcessStart, readRelaunchSnapshot, setRelaunchSwitch } from './claudeDesktopRelaunch.js';
import { firstAssistantAfter, parseClaudeQuotaResetMs, hasUserEntryAfter, readClaudeTailState } from './claudeQuotaEvidence.js';

export const CLAUDE_RESUME_TICK_MS = 30_000;
// Quota reset times are minute-granular; wait a little so the first send is not rejected again.
const RESET_BUFFER_MS = 90_000;
// When a probe says the quota is still out but gives no usable reset time, look again after this long.
const PROBE_RETRY_MS = 15 * 60_000;
const OUTCOME_TIMEOUT_MS = 10_000;
// A big session (tens of MB) takes ~4 minutes to load before the CLI writes the "繼續" line.
const CONFIRM_TIMEOUT_MS = 10 * 60_000;
const CONFIRM_POLL_MS = 1_000;
// Once "繼續" may have gone out, the outcome must be recorded: a busy DB (another process mid-write) is waited out,
// otherwise the row stays 'dispatching' and the next tick reports a successful send as interrupted.
const SETTLE_ATTEMPTS = 20;
const SETTLE_RETRY_MS = 3_000;
const MAX_LOG_BYTES = 1_000_000; // the log holds model replies: keep it private and bounded
export const CLAUDE_RESUME_MESSAGE = '繼續';

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DESKTOP_ID = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PERMISSION_MODES = new Set(['acceptEdits', 'auto', 'bypassPermissions', 'dontAsk', 'plan']);

export type ClaudeResumeState = 'monitoring' | 'waiting' | 'dispatching' | 'resumed' | 'needs_review' | 'missing';

export interface ClaudeResumeTarget {
  session_id: string; desktop_session_id: string | null; display_name: string; cwd: string;
  permission_mode: string | null; enabled: boolean; state: ClaudeResumeState; reset_at_ms: number | null;
  last_error_code: string | null; last_dispatch_at_ms: number | null; registered_at_ms: number;
  last_checked_at_ms: number | null; reset_estimated: boolean; next_attempt_at_ms: number | null;
  quota_probe_state: 'limited' | 'available' | null; quota_probe_at_ms: number | null; dispatch_count: number;
  last_outcome: 'sent' | 'quota_still_limited' | null;
}

export interface ClaudeDesktopSession {
  desktop_session_id: string; session_id: string; title: string; cwd: string; permission_mode: string | null;
  last_activity_ms: number; created_at_ms: number; archived: boolean; account: string;
}

export interface ClaudeResumeSources {
  /** Directories that contain `<project>/<sessionId>.jsonl` (usually ~/.claude/projects). */
  projectRoots: () => string[];
  /** Claude Desktop's `claude-code-sessions` metadata directory. */
  desktopSessionsDir: string;
}

export function defaultDesktopSessionsDir(home = homedir()): string {
  return join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
}

function fail(code: string): never { throw new Error(code); }

export function listClaudeDesktopSessions(dir: string): ClaudeDesktopSession[] {
  const out: ClaudeDesktopSession[] = [];
  const subdirs = (path: string) => { try { return readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(path, e.name)); } catch { return []; } };
  for (const account of subdirs(dir)) {
    for (const workspace of subdirs(account)) {
      let names: string[] = [];
      try { names = readdirSync(workspace).filter((n) => /^local_.*\.json$/.test(n)); } catch { continue; }
      for (const name of names) {
        try {
          const meta = JSON.parse(readFileSync(join(workspace, name), 'utf8'));
          if (!DESKTOP_ID.test(meta.sessionId) || !SESSION_ID.test(meta.cliSessionId) || typeof meta.cwd !== 'string') continue;
          out.push({
            desktop_session_id: meta.sessionId, session_id: meta.cliSessionId, title: String(meta.title ?? meta.cliSessionId),
            cwd: meta.cwd, permission_mode: typeof meta.permissionMode === 'string' ? meta.permissionMode : null,
            last_activity_ms: Number(meta.lastActivityAt) || 0, created_at_ms: Number(meta.createdAt) || Number(meta.lastActivityAt) || 0, archived: meta.isArchived === true, account: basename(account),
          });
        } catch { /* unreadable metadata is skipped */ }
      }
    }
  }
  return out.sort((a, b) => b.last_activity_ms - a.last_activity_ms);
}

export function locateClaudeTranscript(sessionId: string, roots: string[]): string | null {
  for (const root of roots) {
    let projects: string[] = [];
    try { projects = readdirSync(root); } catch { continue; }
    for (const project of projects) {
      const candidate = join(root, project, `${sessionId}.jsonl`);
      try { if (statSync(candidate).isFile()) return candidate; } catch { /* not in this project */ }
    }
  }
  return null;
}

export function createClaudeResumeRepository(db: DB, sources: ClaudeResumeSources, now: () => number = Date.now) {
  const rowToTarget = (row: any): ClaudeResumeTarget => ({
    session_id: row.session_id, desktop_session_id: row.desktop_session_id, display_name: row.display_name, cwd: row.cwd,
    permission_mode: row.permission_mode, enabled: row.enabled === 1, state: row.state, reset_at_ms: row.reset_at_ms,
    last_error_code: row.last_error_code, last_dispatch_at_ms: row.last_dispatch_at_ms, registered_at_ms: row.registered_at_ms,
    last_checked_at_ms: row.last_checked_at_ms ?? null, reset_estimated: row.reset_estimated === 1,
    quota_probe_state: row.quota_probe_state ?? null, quota_probe_at_ms: row.quota_probe_at_ms ?? null,
    dispatch_count: row.dispatch_count ?? 0, last_outcome: row.last_outcome ?? null,
    next_attempt_at_ms: row.state === 'waiting' && row.reset_at_ms != null ? row.reset_at_ms + RESET_BUFFER_MS : null,
  });
  const snapshot = () => ({
    enabled: (db.prepare('SELECT enabled FROM claude_resume_state WHERE id=1').get() as { enabled: number }).enabled === 1,
    cli_login: (() => {
      const r = db.prepare('SELECT cli_login_state, cli_checked_at_ms FROM claude_resume_state WHERE id=1').get() as { cli_login_state: string; cli_checked_at_ms: number | null };
      return { state: r.cli_login_state, checked_at_ms: r.cli_checked_at_ms };
    })(),
    targets: (db.prepare('SELECT * FROM claude_resume_targets ORDER BY registered_at_ms').all() as any[]).map(rowToTarget),
    desktop_relaunch: readRelaunchSnapshot(db),
  });
  return {
    snapshot,
    candidates: () => {
      const registered = new Set((db.prepare('SELECT session_id FROM claude_resume_targets').all() as { session_id: string }[]).map((r) => r.session_id));
      const folder = (cwd: string) => cwd.split('/').filter(Boolean).slice(-1)[0] || cwd;
      // Grouped by project folder (A→Z), newest-created first inside each group; archived sessions are hidden.
      const all = listClaudeDesktopSessions(sources.desktopSessionsDir);
      // Desktop only shows the signed-in account; its folder is the one with the most recent activity (others are stale logins).
      const latest = new Map<string, number>();
      for (const s of all) latest.set(s.account, Math.max(latest.get(s.account) ?? 0, s.last_activity_ms));
      const current = [...latest.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      return all
        .filter((s) => s.account === current && !s.archived && !registered.has(s.session_id))
        .sort((a, b) => folder(a.cwd).localeCompare(folder(b.cwd), 'en', { sensitivity: 'base' }) || a.cwd.localeCompare(b.cwd) || b.created_at_ms - a.created_at_ms)
        .slice(0, 300);
    },
    setGlobalEnabled(enabled: boolean) {
      setRelaunchSwitch(db, 'global', enabled, now());
    },
    setRelaunchEnabled(enabled: boolean) {
      setRelaunchSwitch(db, 'relaunch', enabled, now());
    },
    /** `sessionRef` is a Claude Desktop id (`local_<uuid>`) or the underlying Claude Code session UUID. */
    register(sessionRef: unknown, displayName: unknown) {
      if (typeof sessionRef !== 'string') fail('invalid_claude_session_ref');
      const ref = sessionRef.trim().toLowerCase();
      if (!DESKTOP_ID.test(ref) && !SESSION_ID.test(ref)) fail('invalid_claude_session_ref');
      const desktop = listClaudeDesktopSessions(sources.desktopSessionsDir)
        .find((s) => s.desktop_session_id === ref || s.session_id === ref);
      const sessionId = desktop?.session_id ?? ref;
      const transcript = locateClaudeTranscript(sessionId, sources.projectRoots());
      if (!transcript) fail('claude_transcript_not_found');
      if (!desktop) fail('claude_desktop_session_not_found');
      const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim().slice(0, 120) : desktop.title;
      if (db.prepare('SELECT 1 FROM claude_resume_targets WHERE session_id=?').get(sessionId)) fail('duplicate_claude_resume_target');
      const at = now();
      db.prepare(`INSERT INTO claude_resume_targets (session_id,desktop_session_id,display_name,cwd,permission_mode,registered_at_ms,updated_at_ms)
        VALUES (?,?,?,?,?,?,?)`).run(sessionId, desktop.desktop_session_id, name, desktop.cwd, desktop.permission_mode, at, at);
    },
    patchTarget(sessionId: string, patch: unknown) {
      const body = patch as Record<string, unknown> | null;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1) fail('invalid_claude_resume_patch');
      if (!db.prepare('SELECT 1 FROM claude_resume_targets WHERE session_id=?').get(sessionId)) fail('claude_resume_target_not_found');
      if (typeof body.enabled === 'boolean') {
        // Re-enabling clears a review stop; the consumed-evidence marker still prevents re-sending the same event.
        db.prepare(`UPDATE claude_resume_targets SET enabled=?, updated_at_ms=?,
          state=CASE WHEN ?=1 AND state IN ('needs_review','missing') THEN 'monitoring' ELSE state END,
          last_error_code=CASE WHEN ?=1 THEN NULL ELSE last_error_code END WHERE session_id=?`)
          .run(body.enabled ? 1 : 0, now(), body.enabled ? 1 : 0, body.enabled ? 1 : 0, sessionId);
      } else if (typeof body.display_name === 'string' && body.display_name.trim()) {
        db.prepare('UPDATE claude_resume_targets SET display_name=?, updated_at_ms=? WHERE session_id=?').run(body.display_name.trim().slice(0, 120), now(), sessionId);
      } else fail('invalid_claude_resume_patch');
    },
    /** The user knows the quota is back: bring the planned send forward to the next tick. */
    resumeNow(sessionId: string) {
      const row = db.prepare('SELECT state FROM claude_resume_targets WHERE session_id=?').get(sessionId) as { state: string } | undefined;
      if (!row) fail('claude_resume_target_not_found');
      if (row.state !== 'waiting') fail('claude_resume_not_waiting');
      db.prepare('UPDATE claude_resume_targets SET reset_at_ms=?, reset_estimated=0, updated_at_ms=? WHERE session_id=?').run(now() - RESET_BUFFER_MS, now(), sessionId);
    },
    deleteTarget(sessionId: string) {
      if (!db.prepare('DELETE FROM claude_resume_targets WHERE session_id=?').run(sessionId).changes) fail('claude_resume_target_not_found');
    },
  };
}

export interface ClaudeDispatchRequest { sessionId: string; cwd: string; permissionMode: string | null }
export type ClaudeDispatcher = (request: ClaudeDispatchRequest) => { accepted: boolean; code: string; pid?: number | null };

/**
 * Continue the exact Claude Code session with the official CLI. The child is detached: a continuation can
 * run for hours, and it writes into the same transcript the Desktop app already shows.
 */
export function createClaudeCliDispatcher(binaryPath: string, options: { logPath?: string; home?: string } = {}): ClaudeDispatcher {
  return ({ sessionId, cwd, permissionMode }) => {
    if (!existsSync(cwd)) return { accepted: false, code: 'claude_cwd_missing' };
    const args = ['-p', '--resume', sessionId];
    // Same authority the user already granted this session in Desktop; headless runs cannot ask for more.
    if (permissionMode && PERMISSION_MODES.has(permissionMode)) args.push('--permission-mode', permissionMode);
    args.push('--', CLAUDE_RESUME_MESSAGE);
    let log: number | 'ignore' = 'ignore';
    try { if (options.logPath) { try { if (statSync(options.logPath).size > MAX_LOG_BYTES) truncateSync(options.logPath, 0); } catch { /* no log yet */ } log = openSync(options.logPath, 'a', 0o600); } } catch { /* run without a log */ }
    try {
      const env = buildSafeChildEnv(process.env, options.home ?? homedir());
      if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
      const child = spawn(binaryPath, args, { cwd, env, detached: true, stdio: ['ignore', log, log] });
      child.on('error', () => { /* surfaced as dispatch_unconfirmed by the transcript check */ });
      child.unref();
      return { accepted: true, code: 'spawned', pid: child.pid ?? null };
    } catch { return { accepted: false, code: 'claude_spawn_failed' }; }
    finally { if (typeof log === 'number') closeSync(log); }
  };
}

/** Background resume runs the `claude` CLI, whose login is separate from the Desktop app's: ask it `auth status`. */
export function createClaudeLoginProbe(binaryPath: string | null, home: string = homedir()): () => Promise<boolean | null> {
  return () => new Promise((resolve) => {
    if (!binaryPath) return resolve(null);
    const env = buildSafeChildEnv(process.env, home);
    if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
    execFile(binaryPath, ['auth', 'status'], { env, timeout: 15_000 }, (_err, stdout) => {
      try { const v = JSON.parse(String(stdout)); resolve(typeof v.loggedIn === 'boolean' ? v.loggedIn : null); } catch { resolve(null); }
    });
  });
}


export interface ClaudeQuotaProbeResult { available: boolean | null; resetAtMs: number | null }

/**
 * Ask the CLI for a throwaway one-word answer (nothing is saved, cheapest model, no tools) to learn whether the quota is
 * back BEFORE the real message is written into the user's transcript. Anything unclear is `available: null` (proceed as before).
 */
/** Keeps the raw probe output (redacted, capped) so an unrecognised quota-exhausted format can be studied later. */
function recordProbeOutput(logPath: string | undefined, atMs: number, raw: string, verdict: string): void {
  if (!logPath) return;
  try {
    try { if (statSync(logPath).size > MAX_LOG_BYTES) truncateSync(logPath, 0); } catch { /* no log yet */ }
    const clean = raw.slice(0, 2000).replace(/(sk-[A-Za-z0-9_-]{10,}|eyJ[\w-]{10,}|Bearer\s+\S+)/g, '[redacted]');
    appendFileSync(logPath, `[quota-probe ${new Date(atMs).toISOString()}] verdict=${verdict} raw=${clean}\n`, { mode: 0o600 });
  } catch { /* recording must never affect the probe */ }
}

export function createClaudeQuotaProbe(binaryPath: string | null, home: string = homedir(), now: () => number = Date.now, logPath?: string): () => Promise<ClaudeQuotaProbeResult> {
  return () => new Promise((resolve) => {
    const unknown = { available: null, resetAtMs: null };
    if (!binaryPath) return resolve(unknown);
    const env = buildSafeChildEnv(process.env, home);
    if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
    const args = ['-p', '--no-session-persistence', '--output-format', 'json', '--model', 'haiku', '--tools', '', '--system-prompt', 'Reply ok', '--disable-slash-commands', '--setting-sources', '', '--strict-mcp-config', 'ok'];
    execFile(binaryPath, args, { env, cwd: tmpdir(), timeout: 60_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      const raw = String(stdout || '') || String(err?.message ?? '');
      try {
        const out = JSON.parse(String(stdout));
        const text = String(out.result ?? '');
        if (out.is_error !== true) return resolve({ available: true, resetAtMs: null });
        if (/hit your (?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)* )?limit/i.test(text)) { recordProbeOutput(logPath, now(), raw, 'limited'); return resolve({ available: false, resetAtMs: parseClaudeQuotaResetMs(text, now()) }); }
        recordProbeOutput(logPath, now(), raw, 'unknown');
        resolve(unknown);
      } catch { recordProbeOutput(logPath, now(), raw, 'unknown'); resolve(unknown); }
    });
  });
}

export interface ClaudeResumeEngineOptions {
  quotaProbe?: () => Promise<ClaudeQuotaProbeResult>;
  loginProbe?: () => Promise<boolean | null>;
  confirmTimeoutMs?: number;
  outcomeTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  processStart?: (pid: number) => string | null;
}

export function createClaudeResumeEngine(db: DB, sources: ClaudeResumeSources, dispatcher: ClaudeDispatcher, now: () => number = Date.now, options: ClaudeResumeEngineOptions = {}) {
  const confirmTimeout = options.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS;
  const outcomeTimeout = options.outcomeTimeoutMs ?? OUTCOME_TIMEOUT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const update = (sessionId: string, fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE claude_resume_targets SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at_ms=? WHERE session_id=?`)
      .run(...keys.map((k) => fields[k] as never), now(), sessionId);
  };
  const isBusy = (error: unknown) => /^SQLITE_BUSY/.test(String((error as { code?: unknown } | null)?.code ?? ''));
  async function retryBusy(write: () => void): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try { return write(); } catch (error) {
        if (!isBusy(error) || attempt >= SETTLE_ATTEMPTS) throw error;
        await sleep(SETTLE_RETRY_MS);
      }
    }
  }
  const settle = (sessionId: string, fields: Record<string, unknown>) => retryBusy(() => update(sessionId, fields));
  const processStart = options.processStart ?? readProcessStart;

  async function dispatch(target: ClaudeResumeTarget, transcript: string, evidence: { uuid: string; observedAtMs: number }) {
    // Write-ahead: the event is marked consumed before anything is sent, so any crash or doubt
    // ends in manual review instead of a second "繼續".
    // Outcome checks start at the moment of sending, not at the stall event: a wrap-up stall is followed by the
    // model's own tidy-up reply, which must never be mistaken for the reply to our message.
    const sentAtMs = now();
    const priorConsumed = (db.prepare('SELECT consumed_evidence_uuid AS c FROM claude_resume_targets WHERE session_id=?').get(target.session_id) as { c: string | null } | undefined)?.c ?? null;
    // The Desktop relaunch waits for this run's process, so its row is stored together with the write-ahead mark.
    const runId = db.transaction(() => {
      update(target.session_id, { state: 'dispatching', consumed_evidence_uuid: evidence.uuid, last_dispatch_at_ms: now(), last_error_code: null, dispatch_count: (target.dispatch_count ?? 0) + 1 });
      return db.prepare('INSERT INTO claude_desktop_relaunch_runs (session_id,started_at_ms) VALUES (?,?)').run(target.session_id, now()).lastInsertRowid;
    }).immediate();
    const sent = dispatcher({ sessionId: target.session_id, cwd: target.cwd, permissionMode: target.permission_mode });
    try {
      if (!sent.accepted) await retryBusy(() => { db.prepare('DELETE FROM claude_desktop_relaunch_runs WHERE id=?').run(runId); });
      else if (sent.pid != null) {
        const started = processStart(sent.pid);
        await retryBusy(() => { db.prepare('UPDATE claude_desktop_relaunch_runs SET pid=?, proc_start=? WHERE id=?').run(sent.pid, started, runId); });
      }
    } catch { /* the row keeps no identity, so this round ends as unverified instead of relaunching */ }
    // Refused before anything was started (missing binary or folder): nothing was sent, so the event is not burned;
    // once the cause is fixed, "re-watch" lets the same stall be sent normally.
    if (!sent.accepted) return settle(target.session_id, { state: 'needs_review', last_error_code: sent.code, consumed_evidence_uuid: priorConsumed, dispatch_count: target.dispatch_count ?? 0 });
    for (let waited = 0; ; waited += CONFIRM_POLL_MS) {
      if (hasUserEntryAfter(transcript, sentAtMs)) return confirmOutcome(target.session_id, transcript, sentAtMs);
      if (waited >= confirmTimeout) break;
      await sleep(CONFIRM_POLL_MS);
    }
    await settle(target.session_id, { state: 'needs_review', last_error_code: 'dispatch_unconfirmed' });
  }

  // The CLI writes the "繼續" line even when it then fails (e.g. expired login), so look at the first reply too.
  // A new quota error is fine here: it is a fresh event that a later tick handles on its own.
  async function confirmOutcome(sessionId: string, transcript: string, afterMs: number) {
    for (let waited = 0; ; waited += CONFIRM_POLL_MS) {
      const reply = firstAssistantAfter(transcript, afterMs);
      if (reply) {
        if (reply.error && reply.error !== 'rate_limit') return settle(sessionId, { state: 'needs_review', last_error_code: `claude_error_${reply.error}` });
        if (reply.error === 'rate_limit') return settle(sessionId, { state: 'resumed', last_error_code: null, last_outcome: 'quota_still_limited' });
        break;
      }
      if (waited >= outcomeTimeout) break;
      await sleep(CONFIRM_POLL_MS);
    }
    await settle(sessionId, { state: 'resumed', last_error_code: null, last_outcome: 'sent' });
  }

  const LOGIN_RECHECK_MS = 5 * 60_000;
  async function refreshLogin(force: boolean): Promise<string> {
    const cur = db.prepare('SELECT cli_login_state AS s, cli_checked_at_ms AS c FROM claude_resume_state WHERE id=1').get() as { s: string; c: number | null };
    if (!options.loginProbe) return cur.s;
    if (!force && cur.c != null && now() - cur.c < LOGIN_RECHECK_MS) return cur.s;
    const ok = await options.loginProbe();
    const state = ok === null ? 'unknown' : ok ? 'logged_in' : 'logged_out';
    db.prepare('UPDATE claude_resume_state SET cli_login_state=?, cli_checked_at_ms=? WHERE id=1').run(state, now());
    return state;
  }

  async function tick(): Promise<'disabled' | 'idle' | 'dispatched'> {
    if ((db.prepare('SELECT enabled FROM claude_resume_state WHERE id=1').get() as { enabled: number }).enabled !== 1) return 'disabled';
    // Rows stopped for review are not acted on, but "last checked" must keep moving so the panel shows the runner is alive.
    db.prepare(`UPDATE claude_resume_targets SET last_checked_at_ms=? WHERE enabled=1 AND state IN ('needs_review','dispatching')`).run(now());
    // A resume that failed only because the CLI login had expired is not a mystery: once the login works
    // again, go back to watching on our own (the consumed event is never re-sent, a new stall is picked up normally).
    if ((await refreshLogin(false)) === 'logged_in') {
      db.prepare(`UPDATE claude_resume_targets SET state='monitoring', last_error_code=NULL, updated_at_ms=? WHERE enabled=1 AND state='needs_review' AND last_error_code='claude_error_authentication_failed'`).run(now());
    }
    const targets = (db.prepare(`SELECT * FROM claude_resume_targets WHERE enabled=1 AND state NOT IN ('needs_review','dispatching')`).all() as any[]);
    // A row stuck in 'dispatching' means a previous run died mid-send: never retry it.
    db.prepare(`UPDATE claude_resume_targets SET state='needs_review', last_error_code='dispatch_interrupted', updated_at_ms=? WHERE enabled=1 AND state='dispatching'`).run(now());
    let dispatched = false;
    for (const row of targets) {
      const transcript = locateClaudeTranscript(row.session_id, sources.projectRoots());
      if (!transcript) { update(row.session_id, { state: 'missing', last_error_code: 'claude_transcript_not_found' }); continue; }
      db.prepare('UPDATE claude_resume_targets SET last_checked_at_ms=? WHERE session_id=?').run(now(), row.session_id);
      const tail = readClaudeTailState(transcript);
      if (tail.kind === 'unreadable') { update(row.session_id, { state: 'missing', last_error_code: 'claude_transcript_unreadable' }); continue; }
      if (tail.kind === 'active') {
        if (row.state === 'waiting' || row.state === 'missing') update(row.session_id, { state: 'monitoring', reset_at_ms: null, evidence_uuid: null, last_error_code: null });
        continue;
      }
      const { evidence } = tail;
      if (evidence.uuid === row.consumed_evidence_uuid) continue;
      const sameEvent = row.state === 'waiting' && row.evidence_uuid === evidence.uuid;
      if (!sameEvent) update(row.session_id, { state: 'waiting', reset_at_ms: evidence.resetAtMs, evidence_uuid: evidence.uuid, reset_estimated: evidence.estimated ? 1 : 0, last_error_code: null });
      // A stored time wins for the same event, so a manual "resume now" can bring it forward.
      const resetAtMs = sameEvent && row.reset_at_ms != null ? row.reset_at_ms : evidence.resetAtMs;
      if (now() < resetAtMs + RESET_BUFFER_MS) continue;
      // The login check and the probe below can take up to ~75s. Anything the user did meanwhile (continued in
      // Desktop, paused, unregistered, turned the feature off) must win: re-read everything before acting.
      const stillSendable = (): boolean => {
        if ((db.prepare('SELECT enabled FROM claude_resume_state WHERE id=1').get() as { enabled: number }).enabled !== 1) return false;
        const cur = db.prepare('SELECT enabled, state, consumed_evidence_uuid FROM claude_resume_targets WHERE session_id=?').get(row.session_id) as { enabled: number; state: string; consumed_evidence_uuid: string | null } | undefined;
        if (!cur || cur.enabled !== 1 || cur.state === 'needs_review' || cur.state === 'dispatching' || cur.consumed_evidence_uuid === evidence.uuid) return false;
        const again = readClaudeTailState(transcript);
        return again.kind !== 'active' && again.kind !== 'unreadable' && again.evidence.uuid === evidence.uuid;
      };
      // An expired CLI login would burn the one-shot event: stay waiting until the user signs in.
      if (options.loginProbe && (await refreshLogin(true)) === 'logged_out') continue;
      if (options.loginProbe && !stillSendable()) continue;
      // Probe first: if the quota is still out, the real session is left untouched (no failed message in the transcript).
      if (options.quotaProbe) {
        const probe = await options.quotaProbe();
        if (!stillSendable()) continue;
        if (probe.available === false) {
          const retryAt = probe.resetAtMs != null && probe.resetAtMs > now() ? probe.resetAtMs : now() + PROBE_RETRY_MS;
          update(row.session_id, { state: 'waiting', reset_at_ms: retryAt, reset_estimated: probe.resetAtMs != null && probe.resetAtMs > now() ? 0 : 1, quota_probe_state: 'limited', quota_probe_at_ms: now() });
          continue;
        }
        if (probe.available === true) update(row.session_id, { quota_probe_state: 'available', quota_probe_at_ms: now() });
      }
      if (!stillSendable()) continue;
      await dispatch(rowToTargetLite(row), transcript, evidence);
      dispatched = true;
    }
    return dispatched ? 'dispatched' : 'idle';
  }
  return { tick };
}

function rowToTargetLite(row: any): ClaudeResumeTarget {
  return { ...row, enabled: row.enabled === 1 };
}

/** Starts `work` without waiting for it and ignores new starts while a previous run is still going. */
export function createBackgroundSingleFlight(): (work: () => Promise<unknown>, onError: (error: unknown) => void) => boolean {
  let running = false;
  return (work, onError) => {
    if (running) return false;
    running = true;
    void (async () => work())().catch(onError).finally(() => { running = false; });
    return true;
  };
}
