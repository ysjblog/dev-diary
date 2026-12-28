import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBackgroundDb, openDb } from '../src/db/index.js';

const tables = ['progress_turns', 'progress_items', 'progress_sources', 'progress_leases', 'progress_item_turns', 'progress_item_events', 'progress_commits', 'progress_look_back_runs', 'progress_look_backs'];
const legacySql = `
CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO schema_meta VALUES ('schema_version','11'), ('codex_desktop_resume_migration','ready');
CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
INSERT INTO app_settings VALUES ('core','{"codex_desktop_resume":{}}','t');
CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE, tracking_status TEXT NOT NULL, created_at TEXT NOT NULL, presence_status TEXT NOT NULL DEFAULT 'present', missing_check_count INTEGER NOT NULL DEFAULT 0, last_presence_check_at TEXT, linked_worktree INTEGER NOT NULL DEFAULT 0, progress_tree_clean_at TEXT);
CREATE TABLE sessions (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), agent_name TEXT NOT NULL, model TEXT NOT NULL, start_time TEXT NOT NULL, token_total INTEGER NOT NULL DEFAULT 0, token_input INTEGER NOT NULL DEFAULT 0, token_cached INTEGER NOT NULL DEFAULT 0, token_output INTEGER NOT NULL DEFAULT 0, token_reasoning INTEGER NOT NULL DEFAULT 0, source_log_ref TEXT NOT NULL UNIQUE);
CREATE TABLE kanban_cards (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, status_locked_by_user INTEGER NOT NULL DEFAULT 0, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE daily_logs (date TEXT PRIMARY KEY, global_summary_ai TEXT, fallback_report TEXT, summary_status TEXT, summary_outcome TEXT NOT NULL);
CREATE TABLE project_daily_diaries (project_id INTEGER, date TEXT, markdown TEXT, status TEXT, outcome TEXT NOT NULL, fallback_report TEXT, created_at TEXT, updated_at TEXT, PRIMARY KEY(project_id,date));
CREATE TABLE project_summaries (project_id INTEGER PRIMARY KEY, markdown_ai TEXT, summary_date TEXT);
CREATE TABLE log_file_scan_cache (agent_name TEXT, file_path TEXT, mtime_ms REAL, payload_json TEXT, updated_at TEXT, PRIMARY KEY(agent_name,file_path));
INSERT INTO projects VALUES (1,'fixture','/fixture','active','2026-01-01','present',0,NULL,0,NULL);
INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'agent','model','2026-01-01','fixture');
INSERT INTO kanban_cards VALUES (1,1,'locked','done',1,NULL,'a','b'), (2,1,'archived','todo',0,'c','d','e');
INSERT INTO daily_logs VALUES ('2026-01-01','daily',NULL,'confirmed','pending');
INSERT INTO project_daily_diaries VALUES (1,'2026-01-01','diary','confirmed','ai_generated',NULL,'a','b');
INSERT INTO project_summaries VALUES (1,'summary',NULL);
INSERT INTO log_file_scan_cache VALUES ('agent','fixture',1,'{}','a');
`;
const legacyTables = ['app_settings','projects','sessions','kanban_cards','daily_logs','project_daily_diaries','project_summaries','log_file_scan_cache'];
function fixture(path: string) { const db = new Database(path); db.exec(legacySql); db.close(); }
function snapshot(db: Database.Database) { return Object.fromEntries(legacyTables.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()])); }
function withPath(fn: (path: string) => void) { const dir = mkdtempSync(join(tmpdir(), 'progress-schema-')); try { fn(join(dir, 'test.sqlite')); } finally { rmSync(dir, { recursive: true, force: true }); } }
function present(db: Database.Database) { return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'progress_%' ORDER BY name").all().map((row: any) => row.name); }

describe('progress storage', () => {
  it('creates fresh tables and title', () => {
    const db = openDb(':memory:');
    expect(db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '14' });
    expect(present(db)).toEqual([...tables].sort());
    expect(db.prepare('PRAGMA table_info(sessions)').all()).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'title', notnull: 0 })]));
    db.close();
  });
  it('preserves legacy rows and cache across upgrade and reopening', () => withPath((path) => {
    fixture(path); const old = new Database(path); const before = snapshot(old); old.close();
    for (let i = 0; i < 2; i++) {
      const db = openDb(path);
      const after = snapshot(db); (after.sessions as any[]).forEach((row) => { expect(row.title).toBeNull(); delete row.title; expect(row.token_basis).toBe('measured'); delete row.token_basis; });
      expect(after).toEqual(before); expect(present(db)).toEqual([...tables].sort());
      expect(db.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '14' }); db.close();
    }
  }));
  it('leaves an older Kanban table definition and its rows untouched', () => withPath((path) => {
    const old = new Database(path);
    old.exec(legacySql
      .replace('status_locked_by_user INTEGER NOT NULL DEFAULT 0, archived_at TEXT, ', '')
      .replace("(1,1,'locked','done',1,NULL,'a','b'), (2,1,'archived','todo',0,'c','d','e')", "(1,1,'locked','done','a','b'), (2,1,'archived','todo','d','e')"));
    const columns = old.prepare('PRAGMA table_info(kanban_cards)').all();
    const rows = old.prepare('SELECT * FROM kanban_cards ORDER BY id').all();
    old.close();
    const db = openDb(path);
    expect(db.prepare('PRAGMA table_info(kanban_cards)').all()).toEqual(columns);
    expect(db.prepare('SELECT * FROM kanban_cards ORDER BY id').all()).toEqual(rows);
    db.close();
  }));
  it('rolls back all schema changes after an interrupted upgrade', () => withPath((path) => {
    fixture(path); const db = new Database(path);
    db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON schema_meta WHEN NEW.key='schema_version' BEGIN SELECT RAISE(ABORT,'interrupted'); END"); db.close();
    expect(() => openDb(path)).toThrow('interrupted');
    const after = new Database(path); expect(present(after)).toEqual([]);
    expect(after.prepare('PRAGMA table_info(sessions)').all()).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'title' })]));
    expect(after.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get()).toEqual({ value: '11' });
    after.exec('DROP TRIGGER interrupt'); after.close();
    const retried = openDb(path); expect(present(retried)).toEqual([...tables].sort()); retried.close();
  }));
  it('background rejects old, incomplete and newer schemas without changing bytes', () => withPath((path) => {
    fixture(path);
    const reject = () => { const before = readFileSync(path); expect(() => openBackgroundDb(path)).toThrow('background_database_requires_core_initialization'); expect(readFileSync(path)).toEqual(before); };
    reject(); const upgraded = openDb(path); upgraded.close();
    const missingTitle = new Database(path); missingTitle.exec('ALTER TABLE sessions DROP COLUMN title'); missingTitle.close(); reject();
    const repaired = openDb(path); repaired.close();
    const broken = new Database(path); broken.exec('DROP TABLE progress_sources'); broken.close(); reject();
    const newer = new Database(path); newer.prepare("UPDATE schema_meta SET value='999' WHERE key='schema_version'").run(); newer.close(); reject();
    expect(() => openDb(path)).toThrow('database_schema_newer_than_core');
  }));
  it('adds the look-back tables to a version 13 database and goes back by the documented step', () => withPath((path) => {
    fixture(path); openDb(path).close();
    const old = new Database(path);
    old.exec("DROP TABLE progress_look_backs; DROP TABLE progress_look_back_runs; UPDATE schema_meta SET value='13' WHERE key='schema_version'");
    // Version 13 corrected these counters once; going to 14 must not scale them again.
    old.exec("UPDATE sessions SET agent_name='claude-code',token_input=1000,token_cached=2000,token_output=3000,token_total=6000,token_basis='estimated'; DELETE FROM session_token_legacy");
    old.exec("INSERT INTO progress_items(id,project_id,title,next_text,grouping,auto_status,revision,created_at,updated_at) VALUES(1,1,'x','later','provider','in_progress',3,'a','b')");
    const items = old.prepare('SELECT * FROM progress_items').all(); const before = snapshot(old); old.close();
    expect(() => openBackgroundDb(path)).toThrow('background_database_requires_core_initialization');
    const db = openDb(path);
    expect(db.prepare('SELECT * FROM progress_items').all()).toEqual(items); expect(snapshot(db)).toEqual(before);
    const add = db.prepare("INSERT INTO progress_look_backs(item_id,item_revision,text_hash,checked_through,outcome,checked_at) VALUES(1,3,'h',0,?,'t')");
    expect(() => add.run('done')).toThrow(); add.run('open');
    db.exec("INSERT INTO progress_look_back_runs(date,owner,started_at) VALUES('2026-01-01','o','t')");
    db.prepare('DELETE FROM progress_items WHERE id=1').run();
    expect(db.prepare('SELECT * FROM progress_look_backs').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM session_token_legacy').all()).toEqual([]);
    db.exec("DROP TABLE progress_look_backs; DROP TABLE progress_look_back_runs; UPDATE schema_meta SET value='13' WHERE key='schema_version'");
    expect(snapshot(db)).toEqual(before); db.close();
    openDb(path).close(); openBackgroundDb(path).close();
  }));
  it('enforces uniqueness, enum, cascade and set-null relationships', () => {
    const db = openDb(':memory:');
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'p','/p','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'a','m','t','s')");
    const turn = db.prepare("INSERT INTO progress_turns (id,session_id,turn_key,origin_key,started_at,text_state,finished,edit_state,is_work) VALUES (?,1,?,?, 't','ok',1,'known',1)");
    turn.run(1,'a','origin'); expect(() => turn.run(2,'b','origin')).toThrow();
    expect(() => turn.run(2,'a','other')).toThrow();
    expect(db.prepare('SELECT models_json, efforts_json, commit_attempts_json, test_runs_json, change_ids_json FROM progress_turns').get()).toEqual({ models_json:'[]', efforts_json:'[]', commit_attempts_json:'[]', test_runs_json:'[]', change_ids_json:'[]' });
    expect(() => db.prepare('UPDATE progress_turns SET finished=2').run()).toThrow();
    const item = db.prepare("INSERT INTO progress_items (id,project_id,title,openspec_change_id,grouping,auto_status,merged_into_id,created_at,updated_at) VALUES (?,1,'x','change','user','done',?,'t','t')");
    item.run(1,null); expect(() => item.run(2,null)).toThrow(); item.run(2,1);
    expect(() => db.prepare("UPDATE progress_items SET auto_status='invalid' WHERE id=1").run()).toThrow();
    db.exec("INSERT INTO progress_sources VALUES ('source',1,1,'read',NULL,'t'); INSERT INTO progress_commits (project_id,commit_hash,subject,committed_at,turn_id,certainty) VALUES (1,'hash','subject','t',1,'certain'); INSERT INTO progress_item_turns VALUES (1,1,'user'); INSERT INTO progress_item_events (item_id,action,created_at) VALUES (1,'test','t')");
    db.prepare('DELETE FROM sessions WHERE id=1').run();
    expect(db.prepare('SELECT session_id FROM progress_sources').get()).toEqual({session_id:null});
    expect(db.prepare('SELECT turn_id FROM progress_commits').get()).toEqual({turn_id:null});
    expect(db.prepare('SELECT * FROM progress_item_turns').all()).toEqual([]);
    db.prepare('DELETE FROM projects WHERE id=1').run();
    expect(db.prepare('SELECT * FROM progress_item_events').all()).toEqual([]); expect(db.prepare('SELECT * FROM progress_commits').all()).toEqual([]); db.close();
  });
  it('backfills the certain edit time from rows whose edit records were readable', () => withPath((path) => {
    const db = openDb(path);
    db.exec("INSERT INTO projects (id,name,root_path,tracking_status,created_at) VALUES (1,'p','/p','active','t'); INSERT INTO sessions (id,project_id,agent_name,model,start_time,source_log_ref) VALUES (1,1,'a','m','t','s')");
    db.exec("ALTER TABLE progress_turns DROP COLUMN code_edited_known_at");
    const ins = db.prepare("INSERT INTO progress_turns (session_id,turn_key,started_at,reply_text,text_state,finished,edit_state,test_runs_json,code_edited_at,origin_key,is_work) VALUES (1,?,?,'r','ok',1,?,'[]',?,?,1)");
    ins.run('a', 't', 'known', '2026-01-01T00:00:00Z', 'o1'); ins.run('b', 't', 'possible', '2026-01-01T00:00:00Z', 'o2');
    db.close();
    const again = openDb(path);
    expect(again.prepare('SELECT turn_key,code_edited_known_at AS k FROM progress_turns ORDER BY id').all()).toEqual([{ turn_key: 'a', k: '2026-01-01T00:00:00Z' }, { turn_key: 'b', k: null }]);
    again.close();
  }));
  it('adds file records as unknown to stored turns and commits', () => withPath((path) => {
    const db = openDb(path);
    db.exec("ALTER TABLE progress_turns DROP COLUMN edited_files_json; ALTER TABLE progress_commits DROP COLUMN files_json; ALTER TABLE progress_commits DROP COLUMN authored_at");
    db.close();
    const again = openDb(path);
    const names = (table: string) => (again.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name);
    expect(names('progress_turns')).toContain('edited_files_json');
    expect(names('progress_commits')).toEqual(expect.arrayContaining(['files_json', 'authored_at']));
    again.close();
  }));
});
