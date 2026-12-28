import { describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import {
  createClaudeDesktopRelaunch, findBlockingCommand, parseIdleMs, parseProcessList, parseQuitReply, parseSessionStatus,
  readRelaunchSnapshot, runClaudeResumeCycle, setRelaunchSwitch, type DesktopProbes, type ProcessRow, type SessionStatus,
} from '../src/services/claudeDesktopRelaunch.js';

const MIN = 60_000;

function world(overrides: Partial<World> = {}): World {
  return {
    now: 1_000 * MIN,
    apps: [{ pid: 100, launchedAtMs: 1 }],
    starts: new Map([[100, 'start-100'], [200, 'start-200']]),
    alive: new Set([100]),
    sessions: [{ pid: 300, entrypoint: 'claude-desktop', status: 'idle', statusUpdatedAtMs: 0 }],
    processes: [],
    idleMs: 3 * MIN,
    quitReply: true,
    quitCloses: true,
    openWorks: true,
    quits: [], opens: 0, notes: [], lock: true,
    ...overrides,
  };
}

interface World {
  now: number;
  apps: { pid: number; launchedAtMs: number }[] | null;
  starts: Map<number, string>;
  alive: Set<number>;
  sessions: SessionStatus[] | null;
  processes: ProcessRow[] | null;
  idleMs: number | null;
  quitReply: boolean | null;
  quitCloses: boolean;
  openWorks: boolean;
  quits: number[];
  opens: number;
  notes: string[];
  lock: boolean;
}

function probes(w: World): DesktopProbes {
  return {
    desktop: async () => w.apps,
    isAlive: (pid) => w.alive.has(pid),
    processStart: (pid) => w.starts.get(pid) ?? null,
    sessionStatuses: () => w.sessions,
    processList: async () => w.processes,
    idleMs: async () => w.idleMs,
    quit: async (pid) => {
      w.quits.push(pid);
      if (w.quitReply !== false && w.quitCloses) { w.alive.delete(pid); w.apps = []; }
      return w.quitReply;
    },
    open: async () => {
      w.opens += 1;
      if (w.openWorks) { w.apps = [{ pid: 101, launchedAtMs: w.now }]; w.alive.add(101); w.starts.set(101, 'start-101'); }
    },
    notify: async (text) => { w.notes.push(text); },
  };
}

function setup(overrides: Partial<World> = {}) {
  const db = openDb(':memory:');
  db.prepare('UPDATE claude_resume_state SET enabled=1').run();
  const w = world(overrides);
  const make = () => createClaudeDesktopRelaunch(db, probes(w), {
    now: () => w.now,
    sleep: async (ms) => { w.now += ms; },
    verifyLock: () => w.lock,
  });
  return { db, w, relaunch: make(), restart: make };
}

const addRun = (db: DB, pid: number | null = 200, start: string | null = 'start-200') => {
  db.prepare('INSERT INTO claude_desktop_relaunch_runs (session_id,pid,proc_start,started_at_ms) VALUES (?,?,?,?)')
    .run('11111111-1111-4111-8111-111111111111', pid, start, 1);
};
const state = (db: DB) => db.prepare('SELECT * FROM claude_desktop_relaunch_state WHERE id=1').get() as Record<string, any>;
const runCount = (db: DB) => (db.prepare('SELECT COUNT(*) AS c FROM claude_desktop_relaunch_runs').get() as { c: number }).c;
const addWaiting = (db: DB, resetAtMs: number, enabled = 1) => {
  db.prepare(`INSERT INTO claude_resume_targets (session_id,display_name,cwd,enabled,state,reset_at_ms,registered_at_ms,updated_at_ms)
    VALUES ('22222222-2222-4222-8222-222222222222','x','/tmp',?,'waiting',?,1,1)`).run(enabled, resetAtMs);
};

describe('waits for every resume to finish', () => {
  it('does not quit while a resume process is alive', async () => {
    const { db, w, relaunch } = setup();
    w.alive.add(200);
    addRun(db);
    await relaunch.evaluate();
    expect(w.quits).toEqual([]);
    expect(state(db)).toMatchObject({ phase: 'waiting_runs', waiting_reason: 'resume_running' });
    expect(readRelaunchSnapshot(db).pending_runs).toBe(1);
  });

  it('treats a reused pid as finished and an unreadable start time as alive', async () => {
    const reused = setup();
    reused.w.alive.add(200);
    reused.w.starts.set(200, 'someone-else');
    addRun(reused.db);
    await reused.relaunch.evaluate();
    expect(reused.w.quits).toEqual([100]);

    const unreadable = setup();
    unreadable.w.alive.add(200);
    unreadable.w.starts.delete(200);
    addRun(unreadable.db);
    await unreadable.relaunch.evaluate();
    expect(unreadable.w.quits).toEqual([]);
  });

  it('waits for an enabled target due within 10 minutes, but not an overdue, far or paused one', async () => {
    const soon = setup();
    addRun(soon.db);
    addWaiting(soon.db, soon.w.now + 8 * MIN);
    await soon.relaunch.evaluate();
    expect(state(soon.db)).toMatchObject({ phase: 'waiting_runs', waiting_reason: 'resume_due_soon' });
    expect(soon.w.quits).toEqual([]);

    for (const [offset, enabled] of [[-30 * MIN, 1], [30 * MIN, 1], [8 * MIN, 0]] as const) {
      const other = setup();
      addRun(other.db);
      addWaiting(other.db, other.w.now + offset, enabled);
      await other.relaunch.evaluate();
      expect(other.w.quits).toEqual([100]);
    }
  });
});

describe('relaunches once when safe', () => {
  it('quits once, reopens after exit, records relaunched and does not repeat', async () => {
    const { db, w, relaunch } = setup();
    addRun(db);
    await relaunch.evaluate();
    expect(w.quits).toEqual([100]);
    expect(w.opens).toBe(1);
    expect(state(db)).toMatchObject({ phase: 'idle', last_result: 'relaunched', waiting_reason: null, quit_pid: null });
    expect(state(db).last_result_at_ms).toBeGreaterThan(0);
    expect(runCount(db)).toBe(0);
    await relaunch.evaluate();
    await relaunch.advance();
    expect(w.quits).toEqual([100]);
    expect(w.notes).toEqual([]);
  });

  it('records the quit before asking for it', async () => {
    const { db, w, relaunch } = setup();
    addRun(db);
    let seen: Record<string, any> | null = null;
    let runsAtQuit = -1;
    const original = probes(w);
    const guarded = createClaudeDesktopRelaunch(db, { ...original, quit: async (pid) => { seen = state(db); runsAtQuit = runCount(db); return original.quit(pid); } },
      { now: () => w.now, sleep: async (ms) => { w.now += ms; }, verifyLock: () => true });
    await guarded.evaluate();
    expect(seen).toMatchObject({ phase: 'quitting', quit_pid: 100, quit_proc_start: 'start-100' });
    expect(runsAtQuit).toBe(0);
    void relaunch;
  });

  it('does nothing when the worker lock is lost', async () => {
    const { db, w, relaunch } = setup({ lock: false });
    addRun(db);
    await relaunch.evaluate();
    expect(w.quits).toEqual([]);
  });

  it('with no run rows stays idle', async () => {
    const { db, w, relaunch } = setup();
    await relaunch.evaluate();
    expect(state(db).phase).toBe('idle');
    expect(w.quits).toEqual([]);
  });
});

describe('unknown means busy', () => {
  const cases: [string, Partial<World>, string][] = [
    ['unreadable session list', { sessions: null }, 'status_unknown'],
    ['unreadable status file of a live process', { sessions: [{ pid: 300, entrypoint: null, status: null, statusUpdatedAtMs: null }] }, 'status_unknown'],
    ['desktop session busy', { sessions: [{ pid: 300, entrypoint: 'claude-desktop', status: 'busy', statusUpdatedAtMs: 0 }] }, 'desktop_busy'],
    ['desktop session with an unknown status', { sessions: [{ pid: 300, entrypoint: 'claude-desktop', status: 'waiting_for_user', statusUpdatedAtMs: 0 }] }, 'status_unknown'],
    ['desktop session idle without a change time', { sessions: [{ pid: 300, entrypoint: 'claude-desktop', status: 'idle', statusUpdatedAtMs: null }] }, 'status_unknown'],
    ['status changed within 2 minutes', { sessions: [{ pid: 300, entrypoint: 'claude-desktop', status: 'idle', statusUpdatedAtMs: 1_000 * MIN - MIN }] }, 'desktop_busy'],
    ['unreadable process list', { processes: null }, 'status_unknown'],
    ['unreadable idle time', { idleMs: null }, 'status_unknown'],
    ['recent keyboard input', { idleMs: 2 * MIN - 1 }, 'user_active'],
    ['unreadable desktop state', { apps: null }, 'status_unknown'],
    ['two Desktop instances', { apps: [{ pid: 100, launchedAtMs: 1 }, { pid: 102, launchedAtMs: 1 }] }, 'status_unknown'],
    ['unreadable Desktop start time', { starts: new Map([[200, 'start-200']]) }, 'status_unknown'],
    ['command running in a session', { processes: [
      { pid: 101, ppid: 100, tty: null, command: 'helper' },
      { pid: 102, ppid: 101, tty: null, command: '/bin/zsh -c source /x/.claude/shell-snapshots/snapshot.sh' },
    ] }, 'command_running'],
  ];
  it.each(cases)('%s', async (_name, overrides, reason) => {
    const { db, w, relaunch } = setup(overrides);
    addRun(db);
    await relaunch.evaluate();
    expect(w.quits).toEqual([]);
    expect(state(db)).toMatchObject({ phase: 'waiting_desktop', waiting_reason: reason });
    expect(runCount(db)).toBe(1);
  });

  it('ignores non-Desktop sessions and retries on a later tick', async () => {
    const { db, w, relaunch } = setup({ idleMs: 0 });
    addRun(db);
    await relaunch.evaluate();
    w.idleMs = 3 * MIN;
    w.sessions = [...w.sessions!, { pid: 400, entrypoint: 'cli', status: 'busy', statusUpdatedAtMs: w.now }];
    await relaunch.evaluate();
    expect(w.quits).toEqual([100]);
  });
});

describe('quit is held back by Claude Desktop', () => {
  it('ends quit_blocked after 5 minutes, notifies, and never quits or reopens again', async () => {
    const { db, w, relaunch } = setup({ quitCloses: false });
    addRun(db);
    await relaunch.evaluate();
    expect(state(db).phase).toBe('quitting');
    expect(await relaunch.advance()).toBe('unfinished');
    w.now += 5 * MIN;
    expect(await relaunch.advance()).toBe('finished');
    expect(state(db)).toMatchObject({ phase: 'idle', last_result: 'quit_blocked' });
    expect(w.quits).toEqual([100]);
    expect(w.opens).toBe(0);
    expect(w.notes).toHaveLength(1);
    await relaunch.evaluate();
    expect(w.quits).toEqual([100]);
  });

  it('ends quit_refused when macOS rejects the request', async () => {
    const { db, w, relaunch } = setup({ quitReply: false });
    addRun(db);
    await relaunch.evaluate();
    expect(state(db)).toMatchObject({ phase: 'idle', last_result: 'quit_refused' });
    expect(w.notes).toHaveLength(1);
    expect(w.opens).toBe(0);
  });
});

describe('long wait stays silent', () => {
  it('keeps waiting for hours without any notification', async () => {
    const { db, w, relaunch } = setup({ idleMs: 0 });
    addRun(db);
    for (let i = 0; i < 5; i += 1) { w.now += 60 * MIN; await relaunch.evaluate(); }
    expect(w.notes).toEqual([]);
    expect(state(db)).toMatchObject({ phase: 'waiting_desktop', waiting_reason: 'user_active' });
  });
});

describe('relaunch is unnecessary', () => {
  it('ends not_running without opening', async () => {
    const { db, w, relaunch } = setup({ apps: [] });
    addRun(db);
    await relaunch.evaluate();
    expect(state(db).last_result).toBe('not_running');
    expect([w.quits.length, w.opens, w.notes.length]).toEqual([0, 0, 0]);
    expect(runCount(db)).toBe(0);
  });
  it('ends already_restarted when Desktop started after the last resume was seen finished', async () => {
    const { db, w, relaunch } = setup({ apps: [{ pid: 100, launchedAtMs: 10_000 * MIN }] });
    addRun(db);
    await relaunch.evaluate();
    expect(state(db).last_result).toBe('already_restarted');
    expect([w.quits.length, w.opens]).toEqual([0, 0]);
  });
  it('keeps the first seen finish time when the check is repeated', async () => {
    const { db, w, relaunch } = setup({ idleMs: 0 });
    addRun(db);
    await relaunch.evaluate();
    w.now += 30 * MIN;
    w.apps = [{ pid: 100, launchedAtMs: w.now - MIN }];
    w.idleMs = 3 * MIN;
    await relaunch.evaluate();
    expect(state(db).last_result).toBe('already_restarted');
  });
});

describe('completion cannot be proved', () => {
  it.each([[null, null], [200, null]] as const)('run with pid=%s start=%s ends unverified after others finish', async (pid, start) => {
    const { db, w, relaunch } = setup();
    addRun(db, pid, start);
    addRun(db);
    w.alive.add(200);
    await relaunch.evaluate();
    expect(state(db).phase).toBe('waiting_runs');
    w.alive.delete(200);
    await relaunch.evaluate();
    expect(state(db)).toMatchObject({ phase: 'idle', last_result: 'unverified' });
    expect(w.quits).toEqual([]);
    expect(w.notes).toHaveLength(1);
    expect(runCount(db)).toBe(0);
  });
});

describe('runner restarts during a relaunch', () => {
  const quittingState = (db: DB, w: World) => db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='quitting', phase_since_ms=?, quit_pid=100, quit_proc_start='start-100'`).run(w.now);

  it('continues quitting without a second quit, and reopens once the process is gone', async () => {
    const { db, w, restart } = setup();
    quittingState(db, w);
    const again = restart();
    expect(await again.advance()).toBe('unfinished');
    w.alive.delete(100);
    w.apps = [];
    expect(await again.advance()).toBe('finished');
    expect(w.quits).toEqual([]);
    expect(w.opens).toBe(1);
    expect(state(db).last_result).toBe('relaunched');
  });

  it('a restart in opening does not reopen a running app', async () => {
    const { db, w, restart } = setup({ apps: [{ pid: 101, launchedAtMs: 1 }] });
    db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='opening'`).run();
    await restart().advance();
    expect(w.opens).toBe(0);
    expect(state(db).last_result).toBe('relaunched');
  });

  it('a crash around open repeats the harmless open without using up an attempt', async () => {
    const { db, w } = setup({ apps: [] });
    db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='opening'`).run();
    const crashing = createClaudeDesktopRelaunch(db, { ...probes(w), open: async () => { throw new Error('crash'); } },
      { now: () => w.now, sleep: async (ms) => { w.now += ms; }, verifyLock: () => true });
    expect(await crashing.advance()).toBe('unfinished');
    expect(state(db).reopen_attempts).toBe(1);
  });

  it('evaluate leaves a recorded quitting phase alone', async () => {
    const { db, w, relaunch } = setup();
    quittingState(db, w);
    addRun(db);
    await relaunch.evaluate();
    expect(state(db).phase).toBe('quitting');
    expect(w.quits).toEqual([]);
  });
});

describe('reopen fails', () => {
  it('ends reopen_failed after 3 attempts on separate ticks and notifies', async () => {
    const { db, w, relaunch } = setup({ apps: [], openWorks: false });
    db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='opening'`).run();
    for (let tick = 1; tick <= 3; tick += 1) {
      expect(await relaunch.advance()).toBe('unfinished');
      expect(w.opens).toBe(tick);
    }
    expect(await relaunch.advance()).toBe('finished');
    expect(w.opens).toBe(3);
    expect(state(db).last_result).toBe('reopen_failed');
    expect(w.notes).toHaveLength(1);
  });
});

