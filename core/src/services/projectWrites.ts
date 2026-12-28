import type { DB } from '../db/index.js';
import type { ProjectDetailSnapshot } from '../domain/types.js';
import { getProjectDetail, type ProjectDetailQuery } from './projects.js';

const MAX_COMMENT_LENGTH = 5000;
const MAX_TAG_LENGTH = 32;
const MAX_TAGS = 5;

export class ProjectWriteValidationError extends Error {
  code = 'invalid_body';
  constructor(message: string) {
    super(message);
    this.name = 'ProjectWriteValidationError';
  }
}

export class ProjectWriteNotFoundError extends Error {
  code = 'not_found';
  constructor(message: string) {
    super(message);
    this.name = 'ProjectWriteNotFoundError';
  }
}

function nowISO(): string {
  return new Date().toISOString();
}

function ensureProject(db: DB, projectId: number): void {
  const row = db.prepare(`SELECT id FROM projects WHERE id = ? AND ignored = 0 AND presence_status = 'present'`).get(projectId);
  if (!row) throw new ProjectWriteNotFoundError(`project ${projectId} not found`);
}

function requireSnapshot(db: DB, projectId: number, today: string, query: ProjectDetailQuery = {}): ProjectDetailSnapshot {
  const snapshot = getProjectDetail(db, projectId, today, query);
  if (!snapshot) throw new ProjectWriteNotFoundError(`project ${projectId} not found`);
  return snapshot;
}

function validateCommentContent(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ProjectWriteValidationError('content must be a string');
  }
  if (!value.trim()) {
    throw new ProjectWriteValidationError('content cannot be empty');
  }
  if (value.length > MAX_COMMENT_LENGTH) {
    throw new ProjectWriteValidationError('content is too long');
  }
  return value;
}

function normalizeTags(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw new ProjectWriteValidationError('tags must be an array');
  }
  const tags: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw new ProjectWriteValidationError('tags must contain strings only');
    }
    const tag = raw.trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) {
      throw new ProjectWriteValidationError('tag is too long');
    }
    if (!tags.includes(tag)) tags.push(tag);
    if (tags.length > MAX_TAGS) {
      throw new ProjectWriteValidationError(`tags cannot exceed ${MAX_TAGS}`);
    }
  }
  return tags;
}

function assertCommentBelongsToProject(db: DB, projectId: number, commentId: number): void {
  const row = db.prepare(`SELECT id FROM comments WHERE id = ? AND project_id = ?`).get(commentId, projectId);
  if (!row) throw new ProjectWriteNotFoundError(`comment ${commentId} not found`);
}

export function addProjectComment(
  db: DB,
  projectId: number,
  input: { content?: unknown; tags?: unknown },
  today: string,
  query: ProjectDetailQuery = {},
): ProjectDetailSnapshot {
  const content = validateCommentContent(input?.content);
  const tags = normalizeTags(input?.tags);
  const ts = nowISO();
  db.transaction(() => {
    ensureProject(db, projectId);
    db.prepare(
      `INSERT INTO comments (project_id, content, tags, pinned, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`,
    ).run(projectId, content, JSON.stringify(tags), ts, ts);
  })();
  return requireSnapshot(db, projectId, today, query);
}

export function updateProjectComment(
  db: DB,
  projectId: number,
  commentId: number,
  input: Record<string, unknown>,
  today: string,
  query: ProjectDetailQuery = {},
): ProjectDetailSnapshot {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ProjectWriteValidationError('comment patch must be an object');
  }
  const keys = Object.keys(input);
  if (keys.length === 0 || keys.some((key) => key !== 'content' && key !== 'pinned')) {
    throw new ProjectWriteValidationError('comment patch must contain content and/or pinned only');
  }
  const hasContent = Object.prototype.hasOwnProperty.call(input, 'content');
  const hasPinned = Object.prototype.hasOwnProperty.call(input, 'pinned');
  const content = hasContent ? validateCommentContent(input.content) : undefined;
  if (hasPinned && typeof input.pinned !== 'boolean') {
    throw new ProjectWriteValidationError('pinned must be a boolean');
  }
  db.transaction(() => {
    ensureProject(db, projectId);
    assertCommentBelongsToProject(db, projectId, commentId);
    const updatedAt = nowISO();
    if (hasContent && hasPinned) {
      db.prepare(`UPDATE comments SET content = ?, pinned = ?, updated_at = ? WHERE id = ? AND project_id = ?`).run(
        content,
        input.pinned ? 1 : 0,
        updatedAt,
        commentId,
        projectId,
      );
    } else if (hasContent) {
      db.prepare(`UPDATE comments SET content = ?, updated_at = ? WHERE id = ? AND project_id = ?`).run(
        content,
        updatedAt,
        commentId,
        projectId,
      );
    } else {
      db.prepare(`UPDATE comments SET pinned = ?, updated_at = ? WHERE id = ? AND project_id = ?`).run(
        input.pinned ? 1 : 0,
        updatedAt,
        commentId,
        projectId,
      );
    }
  })();
  return requireSnapshot(db, projectId, today, query);
}

export function deleteProjectComment(
  db: DB,
  projectId: number,
  commentId: number,
  today: string,
  query: ProjectDetailQuery = {},
): ProjectDetailSnapshot {
  db.transaction(() => {
    ensureProject(db, projectId);
    assertCommentBelongsToProject(db, projectId, commentId);
    db.prepare(`DELETE FROM comments WHERE id = ? AND project_id = ?`).run(commentId, projectId);
  })();
  return requireSnapshot(db, projectId, today, query);
}
