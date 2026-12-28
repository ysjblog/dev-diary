import test from 'node:test';
import assert from 'node:assert/strict';
import { progressColumns, waitingTime, knownValue, pendingBadge, progressReason, sessionTarget, fetchProgressAi, setProgressAi, refreshProgress, progressAction, mergeProgress, splitProgress } from './progress.js';
import { evidenceLabels, refreshMessages, splitTurnIds } from './progress.js';
import { cardFace, cardDetails, cardMetaTags, sessionMetaTags, turnPreview, turnTextWarning, commitLabel, notWorkMessage, compactAiVisibility, formatProgressDate } from './progress.js';

test('進度日期以台北時間顯示，日期與無效值保持明確', () => {
  assert.equal(formatProgressDate('2026-12-13T07:29:06.000Z'), '2026-12-13 15:29');
  assert.equal(formatProgressDate('2026-01-01T18:30:00Z'), '2026-01-02 02:30');
  assert.equal(formatProgressDate('2026-12-13'), '2026-12-13');
  for (const value of [null, '', 'unknown', 'not a date', '2026-02-30', '2026-02-30T00:00:00Z']) assert.equal(formatProgressDate(value), '未知');
  assert.match(commitLabel({ committed_at: '2026-12-13T07:29:06.000Z' }), /2026-12-13 15:29/);
});

test('重點與其他資訊只列已知值，缺少的依據集中提示', () => {
  const item = { done_text:'完成', blocked_text:'等待', next_text:'繼續', decided_by:'user',
    decision_at:'2026-01-01T18:30:00Z', reject_reason:'缺資料', start_date:'2026-01-01' };
  const details = cardDetails(item);
  assert.deepEqual(details.points, [['做了什麼','完成'], ['卡在哪','等待'], ['下一步','繼續']]);
  assert.deepEqual(details.tags, ['開始 2026-01-01','使用者決定 2026-01-02 02:30','還沒完成的原因：缺資料']);
  assert.deepEqual(details.unknown, ['提交紀錄','測試結果']);
  const partial = cardDetails({decided_by:'evidence', done_text:'unknown', next_text:'  '});
  assert.deepEqual(partial.tags, ['紀錄依據決定']);
  assert.deepEqual(partial.points, []);
  assert.deepEqual(partial.unknown, ['開始日期','決定日期','提交紀錄','測試結果']);
  const full = cardDetails({...item, commits:[{commit_hash:'123456789abc',subject:'更新',certainty:'uncertain',committed_at:'2026-01-01'}],
    latest_test_result:{outcome:'failed',ended_at:'2026-01-02'}, missing_evidence:['no_certain_commit','failed_test_not_rerun']});
  assert.deepEqual(full.unknown, []);
  assert.match(full.evidence[0].text, /1234567 更新.*來源不確定/);
  assert.match(full.evidence[1].text, /失敗.*2026-01-02/);
  assert.equal(full.evidence.length, 4);
});

test('正面分列工具及模型，跨日用台北日期，無對話規格不加標籤', () => {
  assert.deepEqual(cardMetaTags({last_activity_date:'2026-12-08T18:00:00Z', tools:['A','B'], models:['m1','m2'],session_count:2}),
    ['12-09','A','B','m1','m2','2 筆對話']);
  assert.ok(cardMetaTags({models:['unknown']}).includes('模型未知'));
  assert.deepEqual(cardMetaTags({no_session:true,openspec_change_id:'draft'}), []);
});

test('空對話保留零值，未知的 session 欄位只列一次', () => {
  assert.deepEqual(sessionMetaTags({title:'查詢',date:'2026-12-09',duration:0,tool:'A',models:['m1','m2'],effort:['unknown'],token_total:0,turns:[]}),
    {tags:['2026-12-09','0 秒','A','m1','m2','整個 session 合計 0 tokens'],unknown:['推理強度','分支']});
  assert.deepEqual(sessionMetaTags({models:['unknown'],turns:[]}).tags, []);
  assert.deepEqual(splitTurnIds([{turns:[]}], [1]), []);
});

test('預覽只取第一行 60 字，遮蔽失敗及未識別狀態只顯示警告', () => {
  assert.equal(turnPreview({text_state:'ok',request:'第一行\n下一行'}), '第一行');
  assert.equal(turnPreview({text_state:'ok',request:'字'.repeat(61)}), '字'.repeat(60)+'…');
  for (const text_state of ['masking_failed','unavailable',undefined]) {
    assert.equal(turnPreview({text_state,request:'不可見',reply:'不可見'}), turnTextWarning(text_state));
  }
});