describe('switched off', () => {
  it('discards the pending round even when turned on again before the next check', async () => {
    for (const which of ['global', 'relaunch'] as const) {
      const { db, w, relaunch } = setup({ idleMs: 0 });
      addRun(db);
      await relaunch.evaluate();
      setRelaunchSwitch(db, which, false);
      setRelaunchSwitch(db, which, true);
      expect(runCount(db)).toBe(0);
      expect(state(db)).toMatchObject({ phase: 'idle', waiting_reason: null });
      w.idleMs = 3 * MIN;
      await relaunch.evaluate();
      expect(w.quits).toEqual([]);
    }
  });

  it('evaluate discards runs while a switch is off', async () => {
    const { db, w, relaunch } = setup();
    db.prepare('UPDATE claude_resume_state SET enabled=0').run();
    addRun(db);
    await relaunch.evaluate();
    expect(runCount(db)).toBe(0);
    expect(w.quits).toEqual([]);
  });

  it('does not touch a recorded quit, which still finishes reopening', async () => {
    const { db, w, relaunch } = setup();
    db.prepare(`UPDATE claude_desktop_relaunch_state SET phase='quitting', phase_since_ms=?, quit_pid=100, quit_proc_start='start-100'`).run(w.now);
    setRelaunchSwitch(db, 'relaunch', false);
    expect(state(db).phase).toBe('quitting');
    w.alive.delete(100); w.apps = [];
    await relaunch.advance();
    expect(state(db).last_result).toBe('relaunched');
  });
});

