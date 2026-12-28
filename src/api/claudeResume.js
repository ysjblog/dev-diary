import { coreFetch } from './coreFetch.js';

async function parse(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 404 && !body.message) throw new Error('目前執行的 Core 還不支援 Claude 續跑，請更新並重啟 DevDiary。');
    throw new Error(body.message || `Core API error (HTTP ${res.status})`);
  }
  return body;
}

const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const target = (id) => `/api/claude/session-resume/targets/${encodeURIComponent(id)}`;

export const fetchClaudeResume = async () => parse(await coreFetch('/api/claude/session-resume'));
export const fetchClaudeResumeCandidates = async () => parse(await coreFetch('/api/claude/session-resume/candidates'));
export const patchClaudeResume = async (patch) => parse(await coreFetch('/api/claude/session-resume', json('PATCH', patch)));
export const registerClaudeResume = async (sessionRef, displayName) =>
  parse(await coreFetch('/api/claude/session-resume/targets', json('POST', { session_ref: sessionRef, display_name: displayName })));
export const patchClaudeResumeTarget = async (id, patch) => parse(await coreFetch(target(id), json('PATCH', patch)));
export const resumeClaudeTargetNow = async (id) => parse(await coreFetch(`${target(id)}/resume-now`, { method: 'POST' }));
export const deleteClaudeResumeTarget = async (id) => parse(await coreFetch(target(id), { method: 'DELETE' }));

const ERROR_LABELS = {
  dispatch_unconfirmed: '已嘗試送出，但對話紀錄沒看到新訊息，已停止（不會重送）',
  dispatch_interrupted: '送出過程被中斷，已停止（不會重送）',
  claude_cli_not_found: '找不到 claude 指令',
  claude_spawn_failed: '無法啟動 claude 指令',
  claude_cwd_missing: '任務的專案資料夾不存在',
  claude_transcript_not_found: '找不到對話紀錄',
  claude_transcript_unreadable: '無法讀取對話紀錄',
};

const errorLabel = (code) => {
  if (!code) return null;
  if (ERROR_LABELS[code]) return ERROR_LABELS[code];
  if (code === 'claude_error_authentication_failed') return '「繼續」已寫入對話，但 Claude 登入已過期，請重新登入後再手動繼續';
  if (code.startsWith('claude_error_')) return `「繼續」已寫入對話，但 Claude 回報錯誤（${code.slice('claude_error_'.length)}），請到 Claude Code 查看`;
  return code;
};

export function claudeTargetStatusLabel(target, globalEnabled, formatTs = (v) => new Date(v).toLocaleString()) {
  if (!target.enabled) return '已暫停';
  if (!globalEnabled) return '全域自動續跑未啟用';
  switch (target.state) {
    case 'waiting': return target.reset_at_ms
      ? (target.reset_estimated ? `額度用完，Claude 已自行收尾。恢復時間不明，最晚預估 ${formatTs(target.reset_at_ms)}；額度已恢復可按「現在續跑」` : `額度已用完，預計 ${formatTs(target.reset_at_ms)} 後自動續跑`)
      : '額度已用完，等待恢復時間';
    case 'dispatching': return '正在送出「繼續」…';
    case 'resumed': return target.last_outcome === 'quota_still_limited' ? '已送出「繼續」，但額度當時仍未恢復，正在確認新的恢復時間' : target.last_dispatch_at_ms ? `已於 ${formatTs(target.last_dispatch_at_ms)} 送出「繼續」` : '已送出「繼續」';
    case 'needs_review': return `需要人工確認：${errorLabel(target.last_error_code) || '未知原因'}`;
    case 'missing': return `無法監看：${errorLabel(target.last_error_code) || '找不到對話紀錄'}`;
    default: return '監看中，尚未遇到額度用完';
  }
}

