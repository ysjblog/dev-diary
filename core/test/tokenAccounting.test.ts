import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import { createCliLogScanProvider, parseProjectCliLogs } from '../src/services/cliLogParser.js';
import { createInMemoryFileScanCache } from '../src/services/logFileScanCache.js';
import { runManualScan, type ScanSessionCandidate } from '../src/services/scans.js';

const root = '/Users/alice/Projects/devdiary';
const project = { id: 1, name: 'devdiary', root_path: root, ignored: 0, scan_paused: 0 } as unknown as Parameters<typeof parseProjectCliLogs>[0];
const at = (seconds: number) => new Date(Date.parse('2026-08-01T01:00:00.000Z') + seconds * 1000).toISOString();

type Parts = [input: number, cached: number, output: number, reasoning: number];
const usage = ([input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens]: Parts) =>
  ({ input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens: input_tokens + output_tokens });
const meta = (id: string, extra: object = {}) => ({ timestamp: at(0), type: 'session_meta', payload: { id, cwd: root, timestamp: at(0), ...extra } });
const used = (seconds: number, total: Parts, last: Parts | null) => ({
  timestamp: at(seconds), type: 'event_msg',
  payload: { type: 'token_count', info: { total_token_usage: usage(total), ...(last ? { last_token_usage: usage(last) } : {}) } },
});
const claudeRow = (sessionId: string, seconds: number, id: string | null, [input, cached, output]: number[], cwd = root) => ({
  type: 'assistant', sessionId, cwd, timestamp: at(seconds),
  message: { ...(id ? { id } : {}), model: 'claude-test', usage: { input_tokens: input, cache_read_input_tokens: cached, output_tokens: output } },
});
const parts = (s: ScanSessionCandidate | undefined) => s && [s.token_input, s.token_cached, s.token_output, s.token_reasoning, s.token_total];

