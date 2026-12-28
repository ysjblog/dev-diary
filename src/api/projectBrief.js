import { evidenceLabels, formatProgressDate, progressColumns } from './progress.js';

function line(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return /^(?:unknown|未知|無|（無）|沒有|none|null|n\/a|[-—])[。.]?$/i.test(text) ? '' : text;
}

function plain(text) {
  return text.replace(/^(?:多個|部分)回合回報/, '紀錄顯示，').replace(/^(?:該回合)?回覆(?:指出|表示)/, '')
    .replace(/\bCore\b/g, '背景服務')
    .replace(/\bDashboard\b/g, '總覽')
    .replace(/\bworktree 紀錄/g, '分支的開發紀錄')
    .replace(/(?:合併至|合併到) main 分支/g, '合併到主分支')
    .replace(/合併至 main\b/g, '合併到主分支')
    .replace(/的指定修改/g, '的修改')
    .replace(/無法監聽本機連接埠/g, '無法啟動本機測試服務')
    .replace(/\bworktrees?\b/gi, '分支工作區')
    .replace(/\bCI\b/g, '自動檢查')
    .replace(/\bmain 分支/g, '主分支')
    .replace(/\bMCP\b/g, 'AI 連接器')
    .replace(/\bcron\b/g, '排程')
    .replace(/\bWeb 應用/g, '網站')
    .replace(/([\u3400-\u9fff]) +(?=[\u3400-\u9fff])/g, '$1')
    .replace(/本機連接埠/g, '本機網路埠');
}

function sentence(value) {
  const text = line(value);
  const first = text.match(/^[^。！？!?；]+[。！？!?；]?/u)?.[0] || '';
  const only = line(first);
  return /用量上限|額度用完/.test(only) ? '' : plain(only.replace(/；$/, '。'));
}