test('對話讀取失敗、提交來源與非工作數量有清楚說明', () => {
  assert.equal(turnTextWarning('masking_failed'), '這段內容無法安全讀取');
  assert.equal(turnTextWarning('unavailable'), '這段內容目前讀不到');
  assert.equal(turnTextWarning('ok'), '');
  assert.equal(turnTextWarning('other'), '這段內容目前讀不到');
  assert.match(commitLabel({commit_hash:'abc',subject:'change',committed_at:'today',certainty:'uncertain'}), /來源不確定/);
  assert.doesNotMatch(commitLabel({certainty:'certain'}), /來源不確定/);
  assert.match(commitLabel({}), /來源不確定/);
  assert.match(commitLabel({certainty:'certain',subject:'feat',linked_by:'files'}), /依檔案對應/);
  assert.doesNotMatch(commitLabel({certainty:'certain',subject:'feat',linked_by:'direct'}), /依檔案對應/);
  assert.equal(notWorkMessage(2), '非工作 2 筆');
  assert.equal(notWorkMessage(0), '');
});

test('精簡設定在啟用後有不可用原因時顯示原因，不再顯示同意按鈕', () => {
  assert.deepEqual(compactAiVisibility({enabled:true,reason:'provider_unavailable'}), {show:true, showConsent:false});
  assert.deepEqual(compactAiVisibility({enabled:true,reason:null}), {show:false, showConsent:false});
  assert.deepEqual(compactAiVisibility({enabled:false}), {show:true, showConsent:true});
  assert.match(progressReason('provider_unavailable', ['Claude Code']), /Claude Code/);
  assert.match(progressReason('provider_unavailable', []), /可使用的工具：無/);
});

test('進度提示保留整理原因、剩餘數量和來源錯誤', () => {
  assert.deepEqual(refreshMessages({counts:{reason:'provider_quota',turns_remaining:2},reading:{error:'progress_reader_failed'}}), ['AI 額度不足，請稍後重試。','等待整理 2 筆','讀取紀錄失敗，顯示上次保存的資料。']);
  assert.deepEqual(refreshMessages({counts:{skipped_no_turns:1}}), ['所選日期沒有新的工作紀錄。']);
});
test('證據和拆分對話保留實際選擇', () => {
  assert.match(evidenceLabels(['no_passing_test', 'openspec_tasks_unknown']), /測試/);
  assert.deepEqual(splitTurnIds([{turns:[{id:1},{id:2}]}], [2]), [2]);
  assert.deepEqual(splitTurnIds([{turns:[{id:1}]}], [1]), []);
});

test('進度欄位順序、未知值、等待時間與清單提示', () => {
  assert.deepEqual(progressColumns({done:[{id:4}],in_progress:[{id:2}]}).map(c => [c.key,c.items.length]), [['not_started',0],['in_progress',1],['needs_confirmation',0],['done',1]]);
  assert.equal(knownValue('unknown'), '未知'); assert.equal(knownValue(null), '未知'); assert.equal(knownValue(0), '0');
  assert.equal(waitingTime('2026-01-01T00:00:00Z', Date.parse('2026-01-03T01:00:00Z')), '已等 2 天');
  assert.equal(waitingTime('2026-01-01T00:00:00Z', Date.parse('2026-01-01T05:00:00Z')), '已等 5 小時');
  assert.equal(waitingTime(null), '未知'); assert.equal(pendingBadge(0), ''); assert.equal(pendingBadge(2), '2 待確認');
  assert.deepEqual(sessionTarget({id:42}), {tab:'sessions',sessionId:42}); assert.equal(sessionTarget({}), null);
});

test('原因與可用工具以白話呈現', () => {
  for (const code of ['no_turns','source_unreadable','consent_off','consent_changed','provider_failed','provider_not_contained','isolation_unavailable','progress_reader_failed','provider_quota','provider_auth','masking_failed','context_too_small','prompt_too_long','tool_call','provider_skipped','refresh_failed','verification_required','unreadable','over_size','output_limit','timeout','worker_failed','store_failed','waiting_to_organise','no_activity','changes_unreadable','tasks_unreadable','git_unreadable','evidence_store_failed','lease_lost','project_not_found','invalid_batch','batch_conflict','progress_refresh_running']) assert.notEqual(progressReason(code), '未知', code);
  assert.match(progressReason('provider_not_contained', ['Claude Code']), /Claude Code/);
});

