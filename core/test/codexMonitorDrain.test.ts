import { describe,it,expect } from 'vitest';
import { createTrackedResumeTick } from '../src/services/codexMonitorDrain.js';
describe('background tick shutdown',()=>{
 it('drains the in-flight continuation before shutdown and does not run a duplicate tick',async()=>{
  let release!:()=>void;let calls=0;
  const tracked=createTrackedResumeTick(async()=>{calls++;await new Promise<void>(resolve=>{release=resolve;});});
  const first=tracked.run(); const second=tracked.run(); let drained=false;
  const done=tracked.drain().then(()=>{drained=true;});
  await Promise.resolve();expect(calls).toBe(1);expect(drained).toBe(false);
  release();await Promise.all([first,second,done]);expect(drained).toBe(true);
 });
});
