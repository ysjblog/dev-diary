import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimProgressLease, holdsProgressLease, assertProgressLease, renewProgressLease, releaseProgressLease } from '../src/services/progressLease.js';

describe('progress lease', () => {
  it('serializes connections, expires and rejects stale generations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'progress-lease-'));
    const path = join(dir, 'test.sqlite');
    const a = new Database(path), b = new Database(path);
    try {
      a.exec('CREATE TABLE progress_leases (project_id INTEGER PRIMARY KEY, owner TEXT NOT NULL, generation INTEGER NOT NULL, expires_at TEXT NOT NULL)');
      const now = new Date('2026-01-01T00:00:00.000Z');
      const later = new Date(now.getTime() + 1001);
      expect(claimProgressLease(a, 1, 'first', 1000, now)).toEqual({ generation: 1 });
      expect(claimProgressLease(b, 1, 'second', 1000, now)).toBeNull();
      expect(claimProgressLease(b, 1, 'second', 1000, later)).toEqual({ generation: 2 });
      expect(holdsProgressLease(a, 1, 'first', 1, later)).toBe(false);
      expect(() => assertProgressLease(a, 1, 'first', 1, later)).toThrow();
      expect(renewProgressLease(a, 1, 'first', 1, 1000, later)).toBe(false);
      expect(releaseProgressLease(a, 1, 'first', 1)).toBe(false);
      expect(holdsProgressLease(b, 1, 'second', 2, later)).toBe(true);
      expect(renewProgressLease(b, 1, 'second', 2, 2000, later)).toBe(true);
      const renewed = new Date(later.getTime() + 1001);
      expect(claimProgressLease(a, 1, 'third', 1000, renewed)).toBeNull();
      expect(releaseProgressLease(b, 1, 'second', 2)).toBe(true);
      expect(claimProgressLease(a, 1, 'third', 1000, later)).toEqual({ generation: 3 });
    } finally { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
