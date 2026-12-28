import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_AGENT_MODEL_OPTIONS,
  REASONING_OPTIONS,
  fetchAgentDetection,
  fetchDailySchedulerPreflight,
  fetchDailySchedulerStatus,
  fetchRuntimeHealth,
  fetchSettingsWithRetry,
  fetchRedactedBackupExport,
  createCustomAgent,
  deleteCodexDesktopResumeTarget,
  deleteCustomAgent,
  changedSettingsPatch,
  formToSettingsPatch,
  classifyRuntimeHealth,
  listToRows,
  multilineToList,
  patchCustomAgent,
  patchSettings,
  probeCustomAgent,
  registerCodexDesktopResume,
  runDailySchedulerNow,
  schedulerOutcomeCards,
  schedulerPreflightSummary,
  selectedFolderToProjectDocFolder,
  settingsAgentsToCardsWithDetection,
  settingsToForm,
  rowsToList,
  settingsWriteGate,
  updateCanonicalActivityLogSource,
  updateCanonicalExecutableSource,
  withCoreStartupRetry,
} from './settings.js';

test('multilineToList trims empty lines and removes duplicates without executing values', () => {
  assert.deepEqual(
    multilineToList('\n /tmp/project-a \n/tmp/project-a\n echo should-not-run \n'),
    ['/tmp/project-a', 'echo should-not-run'],
  );
});

test('row list helpers keep one blank row and dedupe submitted values', () => {
  assert.deepEqual(listToRows([]), ['']);
  assert.deepEqual(rowsToList([' /tmp/a ', '', '/tmp/a', '/tmp/b']), ['/tmp/a', '/tmp/b']);
});

test('Project Docs folder picker converts selected folders under Project Roots to relative settings values', () => {
  assert.deepEqual(
    selectedFolderToProjectDocFolder(
      '/Users/me/projects/app/docs/specs',
      ['/Users/me/projects'],
      ['/Users/me/projects/app'],
    ),
    { value: 'docs/specs', error: '' },
  );
  assert.deepEqual(
    selectedFolderToProjectDocFolder('/Users/me/projects/app/docs/specs', ['/Users/me/projects', '/Users/me']),
    { value: 'app/docs/specs', error: '' },
  );
  assert.deepEqual(
    selectedFolderToProjectDocFolder('/Users/me/projects/app/docs/', [' /Users/me/projects/app ']),
    { value: 'docs', error: '' },
  );
  assert.equal(
    selectedFolderToProjectDocFolder('/Users/me/other/docs', ['/Users/me/projects']).error,
    '選取的資料夾不在目前 Project Roots 之內；Project Docs 資料夾需使用 project root 內的相對路徑。',
  );
  assert.equal(
    selectedFolderToProjectDocFolder('/Users/me/projects', ['/Users/me/projects']).error,
    '請選取 Project Roots 底下的子資料夾，或手動輸入要全掃描的相對資料夾。',
  );
});