test('進度請求使用正確路徑、資料及衝突提示', async () => {
  const original = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push([url,init]); return {ok:true,json:async()=>({ok:true})}; };
  try {
    await fetchProgressAi(); await setProgressAi({enabled:true,agent_id:'a',consent_fingerprint:'f'}); await refreshProgress(1); await progressAction(1,2,{action:'confirm',revision:3}); await mergeProgress(1,2,{into_item_id:3,revision:3,into_revision:4}); await splitProgress(1,2,{turn_ids:[7],revision:3});
    assert.deepEqual(calls.map(([url,init])=>[url,init.method || 'GET']), [['/api/settings/progress-ai','GET'],['/api/settings/progress-ai','PUT'],['/api/projects/1/progress/refresh','POST'],['/api/projects/1/progress/items/2','PATCH'],['/api/projects/1/progress/items/2/merge','POST'],['/api/projects/1/progress/items/2/split','POST']]);
    assert.deepEqual(JSON.parse(calls[1][1].body), {enabled:true,agent_id:'a',consent_fingerprint:'f'});
    for (const [status,error] of [[409,'progress_refresh_running'],[409,'progress_item_conflict'],[409,'progress_consent_changed'],[503,'database_busy']]) { globalThis.fetch = async () => ({ok:false,status,json:async()=>({error})}); await assert.rejects(refreshProgress(1), /重試|重新/); }
  } finally { globalThis.fetch = original; }
});

test('專案清單保留待確認數量', async () => {
  const { toProjectListItem } = await import('./projects.js');
  assert.equal(pendingBadge(toProjectListItem({ progress_pending_confirmation: 2 }).pendingConfirmation), '2 待確認');
  assert.equal(pendingBadge(toProjectListItem({ progress_pending_confirmation: 0 }).pendingConfirmation), '');
});

test('正面只取第一句、依序回退，測試失敗不標通過', () => {
  const item = {
    done_text: '完成搜尋。還有其他細節。', blocked_text: '等回覆', next_text: '重新測試',
    evidence_present: { certain_commit: true, test_result: true }, latest_test_result: { outcome: 'failed' },
    missing_evidence: ['failed_test_not_rerun'], session_count: 2, changed_after_decision: true,
    status: 'needs_confirmation', waiting_since: '2026-01-01T00:00:00Z',
  };
  assert.deepEqual(cardFace(item, Date.parse('2026-01-02T00:00:00Z')), {
    summary: '完成搜尋。', chips: ['✓ 提交', '測試未過', '確認後又有更動', '已等 1 天'],
  });
  assert.equal(cardFace({ ...item, done_text: ' ' }).summary, '等回覆');
  assert.equal(cardFace({ ...item, done_text: null, blocked_text: '' }).summary, '重新測試');
  assert.deepEqual(cardFace({ no_session: true, openspec_change_id: 'draft', session_count: 0,
    missing_evidence: ['no_certain_commit'] }), { summary: '', chips: ['規格變更・尚無對話'] });
  assert.deepEqual(cardFace({ missing_evidence: ['no_certain_commit','no_passing_test'], session_count: 0,
    changed_after_decision: true, changed_after_decision_kind: 'move' }).chips,
    ['無測試紀錄','缺提交','移動後又有更動']);
  assert.deepEqual(cardFace({ missing_evidence: ['code_changed_after_tests'], evidence_present: { certain_commit: true } }).chips,
    ['✓ 提交','無測試紀錄']);
  assert.deepEqual(cardFace({ missing_evidence: [], latest_test_result: { outcome: 'passed' } }).chips, ['✓ 測試']);
});

