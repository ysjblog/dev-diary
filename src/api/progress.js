import { formatDuration } from './projects.js';
import { coreFetch } from './coreFetch.js';

export const PROGRESS_COLUMNS = [
  ['not_started', '還沒開始'], ['in_progress', '進行中'],
  ['needs_confirmation', '說做完，待確認'], ['done', '已完成'],
];
export function progressColumns(columns = {}) {
  return PROGRESS_COLUMNS.map(([key, label]) => ({ key, label, items: Array.isArray(columns?.[key]) ? columns[key] : [] }));
}
export function knownValue(value) {
  if (Array.isArray(value)) return value.length ? value.map(knownValue).join('、') : '未知';
  return value == null || value === '' || value === 'unknown' ? '未知' : String(value);
}
export function formatProgressDate(value) {
  if (typeof value !== 'string') return '未知';
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value);
  if (!match) return '未知';
  const [, year, month, day] = match;
  const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) return '未知';
  if (value.length === 10) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '未知';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
export function turnTextWarning(state) {
  if (state === 'ok') return '';
  return state === 'masking_failed' ? '這段內容無法安全讀取' : '這段內容目前讀不到';
}
function changeLabel(item) {
  return item.changed_after_decision_kind === 'move' ? '移動後又有更動' : '確認後又有更動';
}
const SHORT_EVIDENCE = {
  turn_unfinished: '對話未完', no_certain_commit: '缺提交', no_passing_test: '缺測試',
  failed_test_not_rerun: '測試未過', test_result_unclear: '測試結果不明', edit_records_unknown: '修改紀錄不全',
  code_changed_after_commit: '提交後有修改', code_changed_after_tests: '測試後有修改',
  not_yet_grouped: '尚未整理', openspec_tasks_unticked: '任務未完',
  openspec_tasks_unknown: '任務讀取失敗', work_remains: '尚有工作',
};
function available(value) {
  return knownValue(value).trim() !== '未知' && String(value).trim() !== '' && String(value).trim() !== 'unknown';
}
function values(value) {
  return Array.isArray(value) && value.length ? value : [Array.isArray(value) ? null : value];
}
function points(item) {
  return [['做了什麼', item.done_text], ['卡在哪', item.blocked_text], ['下一步', item.next_text]]
    .filter(([, value]) => available(value));
}
export function cardMetaTags(item) {
  if (item.no_session && item.openspec_change_id) return [];
  const date = formatProgressDate(item.last_activity_date);
  return [
    date === '未知' ? '最後活動未知' : date.slice(5, 10),
    ...values(item.tools).map(tool => available(tool) ? tool : '工具未知'),
    ...values(item.models).map(model => available(model) ? model : '模型未知'),
    available(item.session_count) ? `${item.session_count} 筆對話` : '對話數未知',
  ];
}
export function sessionMetaTags(session) {
  const tags = [];
  const unknown = [];
  function add(label, value, format = String) {
    const entries = values(value);
    tags.push(...entries.filter(available).map(format));
    if (entries.some(entry => !available(entry))) unknown.push(label);
  }
  if (!available(session.title)) unknown.push('標題');
  add('日期', formatProgressDate(session.date));
  add('耗時', session.duration, seconds => seconds === 0 ? '0 秒' : formatDuration(seconds));
  add('工具', session.tool);
  add('模型', session.models);
  add('推理強度', session.effort, level => `推理強度 ${level}`);
  add('分支', session.branch, branch => `分支 ${branch}`);
  add('tokens', session.token_total, count => `整個 session 合計 ${count} tokens`);
  return { tags, unknown };
}
export function turnPreview(turn) {
  const warning = turnTextWarning(turn.text_state);
  if (warning) return warning;
  const line = Array.from(knownValue(turn.request).trim().split(/[\r\n]/, 1)[0]);
  return line.length > 60 ? line.slice(0, 60).join('') + '…' : line.join('') || '未知';
}
export function cardFace(item, now = Date.now()) {
  const text = points(item)[0]?.[1];
  const summary = text?.trim().match(/^[^。！？!?\n]*[。！？!?]?/u)?.[0] || '';
  if (item.no_session && item.openspec_change_id) {
    return { summary: '', chips: ['規格變更・尚無對話'] };
  }
  const chips = [];
  const missing = new Set(item.missing_evidence);
  if (item.evidence_present?.certain_commit && !missing.has('code_changed_after_commit')) chips.push('✓ 提交');
  if (item.latest_test_result?.outcome === 'failed') missing.add('failed_test_not_rerun');
  // Tests no longer decide done; older stored reasons about them are not shown.
  missing.delete('no_passing_test'); missing.delete('code_changed_after_tests');
  if (item.latest_test_result?.outcome === 'passed' && !missing.has('failed_test_not_rerun')) chips.push('✓ 測試');
  else if (!item.latest_test_result && !missing.has('failed_test_not_rerun')) chips.push('無測試紀錄');
  for (const code of missing) chips.push(SHORT_EVIDENCE[code] || '未知');
  if (item.changed_after_decision) chips.push(changeLabel(item));
  if (item.status === 'needs_confirmation') {
    const wait = waitingTime(item.waiting_since, now);
    chips.push(wait === '未知' ? '等待時間未知' : wait);
  }
  return { summary, chips };
}
export function cardDetails(item) {
  const tags = [];
  const unknown = [];
  const evidence = [];
  const start = formatProgressDate(item.start_date);
  if (available(start)) tags.push(`開始 ${start}`);
  else unknown.push('開始日期');
  const actor = item.decided_by === 'user' ? '使用者' : item.decided_by === 'evidence' ? '紀錄依據' : '';
  const date = formatProgressDate(item.decision_at);
  if (!actor) unknown.push('決定者');
  if (actor || available(date)) tags.push([`${actor}決定`, date].filter(available).join(' '));
  if (actor && !available(date)) unknown.push('決定日期');
  if (available(item.reject_reason)) tags.push(`還沒完成的原因：${item.reject_reason}`);

  if (!item.commits?.length) unknown.push('提交紀錄');
  for (const commit of item.commits || []) {
    evidence.push({ ok: commit.certainty === 'certain', text: `提交 ${commitLabel(commit)}` });
    if (!available(commit.commit_hash)) unknown.push('提交短碼');
    if (!available(commit.subject)) unknown.push('提交主旨');
    if (!available(formatProgressDate(commit.committed_at))) unknown.push('提交時間');
  }
  const test = item.latest_test_result;
  if (test?.outcome === 'passed' || test?.outcome === 'failed') {
    const ok = test.outcome === 'passed';
    const time = formatProgressDate(test.ended_at);
    evidence.push({ ok, text: [ok ? '測試通過' : '測試失敗', time].filter(available).join(' ') });
    if (!available(time)) unknown.push('測試時間');
  } else unknown.push('測試結果');
  for (const code of new Set(item.missing_evidence)) {
    if (EVIDENCE[code]) evidence.push({ ok: false, text: EVIDENCE[code] });
    else unknown.push('缺少的依據');
  }
  if (item.changed_after_decision) evidence.push({ ok: false, text: changeLabel(item) });
  return { points: points(item), tags, evidence, unknown: [...new Set(unknown)] };
}
export function commitLabel(commit) {
  const time = formatProgressDate(commit.committed_at);
  const hash = available(commit.commit_hash) ? commit.commit_hash.slice(0, 7) : '';
  const text = [hash, commit.subject].filter(available).join(' ');
  return text + (available(time) ? `（${time}）` : '') + (commit.certainty === 'certain' ? '' : '（來源不確定）')
    + (commit.linked_by === 'files' ? '（依檔案對應）' : '');
}
export function notWorkMessage(count) {
  return Number.isInteger(count) && count > 0 ? `非工作 ${count} 筆` : '';
}
export function compactAiVisibility(state) {
  return { show: !state?.enabled || Boolean(state.reason), showConsent: !state?.enabled };
}
export function waitingTime(since, now = Date.now()) {
  const time = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(time) || !Number.isFinite(now)) return '未知';
  const hours = Math.floor(Math.max(0, now - time) / 3600000);
  return hours >= 24 ? `已等 ${Math.floor(hours / 24)} 天` : `已等 ${hours} 小時`;
}
export function pendingBadge(count) { return Number.isInteger(count) && count > 0 ? `${count} 待確認` : ''; }
export function sessionTarget(session) { return session?.id != null ? { tab: 'sessions', sessionId: session.id } : null; }
const REASONS = {
  waiting_to_organise:'有對話還在等待整理。', no_activity:'所選日期沒有新的工作紀錄。',
  changes_unreadable:'無法讀取專案變更資料。', tasks_unreadable:'無法讀取任務資料。', git_unreadable:'無法讀取版本紀錄。', evidence_store_failed:'無法保存進度依據，請稍後重試。', lease_lost:'整理工作已中斷，請稍後重試。', project_not_found:'找不到專案，請重新整理。', invalid_batch:'AI 回覆無法使用，請稍後重試。', batch_conflict:'整理期間資料已變更，請重新整理後重試。', progress_refresh_running:'進度正在整理中，請稍後重試。',
  no_turns:'所選日期沒有新的工作紀錄。', skipped_no_turns:'所選日期沒有新的工作紀錄。',
  source_unreadable:'部分紀錄無法讀取，顯示的是目前已保存的資料。', unreadable:'部分紀錄無法讀取，顯示的是目前已保存的資料。',
  over_size:'紀錄太大，暫時無法讀取。', output_limit:'紀錄太大，僅能讀取部分內容。', timeout:'讀取紀錄逾時，請稍後重試。', worker_failed:'讀取紀錄失敗，請稍後重試。', store_failed:'無法保存部分紀錄，請稍後重試。', progress_reader_failed:'讀取紀錄失敗，顯示上次保存的資料。',
  consent_off:'尚未同意傳送對話，暫以本機資料顯示。', disabled:'尚未同意傳送對話，暫以本機資料顯示。', consent_changed:'工具或設定已變更，請重新確認同意。', progress_consent_changed:'工具或設定已變更，請重新確認同意。',
  provider_failed:'AI 整理失敗，請稍後重試。', provider_quota:'AI 額度不足，請稍後重試。', provider_auth:'AI 登入失敗，請確認登入狀態後重試。', provider_unavailable:'目前沒有可用的 AI 工具。', no_provider:'目前沒有可用的 AI 工具。',
  provider_not_contained:'目前的 AI 工具無法安全限制，未傳送對話。', isolation_unavailable:'Codex 無法安全隔離，未傳送對話。', verification_required:'使用前需要確認工具能安全運作。',
  masking_failed:'遮蔽對話內容失敗，未傳送對話。', context_too_small:'AI 可處理的內容太少，無法整理。', prompt_too_long:'對話內容太長，無法完整整理。', tool_call:'AI 嘗試使用其他工具，已停止整理。', provider_skipped:'這次無法使用 AI 整理。', refresh_failed:'更新進度失敗，請稍後重試。',
};
export function progressReason(code, usableProviders) {
  const message = REASONS[code] || (typeof code === 'string' && code.startsWith('isolation_') ? 'Codex 無法安全隔離，未傳送對話。' : '未知');
  if (Array.isArray(usableProviders)) return `${message} 可使用的工具：${usableProviders.length ? usableProviders.join('、') : '無'}。`;
  return message;
}
const EVIDENCE = {turn_unfinished:'對話尚未結束',no_certain_commit:'缺少可確認的提交紀錄',no_passing_test:'缺少通過的測試',failed_test_not_rerun:'失敗的測試尚未重新通過',test_result_unclear:'有測試看不出結果',edit_records_unknown:'修改紀錄不完整',code_changed_after_commit:'提交後仍有修改',code_changed_after_tests:'測試後仍有修改',not_yet_grouped:'尚未整理',openspec_tasks_unticked:'仍有未完成的任務',openspec_tasks_unknown:'無法讀取任務清單',work_remains:'仍有工作待完成'};
export function evidenceLabels(values = []) { return values.length ? values.map(value => EVIDENCE[value] || '未知').join('、') : '無'; }
export function refreshMessages(result = {}) {
  const counts = result.counts || {};
  const messages = [];
  if (counts.reason) messages.push(progressReason(counts.reason));
  else if (counts.skipped_no_turns) messages.push(progressReason('no_turns'));
  if (counts.turns_remaining > 0) messages.push(`等待整理 ${counts.turns_remaining} 筆`);
  if (result.reading?.error) {
    const age = result.reading.age_ms;
    const ageText = Number.isFinite(age) ? `上次保存距今約 ${Math.floor(Math.max(0, age) / 3600000)} 小時。` : '';
    messages.push(`${progressReason(result.reading.error)}${ageText}`);
  }
  return messages;
}
export function splitTurnIds(sessions = [], selected = []) {
  const ids = sessions.flatMap(session => (session.turns || []).map(turn => turn.id));
  const chosen = ids.filter(id => selected.includes(id));
  return chosen.length && chosen.length < ids.length ? chosen : [];
}
async function request(path, method = 'GET', body) {
  const init = { method };
  if (body !== undefined) { init.headers = { 'content-type':'application/json' }; init.body = JSON.stringify(body); }
  const response = await coreFetch(path, init);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    let message = data.message || '操作失敗，請稍後重試。';
    if (response.status === 409) message = data.error === 'progress_refresh_running' ? '進度正在整理中，請稍後重試。' : data.error === 'progress_consent_changed' ? '工具設定已變更，請重新確認後重試。' : '資料已變更，請重新整理後重試。';
    if (response.status === 503) message = '資料正在使用中，請稍後重試。';
    const error = new Error(message); error.code = data.error; error.status = response.status; throw error;
  }
  return response.json();
}
const projectPath = id => `/api/projects/${encodeURIComponent(id)}/progress`;
const itemPath = (id, itemId) => `${projectPath(id)}/items/${encodeURIComponent(itemId)}`;
export const fetchProgressAi = () => request('/api/settings/progress-ai');
export const setProgressAi = input => request('/api/settings/progress-ai', 'PUT', input);
export const refreshProgress = id => request(`${projectPath(id)}/refresh`, 'POST');
export const progressAction = (id, itemId, input) => request(itemPath(id,itemId), 'PATCH', input);
export const mergeProgress = (id, itemId, input) => request(`${itemPath(id,itemId)}/merge`, 'POST', input);
export const splitProgress = (id, itemId, input) => request(`${itemPath(id,itemId)}/split`, 'POST', input);

