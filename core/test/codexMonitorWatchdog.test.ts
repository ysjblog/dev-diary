import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,it,expect} from 'vitest';
import {sourceMatches,workerProcessMatches,staleLockCanBeRecovered,otherBackgroundLabels,watchdogHeartbeatRecent,parseRetryState} from '../src/monitorWatchdog.js';
describe('watchdog service identity',()=>{
 it('requires the exact registered source rather than a matching label',()=>{
  expect(sourceMatches('path = /app/managed.plist\n','/app/managed.plist')).toBe(true);
  expect(sourceMatches('path = /other/managed.plist\n','/app/managed.plist')).toBe(false);
  expect(sourceMatches('path = /app/managed.plist\npath = /other','/app/managed.plist')).toBe(false);
 });
 it('requires the actual background worker to be a child of the loaded service',()=>{
  const row=' 501 6456 /Applications/DevDiary.app/node/bin/node --import loader src/backgroundRunner.ts run\n';
  expect(workerProcessMatches(row,501,'6456')).toBe(true);
  expect(workerProcessMatches(row,501,'9999')).toBe(false);
  expect(workerProcessMatches(row,502,'6456')).toBe(false);
  expect(workerProcessMatches(row.replace('src/backgroundRunner.ts','src/index.ts'),501,'6456')).toBe(false);
 });
});

it('allows only a demonstrably dead legacy lock owner',()=>{
 const dir=mkdtempSync(join(tmpdir(),'devdiary-watchdog-lock-'));
 try {
  expect(staleLockCanBeRecovered(dir,()=> 'absent')).toBe(true);
  mkdirSync(join(dir,'background-runner.lock'));writeFileSync(join(dir,'background-runner.lock/pid'),'123');
  expect(staleLockCanBeRecovered(dir,()=> 'absent')).toBe(true);
  expect(staleLockCanBeRecovered(dir,()=> 'alive')).toBe(false);
  expect(staleLockCanBeRecovered(dir,()=> 'unknown')).toBe(false);
  writeFileSync(join(dir,'background-runner.lock/pid'),'invalid');expect(staleLockCanBeRecovered(dir,()=> 'absent')).toBe(false);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

it('discovers any other loaded DevDiary background label',()=>{
 const list='PID Status Label\n123 0 com.ysjblog.devdiary.background\n456 0 com.example.devdiary.background\n- 0 com.other.application\n';
 expect(otherBackgroundLabels(list,'com.ysjblog.devdiary.background')).toEqual(['com.example.devdiary.background']);
});

it('treats an overdue worker heartbeat as unconfirmed',()=>{
 expect(watchdogHeartbeatRecent(1000,76000)).toBe(true);
 expect(watchdogHeartbeatRecent(1000,76001)).toBe(false);
 expect(watchdogHeartbeatRecent(1001,1000)).toBe(false);
 expect(watchdogHeartbeatRecent(null,1000)).toBe(false);
});

it('retains exhaustion even after the time window passes',()=>{
 expect(parseRetryState({version:1,attempts:[1,2,3],exhausted:true},1_000_000)).toEqual({attempts:[],exhausted:true});
 expect(parseRetryState({version:1,attempts:[1001],exhausted:false},1000)).toBeNull();
 expect(parseRetryState({version:1,attempts:[]},1000)).toBeNull();
});