test('唯讀看板顯示模型和日期，排除原始對話與手動操作', async () => {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { default: Board } = await vite.ssrLoadModule('/src/components/ProgressBoard.jsx');
    const item = { id: 1, title: '更新索引', status: 'done', done_text: '已更新', next_text: '待檢查',
      sessions:[{id:2, title:'測試', turns:[{id:3,text_state:'masking_failed',request:'不可見',reply:'不可見'},
        {id:4,text_state:'ok',request:'第一行\n第二行',reply:'已回答'}]}, {id:5,turns:[]}],
      models:['model-a','model-b'], tools:['tool'], last_activity_date:'2026-12-09',
      session_count: 2, evidence_present: { test_result: true }, latest_test_result: { outcome: 'passed' } };
    const html = renderToStaticMarkup(createElement(Board, { messages: [], snapshot: {
      columns: { done: [item] }, not_work_count: 2, waiting_to_organise_count: 3, warnings: ['git_unreadable'],
    } }));
    assert.match(html, /更新索引/);
    assert.match(html, /驗收完成/);
    assert.match(html, /已更新/);
    assert.match(html, /model-a、model-b/);
    assert.match(html, /工作看板/);
    assert.doesNotMatch(html, /<button|<select|<input|不可見|第一行|待檢查|對話|確認完成|同意並開啟/);
    assert.match(html, /部分紀錄/);
  } finally {
    await vite.close();
  }
});

test('總覽不改狀態，規格連到對話後回主區，手動決定優先', async () => {
  const { overviewGroups } = await import('./progress.js');
  const spec = { id:1, no_session:true, openspec_change_id:'plan', status:'in_progress' };
  const cards = [spec, {...spec,id:2,decided_by:'user'}, {...spec,id:3,no_session:false},
    {id:4,status:'needs_confirmation'}, {id:5,status:'done'}, {id:6,status:'not_started'},
    {id:7,status:'in_progress',latest_test_result:{outcome:'failed'}},
    {id:8,status:'in_progress',missing_evidence:['not_yet_grouped']},
    {...spec,id:9,status:'needs_confirmation'}];
  const groups = items => Object.fromEntries(overviewGroups(items).map(g=>[g.key,g.items.map(i=>i.id)]));
  assert.deepEqual(groups(cards),{review:[4,9],blocked:[7],active:[2,3],planned:[6],pending:[8],spec:[1],done:[5]});
  assert.deepEqual(groups([]),{});
  assert.deepEqual(groups([{...spec,no_session:false}]),{active:[1]});
  assert.equal(spec.status,'in_progress');
});

test('總覽優先提示下一步、阻礙與已完成成果，對話按開始時間倒序', async () => {
  const { overviewHint, recentSessions } = await import('./progress.js');
  const item = {next_text:'看畫面',blocked_text:'等回覆',done_text:'已修改'};
  assert.equal(overviewHint({...item,status:'needs_confirmation'}),'看畫面');
  assert.equal(overviewHint({...item,status:'in_progress'}),'等回覆');
  assert.equal(overviewHint({...item,status:'done'}),'已修改');
  const sessions=[{id:1,date:null},{id:2,date:'2026-01-01'},{id:3,date:'2026-02-01'}];
  assert.deepEqual(recentSessions(sessions).map(s=>s.id),[3,2,1]);
  assert.equal(sessions[0].id,1);
});

test('回報完成仍在原待確認欄，共用對話只建議比較', async () => {
  const {overviewGroups, comparisonCandidates} = await import('./progress.js');
  const card={id:1,projectId:2,status:'needs_confirmation',completion_reported:true,sessions:[{id:6}],title:'功能 A'};
  const rows=[card,{...card,id:2,title:'另一件事'},{...card,id:3,projectId:3},{...card,id:4,sessions:[],title:'[Execute] 功能 A'},{...card,id:5,sessions:[],title:'功能 B'}];
  assert.equal(overviewGroups([card])[0].key,'reported');
  assert.deepEqual(comparisonCandidates(card,rows).map(x=>x.id),[2,4]);
  assert.equal(card.status,'needs_confirmation');
});

test('摘要依時間取三件事，略過原始指令、規格與同名舊卡，保留新紀錄提示', async () => {
  const { projectBrief } = await import('./projectBrief.js');
  const row = (title,day,extra={})=>({title,last_activity_date:'2026-12-'+day,done_text:'已寫好',...extra});
  const rows=[row('舊工作',10),row('設定',12),row('設定',14),row('日記',13),
    row('新功能',15,{blocked_text:'仍需實測。',next_text:'觀察下一次執行。'}),
    row('內部指令',16,{missing_evidence:['not_yet_grouped']}),row('規格',17,{no_session:true,openspec_change_id:'change'})];
  const brief=projectBrief({columns:{in_progress:rows}});
  assert.deepEqual(brief.items.map(i=>i.title),['新功能','設定','日記']);
  assert.match(brief.notice,/較新/);
  assert.equal(rows[0].title,'舊工作');
  assert.equal(projectBrief({columns:{in_progress:[null,{},rows[5],rows[6]]}}).items.length,0);
});