const OVERVIEW = [
  ['review', '等你確認'], ['reported', '回報完成，待核實'], ['blocked', '測試失敗'], ['active', '進行中'],
  ['planned', '待開始'], ['pending', '尚未分組'], ['spec', '只有規格'], ['done', '已完成'],
];

// 只決定顯示位置。手動決定與待確認數量沿用現有看板。
function overviewKey(item) {
  if (item.status === 'needs_confirmation') return item.completion_reported === true ? 'reported' : 'review';
  if (item.status === 'done') return 'done';
  if (item.decided_by !== 'user') {
    if (item.no_session && item.openspec_change_id) return 'spec';
    if (item.latest_test_result?.outcome === 'failed') return 'blocked';
    if (item.missing_evidence?.includes('not_yet_grouped')) return 'pending';
  }
  return item.status === 'not_started' ? 'planned' : 'active';
}

export function overviewGroups(items) {
  const buckets = new Map(OVERVIEW.map(([key, label]) => [key, { key, label, items: [] }]));
  for (const item of items) buckets.get(overviewKey(item)).items.push(item);
  return [...buckets.values()].filter(group => group.items.length);
}

export function overviewHint(item) {
  if (item.no_session && item.openspec_change_id) return '尚未找到相關對話';
  const { next_text: next, blocked_text: blocked, done_text: done } = item;
  const candidates = item.status === 'done' ? [done] : item.status === 'needs_confirmation'
    ? [next, blocked, done] : [blocked, next, done];
  return candidates.find(available) || '查看工作紀錄';
}

export function recentSessions(sessions = []) {
  const time = session => Date.parse(session.date) || 0;
  return [...sessions].sort((a, b) => time(b) - time(a));
}

export function comparisonCandidates(item, items) {
  const sessionIds = new Set((item.sessions || []).map(s => s.id).filter(Number.isSafeInteger));
  const topic = title => (title || '').replace(/^\[(Execute|Plan|Review)\]\s*/i, '').trim();
  const title = topic(item.title);
  return items.filter(other => other.id !== item.id && item.projectId === other.projectId && (
    (other.sessions || []).some(s => sessionIds.has(s.id)) ||
    (available(title) && title === topic(other.title))
  ));
}