test('settingsToForm and formToSettingsPatch preserve the Core settings contract', () => {
  const form = settingsToForm({
    project_roots: ['/tmp/a', '/tmp/b'],
    excluded_paths: ['/tmp/a/node_modules'],
    project_doc_filenames: ['README.md', 'docs/specs/MASTER.md'],
    project_doc_folders: ['docs', 'notes/research'],
    scan_interval_minutes: 120,
    default_diary_agent: 'codex-cli',
    appearance: 'light',
    privacy: { redact_sensitive_values: false, include_comments_in_exports: true },
    data_storage: { active_db_path: '/tmp/current.sqlite', desired_db_path: '/tmp/next.sqlite', restart_required: true },
    scan_provider: { provider: 'cli-logs', fallback: 'none' },
    daily_scheduler: { enabled: true, run_time_local: '21:30' },
    kanban_ai_auto_add: {
      enabled: true,
      min_confidence: 0.72,
      max_cards_per_project_per_run: 5,
      allowed_statuses: ['todo', 'in_progress'],
      timeout_ms: 9000,
    },
    agents: [
      { id: 'claude-code', display_name: 'Claude Code', enabled: false, model: 'Opus 4.8', reasoning: 'extra_high' },
      { id: 'codex-cli', display_name: 'Codex CLI', enabled: true, model: 'GPT-5.5', reasoning: 'high' },
    ],
    custom_agents: [
      { id: 'custom-local-test', display_name: 'Local Test Agent', enabled: true, executable_path: '/tmp/local-agent' },
    ],
    ai_prompts: {
      project_diary: 'project prompt',
      daily_diary_entry: 'daily prompt',
      daily_highlight: 'highlight prompt',
    },
  });

  assert.deepEqual(form.projectRoots, ['/tmp/a', '/tmp/b']);
  assert.equal(form.projectRootsText, '/tmp/a\n/tmp/b');
  assert.equal(form.projectDocFilenamesText, 'README.md\ndocs/specs/MASTER.md');
  assert.equal(form.projectDocFoldersText, 'docs\nnotes/research');
  assert.equal(form.appearance, 'light');
  assert.equal(form.redactSensitiveValues, false);
  assert.equal(form.dailySchedulerEnabled, true);
  assert.equal(form.dailySchedulerRunTime, '21:30');
  assert.equal(form.agents[0].model, 'Opus 4.8');
  assert.equal(form.agents[0].reasoning, 'extra_high');
  assert.equal(form.aiPrompts.daily_highlight, 'highlight prompt');
  assert.equal(Object.hasOwn(form.aiPrompts, 'kanban_cards'), false);
  assert.equal(Object.hasOwn(formToSettingsPatch(form), 'kanban_ai_auto_add'), false);
  assert.equal(Object.hasOwn(formToSettingsPatch(form).ai_prompts, 'kanban_cards'), false);
  assert.equal(form.customAgents.length, 1);

  form.projectRoots = ['/tmp/a', '', '/tmp/a', '/tmp/c'];
  form.scanIntervalMinutes = '30';
  form.agents = form.agents.map((agent) => (agent.id === 'codex-cli' ? { ...agent, enabled: false, model: 'GPT-5.4-Mini', reasoning: 'speed' } : agent));

  assert.deepEqual(formToSettingsPatch(form), {
    project_roots: ['/tmp/a', '/tmp/c'],
    excluded_paths: ['/tmp/a/node_modules'],
    project_doc_filenames: ['README.md', 'docs/specs/MASTER.md'],
    project_doc_folders: ['docs', 'notes/research'],
    scan_interval_minutes: 30,
    default_diary_agent: 'codex-cli',
    privacy: { redact_sensitive_values: false, include_comments_in_exports: true },
    appearance: 'light',
    data_storage: { desired_db_path: '/tmp/next.sqlite' },
    scan_provider: { provider: 'cli-logs', fallback: 'none' },
    daily_scheduler: { enabled: true, run_time_local: '21:30' },
    ai_prompts: {
      daily_highlight: 'highlight prompt',
    },
  });
});

test('canonical agent model and reasoning options match current picker labels', () => {
  assert.deepEqual(DEFAULT_AGENT_MODEL_OPTIONS['claude-code'], [
    'Default (CLI config)',
    'Opus 4.8',
    'Sonnet 5',
    'Haiku 4.5',
    'Opus 4.7',
    'Opus 4.6',
    'Sonnet 4.6',
  ]);
  assert.deepEqual(DEFAULT_AGENT_MODEL_OPTIONS['codex-cli'], [
    'Default (CLI config)',
    'gpt-6-sol',
    'gpt-6-astra',
    'gpt-6-luna',
    'gpt-5.6-luna',
  ]);
  assert.deepEqual(REASONING_OPTIONS.map((item) => item.value), ['default', 'light', 'medium', 'high', 'extra_high', 'speed']);
});

test('settings form sanitizes old mock scan policy to real logs only', () => {
  const form = settingsToForm({
    scan_provider: { provider: 'mock', fallback: 'mock' },
    privacy: {},
    data_storage: { active_db_path: '/tmp/current.sqlite', desired_db_path: '/tmp/current.sqlite' },
    agents: [],
  });

  assert.equal(form.scanProviderMode, 'cli-logs');
  assert.equal(form.scanFallbackMode, 'none');
  assert.deepEqual(formToSettingsPatch(form).scan_provider, { provider: 'cli-logs', fallback: 'none' });
});

test('settingsAgentsToCards maps enabled flags and detection into visible agent card state', () => {
  assert.deepEqual(
    settingsAgentsToCardsWithDetection(
      [{ id: 'claude-code', display_name: 'Claude Code', enabled: false }],
      [{ id: 'claude-code', available: true, binary_path: '/tmp/claude', version: 'claude 1.0', checked_at: '2026-06-30T00:00:00.000Z' }],
    ),
    [
      {
        id: 'claude-code',
        name: 'Claude Code',
        version: 'claude 1.0',
        status: 'connected',
        active: false,
        path: '/tmp/claude',
        detectionError: null,
        checkedAt: '2026-06-30T00:00:00.000Z',
        kind: 'canonical',
        removable: false,
        model: 'Default (CLI config)',
        reasoning: 'default',
        sources: {
          executable: { mode: 'auto', configured_path: null },
          activity_logs: { mode: 'auto', configured_data_roots: [] },
        },
        sourceStatus: null,
        diaryCapability: { supported: true, unsupported_reason: null },
      },
    ],
  );
});