test('未核實不顯示已完成，過期決定和實際失敗有區別', async () => {
  const {projectBrief,projectPurpose}=await import('./projectBrief.js');
  const state=(key,extra)=>projectBrief({columns:{[key]:[{title:'功能',done_text:'完成初版',...extra}]}}).items[0].label;
  assert.equal(state('needs_confirmation',{completion_reported:true}),'尚未驗證');
  assert.equal(state('done',{changed_after_decision:true}),'有新變動');
  assert.equal(state('in_progress',{latest_test_result:{outcome:'failed'}}),'測試未通過');
  const purpose=content=>projectPurpose([{name:'README.md',content}]);
  assert.equal(purpose('# 測試\n\n這是協助整理日記的工具。其餘內容。'),'這是協助整理日記的工具。');
  assert.equal(purpose('# private\n\n<script>alert(1)</script>'),'');
  assert.equal(purpose('https://example.org/secret'),'');
});

test('沒有摘要才顯示看得懂的變更，不從提交猜測完成或帶入網址及代碼', async () => {
  const {recentChange,projectPurpose}=await import('./projectBrief.js');
  assert.equal(recentChange([{title:'fix(ui): 修正專案清單排序 (#17)'}]),'修正專案清單排序');
  for (const title of ['fix: token=abc', '更新 /Users/me/secret', '新增網址 https://a.com', '更新到 1ff1234','Merge main','<b>新增文字</b>'])
    assert.equal(recentChange([{title}]),'');
  assert.equal(projectPurpose([{name:'README.md',content:'# 測試\n\n探索台灣各地的餐廳。'}]),'探索台灣各地的餐廳。');
});

test('保留短摘要中的結果和限制，不把第一個分號前的故障當結論', async () => {
  const {projectBrief}=await import('./projectBrief.js');
  const [row]=projectBrief({columns:{needs_confirmation:[{title:'修復 CI',done_text:'先前檢查失敗；已修復。部署仍未驗證。'}]}}).items;
  assert.equal(row.done,'先前檢查失敗；已修復。部署仍未驗證。');
  assert.match(row.title,/自動檢查/);
});

test('專案用途只取介紹首句，後文用量不影響首句，敏感首句不顯示', async () => {
  const { projectPurpose } = await import('./projectBrief.js');
  const intro = content => projectPurpose([{name:'README.md',content}]);
  assert.equal(intro('這是開發日記。統計 token。'),'這是開發日記。');
  assert.equal(intro('這是 token 設定範例。'),'');
});

test('跨對話依確定的變更分支更新，丟棄過期阻礙，保留模型及提交日期', async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const old={title:'更新搜尋：索引',openspec_change_id:'search-index',done_text:'已建索引',blocked_text:'舊阻礙',last_activity_date:'2026-12-13',models:['model-a']};
  const fresh={title:'不能外洩',missing_evidence:['not_yet_grouped'],sessions:[{branch:'feature/search-index'}],models:['model-b','unknown'],last_activity_date:'2026-12-16',
    commits:[{certainty:'certain',subject:'fix(search): 修正索引排序',committed_at:'2026-12-16T17:30:00Z'}]};
  const view=projectBrief({columns:{done:[old],in_progress:[fresh]}});
  assert.equal(view.cards.length,1);
  assert.deepEqual(view.cards[0].models,['model-b','model-a']);
  assert.match(view.items[0].activity,/2026-12-17/);
  assert.match(view.items[0].done,/修正索引排序/);
  assert.doesNotMatch(JSON.stringify(view),/舊阻礙|不能外洩|已完成/);
  const mixed=projectBrief({columns:{done:[old],in_progress:[{...fresh,sessions:[{branch:'main'}]}]}});
  assert.equal(mixed.cards.length,2);
  assert.equal(projectBrief({columns:{in_progress:[{...fresh,commits:[{certainty:'uncertain',subject:'不可信'}]}]}}).cards.length,0);
});

test('同名不同變更分開，最新未驗證不可因舊的回報而算完成',async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const row={title:'設定',done_text:'已調整',last_activity_date:'2026-12-16'};
  const view=projectBrief({columns:{needs_confirmation:[{...row,openspec_change_id:'one'}],done:[{...row,openspec_change_id:'two'}]}});
  assert.deepEqual(view.cards.map(c=>c.lane).sort(),['active','done']);
});