describe('ending a round', () => {
  it('keeps the runs when the result cannot be stored, so the round is judged again', async () => {
    const { db, relaunch } = setup({ apps: [] });
    addRun(db);
    db.exec(`CREATE TRIGGER fail_result BEFORE UPDATE OF last_result ON claude_desktop_relaunch_state BEGIN SELECT RAISE(ABORT, 'disk'); END`);
    await expect(relaunch.evaluate()).rejects.toThrow('disk');
    expect(runCount(db)).toBe(1);
    db.exec('DROP TRIGGER fail_result');
    await relaunch.evaluate();
    expect(state(db).last_result).toBe('not_running');
    expect(runCount(db)).toBe(0);
  });
});

describe('quit reply unknown', () => {
  it('still reopens when Desktop exits although the reply was lost', async () => {
    const { db, w, relaunch } = setup({ quitReply: null });
    addRun(db);
    await relaunch.evaluate();
    expect(state(db)).toMatchObject({ phase: 'idle', last_result: 'relaunched' });
    expect(w.opens).toBe(1);
  });

  it('keeps tracking the quit and never asks twice while Desktop is still running', async () => {
    const { db, w, relaunch } = setup({ quitReply: null, quitCloses: false });
    addRun(db);
    await relaunch.evaluate();
    expect(state(db).phase).toBe('quitting');
    w.now += 5 * MIN;
    await relaunch.advance();
    await relaunch.evaluate();
    expect(state(db).last_result).toBe('quit_blocked');
    expect(w.quits).toEqual([100]);
    expect(w.opens).toBe(0);
  });

  it('only an explicit false reply counts as refused', () => {
    expect(parseQuitReply('true\n')).toBe(true);
    expect(parseQuitReply('false\n')).toBe(false);
    expect(parseQuitReply(null)).toBeNull();
    expect(parseQuitReply('')).toBeNull();
  });
});