test('settingsAgentsToCards includes removable custom agents from settings snapshot', () => {
  const cards = settingsAgentsToCardsWithDetection(
    [{ id: 'claude-code', display_name: 'Claude Code', enabled: true }],
    [],
    [
      {
        id: 'custom-local-test',
        display_name: 'Local Test Agent',
        enabled: true,
        status: 'connected',
        version: 'local-agent 1.0',
        executable_path: '/tmp/local-agent',
        checked_at: '2026-07-01T00:00:00.000Z',
        provider_kind: 'ollama',
        ollama: { endpoint: 'http://127.0.0.1:11434', model: 'qwen3:8b' },
      },
    ],
  );

  assert.equal(cards.length, 2);
  assert.equal(cards[1].kind, 'custom');
  assert.equal(cards[1].removable, true);
  assert.equal(cards[1].name, 'Local Test Agent');
  assert.equal(cards[1].path, '/tmp/local-agent');
  assert.equal(cards[1].providerKind, 'ollama');
  assert.equal(cards[1].ollama.endpoint, 'http://127.0.0.1:11434');
});

test('agent detection and daily scheduler API helpers call Core endpoints', async () => {
  const calls = [];
  const target = { origin: 'http://127.0.0.1:4317', source: 'verified_manifest', manifest_digest: 'a'.repeat(64), runtime: { host: '127.0.0.1', port: 4317, pid: 123, started_at: '2026-06-30T00:00:00.000Z' }, api_contract_version: 9, capabilities: ['codex.desktop-resume.multi-target-v2'] };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return {
      ok: true,
      headers: { get: () => null },
      async json() {
        return url === '/api/health' ? { ok: true, verified_core_target: target } : { ok: true };
      },
      async text() {
        return 'exported';
      },
    };
  };

  await fetchRuntimeHealth();
  await fetchAgentDetection();
  await fetchDailySchedulerStatus();
  await fetchDailySchedulerPreflight();
  await runDailySchedulerNow();
  const threadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await registerCodexDesktopResume(target, `codex://threads/${threadId}`, '目前任務');
  await deleteCodexDesktopResumeTarget(target, threadId);
  await fetchRedactedBackupExport({ includeComments: false });
  const gate = { allowed: true, reason: null };
  await probeCustomAgent(gate, { display_name: 'Local Test Agent', executable_path: '/tmp/local-agent' });
  await createCustomAgent(gate, { display_name: 'Local Test Agent', executable_path: '/tmp/local-agent' });
  await patchCustomAgent(gate, 'custom-local-test', { enabled: false });
  await deleteCustomAgent(gate, 'custom-local-test');
  await updateCanonicalExecutableSource(gate, 'codex-cli', { mode: 'auto', configured_path: null, expected_revision: 3 });
  await updateCanonicalActivityLogSource(gate, 'codex-cli', { mode: 'auto', configured_data_roots: [], expected_revision: 4 });

  assert.deepEqual(calls.map((call) => [call.url, call.options.method || 'GET']), [
    ['/api/health', 'GET'],
    ['/api/agents/detect', 'GET'],
    ['/api/scheduler/daily', 'GET'],
    ['/api/scheduler/daily/preflight', 'GET'],
    ['/api/scheduler/daily/run', 'POST'],
    ['/api/health', 'GET'],
    ['/api/codex/desktop-resume/targets', 'POST'],
    ['/api/health', 'GET'],
    [`/api/codex/desktop-resume/targets/${threadId}`, 'DELETE'],
    ['/api/exports/backup?include_comments=false', 'GET'],
    ['/api/agents/custom/probe', 'POST'],
    ['/api/agents/custom', 'POST'],
    ['/api/agents/custom/custom-local-test', 'PATCH'],
    ['/api/agents/custom/custom-local-test', 'DELETE'],
    ['/api/agents/codex-cli/executable-source', 'PUT'],
    ['/api/agents/codex-cli/activity-log-source', 'PUT'],
  ]);

  globalThis.fetch = originalFetch;
});

