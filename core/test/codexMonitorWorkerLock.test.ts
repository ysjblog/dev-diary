import {spawn,type ChildProcess} from 'node:child_process';
import {describe,it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {acquireWorkerLock} from '../src/services/codexMonitorWorkerLock.js';
describe('background worker exclusion',()=>{
 it('keeps one winner when two separate processes start together',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'devdiary-worker-race-'));
  // The winner holds the lock until told to stop. A fixed hold time fails on a busy
  // computer, where the loser's 1.5 s busy timeout can take more than 4 s.
  const script=`import {acquireWorkerLock} from './src/services/codexMonitorWorkerLock.ts';try{const lock=acquireWorkerLock(process.env.FOCUSED_LOCK_DIR);process.stdout.write('acquired');process.stdin.on('end',()=>lock.close());process.stdin.resume();}catch{process.exitCode=2;process.stdin.destroy();}`;
  const children:ChildProcess[]=[];let acquired=0;
  const release=()=>{for(const child of children)child.stdin?.end();};
  const run=()=>new Promise<{code:number|null;out:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,['./node_modules/tsx/dist/cli.mjs','-e',script],{cwd:process.cwd(),env:{...process.env,FOCUSED_LOCK_DIR:dir},stdio:['pipe','pipe','pipe']});children.push(child);
    let out='';child.stdout.on('data',data=>{out+=String(data);if(String(data).includes('acquired')&&++acquired===2)release();});
    child.on('error',reject);child.on('close',code=>{release();resolve({code,out});});
  });
  try {const results=await Promise.all([run(),run()]);expect(results.filter(result=>result.code===0&&result.out==='acquired')).toHaveLength(1);expect(results.filter(result=>result.code===2)).toHaveLength(1);}finally{release();rmSync(dir,{recursive:true,force:true});}
 },30000);

 it('allows only one active worker and permits recovery after release',()=>{
  const dir=mkdtempSync(join(tmpdir(),'devdiary-worker-exclusive-'));
  try {const first=acquireWorkerLock(dir);expect(first.verify()).toBe(true);expect(()=>acquireWorkerLock(dir)).toThrow();first.close();const next=acquireWorkerLock(dir);expect(next.verify()).toBe(true);next.close();}finally{rmSync(dir,{recursive:true,force:true});}
 });
});