describe('switched off while the safety checks run', () => {
  it('does not quit after the switch was turned off and on again', async () => {
    const { db, w } = setup();
    addRun(db);
    const relaunch = createClaudeDesktopRelaunch(db, {
      ...probes(w),
      idleMs: async () => { setRelaunchSwitch(db, 'relaunch', false); setRelaunchSwitch(db, 'relaunch', true); return w.idleMs; },
    }, { now: () => w.now, sleep: async () => {}, verifyLock: () => true });
    await relaunch.evaluate();
    expect(w.quits).toEqual([]);
    expect(state(db).phase).not.toBe('quitting');
  });
});

describe('runner cycle order', () => {
  const fake = (advance: () => Promise<'finished' | 'unfinished'>, log: string[], inProgress = () => false) => ({
    inProgress,
    advance: async () => { log.push('advance'); return advance(); },
    evaluate: async () => { log.push('evaluate'); },
  });
  const resume = (log: string[], fail = false) => ({ tick: async () => { log.push('tick'); if (fail) throw new Error('boom'); return 'idle' as const; } });

  it('advances, ticks, then evaluates', async () => {
    const log: string[] = [];
    await runClaudeResumeCycle(fake(async () => 'finished', log), resume(log), () => {});
    expect(log).toEqual(['advance', 'tick', 'evaluate']);
  });
  it('resumes pause while a relaunch is unfinished', async () => {
    const log: string[] = [];
    await runClaudeResumeCycle(fake(async () => 'unfinished', log), resume(log), () => {});
    expect(log).toEqual(['advance']);
  });
  it('a failed resume check considers no new quit', async () => {
    const log: string[] = [];
    await expect(runClaudeResumeCycle(fake(async () => 'finished', log), resume(log, true), () => {})).rejects.toThrow('boom');
    expect(log).toEqual(['advance', 'tick']);
  });
  it('an advance error during a recorded relaunch keeps resumes paused', async () => {
    const log: string[] = [];
    const errors: unknown[] = [];
    await runClaudeResumeCycle(fake(async () => { throw new Error('x'); }, log, () => true), resume(log), (e) => errors.push(e));
    expect(log).toEqual(['advance']);
    expect(errors).toHaveLength(1);
  });
  it('reports the recorded relaunch as in progress until it ends', () => {
    const { db, relaunch } = setup();
    expect(relaunch.inProgress()).toBe(false);
    for (const phase of ['quitting', 'opening']) {
      db.prepare('UPDATE claude_desktop_relaunch_state SET phase=?').run(phase);
      expect(relaunch.inProgress()).toBe(true);
    }
  });
  it('an advance error with no relaunch recorded is logged and the resume check still runs', async () => {
    const log: string[] = [];
    const errors: unknown[] = [];
    await runClaudeResumeCycle(fake(async () => { throw new Error('x'); }, log), resume(log), (e) => errors.push(e));
    expect(log).toEqual(['advance', 'tick', 'evaluate']);
    expect(errors).toHaveLength(1);
  });
});

