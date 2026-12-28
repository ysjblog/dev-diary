import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { createServer } from '../src/server.js';
import { listenOnLoopback } from './support/listenOnLoopback.js';
import { readResumeHeartbeat, writeResumeHeartbeat } from '../src/services/codexResumeHeartbeat.js';
describe('resume monitoring heartbeat', () => {
  it('reports only a recent successful cycle from a live process', () => {
    const dir = mkdtempSync(join(tmpdir(), 'resume-heartbeat-'));
    try {
      expect(readResumeHeartbeat(dir, 1000000, () => true)).toBeNull();
      writeResumeHeartbeat(dir, 1000000, 123, '', ()=>'synthetic-start');
      expect(readResumeHeartbeat(dir, 1000001, () => true, '', ()=>'synthetic-start')).toBe(1000000);
      expect(readResumeHeartbeat(dir, 1180001, () => true, '', ()=>'synthetic-start')).toBeNull();
      expect(readResumeHeartbeat(dir, 999999, () => true, '', ()=>'synthetic-start')).toBeNull();
      expect(readResumeHeartbeat(dir, 1000001, () => false, '', ()=>'synthetic-start')).toBeNull();
      writeFileSync(join(dir, 'codex-resume-heartbeat.json'), '{');
      expect(readResumeHeartbeat(dir, 1000001, () => true, '', ()=>'synthetic-start')).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('rejects heartbeat from a reused pid with a different process start',()=>{
    const dir=mkdtempSync(join(tmpdir(),'resume-heartbeat-identity-'));
    try {
      writeResumeHeartbeat(dir,1000,123,':memory:',()=> 'start-one');
      expect(readResumeHeartbeat(dir,1001,()=>true,':memory:',()=> 'start-one')).toBe(1000);
      expect(readResumeHeartbeat(dir,1001,()=>true,':memory:',()=> 'start-two')).toBeNull();
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
  it('exposes fresh status through settings and stops reporting it after the process exits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'resume-heartbeat-api-'));
    const db = openDb(':memory:');
    const server = await listenOnLoopback(createServer(db, { dbPath: ':memory:', resumeHeartbeatDir: dir }));
    try {
      const address = server.address(); if (!address || typeof address === 'string') throw new Error('listen failed');
      const base = `http://127.0.0.1:${address.port}`;
      const fetchStatus = async () => (await (await fetch(`${base}/api/codex/desktop-resume`)).json() as any).codex_desktop_resume.monitor_last_tick_ms;
      expect(await fetchStatus()).toBeNull();
      const at = Date.now(); writeResumeHeartbeat(dir, at, process.pid, ':memory:');
      expect(await fetchStatus()).toBe(at);
      writeResumeHeartbeat(dir, at - 181000, process.pid, ':memory:');
      expect(await fetchStatus()).toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
      db.close(); rmSync(dir, { recursive: true, force: true });
    }
  });
});
