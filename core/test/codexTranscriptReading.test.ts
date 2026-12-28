import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProjectCliLogs } from '../src/services/cliLogParser.js';
import { createInMemoryFileScanCache } from '../src/services/logFileScanCache.js';
import { openDb } from '../src/db/index.js';
import { runManualScan, type ScanSessionCandidate } from '../src/services/scans.js';

const root = '/Users/alice/Projects/devdiary';
const project = { id: 1, name: 'devdiary', root_path: root, ignored: 0, scan_paused: 0 } as unknown as Parameters<typeof parseProjectCliLogs>[0];
const compress = (text: string) => (zlib as unknown as { zstdCompressSync(b: Buffer): Buffer }).zstdCompressSync(Buffer.from(text));

function transcript(id: string, inputs: number[], cwd = root): string {
  return [
    { timestamp: '2026-08-01T01:00:00.000Z', type: 'session_meta', payload: { id, cwd, timestamp: '2026-08-01T01:00:00.000Z' } },
    { timestamp: '2026-08-01T01:01:00.000Z', type: 'turn_context', payload: { cwd, model: 'gpt-test' } },
    ...inputs.map((input, i) => ({
      timestamp: `2026-08-01T01:0${i + 2}:00.000Z`,
      type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: 5, output_tokens: 7, reasoning_output_tokens: 3 }, last_token_usage: i === 0 ? { input_tokens: input, cached_input_tokens: 5, output_tokens: 7, reasoning_output_tokens: 3 } : { input_tokens: input - inputs[i - 1]! } } },
    })),
    { timestamp: '2026-08-01T01:09:00.000Z', type: 'response_item', payload: { type: 'message', content: 'done' } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n';
}

describe('Codex transcripts: compressed and long', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'devdiary-codex-zst-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const put = (path: string, body: string | Buffer) => {
    const full = join(home, '.codex', path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  };
  const scan = (fileScanCache = createInMemoryFileScanCache()) =>
    parseProjectCliLogs(project, { homeDir: home, dataRoots: { 'claude-code': [join(home, 'none')] }, fileScanCache });
  const codex = (result: ReturnType<typeof scan>) => result.sessions.filter((s) => s.agent_name === 'codex-cli');

  it('reads sessions and archived_sessions, matching the plain-file result exactly', () => {
    const text = transcript('sess-a', [100, 250]);
    put('sessions/2026/08/01/rollout-a.jsonl', text);
    const plain = codex(scan());
    rmSync(join(home, '.codex'), { recursive: true });
    put('sessions/2026/08/01/rollout-a.jsonl.zst', compress(text));
    put('archived_sessions/rollout-b.jsonl.zst', compress(transcript('sess-b', [40])));
    const packed = codex(scan());
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ token_input: 245, token_cached: 5, token_output: 4, token_reasoning: 3, token_total: 257, end_time: '2026-08-01T01:09:00.000Z', model: 'gpt-test' });
    expect(packed.find((s) => s.source_log_ref === 'codex-cli://sess-a')).toEqual(plain[0]);
    expect(packed.find((s) => s.source_log_ref === 'codex-cli://sess-b')).toMatchObject({ token_input: 35 });
  });

  it('keeps counting a plain transcript that grows past 16 MB', () => {
    const filler = JSON.stringify({ timestamp: '2026-08-01T01:05:00.000Z', type: 'response_item', payload: { content: 'x'.repeat(1024 * 1024) } }) + '\n';
    put('sessions/rollout-long.jsonl', transcript('sess-long', [100]) + filler.repeat(17) + transcript('sess-long', [900]));
    expect(codex(scan())).toEqual([expect.objectContaining({ source_log_ref: 'codex-cli://sess-long', token_input: 895 })]);
  });

  it('counts a transcript once while its plain and compressed copies both exist', () => {
    const text = transcript('sess-a', [100]);
    put('sessions/rollout-a.jsonl', text);
    put('sessions/rollout-a.jsonl.zst', compress(text));
    expect(codex(scan())).toHaveLength(1);
  });

  it('warns about a damaged archive without losing the others', () => {
    put('archived_sessions/rollout-bad.jsonl.zst', Buffer.from('not zstd'));
    put('archived_sessions/rollout-good.jsonl.zst', compress(transcript('sess-good', [10])));
    const result = scan();
    expect(codex(result).map((s) => s.source_log_ref)).toEqual(['codex-cli://sess-good']);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'unreadable_file', source: 'codex-cli:rollout-bad.jsonl.zst' }),
    ]));
  });

  it('does not take a settings record added long after the last turn as the end of the session', () => {
    const settings = JSON.stringify({ timestamp: '2026-10-24T02:54:02.574Z', type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { usage: null } } }) + '\n';
    put('archived_sessions/rollout-a.jsonl.zst', compress(transcript('sess-a', [100]) + settings));
    expect(codex(scan())[0]).toMatchObject({ end_time: '2026-08-01T01:09:00.000Z', token_input: 95 });
  });

  it('caches a compressed transcript after the first read', () => {
    put('archived_sessions/rollout-a.jsonl.zst', compress(transcript('sess-a', [10])));
    const inner = createInMemoryFileScanCache();
    let writes = 0;
    const cache = { ...inner, get: inner.get.bind(inner), set: (...args: Parameters<typeof inner.set>) => { writes += 1; inner.set(...args); } };
    expect(codex(scan(cache))).toHaveLength(1);
    expect(codex(scan(cache))).toHaveLength(1);
    expect(writes).toBe(1);
  });
});

