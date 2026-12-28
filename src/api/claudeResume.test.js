import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeRelaunchStatusLabel, claudeTargetMonitorLines, claudeTargetStatusLabel } from './claudeResume.js';

const fmt = (v) => `T${v}`;
const base = { enabled: true, state: 'monitoring', reset_at_ms: null, reset_estimated: false, last_checked_at_ms: null, next_attempt_at_ms: null, last_dispatch_at_ms: null, last_error_code: null };

test('shows last check, next send and estimate marker while waiting', () => {
  const t = { ...base, state: 'waiting', reset_at_ms: 100, reset_estimated: true, next_attempt_at_ms: 190, last_checked_at_ms: 50 };
  assert.deepEqual(claudeTargetMonitorLines(t, true, fmt), ['最近確認監看：T50', '下次送出續跑：T190（預估）']);
  assert.match(claudeTargetStatusLabel(t, true, fmt), /Claude 已自行收尾.*現在續跑/);
});
test('reports last send success or failure', () => {
  assert.ok(claudeTargetMonitorLines({ ...base, state: 'resumed', last_dispatch_at_ms: 9, last_checked_at_ms: 10 }, true, fmt).includes('上次送出續跑：T9，已成功送出'));
  assert.ok(claudeTargetMonitorLines({ ...base, state: 'needs_review', last_dispatch_at_ms: 9, last_error_code: 'dispatch_unconfirmed' }, true, fmt).some((l) => l.includes('未成功')));
  assert.deepEqual(claudeTargetMonitorLines(base, false, fmt), []);
});

test('claude resume panel shows probe result, still-limited send and send count', () => {
  const base = { enabled: true, state: 'waiting', reset_at_ms: 100, reset_estimated: false, next_attempt_at_ms: 190, last_checked_at_ms: 50, quota_probe_state: 'limited', quota_probe_at_ms: 60, dispatch_count: 1, last_outcome: 'quota_still_limited', last_dispatch_at_ms: 9 };
  const fmt = (v) => `T${v}`;
  const lines = claudeTargetMonitorLines(base, true, fmt);
  assert.ok(lines.includes('額度試探：T60 額度尚未恢復，沒有動到你的任務，改於 T190 再試'));
  assert.ok(lines.some((l) => l.includes('上次「繼續」送出時額度仍未恢復')));
  assert.ok(lines.includes('累計送出「繼續」：1 次'));
  assert.ok(claudeTargetMonitorLines({ ...base, quota_probe_state: 'available' }, true, fmt).includes('額度試探：T60 額度已恢復，才送出「繼續」'));
  assert.match(claudeTargetStatusLabel({ ...base, state: 'resumed' }, true, fmt), /額度當時仍未恢復/);
});

test('relaunch status text covers steps, reasons and last result, and hides for an older Core', () => {
  const fmt = (v) => `T${v}`;
  const r = { enabled: true, phase: 'idle', waiting_reason: null, pending_runs: 0, last_result: null, last_result_at_ms: null };
  assert.equal(claudeRelaunchStatusLabel(undefined, true, fmt), null);
  assert.equal(claudeRelaunchStatusLabel(r, false, fmt).status, '需先開啟自動續跑，才會自動重開');
  assert.equal(claudeRelaunchStatusLabel({ ...r, enabled: false }, true, fmt).status, '已關閉');
  assert.equal(claudeRelaunchStatusLabel(r, true, fmt).status, '目前沒有等待中的重開');
  assert.equal(claudeRelaunchStatusLabel({ ...r, phase: 'waiting_runs', waiting_reason: 'resume_running', pending_runs: 2 }, true, fmt).status, '等待續跑完成：還有 2 個續跑紀錄在本輪');
  for (const [reason, word] of [['resume_due_soon', '即將送出'], ['desktop_busy', '忙碌'], ['command_running', '指令'], ['user_active', '2 分鐘'], ['status_unknown', '無法確認']]) {
    const phase = reason === 'resume_due_soon' ? 'waiting_runs' : 'waiting_desktop';
    assert.match(claudeRelaunchStatusLabel({ ...r, phase, waiting_reason: reason }, true, fmt).status, new RegExp(word));
  }
  assert.match(claudeRelaunchStatusLabel({ ...r, phase: 'quitting' }, true, fmt).status, /關閉/);
  assert.match(claudeRelaunchStatusLabel({ ...r, phase: 'opening' }, true, fmt).status, /開啟/);
  for (const code of ['relaunched', 'quit_blocked', 'quit_refused', 'not_running', 'already_restarted', 'unverified', 'reopen_failed']) {
    const label = claudeRelaunchStatusLabel({ ...r, last_result: code, last_result_at_ms: 5 }, true, fmt);
    assert.ok(label.last.startsWith('上次結果（T5）：'), code);
    assert.ok(!label.last.includes(code), code);
  }
  assert.equal(claudeRelaunchStatusLabel(r, true, fmt).last, null);
});