test('背景暫停、同時只讀一次、過時回應不覆蓋下一專案，失敗後能恢復',async()=>{
  const {watchProgress}=await import('./projectBrief.js');
  const events=new EventTarget(), seen=[];
  let tick, count=0, resolve;
  const stop=watchProgress({events,doc:events,clock:{setInterval(fn,ms){assert.equal(ms,60000);tick=fn;return 1},clearInterval(id){assert.equal(id,1)}},
    read:async()=>{count++; if(count===1)throw Error();if(count===2)return 2;return new Promise(r=>{resolve=r})},
    update:data=>seen.push(data),failed:()=>seen.push('error')});
  events.hidden=true;await tick();assert.equal(count,0);
  events.hidden=false;await tick();await tick();
  const late=tick();await tick();assert.equal(count,3);
  stop();resolve(3);await late;events.dispatchEvent(new Event('focus'));
  assert.deepEqual(seen,['error',2]);assert.equal(count,3);
});

test('兩次提交只摘要最近的不同工作，舊測試失敗和新的修改要分開',async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const commits=['修正排序','調整日期','修正排序'].map((subject,i)=>({certainty:'certain',subject,committed_at:'2026-12-1'+i}));
  const item={id:4,missing_evidence:['not_yet_grouped','failed_test_not_rerun'],commits,latest_test_result:{outcome:'passed'}};
  const [card]=projectBrief({columns:{in_progress:[item]}}).cards;
  assert.equal(card.title,'修正排序');
  assert.match(card.done,/調整日期/);
  assert.match(card.blocked,/重測/);
  assert.equal(card.lane,'active');
  assert.equal(projectBrief({columns:{done:[{...item,status:'done',missing_evidence:[]}]}}).cards[0].lane,'done');
});

test('新活動不能讓舊摘要冒充今天，未整理對話不當成任務標題',async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const snapshot={columns:{in_progress:[{id:1,title:'舊工作',done_text:'調整完成',last_activity_date:'2026-12-13'},
    {id:2,title:'原始內容',openspec_change_id:'old-task',missing_evidence:['not_yet_grouped'],models:['unknown'],
      last_activity_date:'2026-12-16',commits:[{subject:'fix: token=private',certainty:'certain',committed_at:'2026-12-16'}]}]}};
  const result=projectBrief(snapshot,'2026-12-17');
  assert.equal(result.stale,true);
  assert.equal(result.cards[0].activity,'2026-12-16');
  assert.doesNotMatch(JSON.stringify(result),/private|原始內容/);
});

test('功能已交付、只缺驗收，不能當成驗收通過，也不回寫', async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const item={title:'更新清單',done_text:'已修正清單，已更新安裝版 App。',commits:[{certainty:'certain',subject:'fix(ui): list'}],
    missing_evidence:['code_changed_after_tests','work_remains'],blocked_text:'安裝版畫面尚未逐一檢查。',next_text:'在安裝版確認清單。'};
  const read=(patch={},key='needs_confirmation')=>projectBrief({columns:{[key]:[{...item,...patch}]}}).cards[0];
  assert.equal(read().lane,'developed');
  assert.match(JSON.stringify(read({commits:[{certainty:'certain',subject:'fix(ui): list',committed_at:'2026-12-20T00:00:00Z'}],missing_evidence:['code_changed_after_commit'],done_text:'',blocked_text:'',next_text:''},'in_progress')),/提交最新的修改/);
  assert.doesNotMatch(JSON.stringify(read({commits:[{certainty:'certain',subject:'fix(ui): list',committed_at:'2026-12-20T00:00:00Z'}],missing_evidence:['code_changed_after_tests'],done_text:'',blocked_text:'',next_text:''},'in_progress')),/通過測試/);
  assert.match(read().label,/開發完成/);
  assert.equal(read({blocked_text:'',next_text:'',missing_evidence:[]},'done').label,'驗收完成');
  assert.equal(read({changed_after_decision:true},'done').lane,'active');
  assert.equal(item.status,undefined);
  for (const patch of [{latest_test_result:{outcome:'failed'}},{commits:[]},{commits:[{certainty:'certain',subject:'docs: 只寫計畫'}]},
    {commits:[{certainty:'uncertain',subject:'feat: demo'}]},{missing_evidence:['turn_unfinished']},{missing_evidence:['openspec_tasks_unticked']},
    {decided_by:'user'},{blocked_text:'仍無法產生資料'},{next_text:'確認清單並修復排序錯誤'},{blocked_text:'尚未完成連接器設定'},
    {done_text:'尚未實作，未合併至 main'},{blocked_text:'',next_text:''},{done_text:'僅完成可行性評估，沒有修改程式碼。'}])
    assert.equal(read(patch).lane,'active',JSON.stringify(patch));
});