test('classifyRuntimeHealth identifies connected, stale, and unreachable Core runtimes', () => {
  assert.deepEqual(
    classifyRuntimeHealth({
      ok: true,
      api_contract_version: 9,
      runtime: { host: '127.0.0.1', port: 4317, started_at: '2026-06-30T00:00:00.000Z', pid: 123 },
      capabilities: ['projects.progress-v1', 'scheduler.daily.preflight', 'scheduler.daily.run', 'agents.detect', 'agents.custom.probe', 'agents.custom.write', 'exports.daily', 'exports.backup', 'agents.custom.ollama-settings', 'scheduler.daily.telemetry-v2', 'scheduler.daily.provider-recovery-v1', 'settings.agent-preferences.partial-v1', 'projects.reconciliation', 'codex.desktop-resume.multi-target-v2'],
      checked_at: '2026-06-30T00:00:01.000Z',
    }),
    {
      status: 'connected',
      message: 'Core API 已連線',
      port: 4317,
      contractVersion: 9,
      checkedAt: '2026-06-30T00:00:01.000Z',
      missingCapabilities: [],
      startedAt: '2026-06-30T00:00:00.000Z',
    },
  );

  assert.equal(classifyRuntimeHealth({ ok: true, api_contract_version: 8, capabilities: ['projects.progress-v1', 'scheduler.daily.preflight', 'scheduler.daily.run', 'agents.detect', 'agents.custom.probe', 'agents.custom.write', 'exports.daily', 'exports.backup', 'agents.custom.ollama-settings', 'scheduler.daily.telemetry-v2', 'scheduler.daily.provider-recovery-v1', 'settings.agent-preferences.partial-v1', 'projects.reconciliation', 'codex.desktop-resume.multi-target-v2'] }).status, 'stale');

  const stale = classifyRuntimeHealth({ ok: true, service: 'devdiary-core', captured_at: '2026-06-30T00:00:01.000Z' });
  assert.equal(stale.status, 'stale');
  assert.match(stale.message, /Core runtime 可能是舊版/);
  assert.equal(stale.port, null);

  const missingRoute = classifyRuntimeHealth({
    ok: true,
    api_contract_version: 6,
    runtime: { port: 4317 },
    capabilities: ['agents.detect'],
  });
  assert.equal(missingRoute.status, 'stale');
  assert.deepEqual(missingRoute.missingCapabilities, ['projects.progress-v1', 'scheduler.daily.preflight', 'scheduler.daily.run', 'agents.detect', 'agents.custom.probe', 'agents.custom.write', 'exports.daily', 'exports.backup', 'agents.custom.ollama-settings', 'scheduler.daily.telemetry-v2', 'scheduler.daily.provider-recovery-v1', 'settings.agent-preferences.partial-v1', 'projects.reconciliation', 'codex.desktop-resume.multi-target-v2'].filter((item) => item !== 'agents.detect'));

  const unreachable = classifyRuntimeHealth(null, new Error('fetch failed'));
  assert.equal(unreachable.status, 'unreachable');
  assert.match(unreachable.message, /連不到 Core API/);
});

test('schedulerPreflightSummary summarizes failed, warning, and ok states', () => {
  assert.equal(schedulerPreflightSummary({ checks: [{ status: 'ok' }, { status: 'ok' }] }), 'preflight ok');
  assert.equal(schedulerPreflightSummary({ checks: [{ status: 'ok' }, { status: 'warning' }] }), 'preflight warning：1 warning');
  assert.equal(
    schedulerPreflightSummary({ checks: [{ status: 'failed' }, { status: 'warning' }] }),
    'preflight failed：1 failed / 1 warning',
  );
});

test('schedulerOutcomeCards keeps the highlight and progress results and marks missing telemetry unavailable', () => {
  assert.equal(schedulerOutcomeCards({}).every((card) => card.available === false), true);
  assert.equal(schedulerOutcomeCards({ last_telemetry: { daily_highlight: {} } }).every((card) => card.available === false), true);
  const cards = schedulerOutcomeCards({
    last_telemetry: { daily_highlight: { attempted: 1, provider_success: 1, fallback: 0, failed: 0, skipped: 0 } },
  });
  assert.deepEqual(cards.map((card) => card.label), ['全域開發重點', '專案進度']);
  assert.equal(cards[0].counts['AI 成功'], 1);
});