describe('pure parsing', () => {
  it('session status files: only known string fields survive', () => {
    expect(parseSessionStatus(7, JSON.stringify({ pid: 7, procStart: 'Sat Dec  5 01:00:00 2026', entrypoint: 'claude-desktop', status: 'idle', statusUpdatedAt: 5 })))
      .toEqual({ pid: 7, entrypoint: 'claude-desktop', status: 'idle', statusUpdatedAtMs: 5, procStart: 'Sat Dec 5 01:00:00 2026' });
    expect(parseSessionStatus(7, '{bad')).toEqual({ pid: 7, entrypoint: null, status: null, statusUpdatedAtMs: null, procStart: null });
    expect(parseSessionStatus(7, '[]')).toEqual({ pid: 7, entrypoint: null, status: null, statusUpdatedAtMs: null, procStart: null });
    expect(parseSessionStatus(7, JSON.stringify({ entrypoint: 5, status: 1, statusUpdatedAt: 'x' }))).toEqual({ pid: 7, entrypoint: null, status: null, statusUpdatedAtMs: null, procStart: null });
  });

  it('process list: tty "??" means none and junk lines are dropped', () => {
    expect(parseProcessList('  10     1 ??       /a b c\n 11 10 ttys001 zsh -l\ngarbage\n')).toEqual([
      { pid: 10, ppid: 1, tty: null, command: '/a b c' },
      { pid: 11, ppid: 10, tty: 'ttys001', command: 'zsh -l' },
    ]);
    expect(parseProcessList('')).toBeNull();
  });

  it('idle time: nanoseconds, smallest value, null when missing', () => {
    expect(parseIdleMs('  |   "HIDIdleTime" = 120000000000\n "HIDIdleTime" = 130000000000')).toBe(120_000);
    expect(parseIdleMs('nothing')).toBeNull();
  });

  it('blocking commands: only Desktop descendants; idle terminal tab is fine, a command inside it blocks', () => {
    const base: ProcessRow[] = [
      { pid: 100, ppid: 1, tty: null, command: 'Claude' },
      { pid: 101, ppid: 100, tty: null, command: 'Claude Helper --utility' },
      { pid: 102, ppid: 101, tty: 'ttys001', command: '/bin/zsh -l' },
      { pid: 103, ppid: 100, tty: null, command: 'node mcp-server' },
      { pid: 104, ppid: 103, tty: null, command: 'git status' },
      { pid: 900, ppid: 1, tty: null, command: '/bin/zsh -c source /x/.claude/shell-snapshots/a.sh' },
    ];
    expect(findBlockingCommand(100, base)).toBe(false);
    expect(findBlockingCommand(100, [...base, { pid: 105, ppid: 102, tty: 'ttys001', command: 'npm run dev' }])).toBe(true);
    expect(findBlockingCommand(100, [...base, { pid: 106, ppid: 103, tty: null, command: '/bin/zsh -c source /x/.claude/shell-snapshots/a.sh' }])).toBe(true);
  });
});