test('確定提交搭配完成回報，與單獨回報有別',async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const row={title:'修復排程',done_text:'修復背景排程',completion_reported:true,commits:[{certainty:'certain',subject:'fix(core): scheduler'}]};
  const card=extra=>projectBrief({columns:{needs_confirmation:[{...row,...extra}]}}).cards[0];
  assert.equal(card({}).lane,'developed');
  assert.equal(card({commits:[]}).lane,'active');
  assert.equal(card({next_text:'仍要完成另一個功能'}).lane,'active');
});

test('只評估沒有動程式不算卡住，舊的通過不能蓋過新失敗，未來計畫不當成交付',async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const row={title:'搜尋',commits:[{certainty:'certain',subject:'feat: search'}]};
  const cards=(extra,key='needs_confirmation')=>projectBrief({columns:{[key]:[{...row,...extra}]}}).cards;
  assert.equal(cards({done_text:'僅完成可行性評估，沒有修改程式碼。',next_text:'目前無須動程式碼。',commits:[{certainty:'certain',subject:'docs: plan'}]}).length,0);
  assert.equal(cards({done_text:'預計合併至 main，尚未部署。'})[0].lane,'active');
  assert.equal(cards({done_text:'已完成搜尋功能。',latest_test_result:{outcome:'failed'}},'done')[0].lane,'active');
  assert.equal(cards({done_text:'已完成搜尋功能。',next_text:'檢查後還要開發匯出。'})[0].lane,'active');
  const summary=cards({done_text:'查明 CI 因安全掃描失敗；已在分支修復並合併至 main。合併後的 CI 成功。'})[0];
  assert.equal(summary.lane,'developed');
  assert.match(summary.done,/^自動檢查已通過/);
});

test('最近通過和其他結果不完整不能一起寫成待重測',async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const card=outcome=>projectBrief({columns:{in_progress:[{id:7,title:'未整理',missing_evidence:['not_yet_grouped','failed_test_not_rerun'],
    commits:[{certainty:'certain',subject:'fix: 更新清單排序',committed_at:'2026-12-10'}],latest_test_result:{outcome}}]}}).cards[0];
  assert.match(card('passed').blocked,/最近.*通過/);
  assert.doesNotMatch(card('passed').label,/待重測|未通過/);
  assert.match(card('inconclusive').label,/紀錄不完整/);
  assert.equal(card('failed').label,'測試未通過');
});

test('已完成的卡片仍提醒測試結果不明和修改紀錄不全', async()=>{
  const {projectBrief}=await import('./projectBrief.js');
  const item={id:9,title:'調整介面',status:'done',done_text:'已合併到 main。',missing_evidence:['test_result_unclear','edit_records_unknown'],
    evidence_present:{certain_commit:true},commits:[{certainty:'certain',subject:'fix: x',committed_at:'2026-12-10'}],latest_test_result:{outcome:'inconclusive'}};
  assert.deepEqual(cardFace(item).chips,['✓ 提交','測試結果不明','修改紀錄不全']);
  assert.equal(evidenceLabels(item.missing_evidence),'有測試看不出結果、修改紀錄不完整');
  assert.equal(projectBrief({columns:{done:[item]}}).cards[0].label,'驗收完成');
  const reminder=extra=>projectBrief({columns:{done:[{...item,...extra}]}}).cards[0].reminder;
  assert.equal(reminder(),'提醒：有測試看不出結果、修改紀錄不完整');
  assert.equal(reminder({missing_evidence:[]}),'');
  assert.equal(reminder({decided_by:'user'}),'');
  const ungrouped={...item,status:'in_progress',done_text:null,missing_evidence:['not_yet_grouped','test_result_unclear']};
  assert.equal(projectBrief({columns:{in_progress:[ungrouped]}}).cards[0].label,'紀錄不完整');
});