test('schedulerOutcomeCards shows progress counts and marks legacy progress unavailable', () => {
  const legacy = {
    project_summaries: { attempted: 1, provider_success: 1, fallback: 0, failed: 0, date_only: 0 },
    daily_diaries: { attempted: 1, provider_success: 1, fallback: 0, failed: 0, no_activity: 0, skipped_no_activity: 0, preserved_confirmed: 0 },
    daily_highlight: { attempted: 1, provider_success: 1, fallback: 0, failed: 0, skipped: 0 },
    kanban: { attempted: 7 },
  };
  const older = schedulerOutcomeCards({ last_telemetry: legacy });
  assert.equal(older.find(card => card.key === 'progress')?.available, false);
  assert.equal(older.some(card => card.key === 'project_summary' || card.key === 'date_diary'), false);
  assert.equal(older.find(card => card.key === 'global_highlight')?.available, true);
  const current = schedulerOutcomeCards({ last_telemetry: { ...legacy, progress: { attempted: 3, provider_success: 2, failed: 1, skipped_no_consent: 4, skipped_no_turns: 5, turns_remaining: 6 } } });
  const progress = current.find(card => card.key === 'progress');
  assert.equal(progress?.available, true);
  assert.ok(Object.values(progress.counts).includes(3));
  assert.ok(Object.values(progress.counts).includes(2));
  assert.ok(Object.values(progress.counts).includes(6));
});

test('route 404 errors surface stale Core runtime guidance', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    async json() {
      throw new Error('html response');
    },
  });

  await assert.rejects(
    runDailySchedulerNow(),
    /Core runtime 可能是舊版/,
  );

  globalThis.fetch = originalFetch;
});

test('Core startup retry recovers transient Load failed responses', async () => {
  let calls = 0;
  const result = await fetchSettingsWithRetry({
    attempts: 3,
    delayMs: 0,
    wait: async () => {},
    fetcher: async () => {
      calls += 1;
      if (calls < 3) throw new Error('Load failed');
      return { project_roots: ['/tmp/devdiary'] };
    },
  });

  assert.equal(calls, 3);
  assert.deepEqual(result.project_roots, ['/tmp/devdiary']);
});

test('Core startup retry does not mask validation errors', async () => {
  let calls = 0;
  await assert.rejects(
    withCoreStartupRetry(async () => {
      calls += 1;
      throw new Error('appearance must be light, dark, or system');
    }, {
      attempts: 3,
      delayMs: 0,
      wait: async () => {},
    }),
    /appearance must be light/,
  );
  assert.equal(calls, 1);
});

test('settingsWriteGate only opens for a connected Core with a verified runtime manifest', () => {
  const target = { origin: 'http://127.0.0.1:4317', source: 'verified_manifest' };
  const connected = classifyRuntimeHealth({
    ok: true,
    api_contract_version: 9,
    runtime: { port: 4317 },
    capabilities: ['projects.progress-v1', 'scheduler.daily.preflight', 'scheduler.daily.run', 'agents.detect', 'agents.custom.probe', 'agents.custom.write', 'exports.daily', 'exports.backup', 'agents.custom.ollama-settings', 'scheduler.daily.telemetry-v2', 'scheduler.daily.provider-recovery-v1', 'settings.agent-preferences.partial-v1', 'projects.reconciliation', 'codex.desktop-resume.multi-target-v2'],
  });
  assert.equal(connected.status, 'connected');
  assert.deepEqual(settingsWriteGate(connected, { verified_core_target: target }), { allowed: true, reason: null });

  const missingCapability = classifyRuntimeHealth({ ok: true, api_contract_version: 9, runtime: { port: 4317 }, capabilities: ['agents.detect'] });
  const stale = settingsWriteGate(missingCapability, { verified_core_target: target });
  assert.equal(stale.allowed, false);
  assert.match(stale.reason, /Core runtime 可能是舊版/);

  const version7 = settingsWriteGate(classifyRuntimeHealth({ ok: true, api_contract_version: 7, capabilities: [] }), { verified_core_target: target });
  assert.equal(version7.allowed, false);

  const staleManifest = settingsWriteGate(connected, { verified_core_target: null });
  assert.equal(staleManifest.allowed, false);
  assert.match(staleManifest.reason, /manifest/);

  const unreachable = settingsWriteGate(classifyRuntimeHealth(null, new Error('fetch failed')), null);
  assert.equal(unreachable.allowed, false);
  assert.match(unreachable.reason, /連不到 Core API/);

  assert.equal(settingsWriteGate(undefined, undefined).allowed, false);
});