describe('project last activity', () => {
  const session = (ref: string, start: string, end: string | null = start): ScanSessionCandidate => ({
    agent_name: 'codex-cli', model: 'm', start_time: start, end_time: end, token_total: 1, token_input: 1, token_cached: 0,
    token_output: 0, token_reasoning: 0, source_log_ref: ref, command: 'codex-cli', duration: 0, status: 'completed', summary: 's',
  });
  let db: ReturnType<typeof openDb>;
  beforeEach(() => {
    db = openDb(':memory:');
    db.prepare(`INSERT INTO projects (name, root_path, tracking_status, created_at) VALUES ('p', ?, 'active', '2026-01-01T00:00:00.000Z')`).run(root);
  });
  afterEach(() => { db.close(); });
  const scan = (sessions: ScanSessionCandidate[]) =>
    runManualScan(db, { scope: 'global', today: '2026-12-24', provider: { scanProject: () => ({ sessions }) } } as unknown as Parameters<typeof runManualScan>[1]);
  const lastActivity = () => (db.prepare('SELECT last_activity_at a FROM projects').get() as { a: string | null }).a;

  it('does not move back when an older session is imported', () => {
    expect(scan([session('codex-cli://new', '2026-12-20T00:00:00.000Z')])).toMatchObject({ status: 'success', inserted_sessions: 1 });
    expect(scan([session('codex-cli://old', '2026-08-01T00:00:00.000Z')])).toMatchObject({ status: 'success', inserted_sessions: 1 });
    expect(lastActivity()).toBe('2026-12-20T00:00:00.000Z');
  });

  it('follows a session that is continued on a later day', () => {
    scan([session('codex-cli://a', '2026-12-22T16:43:41.303Z', '2026-12-23T01:00:00.000Z')]);
    expect(lastActivity()).toBe('2026-12-23T01:00:00.000Z');
    scan([{ ...session('codex-cli://a', '2026-12-22T16:43:41.303Z', '2026-12-25T01:45:57.241Z'), token_total: 2, token_input: 2 }]);
    expect(lastActivity()).toBe('2026-12-25T01:45:57.241Z');
  });

  it('uses the latest end, not the end of the latest started session, and accepts a missing end', () => {
    scan([
      session('codex-cli://long', '2026-12-01T00:00:00.000Z', '2026-12-21T00:00:00.000Z'),
      session('codex-cli://short', '2026-12-20T00:00:00.000Z', null),
    ]);
    expect(lastActivity()).toBe('2026-12-21T00:00:00.000Z');
  });

  it('corrects dates stored by earlier versions without new usage', () => {
    scan([session('codex-cli://a', '2026-04-28T11:24:39.899Z', '2026-10-24T02:54:02.574Z')]);
    db.prepare(`UPDATE projects SET last_activity_at = '2026-10-24T02:54:02.574Z'`).run();
    expect(scan([session('codex-cli://a', '2026-04-28T11:24:39.899Z', '2026-04-28T11:48:31.584Z')])).toMatchObject({ inserted_sessions: 0 });
    expect(db.prepare('SELECT end_time e FROM sessions').get()).toEqual({ e: '2026-04-28T11:48:31.584Z' });
    expect(lastActivity()).toBe('2026-04-28T11:48:31.584Z');
  });

  it('keeps the stored date of a project without sessions', () => {
    db.prepare(`UPDATE projects SET last_activity_at = '2026-06-01T00:00:00.000Z'`).run();
    scan([]);
    expect(lastActivity()).toBe('2026-06-01T00:00:00.000Z');
  });
});
