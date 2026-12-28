// Pure view-model for the resume automation page cards. Display only: it reads
// the existing target snapshots and reuses the existing label helpers, so no
// backend contract is touched.
import { targetStatusLabel } from './codexTargetStatus.js';
import { claudeTargetStatusLabel, claudeTargetMonitorLines } from './claudeResume.js';

const DASH = '—';

// Newest registration first. Display only: the backend keeps its own order. Ties and missing times keep a stable order.
export const sortTargetsNewestFirst = (targets) => (Array.isArray(targets) ? targets : [])
  .map((target, index) => ({ target, index }))
  .sort((a, b) => (Number(b.target?.registered_at_ms) || 0) - (Number(a.target?.registered_at_ms) || 0) || a.index - b.index)
  .map(({ target }) => target);
const CHECK_FRESH_MS = 180_000;

const freshCheckTime = (target, now) => {
  const at = target?.monitor_check?.checked_at_ms;
  return Number.isSafeInteger(at) && at >= 0 && at <= now && now - at <= CHECK_FRESH_MS ? at : null;
};
const timeOrDash = (formatTs, value) => (Number.isFinite(value) && value > 0 ? formatTs(value) : DASH);

export function codexCardModel(target, { globalEnabled, formatTs, now = Date.now(), workerLive = true, handover = false }) {
  const statusText = targetStatusLabel(target, globalEnabled, formatTs, now, workerLive, handover);
  let tone = 'ok';
  let badge = '監看中';
  if (['partial_input_possible', 'needs_attention'].includes(target.state)) { tone = 'attention'; badge = '需要確認'; }
  else if (!target.enabled) { tone = 'paused'; badge = '已暫停'; }
  else if (handover) { tone = 'busy'; badge = '交接中'; }
  else if (!globalEnabled) { tone = 'paused'; badge = '全域已暫停'; }
  else if (['claimed', 'resuming'].includes(target.state)) { tone = 'busy'; badge = '處理中'; }
  else if (target.state === 'waiting_for_reset') { tone = 'wait'; badge = '等待額度'; }
  else if (target.state === 'resumed') { tone = 'done'; badge = '已送出'; }
  const checkedAt = freshCheckTime(target, now);
  const details = [statusText];
  if (target.pre_registration_history_unknown) details.push('註冊前的額度狀態無法確認；之後的新額度事件仍會監看。');
  return {
    tone, badge, details,
    note: tone === 'attention' ? statusText : '',
    cells: [
      { label: '下次續跑', value: timeOrDash(formatTs, target.reset_at_ms) },
      { label: '最後檢查', value: checkedAt === null ? DASH : formatTs(checkedAt) },
      { label: '註冊於', value: timeOrDash(formatTs, target.registered_at_ms) },
    ],
  };
}

export function claudeCardModel(target, { globalEnabled, formatTs }) {
  const statusText = claudeTargetStatusLabel(target, globalEnabled, formatTs);
  let tone = 'ok';
  let badge = '監看中';
  if (!target.enabled) { tone = 'paused'; badge = '已暫停'; }
  else if (!globalEnabled) { tone = 'paused'; badge = '全域已暫停'; }
  else if (target.state === 'needs_review' || target.state === 'missing') { tone = 'attention'; badge = target.state === 'missing' ? '無法監看' : '需要確認'; }
  else if (target.state === 'waiting') { tone = 'wait'; badge = '等待額度'; }
  else if (target.state === 'dispatching') { tone = 'busy'; badge = '送出中'; }
  else if (target.state === 'resumed') { tone = 'done'; badge = '已送出'; }
  const next = target.state === 'waiting' && target.next_attempt_at_ms
    ? `${formatTs(target.next_attempt_at_ms)}${target.reset_estimated ? '（預估）' : ''}`
    : DASH;
  const sent = target.last_dispatch_at_ms
    ? `${formatTs(target.last_dispatch_at_ms)}${target.dispatch_count > 0 ? `（共 ${target.dispatch_count} 次）` : ''}`
    : DASH;
  return {
    tone, badge,
    details: [statusText, ...claudeTargetMonitorLines(target, globalEnabled, formatTs)],
    note: tone === 'attention' ? statusText : '',
    cells: [
      { label: '下次續跑', value: next },
      { label: '最後檢查', value: timeOrDash(formatTs, target.last_checked_at_ms) },
      { label: '上次送出', value: sent },
    ],
  };
}
