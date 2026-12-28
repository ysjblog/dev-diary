/**
 * After a round of background Claude resumes has really finished, quit and reopen Claude Desktop once so it
 * shows the new transcript content. Claude Desktop is never force-quit, its dialogs are never answered, and
 * anything that cannot be read counts as "busy".
 */
import { execFile, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DB } from '../db/index.js';

const BUNDLE_ID = 'com.anthropic.claudefordesktop';
const USER_IDLE_MS = 2 * 60_000;
const SESSION_QUIET_MS = 2 * 60_000;
const DUE_SOON_MS = 10 * 60_000;
// Same buffer the resume engine adds to a reset time before sending.
const RESET_BUFFER_MS = 90_000;
const QUIT_TIMEOUT_MS = 5 * 60_000;
const AFTER_EXIT_WAIT_MS = 3_000;
const POLL_MS = 1_000;
const POLL_LIMIT_MS = 20_000;
const MAX_REOPEN_ATTEMPTS = 3;

export type RelaunchPhase = 'idle' | 'waiting_runs' | 'waiting_desktop' | 'quitting' | 'opening';
export type RelaunchWaitingReason = 'resume_running' | 'resume_due_soon' | 'desktop_busy' | 'command_running' | 'user_active' | 'status_unknown';
export type RelaunchResult = 'relaunched' | 'quit_blocked' | 'quit_refused' | 'not_running' | 'already_restarted' | 'unverified' | 'reopen_failed';

export interface DesktopApp { pid: number; launchedAtMs: number }
export interface SessionStatus { pid: number; entrypoint: string | null; status: string | null; statusUpdatedAtMs: number | null; procStart?: string | null }
export interface ProcessRow { pid: number; ppid: number; tty: string | null; command: string }

export interface DesktopProbes {
  /** Running Claude Desktop instances, or null when it cannot be read. */
  desktop: () => Promise<DesktopApp[] | null>;
  isAlive: (pid: number) => boolean;
  processStart: (pid: number) => string | null;
  /** Status files of live Claude Code processes only; null when they cannot be listed. */
  sessionStatuses: () => SessionStatus[] | null;
  processList: () => Promise<ProcessRow[] | null>;
  idleMs: () => Promise<number | null>;
  /** Ask for a normal quit; false means macOS refused the request. */
  quit: (pid: number) => Promise<boolean | null>;
  open: () => Promise<void>;
  notify: (text: string) => Promise<void>;
}

const NOTICES: Partial<Record<RelaunchResult, string>> = {
  quit_blocked: 'Claude Desktop 沒有關閉（可能有提示視窗），本輪不再嘗試。需要時請手動重開。',
  quit_refused: '無法要求 Claude Desktop 關閉，本輪不再嘗試。需要時請手動重開。',
  unverified: '無法確認續跑是否全部完成，沒有重開 Claude Desktop。需要時請手動重開。',
  reopen_failed: 'Claude Desktop 重開失敗，請手動開啟。',
};

interface StateRow {
  enabled: number; phase: RelaunchPhase; phase_since_ms: number | null; waiting_reason: string | null;
  quit_pid: number | null; quit_proc_start: string | null; reopen_attempts: number;
  last_result: string | null; last_result_at_ms: number | null;
}
interface RunRow { id: number; pid: number | null; proc_start: string | null; finished_at_ms: number | null }

const readState = (db: DB) => db.prepare('SELECT * FROM claude_desktop_relaunch_state WHERE id=1').get() as StateRow;
const resumeEnabled = (db: DB) => (db.prepare('SELECT enabled FROM claude_resume_state WHERE id=1').get() as { enabled: number }).enabled === 1;

/** What the panel shows. */
export function readRelaunchSnapshot(db: DB) {
  const s = readState(db);
  return {
    enabled: s.enabled === 1, phase: s.phase, waiting_reason: s.waiting_reason,
    pending_runs: (db.prepare('SELECT COUNT(*) AS c FROM claude_desktop_relaunch_runs').get() as { c: number }).c,
    last_result: s.last_result, last_result_at_ms: s.last_result_at_ms,
  };
}

