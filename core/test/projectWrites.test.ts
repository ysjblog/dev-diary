import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { createServer } from '../src/server.js';
import { isSqliteBusyError } from '../src/server.js';
import {
  ProjectWriteNotFoundError,
  ProjectWriteValidationError,
  addProjectComment,
  deleteProjectComment,
  updateProjectComment,
} from '../src/services/projectWrites.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';

const TODAY = '2026-06-28';
const roots: string[] = [];

function freshDb(): DB {
  const db = openDb(':memory:');
  seedDatabase(db, { today: TODAY, days: 15, seed: 1337 });
  return db;
}

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'devdiary-writes-'));
  roots.push(root);
  return root;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initRepoProject(db: DB): string {
  const root = tempRoot();
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'main']);
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['-c', 'user.name=DevDiary Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Initial commit']);
  db.prepare(`UPDATE projects SET root_path = ?, git_repo_detected = 1, git_branch = 'main' WHERE id = 1`).run(repo);
  return repo;
}


function firstCommentId(db: DB, projectId: number): number {
  const row = db.prepare(`SELECT id FROM comments WHERE project_id = ? ORDER BY id LIMIT 1`).get(projectId) as { id: number };
  return row.id;
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('Projects Workspace write paths', () => {
  let db: DB;

  beforeEach(() => {
    db = freshDb();
  });

  describe('function 邏輯', () => {
    it('SQLite busy/locked 只辨識明確 SQLite error code，避免把其他 500 誤當可重試', () => {
      expect(isSqliteBusyError({ code: 'SQLITE_BUSY' })).toBe(true);
      expect(isSqliteBusyError({ code: 'SQLITE_LOCKED' })).toBe(true);
      expect(isSqliteBusyError({ code: 'ECONNRESET' })).toBe(false);
      expect(isSqliteBusyError(new Error('database is locked'))).toBe(false);
    });
    it('新增 comment 會保留 Markdown source 並正規化 tags，且持久化到 selected project', () => {
      const content = '# ship it\n\n    const ready = true;\n';
      const detail = addProjectComment(db, 1, { content, tags: [' Bug ', '', 'Feature'] }, TODAY);
      const created = detail.comments.find((c) => c.content === content)!;

      expect(created.tags).toEqual(['Bug', 'Feature']);
      expect(created.pinned).toBe(false);
      const row = db.prepare(`SELECT project_id, content, tags FROM comments WHERE id = ?`).get(created.id) as {
        project_id: number;
        content: string;
        tags: string;
      };
      expect(row.project_id).toBe(1);
      expect(row.content).toBe(content);
      expect(JSON.parse(row.tags)).toEqual(['Bug', 'Feature']);
    });

    it('空 comment、過長 comment、畸形 tags 會回 validation error 且不寫 DB', () => {
      const before = (db.prepare(`SELECT COUNT(*) AS c FROM comments WHERE project_id = 1`).get() as { c: number }).c;

      expect(() => addProjectComment(db, 1, { content: '   ', tags: [] }, TODAY)).toThrow(ProjectWriteValidationError);
      expect(() => addProjectComment(db, 1, { content: 'x'.repeat(5001), tags: [] }, TODAY)).toThrow(
        ProjectWriteValidationError,
      );
      expect(() => addProjectComment(db, 1, { content: 'ok', tags: 'Bug' }, TODAY)).toThrow(ProjectWriteValidationError);

      const after = (db.prepare(`SELECT COUNT(*) AS c FROM comments WHERE project_id = 1`).get() as { c: number }).c;
      expect(after).toBe(before);
    });

    it('comment pin toggle 只能更新同 project comment', () => {
      const commentId = firstCommentId(db, 1);
      const before = (db.prepare(`SELECT content FROM comments WHERE id = ?`).get(commentId) as { content: string }).content;

      const detail = updateProjectComment(db, 1, commentId, { pinned: true }, TODAY);
      expect(detail.comments[0]!.id).toBe(commentId);
      expect(detail.comments[0]!.pinned).toBe(true);
      expect(detail.comments[0]!.content).toBe(before);

      expect(() => updateProjectComment(db, 2, commentId, { pinned: false }, TODAY)).toThrow(ProjectWriteNotFoundError);
      const row = db.prepare(`SELECT pinned FROM comments WHERE id = ?`).get(commentId) as { pinned: number };
      expect(row.pinned).toBe(1);
    });

    it('comment edit persists exact Markdown source and preserves tags, pin, and created_at', () => {
      const commentId = firstCommentId(db, 1);
      db.prepare(`UPDATE comments SET pinned = 1 WHERE id = ?`).run(commentId);
      const before = db.prepare(`SELECT content, tags, pinned, created_at, updated_at FROM comments WHERE id = ?`).get(commentId) as {
        content: string;
        tags: string;
        pinned: number;
        created_at: string;
        updated_at: string;
      };
      const markdown = '## Edited memo\n\n    const preserved = true;\n\n  keep two spaces  \n';

      const detail = updateProjectComment(db, 1, commentId, { content: markdown }, TODAY);
      const updated = detail.comments.find((comment) => comment.id === commentId)!;
      const row = db.prepare(`SELECT content, tags, pinned, created_at, updated_at FROM comments WHERE id = ?`).get(commentId) as typeof before;

      expect(updated.content).toBe(markdown);
      expect(updated.updated_at).toBe(row.updated_at);
      expect(row.content).toBe(markdown);
      expect(row.tags).toBe(before.tags);
      expect(row.pinned).toBe(1);
      expect(row.created_at).toBe(before.created_at);
      expect(row.updated_at).not.toBe(before.updated_at);
    });

    it('empty, non-string, over-limit, or cross-project comment edits do not mutate the row', () => {
      const commentId = firstCommentId(db, 1);
      const before = db.prepare(`SELECT content, pinned, created_at, updated_at FROM comments WHERE id = ?`).get(commentId) as {
        content: string;
        pinned: number;
        created_at: string;
        updated_at: string;
      };

      expect(() => updateProjectComment(db, 1, commentId, { content: '  \n\t' }, TODAY)).toThrow(ProjectWriteValidationError);
      expect(() => updateProjectComment(db, 1, commentId, { content: 42 }, TODAY)).toThrow(ProjectWriteValidationError);
      expect(() => updateProjectComment(db, 1, commentId, { content: 'x'.repeat(5001) }, TODAY)).toThrow(
        ProjectWriteValidationError,
      );
      expect(() => updateProjectComment(db, 2, commentId, { content: 'cross-project edit' }, TODAY)).toThrow(
        ProjectWriteNotFoundError,
      );

      const after = db.prepare(`SELECT content, pinned, created_at, updated_at FROM comments WHERE id = ?`).get(commentId) as typeof before;
      expect(after).toEqual(before);
    });

    it('delete comment 只刪 selected project comment', () => {
      const commentId = firstCommentId(db, 1);

      const detail = deleteProjectComment(db, 1, commentId, TODAY);
      expect(detail.comments.some((c) => c.id === commentId)).toBe(false);

      const otherCommentId = firstCommentId(db, 1);
      expect(() => deleteProjectComment(db, 2, otherCommentId, TODAY)).toThrow(ProjectWriteNotFoundError);
      const row = db.prepare(`SELECT COUNT(*) AS c FROM comments WHERE id = ?`).get(otherCommentId) as { c: number };
      expect(row.c).toBe(1);
    });

    it('write paths 不讀寫 project folder、不執行 shell、不改 Git state', () => {
      const repo = initRepoProject(db);
      const beforeFiles = readdirSync(repo).sort();
      const beforeHead = readFileSync(join(repo, '.git', 'HEAD'), 'utf8');
      const beforeStatus = git(repo, ['status', '--porcelain=v1']);

      addProjectComment(db, 1, { content: 'Local app note', tags: ['Info'] }, TODAY);
      const id = firstCommentId(db, 1);
      updateProjectComment(db, 1, id, { pinned: true }, TODAY);
      deleteProjectComment(db, 1, id, TODAY);

      expect(readdirSync(repo).sort()).toEqual(beforeFiles);
      expect(readFileSync(join(repo, '.git', 'HEAD'), 'utf8')).toBe(beforeHead);
      expect(git(repo, ['status', '--porcelain=v1'])).toBe(beforeStatus);
    });
  });

  describe('Mock API', () => {
    it('CORS preflight allows PATCH on workspace comment endpoints', async () => {
      const app = createServer(db);
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const preflight = await fetch(`${base}/api/projects/1/comments/1`, {
          method: 'OPTIONS',
          headers: {
            origin: 'tauri://localhost',
            'access-control-request-method': 'PATCH',
            'access-control-request-headers': 'content-type',
          },
        });

        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-methods')).toContain('PATCH');
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });

    it('GET /api/projects/:id 支援 Workspace range query，invalid range 回 400', async () => {
      const app = createServer(db);
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const ok = await fetch(`${base}/api/projects/1?range=custom&start=${TODAY}&end=${TODAY}`);
        expect(ok.status).toBe(200);
        const body = (await ok.json()) as {
          range_key: string;
          start_date: string;
          end_date: string;
          metric_strip: { range_session_count: number };
          sessions: Array<{ start_time: string }>;
        };
        expect(body.range_key).toBe('custom');
        expect(body.start_date).toBe(TODAY);
        expect(body.end_date).toBe(TODAY);
        expect(body.sessions.every((s) => {
          const instant = new Date(s.start_time);
          return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(instant) === TODAY;
        })).toBe(true);
        expect(body.metric_strip.range_session_count).toBe(body.sessions.length);

        const invalidRange = await fetch(`${base}/api/projects/1?range=blocked`);
        expect(invalidRange.status).toBe(400);

        const invalidDate = await fetch(`${base}/api/projects/1?range=custom&start=2026/06/01&end=2026-06-10`);
        expect(invalidDate.status).toBe(400);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });

    it('Workspace write endpoints 保留 range query 回傳刷新後的 ranged ProjectDetailSnapshot', async () => {
      const app = createServer(db);
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const created = await fetch(`${base}/api/projects/1/comments?range=custom&start=${TODAY}&end=${TODAY}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: 'Range-preserving comment', tags: ['Feature'] }),
        });
        expect(created.status).toBe(201);
        const body = (await created.json()) as {
          range_key: string;
          start_date: string;
          end_date: string;
          token_detail: { rows: Array<{ date: string }> };
        };
        expect(body.range_key).toBe('custom');
        expect(body.start_date).toBe(TODAY);
        expect(body.end_date).toBe(TODAY);
        expect(body.token_detail.rows.every((row) => row.date === TODAY)).toBe(true);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });

    it('Workspace write endpoints 會回傳刷新後 ProjectDetailSnapshot', async () => {
      const app = createServer(db);
      const server = await listenOnLoopback(app);
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('test server failed to listen');
        const base = `http://127.0.0.1:${address.port}`;

        const created = await fetch(`${base}/api/projects/1/comments`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: 'API comment', tags: ['Feature'] }),
        });
        expect(created.status).toBe(201);
        const createdBody = (await created.json()) as { comments: Array<{ id: number; content: string }> };
        const apiComment = createdBody.comments.find((c) => c.content === 'API comment')!;
        expect(apiComment.content).toBe('API comment');
        const commentId = apiComment.id;

        const pinned = await fetch(`${base}/api/projects/1/comments/${commentId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pinned: true }),
        });
        expect(pinned.status).toBe(200);

        const markdown = '## API edit\n\n    const preserved = true;\n';
        const edited = await fetch(`${base}/api/projects/1/comments/${commentId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: markdown }),
        });
        expect(edited.status).toBe(200);
        const editedBody = (await edited.json()) as {
          comments: Array<{ id: number; content: string; pinned: boolean; updated_at: string }>;
        };
        const updatedComment = editedBody.comments.find((comment) => comment.id === commentId)!;
        expect(updatedComment.content).toBe(markdown);
        expect(updatedComment.pinned).toBe(true);
        expect(updatedComment.updated_at).toBeTruthy();

        const deleted = await fetch(`${base}/api/projects/1/comments/${commentId}`, { method: 'DELETE' });
        expect(deleted.status).toBe(200);
        const deletedBody = (await deleted.json()) as { comments: Array<{ id: number }> };
        expect(deletedBody.comments.some((c) => c.id === commentId)).toBe(false);

        const invalidId = await fetch(`${base}/api/projects/abc/comments`, { method: 'POST' });
        expect(invalidId.status).toBe(400);

      } finally {
        await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      }
    });
  });
});
