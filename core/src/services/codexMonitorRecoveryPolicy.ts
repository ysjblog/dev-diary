/** Decision only: callers must hold the shared service lock and verify all inputs. */
export function decideMonitorRecovery(input:{service:'loaded'|'absent'|'disabled'|'unknown';oldWorker:'absent'|'alive'|'unknown';dispatch:'idle'|'active'|'unknown';workerHealthy:boolean;handoverPending:boolean;otherServicesClear:boolean;exhausted:boolean;attempts:number[];now:number}):{action:'observe'|'bootstrap'|'attention';reason?:string} {
 if(!Number.isSafeInteger(input.now)||input.now<0||!Array.isArray(input.attempts)||input.attempts.some(at=>!Number.isSafeInteger(at)||at<0||at>input.now))return {action:'attention',reason:'recovery_state_unknown'};
 if(!input.otherServicesClear)return {action:'attention',reason:'other_service_unconfirmed'};
 if(input.service==='loaded' && input.handoverPending)return {action:'attention',reason:'handover_in_progress'};
 if(input.service==='loaded')return input.workerHealthy ? {action:'observe'} : {action:'attention',reason:'worker_unconfirmed'};
 if(input.service==='disabled')return {action:'attention',reason:'service_disabled'};
 if(input.service!=='absent')return {action:'attention',reason:'service_identity_unknown'};
 if(input.oldWorker!=='absent')return {action:'attention',reason:'old_worker_unconfirmed'};
 if(input.dispatch!=='idle')return {action:'attention',reason:'dispatch_in_progress'};
 if(input.exhausted||input.attempts.filter(at=>input.now-at<=600_000).length>=3)return {action:'attention',reason:'recovery_exhausted'};
 return {action:'bootstrap'};
}

type RecoveryInput=Parameters<typeof decideMonitorRecovery>[0];
type RecoveryActions={reserve:()=>Promise<boolean>;recheck:()=>Promise<boolean>;bootstrap:()=>Promise<boolean>;readback:()=>Promise<boolean>};
export async function runMonitorRecovery(input:RecoveryInput & RecoveryActions):Promise<ReturnType<typeof decideMonitorRecovery>|{action:'recovering'}> {
 const decision=decideMonitorRecovery(input);if(decision.action!=='bootstrap')return decision;
 try {
  if(!await input.reserve())return {action:'attention',reason:'recovery_state_unknown'};
  if(!await input.recheck())return {action:'attention',reason:'service_identity_unknown'};
  if(!await input.bootstrap())return {action:'attention',reason:'recovery_failed'};
  if(!await input.readback())return {action:'attention',reason:'recovery_failed'};
  return {action:'recovering'};
 } catch {return {action:'attention',reason:'recovery_failed'};}
}
