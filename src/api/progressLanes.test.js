import test from 'node:test';
import assert from 'node:assert/strict';
import { projectBrief, boardLanes } from './projectBrief.js';

const TODAY = '2026-12-24T04:00:00Z';
const feat = [{ certainty:'certain', subject:'feat: search' }];
const row = (id, day, extra = {}) => ({ id, title:'工作'+id, done_text:'已寫好搜尋。', last_activity_date:day+'T04:00:00Z', ...extra });
const board = columns => boardLanes(projectBrief({ columns }).cards, TODAY);
const one = (extra, key = 'needs_confirmation', day = '2026-12-23') => {
  const lane = board({ [key]:[row(1, day, extra)] }).lanes.find(l => l.cards.length + l.older.length);
  return { lane:lane.key, gap:[...lane.cards, ...lane.older][0].gap };
};

test('結論句列出總數，各欄相加等於總數，空的欄位不寫', () => {
  const { conclusion, lanes } = board({
    done:[row(1,'2026-12-20')], in_progress:[row(2,'2026-12-23'), row(3,'2026-12-10'), row(4,'2026-10-01')],
    needs_confirmation:[row(5,'2026-12-22',{ commits:feat, next_text:'安裝新版。' })],
  });
  assert.equal(conclusion, '共 5 項：驗收完成 1、只剩收尾 1、正在做 1、停住了 2。');
  assert.equal(lanes.reduce((n, l) => n + l.count, 0), 5);
  assert.equal(board({}).conclusion, '');
});

test('7 天內算正在做，第 8 天算停住，日期不明不冒充正在做', () => {
  assert.equal(one({}, 'in_progress', '2026-12-17').lane, 'active');
  assert.equal(one({}, 'in_progress', '2026-12-16').lane, 'stalled');
  assert.equal(one({ last_activity_date:null }, 'in_progress').lane, 'stalled');
});

test('超過 30 天的收合但仍計數，正在做與尚未開始不收合', () => {
  const { lanes } = board({ in_progress:[row(1,'2026-11-24'), row(2,'2026-11-23')], done:[row(3,'2026-10-01')], not_started:[row(4,'2026-10-01')] });
  const get = key => lanes.find(l => l.key === key);
  assert.deepEqual([get('stalled').count, get('stalled').cards.length, get('stalled').older.length], [2,1,1]);
  assert.deepEqual([get('done').count, get('done').older.length], [1,1]);
  assert.equal(get('planned').cards.length, 1);
});

test('只剩收尾要有提交且只差檢查或上線，其餘不算', () => {
  for (const extra of [{ next_text:'安裝新版。' }, { blocked_text:'還沒部署。', next_text:'部署到正式站。' }, { next_text:'推送到遠端。', blocked_text:'無。' }])
    assert.equal(one({ commits:feat, ...extra }).lane, 'developed', JSON.stringify(extra));
  for (const extra of [{ commits:[] }, { next_text:'檢查後還要開發匯出。' }, { blocked_text:'尚未驗證，且匯出功能還沒寫。' }, { next_text:'安裝後修正排序。' },
    { next_text:'部署前先補上登入。' }, { missing_evidence:['openspec_tasks_unticked'] }, { missing_evidence:['turn_unfinished'] },
    { missing_evidence:['failed_test_not_rerun'] }, { next_text:'確認結果；再補上匯出。' }, { blocked_text:'日文版尚未完成；手機尚未驗證。' }, { latest_test_result:{ outcome:'failed' } }, { decided_by:'user' }, { done_text:'' },
    { next_text:'' }, { changed_after_decision:true }])
    assert.equal(one({ commits:feat, next_text:'安裝新版。', ...extra }).lane, 'active', JSON.stringify(extra));
});

test('每張未完成的卡都說還差什麼，判斷不了就直說', () => {
  assert.equal(one({ latest_test_result:{ outcome:'failed' } }).gap, '測試沒過');
  assert.equal(one({ blocked_text:'連接器還沒寫。' }).gap, '連接器還沒寫。');
  assert.equal(one({ blocked_text:'無。', next_text:'補上匯出。' }).gap, '還差：補上匯出。');
  assert.equal(one({ missing_evidence:['openspec_tasks_unticked'] }).gap, '規格裡還有步驟沒做完');
  assert.equal(one({ missing_evidence:['code_changed_after_commit'] }).gap, '最新的修改還沒提交');
  assert.equal(one({ changed_after_decision:true }, 'done').gap, '完成後又有新的修改');
  assert.equal(one({}).gap, '紀錄不足，無法判斷');
  assert.equal(one({ next_text:'若要恢復，先核對設定。' }).gap, '紀錄不足，無法判斷');
  assert.equal(one({}, 'done').gap, '');
});

