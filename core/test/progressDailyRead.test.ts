import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import { runBackgroundCycle } from '../src/services/backgroundRunner.js';
import { updateSettings } from '../src/services/settings.js';
import type { ScanProvider } from '../src/services/scans.js';

const NOW = new Date('2026-12-24T04:00:00.000Z');
const runtime = () => ({ activeDbPath: ':memory:', projectRoots: [] as string[] });
const provider = { scan: () => ({ projects: [], sessions: [], warnings: [] }) } as unknown as ScanProvider;
let db: DB, root: string;

beforeEach(() => {
  db = openDb(':memory:');
  root = mkdtempSync(join(tmpdir(), 'devdiary-daily-read-'));
  mkdirSync(join(root, 'projects', 'p'), { recursive: true });
  writeFileSync(join(root, 'projects', 'p', 'a.jsonl'), '');
  updateSettings(db, { default_diary_agent: null, daily_scheduler: { enabled: false, run_time_local: '23:40' } }, runtime());
});
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

const seedLastRead = (hoursAgo: number) => db.prepare("INSERT INTO progress_sources (source_key,mtime,session_id,state,reason,read_at) VALUES ('old',1,NULL,'read','[]',?)")
  .run(new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString());
const cycle = () => runBackgroundCycle(db, runtime, { now: NOW, scanProvider: provider, progressReaderRoots: { claudeRoots: [root], codexRoots: [] } });
const transcriptsRead = () => (db.prepare("SELECT COUNT(*) AS n FROM progress_sources WHERE source_key <> 'old'").get() as { n: number }).n;

describe('background progress reading is daily', () => {
  it('an hourly scan leaves progress alone when it was read within the last day', async () => {
    seedLastRead(1);
    expect((await cycle()).scan?.status).toBe('success');
    expect(transcriptsRead()).toBe(0);
  });
  it('waits for the nightly run instead of reading just before it', async () => {
    seedLastRead(24.5);
    await cycle();
    expect(transcriptsRead()).toBe(0);
  });
  it('catches up when no run has read progress for over a day', async () => {
    seedLastRead(27);
    expect((await cycle()).scan?.status).toBe('success');
    expect(transcriptsRead()).toBe(1);
  });
  it('reads on the first cycle of a new installation', async () => {
    await cycle();
    expect(transcriptsRead()).toBe(1);
  });
});