/** Drops the round that has not reached a quit request. A recorded quit is left to finish reopening. */
function discardPendingRound(db: DB): void {
  db.prepare(`DELETE FROM claude_desktop_relaunch_runs WHERE (SELECT phase FROM claude_desktop_relaunch_state WHERE id=1) NOT IN ('quitting','opening')`).run();
  db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='idle', phase_since_ms=NULL, waiting_reason=NULL WHERE id=1 AND phase IN ('waiting_runs','waiting_desktop')`).run();
}

/** `global` is the Claude auto-resume switch, `relaunch` the Desktop relaunch switch. Off discards the pending round at once. */
export function setRelaunchSwitch(db: DB, which: 'global' | 'relaunch', enabled: boolean, atMs: number = Date.now()): void {
  db.transaction(() => {
    if (which === 'global') db.prepare('UPDATE claude_resume_state SET enabled=?, updated_at_ms=? WHERE id=1').run(enabled ? 1 : 0, atMs);
    else db.prepare('UPDATE claude_desktop_relaunch_state SET enabled=? WHERE id=1').run(enabled ? 1 : 0);
    if (!enabled) discardPendingRound(db);
  }).immediate();
}

export interface RelaunchOptions { now?: () => number; sleep?: (ms: number) => Promise<void>; verifyLock?: () => boolean }

export function createClaudeDesktopRelaunch(db: DB, probes: DesktopProbes, options: RelaunchOptions = {}) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const verifyLock = options.verifyLock ?? (() => true);

  const setWaiting = (phase: 'idle' | 'waiting_runs' | 'waiting_desktop', reason: RelaunchWaitingReason | null) => {
    db.prepare(`UPDATE claude_desktop_relaunch_state SET phase_since_ms=CASE WHEN phase=? THEN phase_since_ms ELSE ? END, phase=?, waiting_reason=?
      WHERE id=1 AND phase NOT IN ('quitting','opening')`).run(phase, now(), phase, reason);
  };

  const storeResult = (result: RelaunchResult) => db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='idle', phase_since_ms=NULL,
    waiting_reason=NULL, quit_pid=NULL, quit_proc_start=NULL, reopen_attempts=0, last_result=?, last_result_at_ms=? WHERE id=1`).run(result, now());

  async function notifyResult(result: RelaunchResult): Promise<void> {
    const notice = NOTICES[result];
    if (notice) await probes.notify(notice).catch(() => { /* best effort: the panel is the reliable record */ });
  }

  async function finish(result: RelaunchResult): Promise<void> {
    storeResult(result);
    await notifyResult(result);
  }

  /** Ends a round that will not quit Desktop: the result and the removal of its runs happen together. */
  async function endRound(result: RelaunchResult): Promise<void> {
    db.transaction(() => {
      db.prepare('DELETE FROM claude_desktop_relaunch_runs').run();
      storeResult(result);
    }).immediate();
    await notifyResult(result);
  }

  /** A process is the recorded one while it exists and its start time does not contradict the record. */
  const sameProcessAlive = (pid: number, start: string | null) => {
    if (!probes.isAlive(pid)) return false;
    const current = probes.processStart(pid);
    return current == null || start == null || current === start;
  };

  /** Continues a recorded `quitting` or `opening` step. `unfinished` means resumes must stay paused. */
  async function advance(): Promise<'finished' | 'unfinished'> {
    let s = readState(db);
    if (s.phase === 'quitting') {
      if (s.quit_pid != null && sameProcessAlive(s.quit_pid, s.quit_proc_start)) {
        if (now() - (s.phase_since_ms ?? 0) < QUIT_TIMEOUT_MS) return 'unfinished';
        await finish('quit_blocked');
        return 'finished';
      }
      await sleep(AFTER_EXIT_WAIT_MS);
      db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='opening', phase_since_ms=?, reopen_attempts=0 WHERE id=1`).run(now());
      s = readState(db);
    }
    if (s.phase !== 'opening') return 'finished';
    const running = async () => ((await probes.desktop())?.length ?? 0) > 0;
    if (await running()) { await finish('relaunched'); return 'finished'; }
    if (s.reopen_attempts >= MAX_REOPEN_ATTEMPTS) { await finish('reopen_failed'); return 'finished'; }
    try { await probes.open(); } catch { /* counted below; the running check decides */ }
    db.prepare('UPDATE claude_desktop_relaunch_state SET reopen_attempts=reopen_attempts+1 WHERE id=1').run();
    for (let waited = 0; waited <= POLL_LIMIT_MS; waited += POLL_MS) {
      if (await running()) { await finish('relaunched'); return 'finished'; }
      await sleep(POLL_MS);
    }
    return 'unfinished';
  }

  async function safetyBlocker(desktop: DesktopApp): Promise<RelaunchWaitingReason | null> {
    const sessions = probes.sessionStatuses();
    if (!sessions) return 'status_unknown';
    let busy = false;
    for (const session of sessions) {
      if (!session.entrypoint) return 'status_unknown';
      if (session.entrypoint !== 'claude-desktop') continue;
      if (session.status === 'busy') busy = true;
      else if (session.status !== 'idle' || session.statusUpdatedAtMs == null) return 'status_unknown';
      else if (now() - session.statusUpdatedAtMs < SESSION_QUIET_MS) busy = true;
    }
    if (busy) return 'desktop_busy';
    const processes = await probes.processList();
    if (!processes) return 'status_unknown';
    if (findBlockingCommand(desktop.pid, processes)) return 'command_running';
    const idle = await probes.idleMs();
    if (idle == null) return 'status_unknown';
    return idle < USER_IDLE_MS ? 'user_active' : null;
  }

  /** True once a quit is recorded and until that relaunch ends; resumes must not be sent meanwhile. */
  function inProgress(): boolean {
    const { phase } = readState(db);
    return phase === 'quitting' || phase === 'opening';
  }

  /** Judges the current round. Call only after a resume check that completed without an error. */
  async function evaluate(): Promise<void> {
    const s = readState(db);
    if (s.phase === 'quitting' || s.phase === 'opening') return;
    const switchesOn = () => resumeEnabled(db) && readState(db).enabled === 1;
    if (!switchesOn()) { db.transaction(() => discardPendingRound(db)).immediate(); return; }
    const runs = db.prepare('SELECT id,pid,proc_start,finished_at_ms FROM claude_desktop_relaunch_runs').all() as RunRow[];
    if (!runs.length) { setWaiting('idle', null); return; }

    let alive = false;
    for (const run of runs) {
      if (run.finished_at_ms != null) continue;
      // Without a recorded identity nothing can be proved about the process; the round ends as unverified below.
      if (run.pid != null && run.proc_start != null && sameProcessAlive(run.pid, run.proc_start)) { alive = true; continue; }
      run.finished_at_ms = now();
      db.prepare('UPDATE claude_desktop_relaunch_runs SET finished_at_ms=? WHERE id=?').run(run.finished_at_ms, run.id);
    }
    if (alive) { setWaiting('waiting_runs', 'resume_running'); return; }
    if (runs.some((run) => run.pid == null || run.proc_start == null)) { await endRound('unverified'); return; }

    // Overdue targets do not hold the round: the engine has just had its chance to send them.
    const at = now();
    const dueSoon = db.prepare(`SELECT 1 FROM claude_resume_targets WHERE enabled=1 AND state='waiting' AND reset_at_ms+? > ? AND reset_at_ms+? <= ?`)
      .get(RESET_BUFFER_MS, at, RESET_BUFFER_MS, at + DUE_SOON_MS);
    if (dueSoon) { setWaiting('waiting_runs', 'resume_due_soon'); return; }

    const apps = await probes.desktop();
    if (!apps || apps.length > 1) { setWaiting('waiting_desktop', 'status_unknown'); return; }
    const app = apps[0];
    if (!app) { await endRound('not_running'); return; }
    if (app.launchedAtMs > Math.max(...runs.map((run) => run.finished_at_ms!))) { await endRound('already_restarted'); return; }

    const blocker = await safetyBlocker(app);
    if (blocker) { setWaiting('waiting_desktop', blocker); return; }
    const appStart = probes.processStart(app.pid);
    if (appStart == null) { setWaiting('waiting_desktop', 'status_unknown'); return; }

    // Write-ahead: the quit is recorded before it is requested, so a crash can never lead to a second one.
    const committed = db.transaction(() => {
      if (!verifyLock() || !switchesOn()) return false;
      // Switching off and on again during the checks above discards the round; its rows must still be there.
      const current = db.prepare('SELECT id FROM claude_desktop_relaunch_runs').all() as { id: number }[];
      if (current.length !== runs.length || !runs.every((run) => current.some((row) => row.id === run.id))) return false;
      db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='quitting', phase_since_ms=?, waiting_reason=NULL, quit_pid=?, quit_proc_start=?, reopen_attempts=0 WHERE id=1`)
        .run(now(), app.pid, appStart);
      db.prepare('DELETE FROM claude_desktop_relaunch_runs').run();
      return true;
    }).immediate();
    if (!committed) return;
    // An unknown reply may still have reached Desktop, so keep tracking it; only an explicit refusal ends the round.
    if ((await probes.quit(app.pid)) === false) { await finish('quit_refused'); return; }
    for (let waited = 0; waited < POLL_LIMIT_MS && sameProcessAlive(app.pid, appStart); waited += POLL_MS) await sleep(POLL_MS);
    await advance();
  }

  return { advance, evaluate, inProgress };
}