/** Extra monitoring lines shown under the status: last check, next send, and last send result. */
export function claudeTargetMonitorLines(target, globalEnabled, formatTs = (v) => new Date(v).toLocaleString()) {
  const lines = [];
  if (!target.enabled || !globalEnabled) return lines;
  lines.push(target.last_checked_at_ms ? `最近確認監看：${formatTs(target.last_checked_at_ms)}` : '最近確認監看：尚未確認（等待背景服務）');
  if (target.state === 'waiting' && target.next_attempt_at_ms) lines.push(`下次送出續跑：${formatTs(target.next_attempt_at_ms)}${target.reset_estimated ? '（預估）' : ''}`);
  if (target.quota_probe_state === 'limited' && target.quota_probe_at_ms) {
    lines.push(`額度試探：${formatTs(target.quota_probe_at_ms)} 額度尚未恢復，沒有動到你的任務，${target.state === 'waiting' && target.next_attempt_at_ms ? `改於 ${formatTs(target.next_attempt_at_ms)}${target.reset_estimated ? '（預估）' : ''} 再試` : '稍後再試'}`);
  } else if (target.quota_probe_state === 'available' && target.quota_probe_at_ms) {
    lines.push(`額度試探：${formatTs(target.quota_probe_at_ms)} 額度已恢復，才送出「繼續」`);
  }
  if (target.last_outcome === 'quota_still_limited') lines.push('上次「繼續」送出時額度仍未恢復（對話裡多了一句失敗的紀錄，系統會依新的恢復時間再送一次）');
  if (target.dispatch_count > 0) lines.push(`累計送出「繼續」：${target.dispatch_count} 次`);
  if (target.last_dispatch_at_ms) {
    const result = target.state === 'needs_review' ? `未成功（${errorLabel(target.last_error_code) || '未知原因'}）` : target.state === 'dispatching' ? '送出中' : '已成功送出';
    lines.push(`上次送出續跑：${formatTs(target.last_dispatch_at_ms)}，${result}`);
  }
  return lines;
}

const RELAUNCH_REASONS = {
  resume_due_soon: '有任務即將送出「繼續」，送完才重開',
  desktop_busy: '等待中：Claude Desktop 有任務忙碌中或剛結束',
  command_running: '等待中：Claude Desktop 裡還有指令在執行',
  user_active: '等待中：電腦閒置滿 2 分鐘後才重開',
  status_unknown: '等待中：無法確認 Claude Desktop 是否有工作，先不重開',
};
const RELAUNCH_RESULTS = {
  relaunched: '已重開 Claude Desktop',
  quit_blocked: 'Claude Desktop 沒有關閉（可能有提示視窗），本輪未重開',
  quit_refused: '無法要求 Claude Desktop 關閉，本輪未重開',
  not_running: 'Claude Desktop 沒有開著，不需要重開',
  already_restarted: '您已自己重開過，不需要再重開',
  unverified: '無法確認續跑是否完成，沒有重開，需要時請手動重開',
  reopen_failed: '重開失敗，請手動開啟 Claude Desktop',
};

/** Status of the "relaunch Desktop after a round" feature; null when the running Core does not have it. */
export function claudeRelaunchStatusLabel(relaunch, globalEnabled, formatTs = (v) => new Date(v).toLocaleString()) {
  if (!relaunch) return null;
  const status = () => {
    if (relaunch.phase === 'quitting') return '正在關閉 Claude Desktop…';
    if (relaunch.phase === 'opening') return '正在重新開啟 Claude Desktop…';
    if (!relaunch.enabled) return '已關閉';
    if (!globalEnabled) return '需先開啟自動續跑，才會自動重開';
    if (relaunch.waiting_reason === 'resume_running') return `等待續跑完成：還有 ${relaunch.pending_runs} 個續跑紀錄在本輪`;
    return RELAUNCH_REASONS[relaunch.waiting_reason] || '目前沒有等待中的重開';
  };
  const last = relaunch.last_result && relaunch.last_result_at_ms
    ? `上次結果（${formatTs(relaunch.last_result_at_ms)}）：${RELAUNCH_RESULTS[relaunch.last_result] || relaunch.last_result}`
    : null;
  return { status: status(), last };
}