test('provider and reconciliation writes send nothing when the Core runtime is not verified', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, async json() { return { ok: true }; } };
  };
  const closed = { allowed: false, reason: 'Core runtime 可能是舊版或沒有載入最新 route；請重啟 DevDiary Core 後再重試。' };
  try {
    const writes = [
      () => patchSettings(closed, { project_roots: ['/tmp/project-a'] }),
      () => probeCustomAgent(closed, { display_name: 'Local', executable_path: '/tmp/local-agent' }),
      () => createCustomAgent(closed, { display_name: 'Local', executable_path: '/tmp/local-agent' }),
      () => patchCustomAgent(closed, 'custom-local', { enabled: false }),
      () => deleteCustomAgent(closed, 'custom-local'),
      () => updateCanonicalExecutableSource(closed, 'codex-cli', { mode: 'auto' }),
      () => updateCanonicalActivityLogSource(closed, 'codex-cli', { mode: 'auto', configured_data_roots: [] }),
      () => patchSettings(undefined, { appearance: 'dark' }),
    ];
    for (const write of writes) {
      await assert.rejects(write(), /Core runtime/);
    }
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('patchSettings sends a structured PATCH request and surfaces Core validation messages', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: false,
      status: 400,
      async json() {
        return { message: 'appearance must be light, dark, or system' };
      },
    };
  };

  await assert.rejects(
    patchSettings({ allowed: true, reason: null }, { appearance: 'sepia' }),
    /appearance must be light, dark, or system/,
  );
  assert.equal(calls[0].url, '/api/settings');
  assert.equal(calls[0].options.method, 'PATCH');
  assert.equal(calls[0].options.headers['content-type'], 'application/json');

  globalThis.fetch = originalFetch;
});

 test('Auto Gemini cannot be written to a Core missing provider recovery capability', async () => {
  const oldCapabilities = ['projects.progress-v1', 'scheduler.daily.preflight', 'scheduler.daily.run', 'agents.detect', 'agents.custom.probe', 'agents.custom.write', 'exports.daily', 'exports.backup', 'agents.custom.ollama-settings', 'scheduler.daily.telemetry-v2', 'projects.reconciliation', 'codex.desktop-resume.multi-target-v2'];
  const status = classifyRuntimeHealth({ok:true,api_contract_version:9,capabilities:oldCapabilities});
  const gate = settingsWriteGate(status,{verified_core_target:{origin:'http://127.0.0.1:4317'}});
  assert.equal(gate.allowed,false);
  const original = globalThis.fetch; let calls=0;
  globalThis.fetch = async () => { calls++; throw new Error('unexpected request'); };
  try { await assert.rejects(patchSettings(gate,{agents:[{id:'antigravity-cli',model:'Auto (Gemini)'}]})); assert.equal(calls,0); }
  finally { globalThis.fetch=original; }
  assert.ok(DEFAULT_AGENT_MODEL_OPTIONS['antigravity-cli'].includes('Auto (Gemini)'));
});

test('general settings save omits stale canonical runtime preferences', () => {
  const form = settingsToForm({ agents: [{id:'antigravity-cli',enabled:true,model:'Default (CLI config)',reasoning:'default'}] });
  assert.equal(Object.hasOwn(formToSettingsPatch(form), 'agents'), false);
});

test('changedSettingsPatch 只送使用者在畫面上改過的欄位，不會用舊畫面蓋掉別處新加的 project_roots', () => {
  const loaded = { project_roots: ['/a', '/b'], scan_interval_minutes: 60, appearance: 'system', default_diary_agent: 'codex-cli' };
  const form = settingsToForm(loaded);
  // 使用者只改了掃描間隔
  form.scanIntervalMinutes = 30;
  const patch = changedSettingsPatch(loaded, form);
  assert.deepEqual(patch, { scan_interval_minutes: 30 });
  assert.equal(Object.hasOwn(patch, 'project_roots'), false);
});

test('changedSettingsPatch 在使用者真的改了 project_roots 時仍會送出', () => {
  const loaded = { project_roots: ['/a'], scan_interval_minutes: 60 };
  const form = settingsToForm(loaded);
  form.projectRoots = listToRows(['/a', '/c']);
  assert.deepEqual(changedSettingsPatch(loaded, form).project_roots, ['/a', '/c']);
});

test('changedSettingsPatch 沒有任何改動時回傳空物件', () => {
  const loaded = { project_roots: ['/a'], scan_interval_minutes: 60, daily_scheduler: { enabled: true, run_time_local: '23:40' } };
  assert.deepEqual(changedSettingsPatch(loaded, settingsToForm(loaded)), {});
});
