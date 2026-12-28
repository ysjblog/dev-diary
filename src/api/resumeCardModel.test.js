import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeCardModel, codexCardModel, sortTargetsNewestFirst } from './resumeCardModel.js';

const fmt = (v) => `T${v}`;
const NOW = 1_000_000;
const codexCtx = { globalEnabled: true, formatTs: fmt, now: NOW, workerLive: true, handover: false };
const okCheck = { status: 'success', checked_at_ms: NOW - 1000 };
const codexTarget = (patch = {}) => ({
  thread_id: 't1', display_name: 'Task', enabled: true, state: 'monitoring', reset_at_ms: null,
  registered_at_ms: 500, monitor_check: okCheck, ...patch,
});

test('codex card: healthy monitoring target shows ok badge and three key cells', () => {
  const m = codexCardModel(codexTarget(), codexCtx);
  assert.equal(m.tone, 'ok');
  assert.equal(m.badge, '監看中');
  assert.deepEqual(m.cells.map((c) => c.label), ['下次續跑', '最後檢查', '註冊於']);
  assert.equal(m.cells[0].value, '—');
  assert.equal(m.cells[1].value, `T${NOW - 1000}`);
  assert.equal(m.cells[2].value, 'T500');
  assert.equal(m.note, '');
});

test('codex card: waiting_for_reset shows the reset time in the next-resume cell', () => {
  const m = codexCardModel(codexTarget({ state: 'waiting_for_reset', reset_at_ms: 777 }), codexCtx);
  assert.equal(m.tone, 'wait');
  assert.equal(m.badge, '等待額度');
  assert.equal(m.cells[0].value, 'T777');
});

test('codex card: needs-attention states surface the full reason as a visible note', () => {
  for (const state of ['needs_attention', 'partial_input_possible']) {
    const m = codexCardModel(codexTarget({ state, last_error_code: 'codex_cli_not_found' }), codexCtx);
    assert.equal(m.tone, 'attention');
    assert.equal(m.badge, '需要確認');
    assert.match(m.note, /需要人工檢查/);
  }
});

test('codex card: paused target, global pause, handover and in-flight states', () => {
  assert.equal(codexCardModel(codexTarget({ enabled: false }), codexCtx).tone, 'paused');
  assert.equal(codexCardModel(codexTarget(), { ...codexCtx, globalEnabled: false }).tone, 'paused');
  assert.equal(codexCardModel(codexTarget(), { ...codexCtx, handover: true }).badge, '交接中');
  assert.equal(codexCardModel(codexTarget({ state: 'resuming' }), codexCtx).tone, 'busy');
  assert.equal(codexCardModel(codexTarget({ state: 'resumed' }), codexCtx).tone, 'done');
});

test('codex card: stale or missing monitor check never shows a fake timestamp', () => {
  const stale = codexCardModel(codexTarget({ monitor_check: { status: 'success', checked_at_ms: NOW - 999_999 } }), codexCtx);
  assert.equal(stale.cells[1].value, '—');
  assert.equal(codexCardModel(codexTarget({ monitor_check: null }), codexCtx).cells[1].value, '—');
});

test('codex card: details keep the long status sentence and pre-registration warning for the tooltip', () => {
  const m = codexCardModel(codexTarget({ pre_registration_history_unknown: true }), codexCtx);
  assert.ok(m.details.length === 2);
  assert.match(m.details[0], /最近確認監看/);
  assert.match(m.details[1], /註冊前的額度狀態無法確認/);
});

const claudeTarget = (patch = {}) => ({
  session_id: 's1', display_name: 'Claude task', enabled: true, state: 'monitoring', reset_at_ms: null,
  reset_estimated: false, next_attempt_at_ms: null, last_checked_at_ms: 900, last_dispatch_at_ms: null,
  dispatch_count: 0, last_error_code: null, last_outcome: null, quota_probe_state: null, quota_probe_at_ms: null, ...patch,
});

test('claude card: monitoring and waiting states map to badge, cells and estimate suffix', () => {
  const ok = claudeCardModel(claudeTarget(), { globalEnabled: true, formatTs: fmt });
  assert.equal(ok.tone, 'ok');
  assert.deepEqual(ok.cells.map((c) => c.label), ['下次續跑', '最後檢查', '上次送出']);
  assert.equal(ok.cells[1].value, 'T900');
  const wait = claudeCardModel(claudeTarget({ state: 'waiting', reset_at_ms: 100, next_attempt_at_ms: 190, reset_estimated: true }), { globalEnabled: true, formatTs: fmt });
  assert.equal(wait.tone, 'wait');
  assert.equal(wait.cells[0].value, 'T190（預估）');
});

test('claude card: dispatch count and needs_review/missing attention notes', () => {
  const sent = claudeCardModel(claudeTarget({ state: 'resumed', last_dispatch_at_ms: 950, dispatch_count: 2 }), { globalEnabled: true, formatTs: fmt });
  assert.equal(sent.tone, 'done');
  assert.equal(sent.cells[2].value, 'T950（共 2 次）');
  for (const state of ['needs_review', 'missing']) {
    const m = claudeCardModel(claudeTarget({ state, last_error_code: 'claude_cli_not_found' }), { globalEnabled: true, formatTs: fmt });
    assert.equal(m.tone, 'attention');
    assert.match(m.note, /找不到 claude 指令/);
  }
});

test('claude card: paused target or disabled global switch is paused and has no monitor lines', () => {
  assert.equal(claudeCardModel(claudeTarget({ enabled: false }), { globalEnabled: true, formatTs: fmt }).tone, 'paused');
  const g = claudeCardModel(claudeTarget(), { globalEnabled: false, formatTs: fmt });
  assert.equal(g.tone, 'paused');
  assert.equal(g.details.length, 1);
});

test('sortTargetsNewestFirst: newest registration on top, stable for ties and missing times', () => {
  const list = [{ id: 'a', registered_at_ms: 100 }, { id: 'b', registered_at_ms: 300 }, { id: 'c' }, { id: 'd', registered_at_ms: 300 }];
  assert.deepEqual(sortTargetsNewestFirst(list).map((t) => t.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(list.map((t) => t.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(sortTargetsNewestFirst(undefined), []);
});
