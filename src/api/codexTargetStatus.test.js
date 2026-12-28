import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetStatusLabel, invalidateMonitorChecks, watchdogStatusLabel, isRecentWorkerHeartbeat, requestMonitorRecovery } from './codexTargetStatus.js';
const fmt=(n)=>String(n);
test('target status requires recent matching check, not only a global heartbeat',()=>{
 const target={enabled:true,state:'watching',monitor_check:null};
 assert.equal(targetStatusLabel(target,true,fmt,1000),'正在確認此任務的背景監看');
 assert.equal(targetStatusLabel({...target,monitor_check:{status:'success',checked_at_ms:900}},true,fmt,1000,true,true),'背景服務交接中，此任務暫停監看');
 assert.equal(targetStatusLabel(target,true,fmt,1000,false),'背景服務未連線，尚未確認此任務');
 assert.equal(targetStatusLabel({...target,monitor_check:{status:'success',checked_at_ms:900}},true,fmt,1000),'最近確認監看：900');
 assert.equal(targetStatusLabel({...target,monitor_check:{status:'success',checked_at_ms:900}},true,fmt,181000),'正在確認此任務的背景監看');
 assert.equal(targetStatusLabel({...target,monitor_check:{status:'failed',checked_at_ms:900}},true,fmt,1000),'最近檢查未完成，需要確認');
});
test('pause and uncertain dispatch are clear; unknown raw errors never leak',()=>{
 assert.equal(targetStatusLabel({enabled:false},true,fmt,0),'已暫停');
 assert.equal(targetStatusLabel({enabled:true},false,fmt,0),'全域監看已暫停');
 assert.equal(targetStatusLabel({enabled:true,state:'resuming'},true,fmt,1000,false),'前次續跑狀態未確認，請先查看該任務');
 assert.equal(targetStatusLabel({enabled:true,state:'claimed'},true,fmt,1000,true),'正在處理續跑要求');
 assert.equal(targetStatusLabel({enabled:true,state:'needs_attention',last_error_code:'PRIVATE_RAW'},true,fmt,0),'需要人工檢查：原因無法確認');
 const value=invalidateMonitorChecks({codex_desktop_resume:{monitor_last_tick_ms:10,targets:[{monitor_check:{status:'success'}}]}});
 assert.equal(value.codex_desktop_resume.monitor_last_tick_ms,null);assert.equal(value.codex_desktop_resume.targets[0].monitor_check,null);
});

test('watchdog state is separate from target monitoring and stale state is unknown',()=>{
 assert.equal(watchdogStatusLabel(null,1000),'自動恢復狀態未知');
 assert.equal(watchdogStatusLabel({status:'ready',checked_at_ms:900},1000),'背景自動恢復最近檢查正常');
 assert.equal(watchdogStatusLabel({status:'recovering',checked_at_ms:900},1000),'正在恢復背景服務');
 assert.equal(watchdogStatusLabel({status:'attention',reason:'worker_unconfirmed',checked_at_ms:900},1000),'背景服務需要處理：工作程序沒有最近回報');
 assert.equal(watchdogStatusLabel({status:'ready',checked_at_ms:900},121000),'自動恢復狀態未知');
});

test('a fresh failure from watchdog overrides an older heartbeat',()=>{
 assert.equal(isRecentWorkerHeartbeat(900,1000,{status:'attention',reason:'worker_unconfirmed',checked_at_ms:950}),false);
 assert.equal(isRecentWorkerHeartbeat(900,1000,{status:'attention',reason:'dispatch_in_progress',checked_at_ms:950}),false);
 assert.equal(isRecentWorkerHeartbeat(900,1000,{status:'recovering',checked_at_ms:950}),false);
 for (const reason of ['recovery_exhausted','old_worker_unconfirmed','recovery_failed','recovery_state_unknown','handover_in_progress']) assert.equal(isRecentWorkerHeartbeat(900,1000,{status:'attention',reason,checked_at_ms:950}),false);
 assert.equal(watchdogStatusLabel({status:'attention',reason:'dispatch_in_progress',checked_at_ms:950},1000),'背景服務需要處理：前次續跑結果未確認，請先查看任務');
 assert.equal(isRecentWorkerHeartbeat(900,1000,{status:'ready',checked_at_ms:950}),true);
 assert.equal(isRecentWorkerHeartbeat(900,1000,null),true);
});

test('registration can distinguish a successful background check request from a failed one',async()=>{
 const calls=[];assert.equal(await requestMonitorRecovery(async cmd=>{calls.push(cmd);}),true);
 assert.deepEqual(calls,['ensure_monitor_watchdog']);
 assert.equal(await requestMonitorRecovery(async()=>{throw new Error('offline');}),false);
});

test('old Core cannot claim pre-registration recovery support', async()=>{
 const {supportsPreRegistration}=await import('./codexTargetStatus.js');
 assert.equal(supportsPreRegistration({capabilities:['codex.desktop-resume.multi-target-v2']}),false);
 assert.equal(supportsPreRegistration({capabilities:['codex.desktop-resume.pre-registration-v1']}),true);
 assert.equal(supportsPreRegistration(null),false);
});

test('pre-registration readiness never reports ready for missing or stale inventory', async()=>{
 const {preRegistrationReadinessLabel}=await import('./codexTargetStatus.js');
 assert.match(preRegistrationReadinessLabel(null,null),/正在確認/);
 assert.match(preRegistrationReadinessLabel({capabilities:[]},{pre_registration_ready:true}),/核心版本不支援/);
 const health={capabilities:['codex.desktop-resume.pre-registration-v1']};
 assert.match(preRegistrationReadinessLabel(health,{pre_registration_ready:false}),/尚未準備/);
 assert.match(preRegistrationReadinessLabel(health,{pre_registration_ready:true}),/已就緒/);
});
