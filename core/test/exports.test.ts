import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { createServer } from '../src/server.js';
import { buildRedactedBackupExport } from '../src/services/exports.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

async function closeServer(server: ReturnType<ReturnType<typeof createServer>['listen']>): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

describe('Export and backup', () => {
  describe('function 邏輯', () => {
    it('Backup token usage is grouped by the Asia/Taipei calendar day', () => {
      const db = openDb(':memory:');
      seedDatabase(db, { today: '2026-08-05' });
      db.exec(`DELETE FROM sessions; DELETE FROM token_usage;`);
      const insert = db.prepare(
        `INSERT INTO sessions (project_id, agent_name, model, start_time, token_total, source_log_ref)
         VALUES (1, 'codex-cli', 'gpt-5-codex', ?, ?, ?)`,
      );
      insert.run('2026-08-04T16:30:00.000Z', 100, 'test://export/taipei/1');
      insert.run('2026-08-05T15:59:59.000Z', 200, 'test://export/taipei/2');
      insert.run('2026-08-05T16:00:00.000Z', 300, 'test://export/taipei/3');

      const backup = buildRedactedBackupExport(db, { includeComments: false, redactSensitiveValues: true });

      expect(backup.token_usage.map((item) => [item.date, item.token_total])).toEqual([
        ['2026-08-05', 300],
        ['2026-08-06', 300],
      ]);
    });

    it('Backup keeps stored diary and project summary rows after the diary feature was removed', () => {
      const db = openDb(':memory:');
      seedDatabase(db, { today: '2026-06-30' });
      db.prepare(
        `INSERT INTO project_daily_diaries
         (project_id, date, markdown, status, fallback_report, created_at, updated_at)
         VALUES (1, '2026-06-30', '## confirmed diary', 'confirmed', NULL, ?, ?)`,
      ).run('2026-06-30T01:00:00.000Z', '2026-06-30T01:00:00.000Z');
      db.prepare(`INSERT INTO project_summaries (project_id, markdown_ai, markdown_user, summary_date) VALUES (1, '## AI', '## User', '2026-06-30')`).run();

      const backup = buildRedactedBackupExport(db, { includeComments: false, redactSensitiveValues: true });

      expect(backup.project_daily_diaries).toEqual(expect.arrayContaining([
        expect.objectContaining({ project_id: 1, date: '2026-06-30', markdown: '## confirmed diary', status: 'confirmed', outcome: 'confirmed' }),
      ]));
      expect(backup.project_summaries).toEqual(expect.arrayContaining([
        expect.objectContaining({ project_id: 1, markdown_ai: '## AI', markdown_user: '## User', summary_date: '2026-06-30' }),
      ]));
    });

    it('Backup export redacts secret-like values and source refs', () => {
      const db = openDb(':memory:');
      seedDatabase(db, { today: '2026-06-30' });
      db.prepare(`UPDATE daily_logs SET global_summary_user = ? WHERE date = ?`).run(
        'Deploy used password=super-secret and token sk-1234567890abcdef.',
        '2026-06-30',
      );
      db.prepare(
        `INSERT INTO comments (project_id, content, tags, pinned, created_at, updated_at)
         VALUES (1, ?, '[]', 0, '2026-06-30T10:00:00Z', '2026-06-30T10:00:00Z')`,
      ).run('API key is ghp_1234567890abcdef and source_log_ref=claude-code:///secret/path');

      const serialized = JSON.stringify(buildRedactedBackupExport(db, { includeComments: true, redactSensitiveValues: true }));

      expect(serialized).toContain('[redacted-secret]');
      expect(serialized).not.toContain('super-secret');
      expect(serialized).not.toContain('sk-1234567890abcdef');
      expect(serialized).not.toContain('ghp_1234567890abcdef');
      expect(serialized).not.toContain('claude-code:///secret/path');
    });

    it('Comments are opt-in', () => {
      const db = openDb(':memory:');
      seedDatabase(db, { today: '2026-06-30' });
      db.prepare(
        `INSERT INTO comments (project_id, content, tags, pinned, created_at, updated_at)
         VALUES (1, 'Export-only comment', '[]', 0, '2026-06-30T10:00:00Z', '2026-06-30T10:00:00Z')`,
      ).run();

      const disabled = buildRedactedBackupExport(db, { includeComments: false, redactSensitiveValues: true });
      const enabled = buildRedactedBackupExport(db, { includeComments: true, redactSensitiveValues: true });

      expect(JSON.stringify(disabled)).not.toContain('Export-only comment');
      expect(JSON.stringify(enabled)).toContain('Export-only comment');
    });

    it('Backup endpoint data is structured and redacted', () => {
      const db = openDb(':memory:');
      seedDatabase(db, { today: '2026-06-30' });
      db.prepare(
        `INSERT INTO project_docs (project_id, name, content, updated_at)
         VALUES (1, 'secret.md', 'private_key=-----BEGIN PRIVATE KEY-----', '2026-06-30T00:00:00Z')`,
      ).run();

      const bundle = buildRedactedBackupExport(db, {
        includeComments: true,
        redactSensitiveValues: true,
      });
      const serialized = JSON.stringify(bundle);

      expect(bundle.metadata.kind).toBe('devdiary-redacted-backup');
      expect(bundle.projects.length).toBeGreaterThan(0);
      expect(bundle.sessions.length).toBeGreaterThan(0);
      expect(bundle.sessions[0]).not.toHaveProperty('source_log_ref');
      expect(bundle.token_usage.length).toBeGreaterThan(0);
      expect(bundle.daily_logs.length).toBeGreaterThan(0);
      expect(bundle.project_docs.length).toBeGreaterThan(0);
      expect(serialized).toContain('[redacted-secret]');
      expect(serialized).not.toContain('-----BEGIN PRIVATE KEY-----');
    });
  });

  describe('Mock API', () => {
    it('Backup endpoint returns redacted structured JSON', async () => {
      const db = openDb(':memory:');
      seedDatabase(db, { today: '2026-06-30' });
      const app = createServer(db, { dbPath: ':memory:', projectRoots: [] });
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const res = await fetch(`http://127.0.0.1:${address.port}/api/exports/backup`);
        const body = (await res.json()) as { metadata: { kind: string }; sessions: Array<Record<string, unknown>> };

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(res.headers.get('content-disposition')).toContain('devdiary-backup-redacted');
        expect(body.metadata.kind).toBe('devdiary-redacted-backup');
        expect(body.sessions[0]).not.toHaveProperty('source_log_ref');
      } finally {
        await closeServer(server);
        db.close();
      }
    });

  });
});
