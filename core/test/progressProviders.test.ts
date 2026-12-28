import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateSettings, type AppSettings } from '../src/services/settings.js';
import { consentFingerprint, describeProgressProvider, progressAiState, saveProgressConsent } from '../src/services/progressProviders.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function settings(endpoint = 'http://127.0.0.1:11434', model = 'sample:latest'): AppSettings {
  return { default_diary_agent: 'custom-fake', agents: [], custom_agents: [{ id: 'custom-fake', display_name: 'Local', model, enabled: true, provider_kind: 'ollama', ollama: { endpoint, model } }] } as unknown as AppSettings;
}
function database() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)'); return db;
}
function binary(name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'progress-test-')); dirs.push(dir);
  const path = join(dir, name); writeFileSync(path, '#!/bin/sh\nexit 0\n'); chmodSync(path, 0o755); return path;
}
function canonical(id: string, path: string): AppSettings {
  return { default_diary_agent: id, custom_agents: [], agents: [{ id, display_name: id, enabled: true, sources: { executable: { mode: 'custom', configured_path: path }, activity_logs: { mode: 'auto', configured_data_roots: [] } } }] } as unknown as AppSettings;
}
function stored(db: Database.Database) { return (db.prepare("SELECT value FROM app_settings WHERE key = 'progress_ai'").get() as { value: string } | undefined)?.value; }

describe('progress provider consent', () => {
  it('defaults off and binds consent to endpoint and custom model', () => {
    const db = database(); try {
      let current = settings(); const loadSettings = () => current; const provider = describeProgressProvider(current, {})!;
      expect(progressAiState(db, { loadSettings })).toMatchObject({ enabled: false, consented: false, verified: null });
      saveProgressConsent(db, { enabled: true, agent_id: provider.agent_id, consent_fingerprint: consentFingerprint(provider) }, { loadSettings });
      expect(progressAiState(db, { loadSettings }).consented).toBe(true);
      expect(progressAiState(db, { loadSettings, verification: { fingerprint: consentFingerprint(provider), verified: true } }).verified).toBe(true);
      expect(progressAiState(db, { loadSettings, verification: { fingerprint: 'old', verified: true } }).verified).toBeNull();
      current = settings('http://localhost:11434'); expect(progressAiState(db, { loadSettings }).consented).toBe(false);
      expect(JSON.parse(stored(db)!)).toMatchObject({ enabled: false, consent_fingerprint: null, consented_at: null, tool_check: null });
      current = settings(); expect(progressAiState(db, { loadSettings })).toMatchObject({ enabled: false, consented: false });
      current = settings('http://127.0.0.1:11434', 'another:latest'); expect(progressAiState(db, { loadSettings }).consented).toBe(false);
    } finally { db.close(); }
  });
  it('rejects stale consent without writing and refuses unsupported providers', () => {
    const db = database(); try {
      let current = settings(); const loadSettings = () => current; const p = describeProgressProvider(current, {})!;
      expect(() => saveProgressConsent(db, { enabled: true, agent_id: p.agent_id, consent_fingerprint: 'stale' }, { loadSettings })).toThrowError(expect.objectContaining({ code: 'progress_consent_changed' }));
      expect(stored(db)).toBeUndefined();
      current = { ...current, custom_agents: [{ ...current.custom_agents[0]!, provider_kind: undefined }] };
      const unsupported = describeProgressProvider(current, {})!; expect(unsupported.kind).toBe('unsupported');
      expect(() => saveProgressConsent(db, { enabled: true, agent_id: unsupported.agent_id, consent_fingerprint: consentFingerprint(unsupported) }, { loadSettings })).toThrow();
      expect(stored(db)).toBeUndefined();
    } finally { db.close(); }
  });
  it('always disables, handles corrupt rows, and general settings saves leave consent alone', () => {
    const db = database(); try {
      db.prepare('INSERT INTO app_settings VALUES (?, ?, ?)').run('progress_ai', '{bad', 'now');
      expect(progressAiState(db, { loadSettings: () => settings() }).enabled).toBe(false);
      saveProgressConsent(db, { enabled: false }, { loadSettings: () => { throw new Error('must not load'); } });
      expect(JSON.parse(stored(db)!)).toMatchObject({ enabled: false }); const before = stored(db);
      updateSettings(db, { appearance: 'dark' }, { activeDbPath: '/tmp/example.sqlite', projectRoots: [] });
      expect(stored(db)).toBe(before);
      expect(() => updateSettings(db, { progress_ai: { enabled: true } }, { activeDbPath: '/tmp/example.sqlite', projectRoots: [] })).toThrow();
      expect(stored(db)).toBe(before);
    } finally { db.close(); }
  });
  it('binds provider and executable and drops old verification', () => {
    const db = database(); try {
      let current = canonical('claude-code', binary('claude')); const loadSettings = () => current; const first = describeProgressProvider(current, {})!;
      saveProgressConsent(db, { enabled: true, agent_id: first.agent_id, consent_fingerprint: consentFingerprint(first) }, { loadSettings });
      const row = JSON.parse(stored(db)!); row.tool_check = { result: true }; db.prepare('UPDATE app_settings SET value = ? WHERE key = ?').run(JSON.stringify(row), 'progress_ai');
      current = canonical('claude-code', binary('claude')); const second = describeProgressProvider(current, {})!;
      expect(consentFingerprint(second)).not.toBe(consentFingerprint(first)); expect(progressAiState(db, { loadSettings }).consented).toBe(false);
      expect(JSON.parse(stored(db)!).tool_check).toBeNull();
      saveProgressConsent(db, { enabled: true, agent_id: second.agent_id, consent_fingerprint: consentFingerprint(second) }, { loadSettings });
      expect(JSON.parse(stored(db)!).tool_check).toBeNull();
      current = canonical('codex-cli', binary('codex')); expect(progressAiState(db, { loadSettings }).consented).toBe(false);
      current = canonical('codex-cli', '/nonexistent/fake'); expect(describeProgressProvider(current, {})).toBeNull();
      current.default_diary_agent = null; expect(describeProgressProvider(current, {})).toBeNull();
    } finally { db.close(); }
  });
  it('exposes safe notice data and detects cloud and remote endpoints', () => {
    const db = database(); try {
      const secret = 'fake' + '-secret'; const current = settings(`https://name:${secret}@remote.example:444/path?key=${secret}`, 'sample:cloud');
      const provider = describeProgressProvider(current, {})!;
      expect(provider).toMatchObject({ kind: 'ollama', endpoint_origin: 'https://remote.example:444', cloud: true, remote_host: 'remote.example' });
      const state = progressAiState(db, { loadSettings: () => current });
      expect(state).toMatchObject({ provider: { fingerprint: consentFingerprint(provider) }, notes: { cloud: true, remote_host: 'remote.example', not_all_masked: true }, usable_providers: ['Local'] });
      expect(JSON.stringify(state)).not.toContain(secret);
      expect(describeProgressProvider(settings(), {})?.cloud).toBe(false);
      expect(describeProgressProvider(settings('http://localhost:11434', 'sample:cloud'), {})?.cloud).toBe(true);
    } finally { db.close(); }
  });
});