/** One runner tick: finish any relaunch first, then the resume check, then judge the round. */
export async function runClaudeResumeCycle(
  relaunch: { advance: () => Promise<'finished' | 'unfinished'>; evaluate: () => Promise<void>; inProgress: () => boolean },
  resume: { tick: () => Promise<unknown> },
  onAdvanceError: (error: unknown) => void,
): Promise<void> {
  try {
    if ((await relaunch.advance()) === 'unfinished') return;
  } catch (error) {
    onAdvanceError(error);
    if (relaunch.inProgress()) return;
  }
  await resume.tick();
  await relaunch.evaluate();
}

// ---- pure parsing ----

const oneSpace = (value: string) => value.replace(/\s+/g, ' ').trim();

export function parseSessionStatus(pid: number, raw: string): Required<SessionStatus> {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch { /* unreadable: every field stays unknown */ }
  return {
    pid,
    entrypoint: typeof data.entrypoint === 'string' && data.entrypoint ? data.entrypoint : null,
    status: typeof data.status === 'string' ? data.status : null,
    statusUpdatedAtMs: typeof data.statusUpdatedAt === 'number' && Number.isFinite(data.statusUpdatedAt) ? data.statusUpdatedAt : null,
    procStart: typeof data.procStart === 'string' ? oneSpace(data.procStart) : null,
  };
}

