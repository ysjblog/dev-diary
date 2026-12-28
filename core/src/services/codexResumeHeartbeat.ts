import { processStart } from './codexTargetMonitoring.js';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
export const RESUME_HEARTBEAT_MAX_AGE_MS = 180_000;
const dbDigest = (db: string) => createHash('sha256').update(db).digest('hex');
const filename = 'codex-resume-heartbeat.json';
export function writeResumeHeartbeat(dir: string, at = Date.now(), pid = process.pid, db = '', identify:(pid:number)=>string|null=processStart): void {
  const start=identify(pid);if(!start)throw new Error('monitor_process_identity_unavailable');
  const temp = join(dir, `.codex-resume-heartbeat.${randomBytes(16).toString('hex')}.tmp`);
  writeFileSync(temp, JSON.stringify({ version: 2, at, pid, db: dbDigest(db), start: dbDigest(start) }), { mode: 0o600, flag: 'wx' });
  renameSync(temp, join(dir, filename));
}
export function readResumeHeartbeat(dir: string, now = Date.now(), alive: (pid: number) => boolean = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
}, db = '', identify:(pid:number)=>string|null=processStart): number | null {
  try {
    const h = JSON.parse(readFileSync(join(dir, filename), 'utf8'));
    if (h.version !== 2 || h.db !== dbDigest(db) || !Number.isSafeInteger(h.at) || !Number.isSafeInteger(h.pid) || h.pid <= 0 || h.at > now || now - h.at > RESUME_HEARTBEAT_MAX_AGE_MS || !alive(h.pid)) return null;
    const start=identify(h.pid);if(!start||h.start!==dbDigest(start))return null;
    return h.at;
  } catch { return null; }
}
