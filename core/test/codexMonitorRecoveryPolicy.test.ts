import {describe,it,expect} from 'vitest';
import {decideMonitorRecovery} from '../src/services/codexMonitorRecoveryPolicy.js';
const base={service:'absent' as const,oldWorker:'absent' as const,dispatch:'idle' as const,workerHealthy:true,handoverPending:false,otherServicesClear:true,exhausted:false,attempts:[] as number[],now:1_000_000};
describe('ordinary monitor recovery decisions',()=>{
 it('starts only the exact absent service after safe checks',()=>{
  expect(decideMonitorRecovery(base)).toEqual({action:'bootstrap'});
  expect(decideMonitorRecovery({...base,service:'loaded'})).toEqual({action:'observe'});
  expect(decideMonitorRecovery({...base,service:'loaded',otherServicesClear:false})).toMatchObject({action:'attention',reason:'other_service_unconfirmed'});
  expect(decideMonitorRecovery({...base,service:'loaded',handoverPending:true})).toMatchObject({action:'attention',reason:'handover_in_progress'});
  expect(decideMonitorRecovery({...base,service:'loaded',workerHealthy:false})).toMatchObject({action:'attention',reason:'worker_unconfirmed'});
  expect(decideMonitorRecovery({...base,service:'unknown'})).toMatchObject({action:'attention'});
  expect(decideMonitorRecovery({...base,service:'disabled'})).toMatchObject({action:'attention'});
 });
 it('does not bootstrap if an old worker or dispatch might still be active',()=>{
  for(const state of ['alive','unknown'] as const) expect(decideMonitorRecovery({...base,oldWorker:state}).action).toBe('attention');
  for(const state of ['active','unknown'] as const) expect(decideMonitorRecovery({...base,dispatch:state}).action).toBe('attention');
 });
 it('does not reset a retry budget or tolerate time moving backwards',()=>{
  expect(decideMonitorRecovery({...base,attempts:[999_000,998_000,997_000]}).action).toBe('attention');
  expect(decideMonitorRecovery({...base,attempts:[1_000_001]}).action).toBe('attention');
  expect(decideMonitorRecovery({...base,attempts:[1,2,3]}).action).toBe('bootstrap');
  expect(decideMonitorRecovery({...base,exhausted:true,attempts:[1,2,3]})).toMatchObject({action:'attention',reason:'recovery_exhausted'});
 });
});

describe('recovery execution',()=>{
 it('records the attempt before bootstrap, rechecks and never touches unrelated services',async()=>{
  const calls:string[]=[];
  const {runMonitorRecovery}=await import('../src/services/codexMonitorRecoveryPolicy.js');
  const result=await runMonitorRecovery({...base, reserve:async()=>{calls.push('reserve');return true;}, recheck:async()=>{calls.push('recheck');return true;},bootstrap:async()=>{calls.push('bootstrap');return true;},readback:async()=>{calls.push('readback');return true;}});
  expect(result.action).toBe('recovering');expect(calls).toEqual(['reserve','recheck','bootstrap','readback']);
 });
 it('never bootstraps if state changes or reservation fails',async()=>{
  const {runMonitorRecovery}=await import('../src/services/codexMonitorRecoveryPolicy.js');let called=0;
  const f=async()=>{called++;return true;};
  expect((await runMonitorRecovery({...base,reserve:async()=>false,recheck:f,bootstrap:f,readback:f})).action).toBe('attention');
  expect((await runMonitorRecovery({...base,reserve:async()=>true,recheck:async()=>false,bootstrap:f,readback:f})).action).toBe('attention');
  expect(called).toBe(0);
 });
});