test('不把工作丟給使用者', () => {
  assert.equal(one({ blocked_text:'請使用者掃描 QR Code。' }).gap, '還沒實際檢查過');
  assert.equal(one({ next_text:'使用者決定要不要刪除。' }).gap, '做法還沒定案');
  assert.equal(one({ blocked_text:'等您。' }).gap, '紀錄不足，無法判斷');
  assert.equal(one({ blocked_text:'等使用者看過。', next_text:'補上匯出。' }).gap, '還差：補上匯出。');
  const cards = projectBrief({ columns:{ needs_confirmation:[row(1,'2026-12-23',{ blocked_text:'連接器還沒寫。', next_text:'請使用者確認。' })] } }).cards;
  assert.doesNotMatch(JSON.stringify(cards), /使用者|您/);
});

test('舊的測試失敗要有交付紀錄才算收尾，而且一定寫出來', () => {
  const card = one({ commits:feat, done_text:'已合併並部署。', blocked_text:'尚未用真實帳號完整驗證。', missing_evidence:['failed_test_not_rerun'] });
  assert.equal(card.lane, 'verify');
  assert.equal(card.gap, '尚未用真實帳號完整驗證。另外，先前沒過的測試找不到重測紀錄。');
});

test('碰到用量上限是過去的事，不當成還差什麼', () => {
  assert.equal(one({ blocked_text:'中途幾次碰到用量上限。', next_text:'補上匯出。' }).gap, '還差：補上匯出。');
});

test('做完只等驗證的自成一欄，寫出在等什麼，不算驗收完成', () => {
  for (const extra of [{ blocked_text:'真正的手機畫面尚未驗證。' }, { next_text:'等下一次自然排程，確認實際結果。' }, { blocked_text:'還沒等到真實額度重設事件。' },
    { next_text:'觀察下一次排程產生的摘要。', blocked_text:'中途碰到用量上限。' }, { blocked_text:'還有 7 個既有警告，屬於另一個修復範圍。', next_text:'下次排程確認結果。' }])
    assert.equal(one({ commits:feat, ...extra }).lane, 'verify', JSON.stringify(extra));
  assert.equal(one({ commits:feat, next_text:'等下一次自然排程，確認實際結果。' }).gap, '還差：等下一次自然排程，確認實際結果。');
  assert.match(board({ needs_confirmation:[row(1,'2026-12-01',{ commits:feat, next_text:'觀察下一次排程。' })] }).conclusion, /做完等驗證 1/);
});

test('沒有提交的工作，要確定沒改過程式才算做完等驗證', () => {
  const extra = { done_text:'已輸出成片。', next_text:'確認成片播放正常。', missing_evidence:['no_certain_commit','code_changed_after_commit'] };
  assert.equal(one({ ...extra, known_edit:'none' }).lane, 'verify');
  for (const known_edit of [undefined, 'uncommitted', 'unknown']) assert.equal(one({ ...extra, known_edit }).lane, 'active', String(known_edit));
  assert.equal(one({ commits:feat, next_text:'觀察下一次排程。', known_edit:'uncommitted', missing_evidence:['code_changed_after_commit'] }).lane, 'active');
  for (const bad of [{ blocked_text:'這次的修改還沒 commit。' }, { done_text:'已提出三個做法。' }, { missing_evidence:['no_certain_commit','turn_unfinished'] }])
    assert.equal(one({ ...extra, known_edit:'none', ...bad }).lane, 'active', JSON.stringify(bad));
});

test('純查詢有答案就是完成，限制只當附註', () => {
  const ask = { done_text:'已確認專案沒有使用這個套件，不需要更新。', blocked_text:'沒有檢查這台電腦上的其他專案。', known_edit:'none',
    missing_evidence:['no_certain_commit','code_changed_after_commit','work_remains'] };
  const { cards } = projectBrief({ columns:{ in_progress:[row(1,'2026-12-01', ask)] } });
  assert.equal(cards[0].lane, 'done');
  assert.equal(cards[0].gap, '');
  assert.equal(cards[0].reminder, '附註：沒有檢查這台電腦上的其他專案。');
  for (const bad of [{ known_edit:undefined }, { known_edit:'unknown' }, { known_edit:'uncommitted' }, { next_text:'逐項修補套件。' }, { blocked_text:'後端還要逐項確認。' },
    { done_text:'已確認原因並修正設定。' }, { missing_evidence:['turn_unfinished'] }, { missing_evidence:['failed_test_not_rerun'] }, { missing_evidence:['edit_records_unknown'] },
    { decided_by:'user' }, { latest_test_result:{ outcome:'failed' } }, { done_text:'目前無法確認原因。' }])
    assert.notEqual(one({ ...ask, ...bad }).lane, 'done', JSON.stringify(bad));
});