export function parseProcessList(raw: string): ProcessRow[] | null {
  const rows: ProcessRow[] = [];
  for (const line of raw.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), tty: match[3] === '??' ? null : match[3]!, command: match[4]! });
  }
  return rows.length ? rows : null;
}

/**
 * True when something under Claude Desktop is running that a quit would kill: a command started by a session
 * (its shell loads a shell snapshot), or a command inside a terminal tab (it and its parent both own a terminal;
 * an idle tab's shell has a parent without one).
 */
export function findBlockingCommand(desktopPid: number, rows: ProcessRow[]): boolean {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const isDescendant = (row: ProcessRow) => {
    const seen = new Set<number>();
    for (let parent = row.ppid; parent > 1 && !seen.has(parent); parent = byPid.get(parent)?.ppid ?? 0) {
      if (parent === desktopPid) return true;
      seen.add(parent);
    }
    return false;
  };
  return rows.some((row) => isDescendant(row) && (row.command.includes('/shell-snapshots/') || (row.tty != null && byPid.get(row.ppid)?.tty != null)));
}

export function parseIdleMs(raw: string): number | null {
  const values = [...raw.matchAll(/"HIDIdleTime"\s*=\s*(\d+)/g)].map((match) => Number(match[1]) / 1_000_000);
  return values.length ? Math.floor(Math.min(...values)) : null;
}

