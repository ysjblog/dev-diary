import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(here, '..', 'App.jsx'), 'utf8');
const autoScanPolicySource = readFileSync(join(here, 'autoScanPolicy.js'), 'utf8');
const cssSource = readFileSync(join(here, '..', 'index.css'), 'utf8');
const trendChartSource = readFileSync(join(here, '..', 'components', 'TrendChart.jsx'), 'utf8');
const tauriConfig = JSON.parse(readFileSync(resolve(here, '..', '..', 'src-tauri', 'tauri.conf.json'), 'utf8'));

test('packaged app shell relies on native macOS traffic lights, not fake inner window controls', () => {
  assert.equal(appSource.includes('className="window-controls"'), false);
  assert.equal(appSource.includes('control-dot'), false);
  assert.equal(cssSource.includes('.window-controls'), false);
  assert.equal(cssSource.includes('.control-dot'), false);
});

test('app content shell fills the Tauri webview without an outer prototype frame', () => {
  assert.match(cssSource, /\.mac-window\s*\{[\s\S]*width:\s*100vw;[\s\S]*height:\s*100vh;[\s\S]*border:\s*0;[\s\S]*border-radius:\s*0;/);
  assert.match(cssSource, /body\s*\{[\s\S]*align-items:\s*stretch;[\s\S]*justify-content:\s*stretch;[\s\S]*padding:\s*0;/);
});

test('macOS titlebar uses dark transparent native chrome', () => {
  const mainWindow = tauriConfig.app.windows[0];
  assert.equal(mainWindow.theme, 'Dark');
  assert.equal(mainWindow.titleBarStyle, 'Transparent');
  assert.equal(mainWindow.hiddenTitle, true);
});

test('onboarding primary button hover keeps a defined contrasting foreground and background', () => {
  assert.match(cssSource, /:root\s*\{[\s\S]*--accent-hover:\s*#[0-9a-fA-F]{6};/);
  assert.match(cssSource, /:root\.light-mode\s*\{[\s\S]*--accent-hover:\s*#[0-9a-fA-F]{6};/);
  assert.match(cssSource, /\.btn-primary:hover\s*\{[\s\S]*background:\s*var\(--accent-hover\);[\s\S]*color:\s*var\(--accent-on\);/);
});

test('settings path controls distinguish Project Docs filename and folder scan modes', () => {
  assert.match(appSource, /Project Docs Scan/);
  assert.match(appSource, /Project Docs Scan：特定檔名/);
  assert.match(appSource, /Project Docs Scan：資料夾全掃描/);
  assert.match(appSource, /新增相對檔名/);
  assert.match(appSource, /新增相對資料夾/);
  assert.match(appSource, /selectedFolderToProjectDocFolder/);
  assert.match(appSource, /relativeToProjectRoots:\s*true/);
  assert.match(cssSource, /\.docs-scan-mode-grid\s*\{/);
});

test('workspace comments use forced category filters without unassigned button', () => {
  assert.match(appSource, /COMMENT_TAGS = \['UI\/UX', 'Bug', 'Feature', 'Info'\]/);
  assert.match(appSource, /SlidingSegment/);
  assert.doesNotMatch(appSource, /未分類/);
});

test('workspace memo cards expose copy and edit controls with inert Markdown rendering', () => {
  const markdownContentSource = readFileSync(join(here, '..', 'components', 'MarkdownContent.jsx'), 'utf8');
  const markdownComposerSource = readFileSync(join(here, '..', 'components', 'MarkdownComposer.jsx'), 'utf8');
  assert.match(appSource, /複製備忘錄內容/);
  assert.match(appSource, /handleStartCommentEdit/);
  assert.match(appSource, /儲存變更/);
  assert.match(appSource, /取消/);
  assert.match(appSource, /updateProjectComment\(selectedProjId, commentId, editingCommentText/);
  assert.match(markdownComposerSource, /notion-editor/);
  assert.match(markdownComposerSource, /parseLine/);
  assert.match(markdownContentSource, /remarkPlugins=\{\[remarkGfm\]\}/);
  assert.match(markdownContentSource, /skipHtml/);
  assert.doesNotMatch(markdownContentSource, /rehype-raw|dangerouslySetInnerHTML/);
});

test('workspace keeps project progress without any retired board dependencies', () => {
  const projectsApiSource = readFileSync(join(here, 'projects.js'), 'utf8');
  assert.doesNotMatch(appSource, /kanban/i);
  assert.doesNotMatch(projectsApiSource, /kanban/i);
  assert.doesNotMatch(cssSource, /kanban/i);
  assert.match(appSource, /projectTab === "logs"/);
  assert.match(appSource, /專案進度/);
  assert.doesNotMatch(appSource, /自動日記摘要/);
  assert.match(appSource, /<ProgressBoard/);
  assert.doesNotMatch(projectsApiSource, /\/diary|\/summary/);
});

test('settings UI does not expose the strict Kanban cards prompt editor', () => {
  assert.doesNotMatch(appSource, /Kanban cards prompt/);
  assert.doesNotMatch(appSource, /promptEditor\('kanban_cards'/);
});

test('settings UI does not expose Kanban AI auto-add tuning controls', () => {
  assert.doesNotMatch(appSource, /Kanban AI Auto-add/);
  assert.doesNotMatch(appSource, /kanbanAiAutoAdd/);
  assert.doesNotMatch(appSource, /Confidence/);
  assert.doesNotMatch(appSource, /Max cards/);
});

const codexColumnSource = readFileSync(join(here, '..', 'components', 'CodexResumeColumn.jsx'), 'utf8');
const claudePanelSource = readFileSync(join(here, '..', 'components', 'ClaudeResumePanel.jsx'), 'utf8');
const resumeSharedSource = readFileSync(join(here, '..', 'components', 'ResumeShared.jsx'), 'utf8');

test('Codex resume UI manages multiple exact deep-link targets without Accessibility or window positioning', () => {
  assert.match(codexColumnSource, /Codex Desktop 額度恢復續跑/);
  assert.match(codexColumnSource, /codex:\/\/threads\/xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx/);
  assert.match(codexColumnSource, /目前 Codex 任務名稱/);
  assert.match(codexColumnSource, /重新命名/);
  assert.match(codexColumnSource, /註銷/);
  assert.match(codexColumnSource, /會自動開啟並切換到該 Codex 任務/);
  assert.match(codexColumnSource, /Mac 須保持醒著且已登入桌面/);
  assert.doesNotMatch(codexColumnSource, /需要 macOS Accessibility 權限/);
  assert.match(codexColumnSource, /const mutationsEnabled = runtimeStatus\?\.status === 'connected'/);
  assert.ok((codexColumnSource.match(/disabled=\{!mutationsEnabled\}/g) || []).length >= 5);
});

test('resume automation is an independent page between workspace management and CLI Agents, removed from Settings', () => {
  const nav = [...appSource.matchAll(/aria-label="([^"]+)" onClick=\{\(\) => setCurrentPage\('(\w+)'\)\}/g)].map((m) => m[2]);
  assert.deepEqual(nav, ['dashboard', 'projects', 'resume', 'agents', 'settings']);
  assert.match(appSource, /currentPage === 'resume'/);
  assert.match(appSource, /<ResumeAutomationPage/);
  assert.doesNotMatch(appSource, /<ClaudeResumePanel/);
  assert.doesNotMatch(appSource, /codex-resume/);
  assert.doesNotMatch(appSource, /onRegisterCodexResume/);
  const page = readFileSync(join(here, '..', 'components', 'ResumeAutomationPage.jsx'), 'utf8');
  assert.ok(page.indexOf('<CodexResumeColumn') < page.indexOf('<ClaudeResumePanel'));
});

test('resume page hides grey help text behind a 1s hover tooltip that also opens on keyboard focus', () => {
  assert.match(resumeSharedSource, /TIP_DELAY_MS = 1000/);
  assert.match(resumeSharedSource, /onFocus=\{\(\) => show\(0\)\}/);
  assert.match(resumeSharedSource, /role="tooltip"/);
  assert.doesNotMatch(claudePanelSource, /settings-help-text|settings-info/);
  assert.doesNotMatch(codexColumnSource, /settings-help-text|settings-info/);
  assert.match(claudePanelSource, /背景用的 claude 指令未登入/);
  assert.match(cssSource, /@media \(max-width: 900px\) \{ \.rs-page/);
});

test('provider and reconciliation writes require the verified runtime gate at every call site', () => {
  assert.match(appSource, /const settingsWrites = settingsWriteGate\(runtimeStatus, runtimeHealth\);/);
  const writeCalls = [...appSource.matchAll(/\b(patchSettings|probeCustomAgent|createCustomAgent|patchCustomAgent|deleteCustomAgent|updateCanonicalExecutableSource|updateCanonicalActivityLogSource)\(([^,)\n]*)/g)];
  assert.equal(writeCalls.length, 12);
  for (const [call, , firstArg] of writeCalls) assert.equal(firstArg, 'settingsWrites', call);
  assert.match(appSource, /disabled=\{loading \|\| saving \|\| !settingsWrites\.allowed\}/);
  assert.ok((appSource.match(/disabled=\{writesLocked\}/g) || []).length >= 15);
});

test('token trend axis labels render outside the stretch-scaled SVG', () => {
  assert.match(trendChartSource, /preserveAspectRatio="none"/);
  assert.match(trendChartSource, /trend-axis-layer/);
  assert.doesNotMatch(trendChartSource, /<text[\s\S]*chart-axis-label/);
  assert.match(cssSource, /\.chart-axis-label\s*\{[\s\S]*font-family:\s*var\(--font-body\);[\s\S]*font-size:\s*11px;/);
});

test('workspace folder button invokes native Finder command instead of fake success toast', () => {
  assert.match(appSource, /const openProjectFolder = async/);
  assert.match(appSource, /@tauri-apps\/api\/core/);
  assert.match(appSource, /invoke\('open_project_folder'/);
  assert.doesNotMatch(appSource, /onClick=\{\(\) => triggerToast\(`📂 已在 Finder 中開啟 \$\{selectedProject\.path\}`\)\}/);
});

test('agent activity roots use per-row controls and distinguish derived scan locations', () => {
  assert.match(appSource, /自動＋自訂（建議）/);
  assert.match(appSource, /只用自訂/);
  assert.match(appSource, /恢復自動偵測/);
  assert.match(appSource, /Product data roots（Core 讀取狀態）/);
  assert.match(appSource, /Core 實際衍生掃描位置/);
  assert.match(appSource, /＋ 新增路徑/);
  assert.doesNotMatch(appSource, /新增一列/);
  assert.match(cssSource, /\.agent-path-row\.agent-path-wrap span:last-child[\s\S]*white-space:\s*normal/);
});

test('background scan status and comment drafts do not overwrite editable input during polling', () => {
  assert.match(appSource, /background_scan/);
  assert.match(appSource, /backgroundScanRunning \? 5_000 : 60_000/);
  assert.match(appSource, /scanActivityPresentation/);
  assert.match(autoScanPolicySource, /正在掃描/);
  assert.doesNotMatch(autoScanPolicySource, /正在同步 AI 建議/);
  assert.match(appSource, /refreshReadOnlySnapshots\(\)/);
  assert.match(appSource, /未儲存的表單內容已保留/);
  assert.match(appSource, /readCommentDraft/);
  assert.match(appSource, /clearCommentDraft/);
});

test('global scan clears its spinner before refreshing returned Dashboard and Project snapshots', () => {
  const dashboardScan = appSource.indexOf('const runDashboardScan = async');
  const scanResponse = appSource.indexOf('const body = await runGlobalScan', dashboardScan);
  const scanFinished = appSource.indexOf('setIsScanRunning(false);', scanResponse);
  const followUpRead = appSource.indexOf('await fetchDashboard("24h")', scanResponse);
  assert.ok(scanResponse >= 0, 'global scan awaits the Core response');
  assert.ok(scanFinished > scanResponse, 'scan state clears after Core plus inline AI response');
  assert.ok(followUpRead > scanFinished, 'follow-up reads occur after spinner state clears');
  assert.match(appSource, /const \[isScanRefreshing, setIsScanRefreshing\] = useState\(false\);/);
  assert.match(appSource, /const isAnyScanRunning = isScanRunning \|\| isScanRefreshing \|\| scanningProjectId !== null;/);
});

test('CLI card keeps executable metadata in its dedicated section and docs support path groups/search', () => {
  assert.doesNotMatch(appSource, /<span>Binary path<\/span>/);
  assert.doesNotMatch(appSource, /<span>\{ag\.version\}<\/span>/);
  assert.match(appSource, /<summary><InfoTip[^>]*>CLI 執行檔<\/InfoTip><\/summary>/);
  assert.match(appSource, /agent-path-row agent-path-wrap/);
  assert.match(appSource, /aria-label="依檔名或內容搜尋專案文件"/);
  assert.match(appSource, /docs-finder-grid/);
  assert.match(cssSource, /\.docs-search-control\s*\{/);
  assert.match(cssSource, /\.docs-finder-grid\s*\{/);
});

test('app shell keeps one desktop tree without mobile layout rules or viewport branches', () => {
  assert.doesNotMatch(cssSource, /@media\s*\(\s*max-width\s*:\s*1180px\s*\)/);
  assert.doesNotMatch(cssSource, /@media\s*\(\s*max-width\s*:\s*820px\s*\)/);
  assert.doesNotMatch(cssSource, /@media\s*\(\s*max-width\s*:\s*640px\s*\)/);
  assert.equal((appSource.match(/className=\{`mac-window/g) ?? []).length, 1);
  assert.doesNotMatch(appSource, /\bmobile\b|narrow[-\s]?screen/i);
  assert.doesNotMatch(appSource, /window\.(?:innerWidth|visualViewport)/);
  assert.doesNotMatch(appSource, /matchMedia\(\s*['"]\(\s*max-width/i);
});

test('dashboard keeps its time-range selector while the project workspace stays without one', () => {
  const selectorCount = (appSource.match(/className="time-range-selector"/g) || []).length;
  assert.equal(selectorCount, 1, 'only the dashboard renders a time-range selector');
  const dashboardHeader = appSource.slice(appSource.indexOf('儀表板首頁 (Dashboard)'), appSource.indexOf('<div className="page-body">', appSource.indexOf('儀表板首頁 (Dashboard)')));
  assert.match(dashboardHeader, /className="time-range-selector"/);
  assert.match(dashboardHeader, /近24小時/);
  assert.match(dashboardHeader, /近7天/);
  assert.match(dashboardHeader, /近1個月/);
  assert.match(dashboardHeader, /isDashboardDatePickerOpen && \(/);
  assert.doesNotMatch(appSource, /aria-label="Workspace 時間範圍"/);
});

test('project stats row stays visible on every project tab, including progress', () => {
  const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
  assert.match(app, /<div className="proj-metric-strip">/);
  assert.doesNotMatch(app, /&& <div className="proj-metric-strip">/);
});

test('the development diary has no tab, card, prompt or export left, and the home highlight stays', () => {
  for (const gone of ['開發日記', 'AI 摘要狀態', 'Diary Agent', 'project_diary', 'daily_diary_entry', 'fetchDailyMarkdownExport']) {
    assert.equal(appSource.includes(gone), false, gone);
  }
  assert.match(appSource, /AI Agent/);
  assert.match(appSource, /AI Global Summary List/);
});