test('有提交而且只剩附註才算完成', () => {
  const extra = { commits:feat, blocked_text:'還有 7 個既有警告，屬於另一個修復範圍。', next_text:'若要處理警告，另開工作。', missing_evidence:['work_remains'], known_edit:'committed' };
  assert.equal(one(extra).lane, 'done');
  assert.equal(one({ ...extra, blocked_text:'', next_text:'無。' }).lane, 'done');
  assert.notEqual(one({ ...extra, blocked_text:'', next_text:'' }).lane, 'done');
  const branch = one({ ...extra, done_text:'排序已修正，並推送到修復分支。' });
  assert.deepEqual([branch.lane, branch.gap], ['developed', '還沒看到合併到主線的紀錄。']);
  for (const bad of [{ missing_evidence:['work_remains','failed_test_not_rerun'] }, { missing_evidence:['work_remains','code_changed_after_commit'] }, { commits:[] }, { next_text:'補上匯出。' }])
    assert.notEqual(one({ ...extra, ...bad }).lane, 'done', JSON.stringify(bad));
});

test('看不懂的句子當作還沒做', () => {
  for (const text of ['匯出格式仍有疑問。', '觀察下一次排程；匯出仍有疑問。', '等額度恢復後，繼續複查剩下的卡片。', '驗證下一份報告，之後再做推播。', '確認能不能支援新格式，再決定做法。'])
    assert.equal(one({ commits:feat, next_text:text }).lane, 'active', text);
});

test('不留程式的工作做完就是完成，並註明依據', () => {
  const item = { done_text:'已將舊檔案移到垃圾桶，應用程式資料夾只剩新版。', blocked_text:'沒有', next_text:'不需要再處理', known_edit:'none', missing_evidence:['no_certain_commit','code_changed_after_commit'] };
  const { cards } = projectBrief({ columns:{ in_progress:[row(1,'2026-12-01',item)] } });
  assert.equal(cards[0].lane, 'done');
  assert.match(cards[0].reminder, /依對話結果判斷/);
  for (const bad of [{ known_edit:'unknown' }, { done_text:'已完成匯出功能。' }, { done_text:'已完成文章草稿。' }, { next_text:'補上封面。' }, { missing_evidence:['turn_unfinished'] }])
    assert.notEqual(one({ ...item, ...bad }).lane, 'done', JSON.stringify(bad));
});

test('確認修好的東西是檢查，不是新工作', () => {
  assert.equal(one({ commits:feat, next_text:'確認修正已生效。' }).lane, 'verify');
  assert.equal(one({ commits:feat, next_text:'確認排程能自己成功上傳。' }).lane, 'verify');
  assert.equal(one({ commits:feat, next_text:'由使用者決定是否合併。' }).lane, 'developed');
  for (const text of ['確認後修改設定。', '確認並修正錯誤。', '確認原因，修正錯誤。', '決定是否改用新格式。']) assert.equal(one({ commits:feat, next_text:text }).lane, 'active', text);
});

const closed = { outcome:'closed', basis:'evidence', evidence_at:'2026-12-20T04:00:00Z', quote:'重跑全部通過', remaining:[], overrides_gaps:true };
const optional = { outcome:'closed', basis:'nothing_required', evidence_at:null, quote:null, remaining:['之後可再美化圖示。'], overrides_gaps:false };
const waiting = { ...closed, outcome:'verify', remaining:['觀察三天的排程。'] };
const seen = (...rows) => projectBrief({ columns:{ in_progress:rows } }).cards;
const old = (extra = {}, id = 1) => row(id, '2026-11-20', { next_text:'重跑測試並修正。', commits:feat, ...extra });

test('後來的對話證實做完的卡歸到驗收完成，寫出日期和原句', () => {
  const [card] = seen(old({ look_back:closed, latest_test_result:{ outcome:'failed' }, known_edit:'uncommitted' }));
  assert.deepEqual([card.lane, card.label, card.gap, card.next, card.blocked], ['done','驗收完成','','','']);
  assert.match(card.reminder, /2026-12-20）.*「重跑全部通過」/);
  assert.equal(card.look, undefined);
  assert.equal(seen(old())[0].lane, 'active');
});

