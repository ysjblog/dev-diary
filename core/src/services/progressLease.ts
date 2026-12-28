import type { DB } from '../db/index.js';

// Released rows are retained so a later claim cannot reuse a stale generation.
export function claimProgressLease(db: DB, projectId: number, owner: string, ttlMs: number, now: Date): { generation: number } | null {
  const at = now.toISOString();
  const expires = new Date(now.getTime() + ttlMs).toISOString();
  return (db.prepare(`INSERT INTO progress_leases (project_id, owner, generation, expires_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(project_id) DO UPDATE SET owner = excluded.owner,
      generation = progress_leases.generation + 1, expires_at = excluded.expires_at
    WHERE progress_leases.expires_at <= ? RETURNING generation`)
    .get(projectId, owner, expires, at) as { generation: number } | undefined) ?? null;
}

export function holdsProgressLease(db: DB, projectId: number, owner: string, generation: number, now: Date): boolean {
  return Boolean(db.prepare('SELECT 1 FROM progress_leases WHERE project_id = ? AND owner = ? AND generation = ? AND expires_at > ?')
    .get(projectId, owner, generation, now.toISOString()));
}

export function assertProgressLease(db: DB, projectId: number, owner: string, generation: number, now: Date): void {
  if (!holdsProgressLease(db, projectId, owner, generation, now)) throw new Error('progress_lease_lost');
}

export function renewProgressLease(db: DB, projectId: number, owner: string, generation: number, ttlMs: number, now: Date): boolean {
  return db.prepare('UPDATE progress_leases SET expires_at = ? WHERE project_id = ? AND owner = ? AND generation = ? AND expires_at > ?')
    .run(new Date(now.getTime() + ttlMs).toISOString(), projectId, owner, generation, now.toISOString()).changes === 1;
}

export function releaseProgressLease(db: DB, projectId: number, owner: string, generation: number): boolean {
  return db.prepare("UPDATE progress_leases SET expires_at = '0000-01-01T00:00:00.000Z' WHERE project_id = ? AND owner = ? AND generation = ?")
    .run(projectId, owner, generation).changes === 1;
}