// Only accept introductory prose from the root README. Never render its markup.
export function projectPurpose(docs) {
  const readme = Array.isArray(docs) && docs.find(doc => /^readme\.md$/i.test(doc?.name));
  if (typeof readme?.content !== 'string') return '';
  const paragraph = readme.content.slice(0, 1800).split(/\r?\n/).map(s => s.trim())
    .find(s => s && !/^(?:# |https?:\/\/|!\[)/.test(s));
  const intro = sentence(paragraph);
  if (!intro || /密碼|金鑰|token|secret|password|[a-z0-9]{24}/i.test(intro) || /[<>{}\[\]`=]|https?:|\/Users\/|\/Volumes\//i.test(intro) ||
      !/^(?:探索|記錄|管理|追蹤|整合|查詢|自動|搜尋|分析|建立)/.test(intro) && !/^[\p{L}\d][^:：]{0,45}(?:是|用於|用來|協助|幫助|提供|支援|是一款| is | helps )/iu.test(intro)) return '';
  const purpose = intro.replace(/，整合[^。]+。$/, '。').replace(/ ?local-first 的/g, '以本機儲存為主的');
  return purpose.length <= 88 ? purpose : '';
}

// In the absence of a written summary, show one plain change description.
export function recentChange(commits) {
  if (!Array.isArray(commits)) return '';
  for (const entry of commits.slice(0, 5)) {
    const title = line(entry?.title).replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '').replace(/ \(#\d+\)$/, '');
    if (/^[\p{Script=Han}a-zA-Z0-9 ，。、（）「」-]{4,72}$/u.test(title) &&
        /\p{Script=Han}{2}/u.test(title) && !/\b[a-f0-9]{7,}\b|[a-z0-9]{18}|密碼|金鑰|憑證|token|secret|password/i.test(title))
      return plain(title);
  }
  return '';
}

function hasImplementation(item) {
  return item.commits?.some(c => c?.certainty === 'certain' &&
    /^(?:feat|fix|perf|refactor)(?:\([^)]*\))?!?:\s|^(?:修正|修復|新增|實作)/i.test(line(c.subject)));
}

function assessmentOnly(item) {
  return !hasImplementation(item) && /僅完成可行性評估|只做評估/.test(line(item.done_text)) &&
    /沒有修改程式碼|未修改程式碼/.test(line(item.done_text)) &&
    /無須動程式碼|不要求實作/.test(line(item.next_text)+line(item.blocked_text));
}

function deliveredSummary(result, fallback) {
  if (/合併後的 (?:CI|自動檢查) (?:成功|通過)。?$/.test(result))
    return '自動檢查已通過。'+(/安全掃描/.test(result) ? '先前的安全掃描問題已修好。' : '');
  // Lead with the outcome and verification instead of a long list of controls.
  const checks = result.match(/合併後 (\d+) 個測試通過/);
  if (checks && result.startsWith('已完成') && result.includes('、')) {
    const parts = result.slice(3).split(/[。、]/);
    if (parts.length >= 4 && parts[0].length + parts[1].length <= 32)
      return '已完成'+parts.slice(0,2).join('、')+'等調整。合併後有 '+checks[1]+' 項測試通過。';
  }
  return fallback;
}

// Development is a display milestone. It never changes Core acceptance or decisions.
function delivered(item, status) {
  if (status !== 'needs_confirmation' || item.decided_by === 'user' || item.reject_reason ||
      item.changed_after_decision || item.latest_test_result?.outcome === 'failed') return false;
  const missing = item.missing_evidence || [];
  if (missing.some(code => ['turn_unfinished','openspec_tasks_unticked','openspec_tasks_unknown',
    'not_yet_grouped','no_certain_commit'].includes(code))) return false;
  if (!hasImplementation(item)) return false;

  const result = line(item.done_text);
  const blocker = line(item.blocked_text);
  const next = line(item.next_text);
  if (!result || /未完成|未實作|未合併|沒有修改|僅完成|無法|尚需|仍需|還需|未修復|未解決|預計|計畫|準備|未部署|未交付|失敗(?![；，][^。]*已[^。]*修復)/.test(result)) return false;
  // Allow checks and optional publishing only, not a pending integration or fix.
  const verify = /^(?:確認|檢查|驗證|測試|觀察|在.{1,12}確認|依.{1,24}驗證)/;
  const optional = /^(?:如需|若需|若日後|如有需要)/;
  if (blocker && !/^(?:.{0,20}尚未(?:實際|逐一點開|逐一)?(?:驗證|檢查|測試)|尚未確認.{0,24}部署是否完成)/.test(blocker)) return false;
  if (next && !verify.test(next) && !optional.test(next)) return false;
  if (/無法|未接通|未完成|未設定|錯誤|故障|失敗|修復|修正|實作|新增|補上|串接|不穩定|不能|還要|尚需/.test(blocker+next)) return false;
  if (missing.includes('work_remains') && !blocker && !next) return false;
  return item.completion_reported === true ||
    /(?:已|並|後)合併(?:至|到) (?:main|master)\b|(?:已更新|更新[^。；，]{1,10}與)安裝版|已(?:實作|交付|部署|打包|上線)|已完成.{0,16}功能/.test(result);
}

// Read the leftover sentence by sentence. Anything not understood counts as work.
const NOTE = /^(?:如需|若|如有需要|如果|視需要|依需要|可以選擇|下次)|屬於(?:另一個|其他|別的)|(?:碰到|遇到).{0,8}用量上限|無法(?:證明|完全還原|確定(?:過往|最初|當時))|^(?:也)?沒有(?:檢查|盤點|核對).{0,30}(?:其他|別的)(?:專案|電腦|應用)/;
const WORK = /無法|未接通|未完成|未設定|未安全|錯誤|故障|失敗|修復|修正|修補|修改|實作|開發|新增|補上|補做|補登|補齊|重寫|重跑|串接|不穩定|不能|能不能|還要|尚需|需要另|還沒(?:寫|做|完成|查完|改)|決定|評估|處理|調整|更新.{0,12}套件|釐清|完成後|再清理|之後再|再(?:做|接|改|分批)|繼續|接著|commit|提交|疑問|不足|缺|阻擋/i;
// "Check that the fix works" names past work, not new work.
const PAST = /修[正復改]|失敗|錯誤|處理|調整|新增|提交/g;
const SHIPPED = /安裝|部署|推送|合併|打包|發布|上傳|上線/g;
const settled = text => text.split(/[，、]/).map(clause => /^(?:確認|觀察|核對|檢查|驗證)/.test(clause) && !/後(?!的)|並|再|是否要|能不能/.test(clause) ? clause.replace(PAST,'').replace(SHIPPED,'') : clause).join('，');
const EMPTY = /^(?:無|沒有|無須處理|不(?:需要|用)(?:再)?處理)[。；]?$/;
const SHIP_DECISION = /決定(?:是否|要不要)(?:合併|推送|部署|發布)[。；]?$/;
const SHIP = /安裝|部署|推送|push|合併|打包|發布|上傳|上線/i;
const CHECK = /驗證|確認|檢查|檢視|測試|實測|核對|觀察|驗收|自然排程|排程跑出來|播放/;
const PENDING = /(?:尚未|還沒|未)[^，、]{0,20}(?:驗證|確認|檢查|檢視|測試|實測|核對|觀察|驗收|結果|證據|等到)|待[^，、]{0,16}(?:驗證|確認|觀察)|還沒有[^，、]{0,16}(?:新證據|結果)|自然排程/;

function leftover(item) {
  const kinds = new Set(), notes = [];
  const read = (value, waiting) => {
    for (const text of line(value).split(/(?<=[。；！？])/).map(s => s.trim()).filter(text => text && !EMPTY.test(text))) {
      const kind = /用量上限/.test(text) && NOTE.test(text) ? 'past'
        : NOTE.test(text) && !/^下次/.test(text) ? 'note'
        : SHIP_DECISION.test(text) ? 'ship'
        : WORK.test(settled(text)) ? 'work'
        : SHIP.test(waiting ? text : settled(text)) && (!waiting || /(?:尚未|還沒|未)/.test(text)) ? 'ship'
        : (waiting ? PENDING : CHECK).test(text) ? 'check' : 'work';
      if (kind === 'note') notes.push(sentence(text));
      if (kind !== 'past') kinds.add(kind);
    }
  };
  read(item.blocked_text, true);
  read(item.next_text, false);
  return { kinds, notes:notes.filter(Boolean) };
}

const DELIVERED = /(?:已|並|後)[^。；]{0,12}(?:合併|部署|推送|上線|發布)|(?:已安裝|已更新安裝版)/;
const UNFINISHED = /未完成|未實作|僅完成|無法|尚需|仍需|還需|未修復|未解決|預計|計畫|準備|NOT READY|失敗(?!.*(?:修好|修復|修正|恢復|成功))/;
const CHANGED = /已?(?:完成|修[好正復改]|新增|加入|加上|加進|改[成好為用]|更新|調整|建立|輸出|安裝|部署|合併|推送|發布|提交|移除|移到|寫入|刪除|清理|搬到|套用|啟用|停用|整理好|寫好|做[好完])/;
const changed = result => CHANGED.test(result.replace(/(?:沒有|不需要?|不用|不必|無須|未)[^，。；]{0,2}(?:更新|修改|新增|調整|安裝|部署)/g, ''));
const ANSWERED = /^(?:已|查過|查出|查明|確認|檢查|核對|評估|比較|說明|釐清|盤點)/;

const UNMERGED = /(?:提交|推送|放)[^。；]{0,4}[在到至][^。；]{0,12}分支/;
const CODE_OR_DRAFT = /(?<!應用)程式|功能|修[正復]|實作|測試|部署|合併|commit|提交|草稿|建議|初版|部分/i;

// Where an unfinished card really stands: 'done', 'verify', 'developed', or '' when in doubt.
function standing(item) {
  const missing = item.missing_evidence || [];
  const has = (...codes) => codes.some(code => missing.includes(code));
  const result = line(item.done_text);
  if (item.decided_by === 'user' || item.reject_reason || item.changed_after_decision || item.latest_test_result?.outcome === 'failed' ||
      has('turn_unfinished','openspec_tasks_unticked','openspec_tasks_unknown','not_yet_grouped') || !result || UNFINISHED.test(result)) return '';
  const committed = item.commits?.some(c => c?.certainty === 'certain') && !has('no_certain_commit');
  const { kinds, notes } = leftover(item);
  if (kinds.has('work')) return '';
  const notesOnly = [...kinds].every(kind => kind === 'note');
  const nothingLeft = notes.length || EMPTY.test(String(item.next_text ?? '').trim());
  if (notesOnly && nothingLeft && committed && item.known_edit !== 'uncommitted' && !has('failed_test_not_rerun','code_changed_after_commit'))
    return UNMERGED.test(result) && !/合併/.test(result) ? 'unmerged' : 'done';
  if (notesOnly && !item.commits?.length && item.known_edit === 'none' && !has('failed_test_not_rerun','edit_records_unknown')) {
    if (!changed(result)) return ANSWERED.test(result) && notes.length ? 'done' : '';
    // Work that leaves no code has no commit to wait for. The card says what the conclusion rests on.
    return CODE_OR_DRAFT.test(result) ? '' : 'done';
  }
  // An old failure without a rerun needs a recorded delivery, and the card still names it.
  if (!kinds.size || has('failed_test_not_rerun') && !DELIVERED.test(result)) return '';
  if (kinds.has('ship')) return hasImplementation(item) && !/沒有修改/.test(result) ? 'developed' : '';
  if (item.known_edit === 'uncommitted' || !changed(result) || !committed && item.known_edit !== 'none') return '';
  return kinds.has('check') ? 'verify' : '';
}

const ASKS_USER = /使用者|用戶|您|你|取得同意|人工/;

// State what is missing. A request to the user becomes a neutral state, and unknown stays unknown.
function missingLine(item, row) {
  if (row.tone === 'done' || row.label === '尚未開始') return '';
  if (item.changed_after_decision) return '完成後又有新的修改';
  if (item.latest_test_result?.outcome === 'failed') return '測試沒過';
  const missing = new Set(item.missing_evidence);
  if (['developed','verify'].includes(row.tone) && row.label !== '開發完成' && missing.has('failed_test_not_rerun'))
    return remaining(row, new Set()).replace(/[^。]$/, '$&。')+'另外，先前沒過的測試找不到重測紀錄。';
  return remaining(row, missing);
}

function remaining(row, missing) {
  if (row.blocked && !ASKS_USER.test(row.blocked)) return row.blocked;
  const next = /^(?:如需|若|如有需要|如果)/.test(row.next || '') ? '' : row.next;
  if (next && !ASKS_USER.test(next)) return '還差：'+next;
  const asked = [row.blocked, next].filter(Boolean).join('');
  if (/決定|選擇|核准|同意/.test(asked)) return '做法還沒定案';
  if (/確認|檢查|檢視|實測|掃描|驗證|預覽|測試/.test(asked)) return '還沒實際檢查過';
  if (missing.has('openspec_tasks_unticked')) return '規格裡還有步驟沒做完';
  if (missing.has('turn_unfinished')) return '最後一次對話沒有做完';
  if (missing.has('code_changed_after_commit')) return '最新的修改還沒提交';
  if (missing.has('failed_test_not_rerun')) return '先前沒過的測試，找不到重測紀錄';
  return '紀錄不足，無法判斷';
}

function describe(item, status) {
  const result = line(item.done_text);
  // Keep the outcome after a semicolon. A full stop separates follow-up notes.
  const first = result.match(/^[^。！？!?]+[。！？!?]?/u)?.[0] || result;
  const done = plain(result.length <= 60 ? result : first);
  const blocked = sentence(item.blocked_text);
  const next = sentence(item.next_text);
  if (item.changed_after_decision) return { label:'有新變動', tone:'active', done, next };
  if (status === 'done' && item.latest_test_result?.outcome !== 'failed') return { label:'驗收完成', tone:'done', done };
  const stands = standing(item);
  if (delivered(item,status) && stands !== 'done') return {
    label:'開發完成', tone:stands === 'verify' ? 'verify' : 'developed', done:deliveredSummary(result,done),
    next: next && !/^(?:如需|若需|若日後)/.test(next) ? next : '還沒有完整的驗收紀錄。',
  };
  if (stands === 'done') return { label:'驗收完成', tone:'done', done, note:leftover(item).notes.join(''), unproven:!item.commits?.length && changed(result) };
  if (stands === 'unmerged') return { label:'只剩收尾', tone:'developed', done, blocked:'還沒看到合併到主線的紀錄。' };
  if (stands) return { label:stands === 'verify' ? '做完等驗證' : '只剩收尾', tone:stands, done, blocked, next };
  if (status === 'not_started') return { label:'尚未開始', tone:'quiet', next };
  if (item.latest_test_result?.outcome === 'failed')
    return { label:'測試未通過', tone:'blocked', done, blocked, next };
  if (blocked) return { label:'遇到阻礙', tone:'blocked', done, blocked, next };
  if (item.completion_reported || status === 'needs_confirmation')
    return { label:'尚未驗證', tone:'quiet', done, next };
  return { label:'進行中', tone:'active', done, next };
}

// A later conversation settled what this card left open. Hard facts still outrank it.
function lookedBack(item) {
  const found = item.look_back, missing = item.missing_evidence || [];
  if (!found || item.decided_by === 'user' || item.reject_reason || item.changed_after_decision ||
      ['turn_unfinished','openspec_tasks_unticked','openspec_tasks_unknown','not_yet_grouped'].some(code => missing.includes(code))) return;
  const nothingRequired = found.basis === 'nothing_required';
  // A command or helper may have changed files unseen. Only a result that is not about code can ignore that.
  const maybeChanged = missing.includes('code_changed_after_commit');
  const unseen = maybeChanged && nothingRequired && item.known_edit === 'none' && !CODE_OR_DRAFT.test(line(item.done_text));
  const untested = missing.includes('failed_test_not_rerun');
  const gap = item.known_edit === 'uncommitted' || maybeChanged && !unseen || item.latest_test_result?.outcome === 'failed';
  if (gap && (nothingRequired || !found.overrides_gaps)) return;
  if (nothingRequired && untested) return;
  if (nothingRequired && item.known_edit !== 'none' && !item.commits?.some(c => c?.certainty === 'certain')) return;
  const rest = (found.remaining || []).map(line).filter(Boolean).map(text => plain(text).replace(/[。；]$/,'')).join('；');
  const quote = line(found.quote), date = localDate(found.evidence_at).slice(0,10);
  const proof = quote && date ? '後來的對話（'+date+'）提到：「'+quote+'」' : '';
  if (found.outcome === 'closed' && (proof || nothingRequired)) return {
    label:'驗收完成', tone:'done', at:found.evidence_at || '',
    found:nothingRequired ? '只剩可做可不做的事項或備註'+(rest ? '：'+rest : '')+'。'+(unseen ? '這項工作不留程式紀錄，依對話結果判斷。' : '') : proof+(untested ? '。另外，先前沒過的測試找不到重測紀錄。' : ''),
  };
  if (found.outcome === 'verify') return {
    label:'做完等驗證', tone:'verify', at:found.evidence_at || '', found:proof,
    waits:(rest && !ASKS_USER.test(rest) ? '還在等：'+rest+'。' : '還沒實際檢查過'+(untested ? '。' : ''))+(untested ? '另外，先前沒過的測試找不到重測紀錄。' : ''),
  };
}

function localDate(value) {
  const text = formatProgressDate(value);
  return text === '未知' ? '' : text;
}

// A branch is only a join key when it names an existing change exactly.
// Never use the provisional title (often the user's opening prompt).
function linkedChange(item, changes) {
  if (item.openspec_change_id) return item.openspec_change_id;
  const branches = new Set(item.sessions?.map(s => s.branch));
  if (branches.size !== 1) return;
  const match = [...branches][0]?.match(/^(?:feature|fix|codex|feat)\/([a-z0-9]+(?:-[a-z0-9]+)+)$/);
  if (match && changes.has(match[1])) return match[1];
}

function changeSummary(subject) {
  const chinese = recentChange([{ title:subject }]);
  if (chinese) return chinese;
  // Translate only recognized work. Never dump an unreviewed message.
  const scope = subject.match(/^[a-z]+\(([a-z-]+)\)!?: /i)?.[1];
  const topic = new Map([['progress','專案進度'],['diary','開發日記'],['ui','操作介面'],
    ['scan','專案掃描'],['scheduler','自動排程'],['settings','偏好設定']]).get(scope);
  if (!topic) return '';
  if (scope === 'progress' && /refresh|auto.update/i.test(subject) && /board/i.test(subject)) return '進度摘要和看板現在會自動更新';
  if (/read.only.*(?:brief|summary)/i.test(subject)) return topic + '一頁就能看完';
  if (/cross.session/i.test(subject)) return '同一項工作會合併顯示，即使分散在不同對話裡';
  if (/card|chip/i.test(subject)) return '調整' + topic + '的卡片資訊';
  return (subject.startsWith('fix') ? '修正' : '更新') + topic;
}

function localRow(item, changeTitle, activity, status) {
  const commits = (item.commits || []).filter(c => c?.certainty === 'certain' && localDate(c.committed_at))
    .sort((a,b) => Date.parse(b.committed_at) - Date.parse(a.committed_at));
  const test = item.latest_test_result;
  if (!commits.length && !(changeTitle && test?.ended_at && localDate(test.ended_at))) return;
  const latest = commits[0];
  const subject = changeSummary(line(latest?.subject));
  const previous = commits.slice(1, 6).map(c => changeSummary(line(c.subject)))
    .find(text => text && text !== subject && text.length <= 32);
  const title = changeTitle || subject || '程式修改';
  const date = localDate(latest?.committed_at);
  const failed = test?.outcome === 'failed';
  const retest = ['failed_test_not_rerun','test_result_unclear'].some(code => item.missing_evidence?.includes(code));
  const checking = item.missing_evidence?.some(x => ['turn_unfinished','code_changed_after_commit','work_remains'].includes(x));
  const result = latest ? (subject && subject !== title ? subject : '已提交程式修改') : '已執行測試';
  const done = previous && result.length <= 36 && !(result.includes('摘要') && previous.includes('一頁'))
    ? result+'。'+previous+'。' : result+'。';
  const base = {title, action:subject, activity:[activity,date,localDate(test?.ended_at)].sort().at(-1), done};
  if (item.changed_after_decision) return {...base,label:'有新變動',tone:'active'};
  if (status === 'done' && !failed) return {...base,label:'驗收完成',tone:'done'};
  if (!failed && retest) return {
    ...base, label:'紀錄不完整', tone:'quiet',
    blocked:test?.outcome === 'passed'
      ? '最近一次測試已通過，但部分舊紀錄找不到相符的重測結果。'
      : '部分測試沒有明確結果，還不能確認是否通過。',
  };
  if (failed) return {
    ...base, label:'測試未通過', tone:'blocked',
    blocked:'最近一次測試未通過。',
    next:'重測先前失敗的項目。',
  };
  return {
    ...base, label:checking ? '進行中' : '尚未驗證', tone:checking ? 'active' : 'quiet',
    next:item.missing_evidence?.includes('code_changed_after_commit') ? '提交最新的修改。' : '',
  };
}

export function projectBrief(snapshot, lastActivity) {
  const entries = progressColumns(snapshot?.columns).flatMap(({key,items}) =>
    items.filter(item => item && !item.no_session && !assessmentOnly(item)).map(item => ({item,key})));
  const changes = new Map();
  for (const {item} of entries) {
    if (item.openspec_change_id && !item.missing_evidence?.includes('not_yet_grouped') && line(item.title) &&
        [item.done_text,item.blocked_text,item.next_text].some(line) && !/^#?\s*Work Packet\b/i.test(item.title))
      changes.set(item.openspec_change_id, plain(line(item.title).split('：')[0]));
  }
  const rows = [];
  let newestPending = localDate(lastActivity);
  for (const {item,key} of entries) {
    const activity = localDate(item.last_activity_date);
    const title = line(item.title).replace(/^\[(?:Execute|Plan|Review)\]\s*/i,'');
    const pending = item.missing_evidence?.includes('not_yet_grouped') ||
      !title || /^#?\s*Work Packet\b/i.test(title) || ![item.done_text,item.blocked_text,item.next_text].some(line);
    const change = pending ? linkedChange(item,changes) : item.openspec_change_id;
    const row = pending ? localRow(item, changes.get(change), activity, key)
      : { title:plain(title), activity, ...describe(item,key) };
    if (!row) {
      if (activity > newestPending) newestPending = activity;
      continue;
    }
    const look = pending || row.tone === 'done' ? undefined : lookedBack(item);
    const models = (item.models || []).filter(m => typeof m === 'string' && /^[\w.-]{1,50}$/.test(m) && m !== 'unknown');
    const lane = ['done','developed','verify'].includes(row.tone) ? row.tone
      : row.label === '尚未開始' ? 'planned' : 'active';
    const id = change ? 'change:'+change : pending ? 'item:'+item.id : 'title:'+row.title;
    const unclear = lane === 'done' && item.decided_by !== 'user'
      ? (item.missing_evidence || []).filter(code => ['test_result_unclear','edit_records_unknown'].includes(code)) : [];
    const reminder = [row.note && !ASKS_USER.test(row.note) ? '附註：'+row.note : '', row.unproven ? '這項工作不留程式紀錄，依對話結果判斷。' : '', unclear.length ? '提醒：'+evidenceLabels(unclear) : ''].filter(Boolean).join(' ');
    const gap = missingLine(item,row);
    // The page informs; it never hands work to the user.
    const blocked = ASKS_USER.test(row.blocked) ? '' : row.blocked;
    const next = ASKS_USER.test(row.next) ? '' : row.next;
    rows.push({...row, blocked, next, gap, lane, models, id, reminder, look});
  }
  const priority = ['active','planned','developed','verify','done'];
  rows.sort((a,b) => b.activity.localeCompare(a.activity) || priority.indexOf(a.lane)-priority.indexOf(b.lane));
  const groups = new Map();
  for (const {look, ...row} of rows) {
    if (!groups.has(row.id)) groups.set(row.id,{ card:row, looks:[] });
    const { card, looks } = groups.get(row.id);
    card.models = [...new Set([...card.models,...row.models])];
    if (row.lane !== 'done') looks.push(look);
  }
  const cards = [...groups.values()].map(({card, looks}) => {
    // Every unfinished part needs its own conclusion, and the least finished one counts.
    if (card.lane === 'done' || !looks.every(Boolean)) return card;
    const lane = looks.some(look => look.tone === 'verify') ? 'verify' : 'done';
    const { label, found, waits = '' } = looks.filter(look => look.tone === lane).sort((a,b) => b.at.localeCompare(a.at))[0];
    return {...card, label, tone:lane, lane, blocked:'', next:'', gap:waits, reminder:found};
  });
  const items = cards.slice(0,3);
  const unknownPending = snapshot?.waiting_to_organise_count > 0 &&
    !entries.some(({item}) => item.missing_evidence?.includes('not_yet_grouped') && localDate(item.last_activity_date));
  const stale = !!items.length && (newestPending > items[0].activity || unknownPending);
  const notice = snapshot?.warnings?.length || snapshot?.unreadable_sources?.length
    ? '部分紀錄讀取不完整。'
    : stale ? '較新的活動尚未整理。' : '';
  return { items, cards, notice, stale };
}

const LANES = [['planned','尚未開始'],['active','正在做'],['stalled','停住了'],['developed','只剩收尾'],['verify','做完等驗證'],['done','驗收完成']];
const STALLED_DAYS = 7, OLD_DAYS = 30;

// Lanes depend on today, so a quiet card moves by itself and returns on new activity.
export function boardLanes(cards, now = new Date().toISOString()) {
  const today = Date.parse(localDate(now).slice(0,10));
  const idle = card => {
    const days = (today - Date.parse(card.activity.slice(0,10))) / 864e5;
    return Number.isFinite(days) ? days : Infinity;
  };
  const lanes = LANES.map(([key,label]) => {
    const all = cards.filter(card => key === (card.lane === 'active' && idle(card) > STALLED_DAYS ? 'stalled' : card.lane));
    const folds = !['planned','active'].includes(key);
    return { key, label, count:all.length,
      cards:all.filter(card => !folds || idle(card) <= OLD_DAYS), older:all.filter(card => folds && idle(card) > OLD_DAYS) };
  });
  const parts = ['done','verify','developed','active','stalled','planned'].map(key => lanes.find(l => l.key === key))
    .filter(l => l.count).map(l => l.label+' '+l.count);
  return { lanes, conclusion:parts.length ? '共 '+cards.length+' 項：'+parts.join('、')+'。' : '' };
}

// Only observe the local snapshot. POST /refresh may invoke a paid provider.
export function watchProgress({read, update, failed, events=window, doc=document, clock=window}) {
  let stopped = false, request;
  async function refresh() {
    if (stopped || doc.hidden || request) return;
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 30000);
    try {
      const data = await read(request.signal);
      if (!stopped) update(data);
    } catch {
      if (!stopped) failed();
    } finally {
      clearTimeout(timeout);
      request = null;
    }
  }
  const timer = clock.setInterval(refresh, 60000);
  events.addEventListener('focus', refresh);
  doc.addEventListener('visibilitychange', refresh);
  return () => {
    stopped = true;
    request?.abort();
    clock.clearInterval(timer);
    events.removeEventListener('focus', refresh);
    doc.removeEventListener('visibilitychange', refresh);
  };
}
