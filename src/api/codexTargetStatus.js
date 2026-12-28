const reasons=Object.freeze({pre_registration_changed:'註冊前的額度狀態已改變，請先查看該任務',previous_dispatch_outcome_unknown:'無法確認先前是否已送出，請先查看該任務',codex_resume_auth_required:'Codex 需要重新登入',codex_cli_not_found:'找不到 Codex 執行程式',codex_resume_active_writer:'該任務目前有其他程序正在寫入',codex_resume_queue_unsupported:'目前的 Codex 版本不支援自動續跑',session_integrity_changed:'無法確認任務紀錄是否完整',session_uniqueness_unproven:'無法確認任務紀錄的位置',quota_retry_exhausted:'額度限制重試次數已用完，請查看該任務'});
export function invalidateMonitorChecks(snapshot) {
 if (!snapshot?.codex_desktop_resume)return snapshot;
 const current=snapshot.codex_desktop_resume;
 return {...snapshot,codex_desktop_resume:{...current,monitor_last_tick_ms:null,targets:(current.targets||[]).map(target=>({...target,monitor_check:null}))}};
}
export function supportsPreRegistration(health) {
 return Array.isArray(health?.capabilities) && health.capabilities.includes('codex.desktop-resume.pre-registration-v1');
}
export function preRegistrationReadinessLabel(health,resume) {
 if(!Array.isArray(health?.capabilities))return '正在確認註冊前額度辨識狀態。';
 if(!supportsPreRegistration(health))return '目前核心版本不支援註冊前額度辨識，請重新啟動 DevDiary。';
 if(resume?.pre_registration_ready!==true)return '註冊前額度辨識尚未準備，請重新啟動 DevDiary；原有監看仍可使用。';
 return '註冊前額度辨識已就緒；部分來源仍需個別確認。';
}
export function targetStatusLabel(target,globallyEnabled,formatTime,now=Date.now(),workerLive=true,handover=false) {
 if(target?.state==='partial_input_possible')return '需要人工檢查：任務可能收到不完整的輸入，請先查看該任務';
 if(target?.state==='needs_attention')return `需要人工檢查：${Object.hasOwn(reasons,target.last_error_code) ? reasons[target.last_error_code] : '原因無法確認'}`;
 if(!target?.enabled)return '已暫停';
 if(handover)return '背景服務交接中，此任務暫停監看';
 if(!globallyEnabled)return '全域監看已暫停';
 if(['claimed','resuming'].includes(target?.state))return workerLive?'正在處理續跑要求':'前次續跑狀態未確認，請先查看該任務';
 const prefix=target.state==='resumed'?'已送出續跑要求；':'';
 const check=target.monitor_check;
 const valid=check && Number.isSafeInteger(check.checked_at_ms) && check.checked_at_ms>=0 && check.checked_at_ms<=now && now-check.checked_at_ms<=180_000;
 const waiting=target.state==='waiting_for_reset' && Number.isSafeInteger(target.reset_at_ms)?`；等待額度恢復（${formatTime(target.reset_at_ms)}）`:'';
 if(!workerLive)return `${prefix}背景服務未連線，尚未確認此任務${waiting}`;
 if(!valid)return `${prefix}正在確認此任務的背景監看${waiting}`;
 if(check.status==='failed')return `${prefix}最近檢查未完成，需要確認${waiting}`;
 if(check.status!=='success')return `${prefix}正在確認此任務的背景監看${waiting}`;
 return `${prefix}最近確認監看：${formatTime(check.checked_at_ms)}${waiting}`;
}
export function watchdogStatusLabel(record,now=Date.now()) {
 if(!record||!Number.isSafeInteger(record.checked_at_ms)||record.checked_at_ms>now||now-record.checked_at_ms>120_000)return '自動恢復狀態未知';
 if(record.status==='ready')return '背景自動恢復最近檢查正常';
 if(record.status==='recovering')return '正在恢復背景服務';
 if(record.status==='checking')return '正在確認背景自動恢復';
 if(record.status==='attention') {
  const messages={worker_unconfirmed:'工作程序沒有最近回報',service_disabled:'背景服務已停用',old_worker_unconfirmed:'舊工作程序狀態無法確認',dispatch_in_progress:'前次續跑結果未確認，請先查看任務',recovery_exhausted:'自動恢復多次失敗',service_identity_unknown:'背景服務身分無法確認',recovery_failed:'背景服務恢復失敗',handover_in_progress:'背景服務交接未完成',other_service_unconfirmed:'發現其他背景服務或無法確認其狀態'};
  return `背景服務需要處理：${Object.hasOwn(messages,record.reason)?messages[record.reason]:'原因無法確認'}`;
 }
 return '自動恢復狀態未知';
}
export function isRecentWorkerHeartbeat(last,now,watchdog) {
 const fresh=Number.isSafeInteger(last)&&last<=now&&now-last<=180_000;
 const failureState=watchdog?.status==='recovering' || watchdog?.status==='attention';
 const freshFailure=failureState && Number.isSafeInteger(watchdog.checked_at_ms) && watchdog.checked_at_ms>=last && watchdog.checked_at_ms<=now && now-watchdog.checked_at_ms<=120_000;
 return fresh&&!freshFailure;
}
export async function requestMonitorRecovery(invoke) {
 try {await invoke('ensure_monitor_watchdog');return true;}catch{return false;}
}