test('還要觀察的卡歸到做完等驗證，寫出在等什麼', () => {
  const [card] = seen(old({ look_back:waiting }));
  assert.deepEqual([card.lane, card.label, card.gap], ['verify','做完等驗證','還在等：觀察三天的排程。']);
  assert.equal(seen(old({ look_back:{ ...waiting, remaining:['請您確認畫面'] } }))[0].gap, '還沒實際檢查過');
});

test('只剩可做可不做的事，列出來並算完成，但不蓋過測試沒過或沒提交', () => {
  const [card] = seen(old({ look_back:optional }));
  assert.equal(card.lane, 'done');
  assert.match(card.reminder, /可做可不做.*之後可再美化圖示/);
  assert.equal(seen(old({ look_back:optional, commits:[], known_edit:'none' }))[0].lane, 'done');
  // A command that may have touched code is not a known edit.
  assert.equal(seen(old({ look_back:optional, commits:[], known_edit:'none', missing_evidence:['code_changed_after_commit'] }))[0].lane, 'done');
  for (const extra of [{ latest_test_result:{ outcome:'failed' } }, { known_edit:'uncommitted' }, { known_edit:'committed', missing_evidence:['code_changed_after_commit'] }, { missing_evidence:['code_changed_after_commit'] }, { commits:[], known_edit:'unknown' }])
    assert.equal(seen(old({ look_back:{ ...optional, overrides_gaps:true }, ...extra }))[0].lane, 'active', JSON.stringify(extra));
});

test('結果提到程式、又可能有沒提交的修改時，不當成完成；失敗沒重測也一樣', () => {
  const maybe = { look_back:optional, known_edit:'none', missing_evidence:['code_changed_after_commit'] };
  for (const commits of [feat, []]) {
    assert.equal(seen(old({ ...maybe, commits, done_text:'已修正程式並部署功能。' }))[0].lane, 'active');
    const [card] = seen(old({ ...maybe, commits, done_text:'已確認四家餐廳並寫入清單。' }));
    assert.equal(card.lane, 'done');
    assert.match(card.reminder, /依對話結果判斷/);
  }
  assert.equal(seen(old({ look_back:optional, missing_evidence:['failed_test_not_rerun'] }))[0].lane, 'active');
  const [card] = seen(old({ look_back:closed, missing_evidence:['failed_test_not_rerun'] }));
  assert.equal(card.lane, 'done');
  assert.match(card.reminder, /先前沒過的測試找不到重測紀錄/);
  const wait = extra => seen(old({ look_back:{ ...waiting, ...extra }, missing_evidence:['failed_test_not_rerun'] }))[0];
  assert.equal(wait().gap, '還在等：觀察三天的排程。另外，先前沒過的測試找不到重測紀錄。');
  assert.equal(wait({ remaining:[] }).gap, '還沒實際檢查過。另外，先前沒過的測試找不到重測紀錄。');
});

test('硬性事實永遠蓋過回頭檢查的結論', () => {
  for (const extra of [{ missing_evidence:['openspec_tasks_unticked'] }, { missing_evidence:['openspec_tasks_unknown'] }, { missing_evidence:['turn_unfinished'] },
    { decided_by:'user' }, { reject_reason:'不對' }, { changed_after_decision:true }])
    assert.equal(seen(old({ look_back:closed, ...extra }))[0].lane, 'active', JSON.stringify(extra));
  for (const extra of [{ latest_test_result:{ outcome:'failed' } }, { known_edit:'uncommitted' }])
    assert.equal(seen(old({ look_back:{ ...closed, overrides_gaps:false }, ...extra }))[0].lane, 'active', JSON.stringify(extra));
});

test('一張卡代表多項時，每一項都要有結論，取最沒完成的那個', () => {
  const same = (id, extra) => old({ title:'同一件事', ...extra }, id);
  const older = { ...closed, evidence_at:'2026-12-01T04:00:00Z', quote:'較舊的句子' };
  const lane = (...rows) => { const cards = seen(...rows); assert.equal(cards.length, 1); return cards[0]; };
  assert.equal(lane(same(1,{ look_back:closed }), same(2,{})).lane, 'active');
  assert.equal(lane(same(1,{ look_back:closed }), same(2,{ look_back:waiting })).lane, 'verify');
  assert.match(lane(same(1,{ look_back:older }), same(2,{ look_back:closed })).reminder, /重跑全部通過/);
});