describe('token accounting', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'devdiary-tokens-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const put = (path: string, rows: object[]) => {
    const full = join(home, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
    return full;
  };
  const claudeDir = '.claude/projects/-Users-alice-Projects-devdiary';
  const scan = (cache = createInMemoryFileScanCache()) => parseProjectCliLogs(project, { homeDir: home, fileScanCache: cache }).sessions;
  const of = (ref: string, cache?: ReturnType<typeof createInMemoryFileScanCache>) => parts(scan(cache).find((s) => s.source_log_ref === ref));

  describe('Claude Code', () => {
    it('counts a response repeated over several rows once, with its largest values', () => {
      put(`${claudeDir}/s.jsonl`, [claudeRow('s', 1, 'm1', [3, 100, 1]), claudeRow('s', 2, 'm1', [3, 100, 40]), claudeRow('s', 3, 'm2', [2, 50, 5])]);
      expect(of('claude-code://s')).toEqual([5, 150, 45, 0, 200]);
    });
    it('counts a response repeated in another file of the same session once, also from cache', () => {
      put(`${claudeDir}/s.jsonl`, [claudeRow('s', 1, 'm1', [3, 100, 1])]);
      put(`${claudeDir}/s/subagents/agent-a.jsonl`, [claudeRow('s', 2, 'm1', [3, 100, 9]), claudeRow('s', 3, 'm2', [1, 1, 1])]);
      put(`${claudeDir}/copy.jsonl`, [claudeRow('s', 2, 'm1', [3, 100, 9])]);
      const cache = createInMemoryFileScanCache();
      expect(of('claude-code://s', cache)).toEqual([4, 101, 10, 0, 115]);
      expect(of('claude-code://s', cache)).toEqual([4, 101, 10, 0, 115]);
    });
    it('gives a response copied into a branched session to the session that started first', () => {
      put(`${claudeDir}/b.jsonl`, [claudeRow('b', 5, 'm1', [3, 100, 9]), claudeRow('b', 9, 'm2', [1, 2, 3])]);
      put(`${claudeDir}/z.jsonl`, [claudeRow('z', 1, 'm1', [3, 100, 9])]);
      expect(of('claude-code://z')).toEqual([3, 100, 9, 0, 112]);
      expect(of('claude-code://b')).toEqual([1, 2, 3, 0, 6]);
    });
    it('resolves equal start times by session id', () => {
      put(`${claudeDir}/b.jsonl`, [claudeRow('b', 1, 'm1', [3, 0, 0]), claudeRow('b', 2, 'm2', [1, 0, 0])]);
      put(`${claudeDir}/a.jsonl`, [claudeRow('a', 1, 'm1', [3, 0, 0])]);
      expect(of('claude-code://a')?.[4]).toBe(3);
      expect(of('claude-code://b')?.[4]).toBe(1);
    });
    it('counts rows without a message id individually', () => {
      put(`${claudeDir}/s.jsonl`, [claudeRow('s', 1, null, [1, 0, 0]), claudeRow('s', 2, null, [1, 0, 0])]);
      expect(of('claude-code://s')?.[4]).toBe(2);
    });
  });

  describe('Codex', () => {
    it('stores disjoint parts whose sum is the reported total', () => {
      put('.codex/sessions/rollout-a.jsonl', [meta('a'), used(20, [100, 80, 10, 4], [100, 80, 10, 4])]);
      expect(of('codex-cli://a')).toEqual([20, 80, 6, 4, 110]);
    });
    it('does not count the total a continued transcript carries in', () => {
      put('.codex/sessions/rollout-a.jsonl', [meta('a'), used(20, [1000, 900, 50, 0], [10, 5, 2, 0]), used(30, [1020, 910, 55, 0], [20, 10, 5, 0])]);
      expect(of('codex-cli://a')).toEqual([15, 15, 7, 0, 37]);
    });
    it('ignores a repeated total and keeps counting after the total restarts', () => {
      put('.codex/sessions/rollout-a.jsonl', [
        meta('a'), used(20, [100, 0, 10, 0], [100, 0, 10, 0]), used(21, [100, 0, 10, 0], [100, 0, 10, 0]),
        used(40, [30, 0, 3, 0], [30, 0, 3, 0]), used(60, [50, 0, 5, 0], [20, 0, 2, 0]),
      ]);
      expect(of('codex-cli://a')?.[4]).toBe(165);
    });
    it('does not count history replayed at the start of a fork', () => {
      put('.codex/sessions/rollout-f.jsonl', [
        meta('f', { forked_from_id: 'parent' }), used(0.1, [100, 0, 10, 0], [100, 0, 10, 0]), used(0.2, [300, 0, 30, 0], [200, 0, 20, 0]),
        used(15, [350, 0, 35, 0], [50, 0, 5, 0]),
      ]);
      expect(of('codex-cli://f')?.[4]).toBe(55);
    });
    it('follows two running totals that alternate in one transcript', () => {
      put('.codex/sessions/rollout-a.jsonl', [
        meta('a'), used(10, [100, 0, 0, 0], [100, 0, 0, 0]),
        used(20, [150, 0, 0, 0], [50, 0, 0, 0]), used(21, [110, 0, 0, 0], [10, 0, 0, 0]),
        used(30, [210, 0, 0, 0], [60, 0, 0, 0]), used(31, [130, 0, 0, 0], [20, 0, 0, 0]),
      ]);
      expect(of('codex-cli://a')?.[4]).toBe(240);
    });
    it('does not count a row written again after the session went back to it', () => {
      put('.codex/sessions/rollout-a.jsonl', [
        meta('a'), used(10, [100, 0, 0, 0], [100, 0, 0, 0]), used(20, [150, 0, 0, 0], [50, 0, 0, 0]), used(30, [190, 0, 0, 0], [40, 0, 0, 0]),
        used(40, [150, 0, 0, 0], [50, 0, 0, 0]), used(50, [160, 0, 0, 0], [10, 0, 0, 0]),
      ]);
      expect(of('codex-cli://a')?.[4]).toBe(200);
    });
    it('uses the growth of the running total when the last usage is empty', () => {
      put('.codex/sessions/rollout-a.jsonl', [meta('a'), used(10, [100, 0, 0, 0], [100, 0, 0, 0]), used(20, [150, 0, 0, 0], [0, 0, 0, 0])]);
      expect(of('codex-cli://a')?.[4]).toBe(150);
    });
    it('reads a fork again when its parent could not be read', () => {
      const parent = put('.codex/sessions/rollout-parent.jsonl', [meta('parent'), used(5, [100, 0, 0, 0], [100, 0, 0, 0])]);
      put('.codex/sessions/rollout-f.jsonl', [meta('f', { forked_from_id: 'parent' }), used(5, [100, 0, 0, 0], [100, 0, 0, 0]), used(60, [150, 0, 0, 0], [50, 0, 0, 0])]);
      const cache = createInMemoryFileScanCache();
      chmodSync(parent, 0); scan(cache); chmodSync(parent, 0o600);
      expect(of('codex-cli://f', cache)?.[4]).toBe(50);
    });
    it('counts what a fork added even when Codex rewrote every row with one timestamp', () => {
      const history = [used(5, [100, 0, 10, 0], [100, 0, 10, 0]), used(9, [300, 0, 30, 0], [200, 0, 20, 0])];
      put('.codex/sessions/rollout-parent.jsonl', [meta('parent'), ...history]);
      put('.codex/sessions/rollout-f.jsonl', [
        meta('f', { forked_from_id: 'parent' }), used(0.1, [100, 0, 10, 0], [100, 0, 10, 0]), used(0.1, [300, 0, 30, 0], [200, 0, 20, 0]), used(0.1, [350, 0, 35, 0], [50, 0, 5, 0]),
      ]);
      expect(of('codex-cli://f')?.[4]).toBe(55);
      expect(of('codex-cli://parent')?.[4]).toBe(330);
    });
    it('counts turns that started after the fork when its parent is gone', () => {
      const started = (seconds: number) => ({ timestamp: at(0.1), type: 'event_msg', payload: { type: 'task_started', started_at: Date.parse(at(seconds)) / 1000 } });
      put('.codex/sessions/rollout-f.jsonl', [
        meta('f', { forked_from_id: 'gone' }), started(-60), used(0.1, [100, 0, 10, 0], [100, 0, 10, 0]), started(28), used(0.1, [150, 0, 15, 0], [50, 0, 5, 0]),
      ]);
      expect(of('codex-cli://f')?.[4]).toBe(55);
    });
    it('counts a rewritten ordinary transcript whose rows share one timestamp', () => {
      put('.codex/sessions/rollout-a.jsonl', [meta('a'), used(0.2, [1000, 0, 0, 0], [10, 0, 1, 0]), used(0.2, [1020, 0, 2, 0], [20, 0, 2, 0])]);
      expect(of('codex-cli://a')?.[4]).toBe(33);
    });
    it('keeps a fork that only replayed history at zero', () => {
      put('.codex/sessions/rollout-f.jsonl', [meta('f', { forked_from_id: 'parent' }), used(0.1, [100, 0, 10, 0], [100, 0, 10, 0])]);
      expect(of('codex-cli://f')?.[4]).toBe(0);
    });
    it('counts quick first events of an ordinary transcript', () => {
      put('.codex/sessions/rollout-a.jsonl', [meta('a'), used(0.5, [10, 0, 1, 0], [10, 0, 1, 0]), used(1, [20, 0, 2, 0], [10, 0, 1, 0])]);
      expect(of('codex-cli://a')?.[4]).toBe(22);
    });
    it('sums the transcripts of one session, counting a relocated copy once', () => {
      const first = [meta('a'), used(20, [100, 0, 10, 0], [100, 0, 10, 0])];
      put('.codex/sessions/2026/rollout-1.jsonl', first);
      put('.codex/archived_sessions/rollout-1.jsonl', first);
      put('.codex/sessions/2026/rollout-2.jsonl', [meta('a'), used(90, [150, 0, 15, 0], [50, 0, 5, 0])]);
      expect(scan().filter((s) => s.source_log_ref === 'codex-cli://a')).toHaveLength(1);
      expect(of('codex-cli://a')?.[4]).toBe(165);
    });
  });

  it('reads a transcript again after a failed read, although it did not change', () => {
    const claude = put(`${claudeDir}/s.jsonl`, [claudeRow('s', 1, 'm1', [1, 0, 0])]);
    const codex = put('.codex/sessions/rollout-a.jsonl', [meta('a'), used(20, [10, 0, 1, 0], [10, 0, 1, 0])]);
    const cache = createInMemoryFileScanCache();
    for (const file of [claude, codex]) chmodSync(file, 0);
    expect(scan(cache)).toEqual([]);
    for (const file of [claude, codex]) chmodSync(file, 0o600);
    expect(scan(cache)).toHaveLength(2);
  });

  describe('restating recorded history', () => {
    const path = () => join(home, 'db.sqlite');
    const session = (ref: string, agent: string, tokens: Parts, start = '2026-08-01T17:00:00.000Z', model = 'm'): string =>
      `INSERT INTO sessions (project_id,agent_name,model,start_time,source_log_ref,token_total,token_input,token_cached,token_output,token_reasoning)
       VALUES (1,'${agent}','${model}','${start}','${ref}',${tokens.reduce((a, b) => a + b)},${tokens.join(',')});`;
    const old = (extra = '') => {
      openDb(path()).close();
      const db = new Database(path());
      db.exec(`DROP TABLE IF EXISTS session_token_legacy; UPDATE schema_meta SET value='12' WHERE key='schema_version';
        INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'devdiary','${root}','active','t');
        ${session('codex-cli://a', 'codex-cli', [100, 80, 10, 4])}
        ${session('claude-code://s', 'claude-code', [1000, 10000, 100, 0])}
        INSERT INTO token_usage VALUES ('2026-08-01',1,'codex-cli','m',194,100,80,10,4), ('2026-07-01',1,'antigravity-cli','g',7,7,0,0,0);
        INSERT INTO log_file_scan_cache VALUES ('codex-cli-v2','/x',1,'{}','t'), ('claude-code-v3','/x',1,'{}','t'), ('other','/x',1,'{}','t');${extra}`);
      if ((db.prepare('PRAGMA table_info(sessions)').all() as any[]).some((c) => c.name === 'token_basis')) db.exec('ALTER TABLE sessions DROP COLUMN token_basis');
      db.close();
    };
    const row = (db: DB, ref: string) => db.prepare('SELECT token_input i,token_cached c,token_output o,token_reasoning r,token_total t,token_basis b FROM sessions WHERE source_log_ref=?').get(ref);
    const daily = (db: DB) => db.prepare('SELECT date,agent_name a,token_total t FROM token_usage ORDER BY agent_name').all();
    const rescan = (db: DB) => runManualScan(db, { scope: 'global', today: '2026-12-24', provider: createCliLogScanProvider({ homeDir: home, fileScanCache: createInMemoryFileScanCache() }) } as Parameters<typeof runManualScan>[1]);

    it('converts Codex exactly, estimates Claude, keeps the old values, and happens once', () => {
      old();
      for (let i = 0; i < 2; i++) {
        const db = openDb(path());
        expect(row(db, 'codex-cli://a')).toEqual({ i: 20, c: 80, o: 6, r: 4, t: 110, b: 'estimated' });
        expect(row(db, 'claude-code://s')).toEqual({ i: 329, c: 5070, o: 46, r: 0, t: 5445, b: 'estimated' });
        expect(db.prepare('SELECT token_total t FROM session_token_legacy ORDER BY session_id').all()).toEqual([{ t: 194 }, { t: 11100 }]);
        expect(daily(db)).toEqual([
          { date: '2026-07-01', a: 'antigravity-cli', t: 7 }, { date: '2026-08-02', a: 'claude-code', t: 5445 }, { date: '2026-08-02', a: 'codex-cli', t: 110 },
        ]);
        expect(db.prepare('SELECT agent_name a FROM log_file_scan_cache').all()).toEqual([{ a: 'other' }]);
        db.close();
      }
    });
    it('leaves everything unchanged when interrupted', () => {
      old("CREATE TRIGGER stop BEFORE UPDATE ON schema_meta WHEN NEW.key='schema_version' BEGIN SELECT RAISE(ABORT,'interrupted'); END;");
      expect(() => openDb(path())).toThrow('interrupted');
      const db = new Database(path());
      expect(db.prepare("SELECT token_total t FROM sessions ORDER BY id").all()).toEqual([{ t: 194 }, { t: 11100 }]);
      expect(db.prepare("SELECT value v FROM schema_meta WHERE key='schema_version'").get()).toEqual({ v: '12' });
      db.exec('DROP TRIGGER stop'); db.close();
      const retried = openDb(path()); expect(row(retried, 'codex-cli://a')).toMatchObject({ t: 110 }); retried.close();
    });
    it('replaces an estimate with a smaller measurement, then never shrinks, and stays in step with daily usage', () => {
      old();
      const file = put(`${claudeDir}/s.jsonl`, [claudeRow('s', 1, 'm1', [3, 100, 1]), claudeRow('s', 2, 'm2', [3, 100, 1])]);
      const db = openDb(path());
      expect(rescan(db)).toMatchObject({ status: 'success' });
      expect(row(db, 'claude-code://s')).toMatchObject({ t: 208, b: 'measured' });
      expect(row(db, 'codex-cli://a')).toMatchObject({ t: 110, b: 'estimated' });
      appendFileSync(file, JSON.stringify(claudeRow('s', 9, 'm3', [1, 1, 1])) + '\n');
      rescan(db); expect(row(db, 'claude-code://s')).toMatchObject({ t: 211 });
      put(`${claudeDir}/s.jsonl`, [claudeRow('s', 1, 'm1', [3, 100, 1])]);
      rescan(db); expect(row(db, 'claude-code://s')).toMatchObject({ t: 211 });
      expect(daily(db).find((r: any) => r.a === 'claude-code')).toMatchObject({ t: 211 });
      expect(daily(db)).toHaveLength(3);
      db.close();
    });
    it('moves a shared response between sessions without counting it twice', () => {
      const db = openDb(path());
      db.exec(`INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'devdiary','${root}','active','t')`);
      const total = () => db.prepare('SELECT SUM(token_total) t FROM sessions').get();
      put(`${claudeDir}/b.jsonl`, [claudeRow('b', 5, 'm1', [100, 0, 0]), claudeRow('b', 9, 'm2', [1, 0, 0])]);
      rescan(db); expect(total()).toEqual({ t: 101 });
      put(`${claudeDir}/a.jsonl`, [claudeRow('a', 5, 'm1', [100, 0, 0])]);
      rescan(db); expect(total()).toEqual({ t: 101 });
      expect(row(db, 'claude-code://b')).toMatchObject({ t: 1 });
      expect(daily(db)).toEqual([expect.objectContaining({ t: 101 })]);
      db.close();
    });
    it('replaces an estimate with a measured zero', () => {
      old();
      put(`${claudeDir}/s.jsonl`, [claudeRow('s', 5, 'm1', [100, 0, 0])]);
      put(`${claudeDir}/first.jsonl`, [claudeRow('first', 1, 'm1', [100, 0, 0])]);
      const db = openDb(path());
      rescan(db);
      expect(row(db, 'claude-code://s')).toMatchObject({ t: 0, b: 'measured' });
      db.close();
    });
    it('moves daily usage when a session changes model', () => {
      const db = openDb(':memory:');
      db.exec(`INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'p','${root}','active','t')`);
      const run = (model: string, n: number) => runManualScan(db, { scope: 'global', today: '2026-12-24', provider: { scanProject: () => ({ sessions: [{
        agent_name: 'codex-cli', model, start_time: at(0), end_time: at(n), token_total: n, token_input: n, token_cached: 0, token_output: 0, token_reasoning: 0,
        source_log_ref: 'codex-cli://x', command: 'c', duration: 0, status: 'completed', summary: 's' }] }) } } as unknown as Parameters<typeof runManualScan>[1]);
      run('m1', 5); run('m2', 9);
      expect(db.prepare('SELECT model, token_total t FROM token_usage').all()).toEqual([{ model: 'm2', t: 9 }]);
      db.close();
    });
  });
});