// ---- macOS probes: absolute paths, argument arrays and fixed strings only ----

/** Start time in UTC and the C locale, so travel or daylight saving never makes a process look different. */
export function readProcessStart(pid: number): string | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', timeout: 2000, maxBuffer: 1024, env: { PATH: '/usr/bin:/bin', TZ: 'UTC0', LC_ALL: 'C' } });
  const value = result.status === 0 ? oneSpace(result.stdout) : '';
  return value && value.length <= 100 ? value : null;
}

const isAlive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};

const run = (file: string, args: string[]) => new Promise<string | null>((resolve) => {
  execFile(file, args, { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024, env: { PATH: '/usr/bin:/bin:/usr/sbin', LC_ALL: 'C' } },
    (error, stdout) => resolve(error ? null : stdout));
});
const jxa = (script: string, args: string[] = []) => run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args]);

const LIST_SCRIPT = `ObjC.import('AppKit');
function run() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('${BUNDLE_ID}');
  const out = [];
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i);
    out.push({ pid: app.processIdentifier, launched: app.launchDate.isNil() ? null : app.launchDate.timeIntervalSince1970 });
  }
  return JSON.stringify(out);
}`;
const QUIT_SCRIPT = `ObjC.import('AppKit');
function run(argv) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('${BUNDLE_ID}');
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i);
    if (String(app.processIdentifier) === argv[0]) return String(Boolean(app.terminate));
  }
  return 'true';
}`;

export function parseDesktopApps(raw: string): DesktopApp[] | null {
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return null;
    const apps = list.map((item) => ({ pid: Number(item?.pid), launchedAtMs: Math.round(Number(item?.launched) * 1000) }));
    return apps.every((app, i) => Number.isSafeInteger(app.pid) && app.pid > 0 && list[i]?.launched != null && Number.isFinite(app.launchedAtMs)) ? apps : null;
  } catch { return null; }
}

/** null when the reply was lost (for example a timeout) or unreadable: the request may still have been delivered. */
export function parseQuitReply(raw: string | null): boolean | null {
  const value = raw?.trim();
  return value === 'true' ? true : value === 'false' ? false : null;
}

export function createMacDesktopProbes(claudeConfigDir: string = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')): DesktopProbes {
  return {
    desktop: async () => { const out = await jxa(LIST_SCRIPT); return out == null ? null : parseDesktopApps(out); },
    isAlive,
    processStart: readProcessStart,
    sessionStatuses: () => {
      const dir = join(claudeConfigDir, 'sessions');
      let names: string[];
      try { names = readdirSync(dir); } catch { return null; }
      const out: SessionStatus[] = [];
      for (const name of names) {
        const match = /^(\d+)\.json$/.exec(name);
        const pid = match ? Number(match[1]) : 0;
        if (!pid || !isAlive(pid)) continue;
        let raw = '';
        try { raw = readFileSync(join(dir, name), 'utf8'); } catch { /* reported as unknown */ }
        const session = parseSessionStatus(pid, raw);
        const started = session.procStart ? readProcessStart(pid) : null;
        // A leftover file whose pid now belongs to another process is not a live session.
        if (started && started !== session.procStart) continue;
        out.push(session);
      }
      return out;
    },
    processList: async () => { const out = await run('/bin/ps', ['-axww', '-o', 'pid=,ppid=,tty=,command=']); return out == null ? null : parseProcessList(out); },
    idleMs: async () => { const out = await run('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4', '-r', '-k', 'HIDIdleTime']); return out == null ? null : parseIdleMs(out); },
    quit: async (pid) => parseQuitReply(await jxa(QUIT_SCRIPT, [String(pid)])),
    open: async () => { await run('/usr/bin/open', ['-b', BUNDLE_ID]); },
    notify: async (text) => { await run('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(text)} with title "DevDiary"`]); },
  };
}
