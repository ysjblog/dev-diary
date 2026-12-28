import { describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { zstdCompressSync } from 'node:zlib';

const children = vi.hoisted(() => [] as ChildProcess[]);
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: ((...args: Parameters<typeof original.spawn>) => { const child = original.spawn(...args); children.push(child); return child; }) as typeof original.spawn };
});
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, symlinkSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { runProgressReader } from '../src/services/progressReader.js';
import { runIsolatedProgressReader } from '../src/services/progressReaderIsolation.js';

describe('progress reader', () => {
  it('stores masked request and reply across both length boundaries without writing conversation text to the scan cache', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-masking-')); mkdirSync(join(root, 'projects'));
    const now = new Date(), timestamp = now.toISOString();
    const token = 'sk-' + 'z'.repeat(30);
    const request = 'a'.repeat(1194) + ' ' + token;
    const reply = 'b'.repeat(1994) + ' ' + token;
    const rows = [
      { type: 'user', sessionId: 'fixture', uuid: 'turn', timestamp, message: { role: 'user', content: request } },
      { type: 'assistant', sessionId: 'fixture', timestamp, message: { stop_reason: 'end_turn', content: reply } },
    ];
    writeFileSync(join(root, 'projects', 'fixture.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
    const db = openDb(':memory:');
    try {
      db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','t','claude-code://fixture')");
      const result = await runProgressReader(db, { claudeRoots: [root], codexRoots: [], now });
      expect(result.turns_stored).toBe(1);
      const stored = db.prepare('SELECT request_text, reply_text FROM progress_turns').get() as { request_text: string; reply_text: string };
      expect(stored.request_text).toBe(('a'.repeat(1194) + ' [redacted-secret]').slice(0, 1200));
      expect(stored.reply_text).toBe(('b'.repeat(1994) + ' [redacted-secret]').slice(0, 2000));
      expect(JSON.stringify(stored) + JSON.stringify(result) + JSON.stringify(db.prepare('SELECT payload_json FROM log_file_scan_cache').all())).not.toContain(token.slice(0, 8));
    } finally { db.close(); }
  });
  it('reads conversations from the last 90 days and ignores older ones', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-window-')); mkdirSync(join(root, 'projects'));
    const now = new Date();
    const db = openDb(':memory:');
    try {
      db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t')");
      for (const [id, days] of [['recent', 60], ['old', 100]] as const) {
        const at = new Date(now.getTime() - days * 86400_000), timestamp = at.toISOString();
        const rows = [
          { type: 'user', sessionId: id, uuid: id + '-u', timestamp, message: { role: 'user', content: 'work ' + id } },
          { type: 'assistant', sessionId: id, timestamp, message: { stop_reason: 'end_turn', content: 'done ' + id } },
        ];
        const file = join(root, 'projects', id + '.jsonl');
        writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n')); utimesSync(file, at, at);
        db.prepare("INSERT INTO sessions (project_id,agent_name,model,start_time,source_log_ref) VALUES (1,'claude-code','m','t',?)").run('claude-code://' + id);
      }
      const result = await runProgressReader(db, { claudeRoots: [root], codexRoots: [], now });
      expect(result.turns_stored).toBe(1);
      expect((db.prepare('SELECT request_text FROM progress_turns').all() as { request_text: string }[]).map(x => x.request_text)).toEqual(['work recent']);
    } finally { db.close(); }
  });
  it('backfills a tracked session and leaves unchanged data untouched', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-reader-'));
    mkdirSync(join(root, 'projects'));
    const now = new Date();
    writeFileSync(join(root, 'projects', 'fixture.jsonl'), JSON.stringify({ type: 'user', sessionId: 'fixture', uuid: 'one', timestamp: now.toISOString(), message: { role: 'user', content: 'work' } }));
    const db = openDb(':memory:');
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','t','claude-code://fixture')");
    const options = { claudeRoots: [root], codexRoots: [], now };
    await runProgressReader(db, options);
    expect(db.prepare('SELECT session_id, request_text FROM progress_turns').all()).toEqual([{ session_id: 1, request_text: 'work' }]);
    const before = db.prepare('SELECT * FROM progress_sources').all();
    await runProgressReader(db, options);
    expect(db.prepare('SELECT * FROM progress_sources').all()).toEqual(before);
    expect(db.prepare('SELECT * FROM progress_items').all()).toHaveLength(1);
    db.close();
  });
  it('moves a fork to its newly tracked original and lets a finished copy complete it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-fork-')); mkdirSync(join(root, 'projects'));
    const file = join(root, 'projects', 'fork.jsonl'); const now = new Date(); const at = now.toISOString();
    const request = { type: 'user', sessionId: 'fork', forkedFrom: { sessionId: 'original', messageUuid: 'turn' }, uuid: 'copy', timestamp: at, message: { role: 'user', content: 'work' } };
    writeFileSync(file, JSON.stringify(request));
    const db = openDb(':memory:'); db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','2026','claude-code://fork')");
    const opts = { claudeRoots: [root], codexRoots: [], now };
    await runProgressReader(db, opts);
    expect(db.prepare('SELECT session_id, finished FROM progress_turns').get()).toEqual({ session_id: 1, finished: 0 });
    const assignment = db.prepare('SELECT * FROM progress_item_turns').get();
    db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (2,1,'claude-code','m','2025','claude-code://original')");
    await runProgressReader(db, opts);
    expect(db.prepare('SELECT session_id FROM progress_turns').get()).toEqual({ session_id: 2 });
    expect(db.prepare('SELECT * FROM progress_item_turns').get()).toEqual(assignment);
    const reply = { type: 'assistant', sessionId: 'fork', forkedFrom: { sessionId: 'original' }, timestamp: at, message: { stop_reason: 'end_turn', content: 'done' } };
    writeFileSync(file, [request, reply].map(x => JSON.stringify(x)).join('\n')); utimesSync(file, now, new Date(now.getTime() + 2000));
    await runProgressReader(db, opts);
    expect(db.prepare('SELECT finished,reply_text FROM progress_turns').get()).toEqual({ finished: 1, reply_text: 'done' });
    expect(db.prepare('SELECT * FROM progress_item_turns').get()).toEqual(assignment); db.close();
  });
  it.each(['short', 'long'])('deduplicates two forks when the %s fork is read first and moves the turn to the original', async (first) => {
    const root = mkdtempSync(join(tmpdir(), 'progress-two-forks-')); mkdirSync(join(root, 'projects'));
    const now = new Date(), at = now.toISOString();
    const request = (sessionId: string) => ({ type: 'user', sessionId, forkedFrom: { sessionId: 'original', messageUuid: 'turn' }, uuid: 'copy', timestamp: at, message: { role: 'user', content: 'work' } });
    const reply = { type: 'assistant', sessionId: 'long', forkedFrom: { sessionId: 'original' }, timestamp: at, message: { stop_reason: 'end_turn', content: 'done' } };
    for (const id of ['short', 'long']) {
      const file = join(root, 'projects', `${id}.jsonl`);
      writeFileSync(file, (id === 'long' ? [request(id), reply] : [request(id)]).map(x => JSON.stringify(x)).join('\n'));
      utimesSync(file, now, new Date(now.getTime() + (id === first ? 2000 : 1000)));
    }
    const db = openDb(':memory:'); db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','2025','claude-code://short'),(2,1,'claude-code','m','2026','claude-code://long')");
    const opts = { claudeRoots: [root], codexRoots: [], now }; await runProgressReader(db, opts);
    const turns = db.prepare('SELECT id,session_id,finished,reply_text FROM progress_turns').all();
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ session_id: 1, finished: 1, reply_text: 'done' });
    const assignment = db.prepare('SELECT * FROM progress_item_turns').all(); expect(assignment).toHaveLength(1);
    db.exec("INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (3,1,'claude-code','m','2024','claude-code://original')");
    await runProgressReader(db, opts);
    expect(db.prepare('SELECT id,session_id,finished,reply_text FROM progress_turns').all()).toEqual([{ ...turns[0] as object, session_id: 3 }]);
    expect(db.prepare('SELECT * FROM progress_item_turns').all()).toEqual(assignment); db.close();
  });
  it('retries unreadable data after its mtime changes and resumes after budget exhaustion', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-retry-')); mkdirSync(join(root, 'projects'));
    const file = join(root, 'projects', 'fixture.jsonl'); const now = new Date(); writeFileSync(file, '{broken');
    const db = openDb(':memory:'); const opts = { claudeRoots: [root], codexRoots: [], now };
    expect((await runProgressReader(db, { ...opts, budgetMs: 0 })).files_remaining).toBe(1);
    expect((await runProgressReader(db, opts)).files_unreadable).toBe(1);
    expect((await runProgressReader(db, opts)).files_unreadable).toBe(0);
    writeFileSync(file, JSON.stringify({ type: 'user', sessionId: 'fixture', uuid: 'one', timestamp: now.toISOString(), message: { role: 'user', content: 'work' } })); utimesSync(file, now, new Date(now.getTime() + 2000));
    expect((await runProgressReader(db, opts)).files_read).toBe(1); db.close();
  });
  it('validates the isolated worker result and rejects failures', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-isolation-'));
    const good = join(root, 'good.mjs'), bad = join(root, 'bad.mjs');
    writeFileSync(good, "process.stdout.write(JSON.stringify({files_read:0,files_unreadable:0,files_remaining:0,turns_stored:0,warnings:[]}))");
    writeFileSync(bad, "process.exit(1)");
    await expect(runIsolatedProgressReader({ dbPath: join(root, 'db'), workerPath: good, execArgv: [] })).resolves.toMatchObject({ files_read: 0 });
    await expect(runIsolatedProgressReader({ dbPath: join(root, 'db'), workerPath: bad, execArgv: [] })).rejects.toThrow('progress_reader_failed');
  });
  it('does not spawn when already aborted and terminates a running reader on abort', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-abort-'));
    const worker = join(root, 'wait.mjs');
    writeFileSync(worker, 'setInterval(() => {}, 1000)');
    const reason = new Error('lease lost');
    const before = children.length;
    const stopped = new AbortController(); stopped.abort(reason);
    await expect(runIsolatedProgressReader({ dbPath: join(root, 'db'), workerPath: worker, execArgv: [], signal: stopped.signal })).rejects.toBe(reason);
    expect(children.length).toBe(before);
    const controller = new AbortController();
    const reading = runIsolatedProgressReader({ dbPath: join(root, 'db'), workerPath: worker, execArgv: [], signal: controller.signal });
    const child = children.at(-1)!;
    const closed = new Promise(resolve => child.once('close', resolve));
    controller.abort(reason);
    await expect(reading).rejects.toBe(reason);
    await closed;
    expect(child.signalCode).not.toBeNull();
  });
  it('does not replace a completed original with an older unfinished fork', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-order-')); mkdirSync(join(root, 'projects'));
    const now = new Date(), at = now.toISOString();
    const original = { type: 'user', sessionId: 'original', uuid: 'turn', timestamp: at, message: { role: 'user', content: 'work' } };
    const reply = { type: 'assistant', sessionId: 'original', timestamp: at, message: { stop_reason: 'end_turn', content: 'done' } };
    const fork = { ...original, sessionId: 'fork', uuid: 'copy', forkedFrom: { sessionId: 'original', messageUuid: 'turn' } };
    const first = join(root, 'projects', 'original.jsonl'), second = join(root, 'projects', 'fork.jsonl');
    writeFileSync(first, [original, reply].map(x => JSON.stringify(x)).join('\n')); writeFileSync(second, JSON.stringify(fork));
    utimesSync(first, now, new Date(now.getTime() + 2000)); utimesSync(second, now, now);
    const db = openDb(':memory:'); db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','2025','claude-code://original'), (2,1,'claude-code','m','2026','claude-code://fork')");
    await runProgressReader(db, { claudeRoots: [root], codexRoots: [], now });
    expect(db.prepare('SELECT session_id,finished,reply_text FROM progress_turns').get()).toEqual({ session_id: 1, finished: 1, reply_text: 'done' }); db.close();
  });
  it('rereads unchanged untracked sessions and retries malformed input after a day', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-pending-')); mkdirSync(join(root, 'projects'));
    const now = new Date();
    const file = join(root, 'projects', 'pending.jsonl');
    writeFileSync(file, JSON.stringify({ type: 'user', sessionId: 'later', uuid: 'one', timestamp: now.toISOString(), message: { role: 'user', content: 'work' } }));
    const broken = join(root, 'projects', 'broken.jsonl'); writeFileSync(broken, '{broken');
    const db = openDb(':memory:'); const opts = { claudeRoots: [root], codexRoots: [], now };
    const first = await runProgressReader(db, opts); expect(first.files_unreadable).toBe(1); expect(first.files_read).toBe(1);
    expect((await runProgressReader(db, opts)).files_read).toBe(0);
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','2025','claude-code://later')");
    expect((await runProgressReader(db, opts)).files_read).toBe(1);
    expect(db.prepare('SELECT request_text FROM progress_turns').get()).toEqual({ request_text: 'work' });
    expect((await runProgressReader(db, { ...opts, now: new Date(now.getTime() + 86400_001) })).files_unreadable).toBe(1);
    db.close();
  });
  it('does not follow symlinked transcript files or directories', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-links-')); mkdirSync(join(root, 'projects'));
    const outside = mkdtempSync(join(tmpdir(), 'progress-outside-')); writeFileSync(join(outside, 'external.jsonl'), '{}');
    symlinkSync(outside, join(root, 'projects', 'linked-dir')); symlinkSync(join(outside, 'external.jsonl'), join(root, 'projects', 'linked.jsonl'));
    const db = openDb(':memory:'); const result = await runProgressReader(db, { claudeRoots: [root], codexRoots: [] });
    expect(result.files_read).toBe(0); expect(db.prepare('SELECT count(*) AS n FROM progress_sources').get()).toEqual({ n: 0 }); db.close();
  });
  it('counts only files that still need reading when the budget is exhausted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-budget-')); mkdirSync(join(root, 'projects'));
    const now = new Date(); const row = (id: string) => JSON.stringify({ type: 'user', sessionId: id, uuid: id, timestamp: now.toISOString(), message: { role: 'user', content: 'work' } });
    const db = openDb(':memory:'); db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','2025','claude-code://tracked')");
    writeFileSync(join(root, 'projects', 'read.jsonl'), row('tracked'));
    const opts = { claudeRoots: [root], codexRoots: [], now }; await runProgressReader(db, opts);
    writeFileSync(join(root, 'projects', 'new.jsonl'), row('other'));
    expect((await runProgressReader(db, { ...opts, budgetMs: 0 })).files_remaining).toBe(1); db.close();
  });
  it('hashes commands relative to database project and nested worktree roots', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-hash-')); mkdirSync(join(root, 'sessions'));
    const now = new Date(), at = now.toISOString();
    const event = (item: unknown) => ({ timestamp: at, type: 'event_msg', payload: { type: 'item_completed', item } });
    const rows = [{ timestamp: at, type: 'session_meta', payload: { id: 'fixture' } }, event({ type: 'UserMessage', text: 'work' }), ...['/fixture/project', '/fixture/project/nested'].map(cwd => event({ type: 'CommandExecution', command: ['/bin/sh', '-c', 'npm test'], cwd, status: 'completed', aggregated_output: '1 passed' }))];
    writeFileSync(join(root, 'sessions', 'fixture.jsonl'), rows.map(x => JSON.stringify(x)).join('\n'));
    const db = openDb(':memory:'); db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture/project','active','t'); INSERT INTO project_worktrees (path,project_id,first_seen_at) VALUES ('/fixture/project/nested',1,'t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'codex-cli','m','t','codex-cli://fixture')");
    await runProgressReader(db, { claudeRoots: [], codexRoots: [root], now });
    const row = db.prepare('SELECT test_runs_json FROM progress_turns').get() as { test_runs_json: string };
    const runs = JSON.parse(row.test_runs_json); const expected = createHash('sha256').update('.\0npm test').digest('hex');
    expect(runs.map((x: { command_hash: string }) => x.command_hash)).toEqual([expected, expected]); db.close();
  });
  it('keeps richer original facts when a completed fork copy is read, then accepts a newer original', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-copy-')); mkdirSync(join(root, 'projects'));
    const now = new Date(), at = now.toISOString();
    const original = { type: 'user', sessionId: 'original', uuid: 'turn', timestamp: at, message: { role: 'user', content: 'full request' } };
    const reply = (sessionId: string, content: string) => ({ type: 'assistant', sessionId, timestamp: at, message: { stop_reason: 'end_turn', content } });
    const first = join(root, 'projects', 'original.jsonl'), second = join(root, 'projects', 'fork.jsonl');
    writeFileSync(first, [original, reply('original', 'full answer')].map(x => JSON.stringify(x)).join('\n'));
    const db = openDb(':memory:'); db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','2025','claude-code://original'),(2,1,'claude-code','m','2026','claude-code://fork')");
    const opts = { claudeRoots: [root], codexRoots: [], now }; await runProgressReader(db, opts);
    const before = db.prepare('SELECT * FROM progress_turns').get();
    const copy = { ...original, sessionId: 'fork', uuid: 'copy', forkedFrom: { sessionId: 'original', messageUuid: 'turn' }, message: { role: 'user', content: 'short' } };
    writeFileSync(second, [copy, { ...reply('fork', 'short'), forkedFrom: { sessionId: 'original' } }].map(x => JSON.stringify(x)).join('\n'));
    await runProgressReader(db, opts); expect(db.prepare('SELECT * FROM progress_turns').get()).toEqual(before);
    writeFileSync(first, [original, reply('original', 'new answer')].map(x => JSON.stringify(x)).join('\n')); utimesSync(first, now, new Date(now.getTime() + 2000));
    await runProgressReader(db, opts); expect(db.prepare('SELECT reply_text FROM progress_turns').get()).toEqual({ reply_text: 'new answer' }); db.close();
  });
  it('continues after a file transaction fails and retries it next time', async () => {
    const root = mkdtempSync(join(tmpdir(), 'progress-store-')); mkdirSync(join(root, 'projects'));
    const now = new Date(); const db = openDb(':memory:');
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','t','claude-code://bad'),(2,1,'claude-code','m','t','claude-code://good'); CREATE TRIGGER fail_bad BEFORE INSERT ON progress_turns WHEN NEW.request_text='bad' BEGIN SELECT RAISE(ABORT, 'failure'); END;");
    for (const id of ['bad','good']) writeFileSync(join(root, 'projects', `${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id, uuid: id, timestamp: now.toISOString(), message: { role: 'user', content: id } }));
    const opts = { claudeRoots: [root], codexRoots: [], now }; const first = await runProgressReader(db, opts);
    expect(first.warnings).toContain('store_failed'); expect(first.files_read).toBe(1); expect(db.prepare('SELECT count(*) AS n FROM progress_sources').get()).toEqual({ n: 1 });
    db.exec('DROP TRIGGER fail_bad'); expect((await runProgressReader(db, opts)).files_read).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM progress_turns').get()).toEqual({ n: 2 }); db.close();
  });
  it('does not log conversation text when storing a turn fails', async () => {
    const root=mkdtempSync(join(tmpdir(),'reader-secret-')); mkdirSync(join(root,'projects'));
    const db=openDb(':memory:'), secret='READER_CONVERSATION_SECRET_987';
    db.exec("INSERT INTO projects(id,name,root_path,tracking_status,created_at) VALUES(1,'fixture','/fixture','active','t'); INSERT INTO sessions(id,project_id,agent_name,model,start_time,source_log_ref) VALUES(1,1,'claude-code','m','t','claude-code://bad'); CREATE TRIGGER fail_turn BEFORE INSERT ON progress_turns BEGIN SELECT RAISE(ABORT, 'READER_CONVERSATION_SECRET_987'); END;");
    writeFileSync(join(root,'projects','bad.jsonl'),JSON.stringify({type:'user',sessionId:'bad',uuid:'bad',timestamp:new Date().toISOString(),message:{role:'user',content:secret}}));
    const logs=[vi.spyOn(console,'log').mockImplementation(()=>{}),vi.spyOn(console,'warn').mockImplementation(()=>{}),vi.spyOn(console,'error').mockImplementation(()=>{}),vi.spyOn(process.stderr,'write').mockImplementation(()=>true)];
    try { const result=await runProgressReader(db,{claudeRoots:[root],codexRoots:[],now:new Date()}); expect(result.warnings).toContain('store_failed'); expect(JSON.stringify(result)).not.toContain(secret); expect(JSON.stringify(logs.flatMap(s=>s.mock.calls))).not.toContain(secret); expect(JSON.stringify(db.prepare('SELECT * FROM progress_sources').all())).not.toContain(secret); }
    finally { logs.forEach(s=>s.mockRestore()); db.close(); }
  });

  async function isolatedFixture(count: number) {
    const root = mkdtempSync(join(tmpdir(), 'progress-real-worker-'));
    const claude = join(root, 'claude'), codex = join(root, 'codex'); mkdirSync(join(claude, 'projects'), { recursive: true }); mkdirSync(join(codex, 'sessions'), { recursive: true });
    const dbPath = join(root, 'fixture.db'), db = openDb(dbPath), now = new Date().toISOString();
    const agents = [['claude-code', claude], ['codex-cli', codex]].map(([id, path]) => ({ id, sources: { executable: { mode: 'auto', configured_path: null }, activity_logs: { mode: 'custom', configured_data_roots: [path] } } }));
    db.prepare("INSERT INTO app_settings (key,value,updated_at) VALUES ('core',?,?)").run(JSON.stringify({ agents }), now);
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t')");
    for (let i = 0; i < count; i++) {
      const id = `fixture-${i}`;
      db.prepare("INSERT INTO sessions (project_id,agent_name,model,start_time,source_log_ref) VALUES (1,'claude-code','m',?,?)").run(now, `claude-code://${id}`);
      writeFileSync(join(claude, 'projects', `${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id, uuid: id, timestamp: now, message: { role: 'user', content: 'work' } }));
    }
    return { root, dbPath, db };
  }
  it('runs the real isolated reader to completion', async () => {
    const { root, dbPath, db } = await isolatedFixture(2); const home = process.env.HOME; process.env.HOME = root;
    try {
      const result = await runIsolatedProgressReader({ dbPath, execArgv: ['--import', 'tsx'] });
      expect(result.files_read).toBe(2); expect(db.prepare('SELECT count(*) AS n FROM progress_turns').get()).toEqual({ n: 2 });
    } finally { process.env.HOME = home; db.close(); }
  }, 30000);
  it('resumes without duplicates after the real isolated reader is killed partway through', async () => {
    const count = 30; const { root, dbPath, db } = await isolatedFixture(count); const home = process.env.HOME; process.env.HOME = root;
    try {
      children.length = 0; const reading = runIsolatedProgressReader({ dbPath, execArgv: ['--import', 'tsx'] });
      const rejected = expect(reading).rejects.toThrow('progress_reader_failed');
      let stored = 0;
      for (let i = 0; i < 1000 && stored === 0; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        stored = (db.prepare('SELECT count(*) AS n FROM progress_sources').get() as { n: number }).n;
      }
      expect(stored).toBeGreaterThan(0); expect(stored).toBeLessThan(count);
      children[0]!.kill('SIGKILL'); await rejected;
      const completed = await runIsolatedProgressReader({ dbPath, execArgv: ['--import', 'tsx'] });
      expect(completed.files_read).toBeGreaterThan(0);
      expect(db.prepare('SELECT count(*) AS n FROM progress_sources').get()).toEqual({ n: count });
      expect(db.prepare('SELECT count(*) AS n, count(DISTINCT origin_key) AS unique_n FROM progress_turns').get()).toEqual({ n: count, unique_n: count });
    } finally { process.env.HOME = home; db.close(); }
  }, 30000);

});

it('refreshes evidence after reading and reports unreadable git without changing status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'progress-reader-evidence-'));
  const db = openDb(':memory:');
  db.prepare("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture',?,'active','t')").run(root);
  db.exec("INSERT INTO progress_items (project_id,title,grouping,auto_status,created_at,updated_at) VALUES (1,'fixture','user','done','t','t')");
  const result = await runProgressReader(db, { claudeRoots: [], codexRoots: [] });
  expect(result.warnings).toContain('git_unreadable');
  expect(db.prepare('SELECT auto_status FROM progress_items').get()).toEqual({ auto_status: 'done' });
  db.close();
});

it('rechecks pre-URI Codex cache once without duplicating a tracked turn',async()=>{
  const root=mkdtempSync(join(tmpdir(),'progress-uri-'));mkdirSync(join(root,'sessions'));
  const now=new Date(),timestamp=now.toISOString();
  const events=[{type:'session_meta',payload:{id:'fixture',cwd:'/fixture',git:{branch:'main'}}},
    ...[{type:'UserMessage',text:'work',id:'one'},{type:'CommandExecution',command:'npm test',cwd:'file:///fixture',status:'completed',exit_code:0,aggregated_output:'1 passed'}]
      .map(item=>({type:'event_msg',payload:{type:'item_completed',item}}))];
  writeFileSync(join(root,'sessions','fixture.jsonl'),events.map(e=>JSON.stringify({...e,timestamp})).join('\n'));
  const db=openDb(':memory:');
  try {
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'codex-cli','m','t','codex-cli://fixture')");
    const opts={claudeRoots:[],codexRoots:[root],now};
    expect((await runProgressReader(db,opts)).files_read).toBe(1);
    db.exec("UPDATE progress_sources SET reason='[]';UPDATE progress_turns SET test_runs_json='[]'");
    expect((await runProgressReader(db,opts)).files_read).toBe(1);
    expect((await runProgressReader(db,opts)).files_read).toBe(0);
    expect(db.prepare("SELECT json_extract(test_runs_json,'$[0].command_hash') as hash FROM progress_turns").all()).toEqual([{hash:expect.any(String)}]);
  } finally {db.close()}
});

describe('compressed and archived Codex transcripts', () => {
  const now = new Date(), timestamp = now.toISOString();
  const transcript = (id: string) => Buffer.from([{ type: 'session_meta', payload: { id, cwd: '/fixture', git: { branch: 'main' } } },
    ...[{ type: 'UserMessage', text: 'work ' + id, id: id + '-one' }, { type: 'CommandExecution', command: 'npm test', cwd: '/fixture', status: 'completed', exit_code: 0, aggregated_output: '1 passed' }, { type: 'AgentMessage', phase: 'final_answer', text: 'done' }]
      .map(item => ({ type: 'event_msg', payload: { type: 'item_completed', item } }))].map(e => JSON.stringify({ ...e, timestamp })).join('\n'));
  const setup = (ids: string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'progress-zst-')); mkdirSync(join(root, 'sessions')); mkdirSync(join(root, 'archived_sessions'));
    const db = openDb(':memory:');
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t')");
    for (const id of ids) db.prepare("INSERT INTO sessions (project_id,agent_name,model,start_time,source_log_ref) VALUES (1,'codex-cli','m','t',?)").run('codex-cli://' + id);
    return { root, db, opts: { claudeRoots: [], codexRoots: [root], now } };
  };
  it('reads compressed files in both folders, without writing a decompressed copy', async () => {
    const { root, db, opts } = setup(['a', 'b', 'c']);
    try {
      writeFileSync(join(root, 'sessions', 'a.jsonl.zst'), zstdCompressSync(transcript('a')));
      writeFileSync(join(root, 'archived_sessions', 'b.jsonl.zst'), zstdCompressSync(transcript('b')));
      writeFileSync(join(root, 'archived_sessions', 'c.jsonl'), transcript('c'));
      expect(await runProgressReader(db, opts)).toMatchObject({ files_read: 3, files_unreadable: 0, turns_stored: 3 });
      expect(db.prepare("SELECT request_text, finished, json_extract(test_runs_json,'$[0].outcome') AS outcome FROM progress_turns ORDER BY 1").all()).toEqual(['a', 'b', 'c'].map(id => ({ request_text: 'work ' + id, finished: 1, outcome: 'passed' })));
      expect((await runProgressReader(db, opts)).files_read).toBe(0);
      expect(readdirSync(join(root, 'sessions')).concat(readdirSync(join(root, 'archived_sessions')))).toEqual(['a.jsonl.zst', 'b.jsonl.zst', 'c.jsonl']);
    } finally { db.close(); }
  });
  it('keeps one turn and its card when a transcript is archived and then compressed', async () => {
    const { root, db, opts } = setup(['a']);
    const plain = join(root, 'sessions', 'a.jsonl'), archived = join(root, 'archived_sessions', 'a.jsonl');
    const state = () => db.prepare('SELECT t.id, t.origin_key, t.test_runs_json, it.item_id FROM progress_turns t JOIN progress_item_turns it ON it.turn_id=t.id').all();
    try {
      writeFileSync(plain, transcript('a')); await runProgressReader(db, opts); const before = state(); expect(before).toHaveLength(1);
      renameSync(plain, archived); await runProgressReader(db, opts); expect(state()).toEqual(before);
      writeFileSync(archived + '.zst', zstdCompressSync(transcript('a'))); rmSync(archived);
      expect((await runProgressReader(db, opts)).files_read).toBe(1); expect(state()).toEqual(before);
    } finally { db.close(); }
  });
  it('reports a corrupt compressed file, keeps reading others and does not follow a linked archive', async () => {
    const { root, db, opts } = setup(['a', 'b']);
    try {
      writeFileSync(join(root, 'sessions', 'a.jsonl.zst'), 'not zstd data');
      writeFileSync(join(root, 'sessions', 'b.jsonl.zst'), zstdCompressSync(transcript('b')));
      expect(await runProgressReader(db, opts)).toMatchObject({ files_read: 1, files_unreadable: 1, warnings: expect.arrayContaining(['unreadable']) });
      const other = setup(['a']);
      try {
        rmSync(join(other.root, 'archived_sessions'), { recursive: true }); symlinkSync(join(root, 'sessions'), join(other.root, 'archived_sessions'));
        expect((await runProgressReader(other.db, other.opts)).files_read).toBe(0);
      } finally { other.db.close(); }
    } finally { db.close(); }
  });
  it('stops at the size limit measured after decompression', async () => {
    const { root, db, opts } = setup(['a']);
    try {
      const chunk = Buffer.alloc(64 * 1024 * 1024, 'x'); chunk[chunk.length - 1] = 10; // tiny when compressed, over 1 GB in total
      const frame = zstdCompressSync(chunk);
      writeFileSync(join(root, 'sessions', 'a.jsonl.zst'), Buffer.concat(Array(17).fill(frame)));
      expect(await runProgressReader(db, opts)).toMatchObject({ files_read: 0, files_unreadable: 1, warnings: ['over_size'] });
    } finally { db.close(); }
  }, 60_000);
});

describe('turns classified as not work', () => {
  const now = new Date(), at = (s: number) => new Date(now.getTime() - 60_000 + s * 1000).toISOString();
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'progress-notwork-')); mkdirSync(join(root, 'projects'));
    const file = join(root, 'projects', 'fixture.jsonl');
    const db = openDb(':memory:');
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'fixture','/fixture','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'claude-code','m','t','claude-code://fixture')");
    const write = (mtime: number, reply: string | null) => {
      const rows: unknown[] = [{ type: 'user', sessionId: 'fixture', uuid: 'turn', timestamp: at(0), message: { role: 'user', content: '繼續' } }];
      if (reply !== null) rows.push({ type: 'assistant', sessionId: 'fixture', timestamp: at(1), message: { stop_reason: 'end_turn', content: reply } });
      writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n')); utimesSync(file, new Date(at(mtime)), new Date(at(mtime)));
    };
    const read = () => runProgressReader(db, { claudeRoots: [root], codexRoots: [], now });
    // What a grouping batch leaves behind: the turn is no work and its emptied card is merged away.
    const mergeAway = () => db.exec(`INSERT INTO progress_items(id,project_id,title,grouping,auto_status,created_at,updated_at) VALUES(90,1,'整理好的卡片','provider','in_progress','t','t');
      UPDATE progress_items SET merged_into_id=90 WHERE id<>90; UPDATE progress_turns SET is_work=0`);
    const turn = () => db.prepare('SELECT t.is_work, i.merged_into_id, i.grouping FROM progress_turns t JOIN progress_item_turns it ON it.turn_id=t.id JOIN progress_items i ON i.id=it.item_id').all();
    return { db, write, read, mergeAway, turn };
  }

  it('keeps the classification when the same conversation text is read again', async () => {
    const f = fixture();
    try {
      f.write(2, "You've hit your session limit"); await f.read(); f.mergeAway();
      f.write(5, "You've hit your session limit"); expect((await f.read()).files_read).toBe(1);
      expect(f.turn()).toEqual([{ is_work: 0, merged_into_id: 90, grouping: 'provisional' }]);
    } finally { f.db.close(); }
  });

  it('shows a turn again when it later receives a real reply', async () => {
    const f = fixture();
    try {
      f.write(2, null); await f.read(); f.mergeAway();
      f.write(5, '功能已完成'); await f.read();
      expect(f.turn()).toEqual([{ is_work: 1, merged_into_id: null, grouping: 'provisional' }]);
    } finally { f.db.close(); }
  });

  it('brings work turns hidden in a merged card back once, without a new transcript', async () => {
    const f = fixture();
    try {
      f.write(2, '功能已完成'); await f.read(); f.mergeAway(); f.db.exec('UPDATE progress_turns SET is_work=1');
      expect((await f.read()).files_read).toBe(0);
      expect(f.turn()).toEqual([{ is_work: 1, merged_into_id: null, grouping: 'provisional' }]);
      const cards = () => f.db.prepare('SELECT COUNT(*) AS n FROM progress_items').get();
      const before = cards(); await f.read(); expect(cards()).toEqual(before);
    } finally { f.db.close(); }
  });
});
