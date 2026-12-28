import { projectActivityOnDate, sessionActiveOnDateSql } from './projectActivity.js';
import { refreshProgressEvidence } from './progressEvidence.js';
import { refreshProjectProgress } from './progressGrouping.js';
import { decorateDailyHighlight } from './progressDiary.js';
import type { runProgressPrompt } from './progressProviders.js';
import { runProgressLookBack } from './progressLookBack.js';
import { runIsolatedProgressReader } from './progressReaderIsolation.js';
import { DAILY_PROGRESS_READ_BUDGET_MS } from './progressReader.js';
import type { DB } from '../db/index.js';
import { getProjectList } from './projects.js';
import {
  createConfiguredDailySummaryAgent,
  generateDailySummaryDraft,
  type DiaryFailureCategory,
  type DailySummaryDraftGenerator,
  type ProviderOutcomeMetadata,
  type ProviderRunContext,
} from './diaryAgent.js';
import { maskOrDrop } from './maskConversationText.mjs';
import { sqliteTaipeiDate, taipeiDate } from './taipeiDate.js';
import { getGitStatusSnapshot } from './gitStatus.js';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_DAILY_HIGHLIGHT_PROMPT,
  getSettings,
  updateDailySchedulerState,
  type SettingsRuntimeDefaults,
} from './settings.js';
import type { SchedulerPreflightResult } from './schedulerPreflight.js';
import { AntigravitySessionGate, createAntigravityProbe, usesAntigravityProvider } from './antigravitySession.js';

export interface DailySchedulerStatus {
  enabled: boolean;
  run_time_local: string;
  timezone: string;
  running: boolean;
  last_run_date: string | null;
  last_run_at: string | null;
  last_status: 'idle' | 'success' | 'failed' | 'skipped';
  last_error: string | null;
  last_project_count: number;
  last_telemetry: DailySchedulerTelemetry | null;
}

export interface DailySchedulerRunResult {
  status: 'success' | 'skipped' | 'failed' | 'running';
  date: string;
  message: string;
  project_count: number;
  daily_log_updated: boolean;
  daily_highlight_updated: number;
  preflight?: SchedulerPreflightResult;
  error_message: string | null;
  telemetry: DailySchedulerTelemetry;
}

interface ProviderOutcomeCounts {
  attempted: number;
  provider_success: number;
  fallback: number;
  failed: number;
}

export interface ProviderFailureRecord {
  surface: ProviderOutcomeMetadata['surface'];
  category: DiaryFailureCategory;
  project_id?: number;
}

export interface DailySchedulerTelemetry {
  /** Projects the stored highlight counted; one that becomes active later refreshes it. */
  highlight_project_ids?: number[];
  highlight_refresh_pending?: boolean;
  /** Consecutive runs of this date that ended without complete AI output. */
  ai_failure_attempts?: number;
  /** True once the date stopped retrying and kept its deterministic fallback. */
  ai_gave_up?: boolean;
  configured_provider_id: string;
  actual_agent_ids: string[];
  elapsed_ms: number;
  fallback_categories: string[];
  provider_failures: ProviderFailureRecord[];
  daily_highlight: ProviderOutcomeCounts & { skipped: number };
  progress?: { attempted: number; provider_success: number; failed: number; skipped_no_consent: number; skipped_no_turns: number; turns_remaining: number };
}

function emptyTelemetry(configuredProviderId = 'unknown'): DailySchedulerTelemetry {
  const counts = () => ({ attempted: 0, provider_success: 0, fallback: 0, failed: 0 });
  return {
    configured_provider_id: configuredProviderId,
    actual_agent_ids: [],
    elapsed_ms: 0,
    fallback_categories: [],
    provider_failures: [],
    daily_highlight: { ...counts(), skipped: 1 },
    progress: { attempted: 0, provider_success: 0, failed: 0, skipped_no_consent: 0, skipped_no_turns: 0, turns_remaining: 0 },
  };
}

function fallbackCategory(report: string | null): string {
  if (!report) return 'provider_error';
  if (report === 'no_active_session') return 'no_activity';
  return report.includes('unavailable') || report.includes('disabled') ? 'provider_unavailable' : 'provider_error';
}

export interface DailySchedulerRuntimeOptions {
  runProgressPrompt?: typeof runProgressPrompt;
  progressProviderEnv?: NodeJS.ProcessEnv;
  progressReader?: (context: { signal: AbortSignal; assertLease: () => void }) => Promise<unknown>;
  progressRefresh?: typeof refreshProjectProgress;
  progressLookBack?: typeof runProgressLookBack;
  /** Ends a look-back when the process shuts down. */
  shutdownSignal?: AbortSignal;
  globalSummaryAgent?: DailySummaryDraftGenerator | null;
  antigravityGate?: AntigravitySessionGate;
  now?: () => Date;
  /** Independent advancing clock used only for lease ownership and terminal timestamps. */
  leaseNow?: () => Date;
}

// Wall-clock minutes-of-day in Asia/Taipei, used only to gate run_time_local (spec:
// the scheduler's trigger time is a Taipei wall clock, independent of the record date below).
function minutesInTaipei(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return Number(value('hour')) * 60 + Number(value('minute'));
}

// Automatic and operator-forced runs summarize the current Taipei day as it exists
// at execution time. Sessions created later that day belong to a future manual run.
function schedulerTargetDate(now: Date): string { return taipeiDate(now); }

export const DAILY_SCHEDULER_SEMANTICS_VERSION = 'same-taipei-day-v1';

function runTimeMinutes(value: string): number {
  const [hour, minute] = value.split(':').map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

function sanitizeSchedulerError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.includes('Command failed') ? 'Daily scheduler failed.' : maskOrDrop(err.message);
  return 'Daily scheduler failed.';
}

const AI_FAILURE_PREFIX = 'AI_PROVIDER_UNAVAILABLE:';
const AI_RETRY_BACKOFF_MS = 3 * 60 * 60_000;
// After this many consecutive incomplete runs a date keeps its deterministic fallback
// instead of retrying forever (one stuck date used to starve every other date).
const MAX_AI_ATTEMPTS_PER_DATE = 3;
const TRANSIENT_DB_FAILURE = /database is locked|SQLITE_BUSY/i;

/** Failures worth an automatic retry: provider outages (when AI is on) and transient SQLite locks. */
function retryableFailure(error: string | null | undefined, aiEnabled: boolean): boolean {
  if (!error) return false;
  return (aiEnabled && error.startsWith(AI_FAILURE_PREFIX)) || TRANSIENT_DB_FAILURE.test(error);
}

class AiProviderUnavailableError extends Error {
  constructor(detail: string, readonly failureCategory: DiaryFailureCategory = 'provider_unavailable') {
    super(`${AI_FAILURE_PREFIX} ${detail}`);
  }
}

const DAILY_SCHEDULER_LEASE_MS = 10 * 60_000;
const DAILY_SCHEDULER_RENEWAL_MS = 30_000;

/**
 * Runs one lease renewal from a timer callback. A throw here would be an uncaught
 * exception that terminates Core, so it is always contained: a transient SQLITE_BUSY
 * (another writer holds the lock) just waits for the next interval, since the lease
 * outlives many renewal attempts; any other error gives the lease up and aborts the run.
 */
export function renewLeaseOnTimer(renew: () => boolean, onLost: () => void): 'renewed' | 'busy' | 'lost' {
  try {
    if (renew()) return 'renewed';
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
    if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') return 'busy';
  }
  onLost();
  return 'lost';
}

class SchedulerLeaseLostError extends Error {
  constructor() {
    super('Daily scheduler lease was lost before finalization.');
    this.name = 'SchedulerLeaseLostError';
  }
}

interface DailyProjectSummaryInput {
  id: number;
  name: string;
  session_count: number;
  active: boolean;
  token_total: number;
  latest_session: string | null;
  git_status: string;
  recent_commits: string[];
}

function buildDailyProjectInputs(db: DB, date: string, historical = false, activeIds?: Set<number>): DailyProjectSummaryInput[] {
  return getProjectList(db, date).map((project) => {
    const activity = db.prepare(
      `SELECT COUNT(*) AS session_count, COALESCE(SUM(token_total), 0) AS token_total
       FROM sessions s WHERE s.project_id = ? AND ${sessionActiveOnDateSql}`,
    ).get(project.id, date, date, date) as { session_count: number; token_total: number };
    const latest = db.prepare(
      `SELECT command, COALESCE(summary, redacted_log_excerpt) AS excerpt
       FROM sessions s WHERE s.project_id = ? AND ${sessionActiveOnDateSql}
       ORDER BY start_time DESC, id DESC LIMIT 1`,
    ).get(project.id, date, date, date) as { command: string | null; excerpt: string | null } | undefined;
    const git = getGitStatusSnapshot(
      { project_id: project.id, root_path: project.root_path },
      { startDate: date, endDate: date },
    );
    return {
      id: project.id,
      name: maskOrDrop(project.name),
      session_count: activity.session_count,
      active: activeIds?.has(project.id) ?? projectActivityOnDate(db, project.id, date),
      token_total: activity.token_total,
      latest_session: latest?.command
        ? maskOrDrop(latest.command)
        : latest?.excerpt
          ? maskOrDrop(latest.excerpt)
          : null,
      git_status: historical ? 'unavailable' : maskOrDrop(git.working_tree_status),
      recent_commits: git.recent_commits.slice(0, 3).map((commit) => maskOrDrop(commit.title)),
    };
  });
}

function leadProject(projects: DailyProjectSummaryInput[]): DailyProjectSummaryInput | null {
  return [...projects].sort((a, b) => b.session_count - a.session_count || b.token_total - a.token_total)[0] ?? null;
}

function buildPlainLanguageFallback(date: string, projects: DailyProjectSummaryInput[]): string {
  const active = projects.filter((project) => project.active || project.recent_commits.length > 0);
  const lead = leadProject(active);
  const achievement = lead
    ? `今天主要在 ${lead.name} 推進，整理了 ${lead.session_count} 個 session${lead.recent_commits[0] ? `，最近完成「${lead.recent_commits[0]}」` : ''}。`
    : `今天沒有新的 session 被掃描進來，DevDiary 仍完成每日檢查。`;
  const dirty = projects.find((project) => project.git_status && project.git_status !== 'clean' && project.git_status !== 'unavailable');
  const blocker = dirty
    ? `${dirty.name} 還有 ${dirty.git_status}，收尾前建議先檢查 diff、測試與 commit 切分。`
    : '今天沒有明顯阻礙；若要交付，下一步是確認摘要是否符合實際進度。';
  const next = projects.some((project) => project.active)
    ? '下一步到專案進度確認待處理的項目，再打包或交付。'
    : '下一步先執行 Scan Now 或確認 CLI agent log 設定，讓 DevDiary 取得更多真實活動資料。';
  return [
    `## 每日開發重點（${date}）`,
    `### 達成`, `- ${achievement}`,
    `### 阻礙`, `- ${blocker}`,
    `### 下一步`, `- ${next}`,
  ].join('\n');
}

function buildGlobalSummaryPrompt(date: string, projects: DailyProjectSummaryInput[], fallback: string, systemPrompt = DEFAULT_DAILY_HIGHLIGHT_PROMPT): string {
  const structured = projects.map((project) => ({
    name: project.name,
    active: project.active,
    sessions: project.session_count,
    tokens: project.token_total,
    git_status: project.git_status,
    commits: project.recent_commits,
  }));
  return [
    systemPrompt.trim() || DEFAULT_DAILY_HIGHLIGHT_PROMPT,
    '',
    'SAFETY_CONSTRAINTS:',
    '只根據 STRUCTURED_DATA 產生繁體中文 Markdown，每一行都要白話、可交接。',
    'target_date 是唯一允許使用的目標日期；不要使用系統今天或執行當下日期。',
    '不可輸出 project root 絕對路徑、raw transcript、credential、token、password 或私密內容。',
    '固定輸出三個 Markdown 段落：### 達成、### 阻礙、### 下一步；各段逐專案整理，不另設解決段落。',
    '',
    `target_date=${date}`,
    'STRUCTURED_DATA:',
    JSON.stringify(structured),
    '',
    'FALLBACK_STYLE_EXAMPLE:',
    fallback,
  ].join('\n');
}

function parsePerProjectSummary(json: string | null | undefined): Record<string, string> {
  try {
    const parsed = JSON.parse(json ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed)
        .filter(([, value]) => typeof value === 'string')
        .map(([key, value]) => [key, value as string]),
    );
  } catch {
    return {};
  }
}

async function buildGlobalSummary(
  date: string,
  projects: DailyProjectSummaryInput[],
  generator: DailySummaryDraftGenerator | null | undefined,
  systemPrompt = DEFAULT_DAILY_HIGHLIGHT_PROMPT,
  context: ProviderRunContext = {},
): Promise<{ markdown: string; agentId: string; fallbackReport: string | null; failureCategory: DiaryFailureCategory | null }> {
  const fallback = buildPlainLanguageFallback(date, projects);
  const prompt = buildGlobalSummaryPrompt(date, projects, fallback, systemPrompt);
  let draft = await generateDailySummaryDraft(prompt, fallback, generator, context);
  if (draft.failure_category === 'empty_output' || draft.failure_category === 'timeout') {
    draft = await generateDailySummaryDraft(
      `${prompt}\n\n重試要求：只輸出 ### 達成、### 阻礙、### 下一步 三段白話內容；若無法產生內容，請回傳可使用的文字，不要空白，不要呼叫工具。`,
      fallback,
      generator,
      context,
    );
  }
  return {
    markdown: maskOrDrop(draft.markdown),
    agentId: draft.agent_id,
    fallbackReport: draft.fallback_report ? maskOrDrop(draft.fallback_report) : null,
    failureCategory: draft.failure_category ?? null,
  };
}

function upsertDailyLog(
  db: DB,
  date: string,
  globalSummary: string,
  fallbackReport: string | null,
  outcome: 'ai_generated' | 'deterministic_fallback' | 'no_active_session' | 'confirmed',
  activeIds?: Set<number>,
): void {
  const projects = buildDailyProjectInputs(db, date, false, activeIds);
  const generatedPerProject = Object.fromEntries(
    projects.map((project) => [
      String(project.id),
      project.session_count > 0
        ? `${project.name} 在 ${date} 有 ${project.session_count} 個 session，主要進展可從專案進度追蹤。`
        : `${project.name} 在 ${date} 沒有新的 session；保留既有進度。`,
    ]),
  );
  const existing = db
    .prepare(`SELECT per_project_summary, summary_status, global_summary_user FROM daily_logs WHERE date = ?`)
    .get(date) as { per_project_summary: string | null; summary_status: string | null; global_summary_user: string | null } | undefined;
  const existingPerProject = parsePerProjectSummary(existing?.per_project_summary);
  if (existing?.summary_status === 'confirmed' || existing?.global_summary_user?.trim()) return;
  const preserveManual = false;
  const perProject = preserveManual
    ? { ...generatedPerProject, ...existingPerProject }
    : generatedPerProject;
  const summaryStatus = preserveManual ? 'confirmed' : 'ai_generated';
  const summaryOutcome = preserveManual ? 'confirmed' : outcome;
  db.prepare(
     `INSERT INTO daily_logs (date, global_summary_ai, global_summary_user, per_project_summary,
       blockers, warnings, fallback_report, summary_status, summary_outcome)
     VALUES (?, ?, NULL, ?, '[]', '[]', ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET
       global_summary_ai = excluded.global_summary_ai,
       per_project_summary = excluded.per_project_summary,
       fallback_report = excluded.fallback_report,
       summary_status = ?,
       summary_outcome = ?`,
  ).run(date, globalSummary, JSON.stringify(perProject), fallbackReport, summaryStatus, summaryOutcome, summaryStatus, summaryOutcome);
}

interface RunCheckpoint {
  highlight_project_ids?: number[];
  highlight_refresh_pending: boolean;
  ai_failure_attempts: number;
}

function readCheckpoint(raw: string | null | undefined): RunCheckpoint {
  try {
    const parsed = JSON.parse(raw ?? 'null');
    return {
      highlight_project_ids: Array.isArray(parsed?.highlight_project_ids)
        ? parsed.highlight_project_ids.filter((id: unknown): id is number => Number.isSafeInteger(id) && Number(id) > 0) : undefined,
      highlight_refresh_pending: parsed?.highlight_refresh_pending === true,
      ai_failure_attempts: Number.isSafeInteger(parsed?.ai_failure_attempts) && parsed.ai_failure_attempts > 0 ? parsed.ai_failure_attempts : 0,
    };
  } catch { return { highlight_refresh_pending: false, ai_failure_attempts: 0 }; }
}

interface StoredHighlight {
  global_summary_ai: string | null;
  global_summary_user: string | null;
  summary_status: string;
  summary_outcome: string;
  fallback_report: string | null;
}
function manualHighlight(row: StoredHighlight | undefined): boolean {
  return row?.summary_status === 'confirmed' || Boolean(row?.global_summary_user?.trim());
}
function successfulHighlight(row: StoredHighlight | undefined): boolean {
  return Boolean(row?.global_summary_ai?.trim() && row.summary_outcome === 'ai_generated' && !row.fallback_report);
}

export class DailySchedulerRuntime {
  private running = false;
  private readonly ownerInstanceId = randomUUID();

  constructor(
    private readonly db: DB,
    private readonly runtime: () => SettingsRuntimeDefaults,
    private readonly options: DailySchedulerRuntimeOptions = {},
  ) {}

  getStatus(): DailySchedulerStatus {
    const settings = getSettings(this.db, this.runtime());
    const latest = this.db.prepare(
      `SELECT telemetry_json FROM daily_scheduler_runs WHERE telemetry_json IS NOT NULL ORDER BY completed_at DESC, date DESC LIMIT 1`,
    ).get() as { telemetry_json: string | null } | undefined;
    let lastTelemetry: DailySchedulerTelemetry | null = null;
    try {
      const parsed = JSON.parse(latest?.telemetry_json ?? 'null') as Partial<DailySchedulerTelemetry> | null;
      const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
      const hasOutcomeCounts = (value: unknown): boolean => {
        if (!value || typeof value !== 'object') return false;
        const counts = value as Record<string, unknown>;
        return ['attempted', 'provider_success', 'fallback', 'failed'].every((key) => isFiniteNumber(counts[key]));
      };
      const hasNumericField = (value: unknown, key: string): boolean => {
        if (!value || typeof value !== 'object') return false;
        return isFiniteNumber((value as Record<string, unknown>)[key]);
      };
      const dailyHighlight = parsed?.daily_highlight;
      const hasCompleteTelemetry = parsed && typeof parsed === 'object'
        && hasOutcomeCounts(dailyHighlight)
        && hasNumericField(dailyHighlight, 'skipped')
        && (parsed.progress === undefined || ['attempted','provider_success','failed','skipped_no_consent','skipped_no_turns','turns_remaining'].every(key => hasNumericField(parsed.progress, key)));
      if (hasCompleteTelemetry) {
        lastTelemetry = {
          ...(parsed as DailySchedulerTelemetry),
          provider_failures: Array.isArray(parsed?.provider_failures) ? parsed.provider_failures as ProviderFailureRecord[] : [],
        };
      }
    } catch {
      lastTelemetry = null;
    }
    return {
      ...settings.daily_scheduler,
      running: this.running,
      last_telemetry: lastTelemetry,
    };
  }

  private completeness(date: string, aiEnabled: boolean, snapshot?: Set<number>) {
    const rows = this.db.prepare(`SELECT id FROM projects
      WHERE ignored = 0 AND presence_status = 'present' AND linked_worktree = 0 AND ${sqliteTaipeiDate('created_at')} <= ?`)
      .all(date) as { id: number }[];
    const activeIds = rows.map(row => row.id).filter(id => snapshot ? snapshot.has(id) : projectActivityOnDate(this.db, id, date));
    const highlight = this.db.prepare('SELECT * FROM daily_logs WHERE date = ?').get(date) as StoredHighlight | undefined;
    const run = this.db.prepare('SELECT telemetry_json FROM daily_scheduler_runs WHERE date = ?').get(date) as { telemetry_json: string | null } | undefined;
    const checkpoint = readCheckpoint(run?.telemetry_json);
    // A highlight stored without a record of what it counted is left as it is.
    const counted = checkpoint.highlight_project_ids;
    const newActivity = counted !== undefined && activeIds.some(id => !counted.includes(id));
    const highlightHole = !manualHighlight(highlight) && (newActivity || checkpoint.highlight_refresh_pending || !highlight?.global_summary_ai?.trim() ||
      highlight.summary_outcome === 'no_active_session' || (aiEnabled && !successfulHighlight(highlight)));
    return { newActivity, highlight, incomplete: activeIds.length > 0 && highlightHole };
  }

  async runNow(input: { force?: boolean; now?: Date; preflight?: SchedulerPreflightResult } = {}): Promise<DailySchedulerRunResult> {
    const now = input.now ?? this.options.now?.() ?? new Date();
    return this.runDate(schedulerTargetDate(now), now, input, false);
  }

  private async runDate(date: string, now: Date, input: { force?: boolean; preflight?: SchedulerPreflightResult }, recovery: boolean, automatic = false, missing = false): Promise<DailySchedulerRunResult> {
    const leaseStartedAt = Date.now();
    const leaseClock = () => this.options.leaseNow?.() ?? new Date(now.getTime() + (Date.now() - leaseStartedAt));
    if (this.running) {
      return {
        status: 'running',
        date,
        message: 'Daily scheduler is already running.',
        project_count: 0,
        daily_log_updated: false,
        daily_highlight_updated: 0,
        preflight: input.preflight,
        error_message: null,
        telemetry: emptyTelemetry(),
      };
    }

    const runtime = this.runtime();
    const settings = getSettings(this.db, runtime);
    if (!input.force && !settings.daily_scheduler.enabled) {
      return this.skipResult(date, 'Daily scheduler is disabled.');
    }
    const previousRun = this.db.prepare('SELECT status, telemetry_json FROM daily_scheduler_runs WHERE date = ?').get(date) as { status: string; telemetry_json: string | null } | undefined;
    const repair = recovery || (automatic && Boolean(previousRun));
    const previousCheckpoint = readCheckpoint(previousRun?.telemetry_json);
    const leaseGeneration = this.claimLease(date, leaseClock(), !!input.force, automatic, recovery, missing);
    if (leaseGeneration === null) return this.skipResult(date, 'Daily scheduler already ran or is running today.');
    const runStartedAt = leaseClock().getTime();
    const telemetry = emptyTelemetry(settings.default_diary_agent ?? 'unknown');
    telemetry.highlight_project_ids = previousCheckpoint.highlight_project_ids;
    telemetry.highlight_refresh_pending = previousCheckpoint.highlight_refresh_pending;
    telemetry.ai_failure_attempts = previousCheckpoint.ai_failure_attempts;
    const actualAgentIds = new Set<string>();
    const fallbackCategories = new Set<string>();
    const recordOutcome = (
      counts: ProviderOutcomeCounts,
      result: { agent_id: string; fallback_report: string | null; failure_category?: DiaryFailureCategory | null },
      metadata?: ProviderOutcomeMetadata,
    ) => {
      counts.attempted += 1;
      if (result.agent_id !== 'fallback' && !result.fallback_report) {
        counts.provider_success += 1;
        actualAgentIds.add(result.agent_id);
      } else {
        counts.fallback += 1;
        const category = result.failure_category ?? fallbackCategory(result.fallback_report);
        fallbackCategories.add(category);
        if (result.failure_category && metadata) {
          telemetry.provider_failures.push({
            surface: metadata.surface,
            category: result.failure_category,
            ...(metadata.project_id === undefined ? {} : { project_id: metadata.project_id }),
          });
        }
      }
    };

    this.running = true;
    let leaseLost = false;
    const abortController = new AbortController();
    const assertLease = () => {
      const lease = this.db.prepare(`SELECT owner_instance_id, status, lease_expires_at, lease_generation FROM daily_scheduler_runs WHERE date = ?`).get(date) as
        | { owner_instance_id: string; status: string; lease_expires_at: string; lease_generation: number }
        | undefined;
      if (leaseLost || lease?.owner_instance_id !== this.ownerInstanceId || lease.lease_generation !== leaseGeneration || lease.status !== 'running' || Date.parse(lease.lease_expires_at) <= leaseClock().getTime()) {
        if (!abortController.signal.aborted) abortController.abort(new SchedulerLeaseLostError());
        throw new SchedulerLeaseLostError();
      }
    };
    let antigravityAuthFailedThisRun = false;
    const baseProviderContext: ProviderRunContext = {
      signal: abortController.signal,
      assertLease,
      shouldSkipAntigravity: () => antigravityAuthFailedThisRun,
      onAntigravityAuthFailure: () => {
        if (antigravityAuthFailedThisRun) return;
        antigravityAuthFailedThisRun = true;
        this.options.antigravityGate?.recordAuthFailure(now.getTime());
      },
    };
    const checkpoint = () => {
      assertLease();
      const result = this.db.prepare(`UPDATE daily_scheduler_runs SET telemetry_json = ? WHERE date = ? AND owner_instance_id = ? AND lease_generation = ? AND status = 'running'`)
        .run(JSON.stringify(telemetry), date, this.ownerInstanceId, leaseGeneration);
      if (result.changes !== 1) throw new SchedulerLeaseLostError();
    };
    const leaseTimer = setInterval(() => {
      renewLeaseOnTimer(() => this.renewLease(date, leaseGeneration, leaseClock()), () => {
        leaseLost = true;
        if (!abortController.signal.aborted) abortController.abort(new SchedulerLeaseLostError());
      });
    }, DAILY_SCHEDULER_RENEWAL_MS);
    leaseTimer.unref?.();
    try {
      assertLease();
      try {
        if (this.options.progressReader) await this.options.progressReader({ signal: abortController.signal, assertLease });
        else if (runtime.activeDbPath !== ':memory:' && this.db.name !== ':memory:') await runIsolatedProgressReader({ dbPath: runtime.activeDbPath, budgetMs: DAILY_PROGRESS_READ_BUDGET_MS, signal: abortController.signal });
      } catch { /* Reading is best effort. */ }
      assertLease();
      const projects = getProjectList(this.db, date).filter(project => !recovery || Boolean(this.db.prepare(`SELECT 1 FROM projects WHERE id = ? AND ${sqliteTaipeiDate('created_at')} <= ?`).get(project.id, date)));
      for (const project of projects) {
        assertLease();
        await refreshProgressEvidence(this.db, project.id, now, assertLease);
        assertLease();
      }
      const activeProjectIds = new Set(projects.filter(project => projectActivityOnDate(this.db, project.id, date)).map(project => project.id));
      const beforeRepair = this.completeness(date, settings.default_diary_agent !== null, activeProjectIds);
      if (!recovery) for (const project of projects) {
        if (!activeProjectIds.has(project.id)) continue;
        assertLease();
        try {
          const counts = await (this.options.progressRefresh ?? refreshProjectProgress)(this.db, project.id, { loadSettings: () => getSettings(this.db, runtime), signal: abortController.signal, assertLease });
          assertLease();
          for (const key of ['attempted','provider_success','failed','skipped_no_consent','skipped_no_turns','turns_remaining'] as const) telemetry.progress![key] += counts[key];
          if (counts.stop_provider === 'quota' || counts.stop_provider === 'auth') break;
        } catch { assertLease(); }
      }

      if (beforeRepair.newActivity && !manualHighlight(beforeRepair.highlight)) telemetry.highlight_refresh_pending = true;
      checkpoint();
      // A failed preflight must not overwrite useful content with fallback.
      if (this.options.antigravityGate && usesAntigravityProvider(settings)) {
        const health = await this.options.antigravityGate.ensureHealthy(now.getTime(), createAntigravityProbe(settings, {}, baseProviderContext));
        assertLease();
        if (!health.healthy) throw new AiProviderUnavailableError(health.detail, health.failureCategory ?? 'provider_unavailable');
      }
      const progressOptions = { loadSettings: () => getSettings(this.db, runtime), env: this.options.progressProviderEnv, runProgressPrompt: this.options.runProgressPrompt };
      const globalGenerator = this.options.globalSummaryAgent !== undefined
        ? this.options.globalSummaryAgent
        : createConfiguredDailySummaryAgent(settings);
      const dailyInputs = buildDailyProjectInputs(this.db, date, recovery, activeProjectIds);
      const hasAnyActivity = dailyInputs.some((project) => project.active);
      const storedHighlight = this.db.prepare('SELECT * FROM daily_logs WHERE date = ?').get(date) as StoredHighlight | undefined;
      const preserveHighlight = manualHighlight(storedHighlight) || (repair && !telemetry.highlight_refresh_pending &&
        (successfulHighlight(storedHighlight) || (settings.default_diary_agent === null && storedHighlight?.summary_outcome === 'deterministic_fallback')));
      const summary = preserveHighlight
        ? { markdown: storedHighlight?.global_summary_ai ?? '', agentId: 'preserved', fallbackReport: null, failureCategory: null }
        : hasAnyActivity
          ? await buildGlobalSummary(date, dailyInputs, decorateDailyHighlight(this.db, globalGenerator, dailyInputs.map(p => p.id), date, progressOptions), settings.ai_prompts.daily_highlight, baseProviderContext)
          : { markdown: `## 每日開發重點（${date}）\n### 達成\n- 今天沒有 active session。\n### 阻礙\n- 沒有可確認的阻礙。\n### 下一步\n- 等待新的活動資料。`, agentId: 'fallback', fallbackReport: 'no_active_session', failureCategory: null };
      assertLease();
      const incompleteSurfaces = [
        ...(!preserveHighlight && hasAnyActivity && (summary.agentId === 'fallback' || summary.fallbackReport) ? ['每日總覽'] : []),
      ];
      const incompleteAi = settings.default_diary_agent !== null && incompleteSurfaces.length > 0;
      const aiAttempts = incompleteAi ? previousCheckpoint.ai_failure_attempts + 1 : 0;
      const gaveUp = incompleteAi && aiAttempts >= MAX_AI_ATTEMPTS_PER_DATE;
      telemetry.ai_failure_attempts = aiAttempts;
      if (gaveUp) telemetry.ai_gave_up = true;
      const terminalError = incompleteAi && !gaveUp ? `${AI_FAILURE_PREFIX} 尚未完成：${incompleteSurfaces.join('、')}；已保留成功內容，稍後只補未完成項目。` : null;
      const terminalStatus = incompleteAi && !gaveUp ? 'failed' : 'success';
      const gaveUpMessage = gaveUp ? `AI 連續 ${aiAttempts} 次未完成（${incompleteSurfaces.join('、')}），已保留固定規則版本，不再自動重試。` : null;
      this.db.transaction(() => {
        assertLease();
        if (!preserveHighlight) upsertDailyLog(
          this.db,
          date,
          summary.markdown,
          summary.fallbackReport,
          summary.agentId !== 'fallback' && !summary.fallbackReport
            ? 'ai_generated'
            : summary.fallbackReport === 'no_active_session'
              ? 'no_active_session'
              : 'deterministic_fallback',
          activeProjectIds,
        );
        if (!preserveHighlight) recordOutcome(
          telemetry.daily_highlight,
          { agent_id: summary.agentId, fallback_report: summary.fallbackReport, failure_category: summary.failureCategory },
          { surface: 'daily_highlight' },
        );
        telemetry.daily_highlight.skipped = preserveHighlight ? 1 : 0;
        if (!preserveHighlight) telemetry.highlight_project_ids = [...activeProjectIds];
        const remaining = this.completeness(date, settings.default_diary_agent !== null, activeProjectIds);
        if (manualHighlight(remaining.highlight) || (!preserveHighlight && !summary.fallbackReport && summary.agentId !== 'fallback') || settings.default_diary_agent === null) telemetry.highlight_refresh_pending = false;
        telemetry.elapsed_ms = Math.max(0, leaseClock().getTime() - runStartedAt);
        telemetry.actual_agent_ids = Array.from(actualAgentIds).sort();
        telemetry.fallback_categories = Array.from(fallbackCategories).sort();
        const finalized = this.db.prepare(`UPDATE daily_scheduler_runs SET status = ?, completed_at = ?, error = ?, telemetry_json = ? WHERE date = ? AND owner_instance_id = ? AND lease_generation = ? AND status = 'running'`).run(terminalStatus, leaseClock().toISOString(), terminalError, JSON.stringify(telemetry), date, this.ownerInstanceId, leaseGeneration);
        if (finalized.changes !== 1) throw new SchedulerLeaseLostError();
        updateDailySchedulerState(this.db, {
          last_run_date: date,
          last_run_at: leaseClock().toISOString(),
          last_status: terminalStatus,
          last_error: terminalError,
          last_project_count: projects.length,
          ...(terminalStatus === 'failed' ? {} : { semantics_version: DAILY_SCHEDULER_SEMANTICS_VERSION }),
        }, runtime);
      })();
      return {
        status: terminalStatus,
        date,
        message: terminalError ?? gaveUpMessage ?? 'Daily scheduler completed.',
        project_count: projects.length,
        daily_log_updated: !preserveHighlight,
        daily_highlight_updated: preserveHighlight ? 0 : 1,
        preflight: input.preflight,
        error_message: terminalError,
        telemetry,
      };
    } catch (err) {
      const message = sanitizeSchedulerError(err);
      telemetry.actual_agent_ids = Array.from(actualAgentIds).sort();
      telemetry.fallback_categories = Array.from(fallbackCategories).sort();
      if (err instanceof AiProviderUnavailableError) {
        telemetry.fallback_categories.push(err.failureCategory);
        telemetry.provider_failures.push({ surface: 'preflight', category: err.failureCategory });
      }
      const reportedTelemetry = err instanceof SchedulerLeaseLostError
        ? { ...emptyTelemetry(settings.default_diary_agent ?? 'unknown'), elapsed_ms: Math.max(0, leaseClock().getTime() - runStartedAt), ai_failure_attempts: previousCheckpoint.ai_failure_attempts }
        : { ...telemetry, elapsed_ms: Math.max(0, leaseClock().getTime() - runStartedAt),
          ai_failure_attempts: previousCheckpoint.ai_failure_attempts + (retryableFailure(message, true) ? 1 : 0) };
      let failureStateNotPersisted = false;
      try {
        if (err instanceof SchedulerLeaseLostError) throw err;
        const failedAt = leaseClock().toISOString();
        const failedRun = this.db.prepare(`UPDATE daily_scheduler_runs SET status = 'failed', completed_at = ?, error = ?, telemetry_json = ? WHERE date = ? AND owner_instance_id = ? AND lease_generation = ? AND status = 'running'`).run(failedAt, message, JSON.stringify(reportedTelemetry), date, this.ownerInstanceId, leaseGeneration);
        if (failedRun.changes !== 1) throw new Error('scheduler terminal state was not owned');
        updateDailySchedulerState(this.db, { last_run_date: date, last_run_at: failedAt, last_status: 'failed', last_error: message, last_project_count: 0 }, runtime);
      } catch { failureStateNotPersisted = true; }
      return {
        status: 'failed',
        date,
        message: failureStateNotPersisted ? `${message} failure_state_not_persisted` : message,
        project_count: 0,
        daily_log_updated: false,
        daily_highlight_updated: 0,
        preflight: input.preflight,
        error_message: message,
        telemetry: reportedTelemetry,
      };
    } finally {
      clearInterval(leaseTimer);
      this.running = false;
    }
  }

  /** Follows the finished daily run; whatever happens here, that run's result stands. */
  private async lookBack(date: string): Promise<void> {
    try {
      await (this.options.progressLookBack ?? runProgressLookBack)(this.db, {
        date, loadSettings: () => getSettings(this.db, this.runtime()), env: this.options.progressProviderEnv,
        runProgressPrompt: this.options.runProgressPrompt, signal: this.options.shutdownSignal, now: this.options.now,
      });
    } catch { /* The look-back keeps its own record; stopped cards stay as they are until the next day. */ }
  }

  async tick(now: Date = this.options.now?.() ?? new Date()): Promise<DailySchedulerRunResult> {
    const runtime = this.runtime();
    const settings = getSettings(this.db, runtime);
    const date = schedulerTargetDate(now);
    if (!settings.daily_scheduler.enabled) return this.skipResult(date, 'Daily scheduler is disabled.');
    if (minutesInTaipei(now) >= runTimeMinutes(settings.daily_scheduler.run_time_local)) {
      const semanticsChanged = settings.daily_scheduler.semantics_version !== DAILY_SCHEDULER_SEMANTICS_VERSION;
      const result = await this.runDate(date, now, { force: semanticsChanged }, false, true);
      if (result.status === 'success' && !result.telemetry.ai_gave_up) await this.lookBack(date);
      if (result.status !== 'skipped') return result;
    }
    const oldestDate = new Date(Date.parse(`${date}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
    const candidates = this.db.prepare(`SELECT date FROM daily_scheduler_runs WHERE date >= ? AND date < ?
      UNION SELECT ${sqliteTaipeiDate('start_time')} AS date FROM sessions WHERE ${sqliteTaipeiDate('start_time')} >= ? AND ${sqliteTaipeiDate('start_time')} < ?
      UNION SELECT ${sqliteTaipeiDate('started_at')} AS date FROM progress_turns WHERE is_work=1 AND ${sqliteTaipeiDate('started_at')} >= ? AND ${sqliteTaipeiDate('started_at')} < ?
      UNION SELECT ${sqliteTaipeiDate('ended_at')} AS date FROM progress_turns WHERE is_work=1 AND ${sqliteTaipeiDate('ended_at')} >= ? AND ${sqliteTaipeiDate('ended_at')} < ? ORDER BY date DESC`)
      .all(oldestDate, date, oldestDate, date, oldestDate, date, oldestDate, date) as { date: string }[];
    for (const row of candidates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Number.isFinite(Date.parse(`${row.date}T00:00:00Z`))) continue;
      if (this.repairEligible(row.date, now, settings.default_diary_agent !== null)) return this.runDate(row.date, now, {}, true, true);
    }
    return this.skipResult(date, minutesInTaipei(now) < runTimeMinutes(settings.daily_scheduler.run_time_local)
      ? 'Daily scheduler run time has not arrived.' : 'Daily scheduler already ran or is running today.');
  }

  private repairEligible(date: string, now: Date, aiEnabled: boolean): boolean {
    const row = this.db.prepare('SELECT status, error, lease_expires_at, telemetry_json FROM daily_scheduler_runs WHERE date = ?').get(date) as { status: string; error: string | null; lease_expires_at: string; telemetry_json: string | null } | undefined;
    const exhausted = readCheckpoint(row?.telemetry_json).ai_failure_attempts >= MAX_AI_ATTEMPTS_PER_DATE;
    if (row?.status === 'failed') return retryableFailure(row.error, aiEnabled) && !exhausted;
    if (row?.status === 'running' && (!Number.isFinite(Date.parse(row.lease_expires_at)) || Date.parse(row.lease_expires_at) > now.getTime())) return false;
    const completeness = this.completeness(date, aiEnabled);
    // A date that already gave up keeps its fallback unless new sessions arrived for it.
    if (exhausted && !completeness.newActivity) return false;
    return completeness.incomplete;
  }

  /**
   * Today's run waits only for its own backoff, so an old stuck date can no longer starve it.
   * Backlog repair still respects every recent failure, keeping a broken provider to roughly
   * one repair attempt per backoff window. A live lease on any date blocks both.
   */
  private automaticClaimBlocked(now: Date, date: string, backlog: boolean): boolean {
    const rows = this.db.prepare(`SELECT date, status, lease_expires_at, completed_at, error FROM daily_scheduler_runs
      WHERE status IN ('running', 'failed')`).all() as {
        date: string; status: string; lease_expires_at: string; completed_at: string | null; error: string | null;
      }[];
    return rows.some((row) => {
      if (row.status === 'running') return !Number.isFinite(Date.parse(row.lease_expires_at)) || Date.parse(row.lease_expires_at) > now.getTime();
      if (!retryableFailure(row.error, true)) return false;
      if (!backlog && row.date !== date) return false;
      const completed = row.completed_at ? Date.parse(row.completed_at) : NaN;
      return !Number.isFinite(completed) || now.getTime() - completed < AI_RETRY_BACKOFF_MS;
    });
  }

  private skipResult(date: string, message: string): DailySchedulerRunResult {
    return {
      status: 'skipped',
      date,
      message,
      project_count: 0,
      daily_log_updated: false,
      daily_highlight_updated: 0,
      preflight: undefined,
      error_message: null,
      telemetry: emptyTelemetry(),
    };
  }

  private claimLease(date: string, now: Date, force: boolean, automatic = false, recovery = false, missing = false): number | null {
    const expires = new Date(now.getTime() + DAILY_SCHEDULER_LEASE_MS).toISOString();
    return this.db.transaction(() => {
      if (automatic && this.automaticClaimBlocked(now, date, recovery)) return null;
      const existing = this.db.prepare(`SELECT status, lease_expires_at, lease_generation, error FROM daily_scheduler_runs WHERE date = ?`).get(date) as { status: string; lease_expires_at: string; lease_generation: number; error: string | null } | undefined;
      if (missing && existing) return null;
      const aiEnabled = getSettings(this.db, this.runtime()).default_diary_agent !== null;
      if (recovery && !this.repairEligible(date, now, aiEnabled)) return null;
      if (existing?.status === 'running' && Date.parse(existing.lease_expires_at) > now.getTime()) return null;
      if (!force && existing?.status === 'success' && !(automatic && this.repairEligible(date, now, aiEnabled))) return null;
      if (automatic && existing?.status === 'failed' && !retryableFailure(existing.error, aiEnabled)) return null;
      const generation = (existing?.lease_generation ?? 0) + 1;
      if (existing?.status === 'running') {
        this.db.prepare(
          `UPDATE daily_scheduler_runs SET status = 'failed', completed_at = ?, error = 'Daily scheduler lease expired.' WHERE date = ? AND status = 'running' AND lease_expires_at <= ?`,
        ).run(now.toISOString(), date, now.toISOString());
      }
      this.db.prepare(
        `INSERT INTO daily_scheduler_runs (date, owner_instance_id, lease_expires_at, status, started_at, completed_at, error, lease_generation)
         VALUES (?, ?, ?, 'running', ?, NULL, NULL, ?)
         ON CONFLICT(date) DO UPDATE SET owner_instance_id = excluded.owner_instance_id, lease_expires_at = excluded.lease_expires_at, status = 'running', started_at = excluded.started_at, completed_at = NULL, error = NULL, lease_generation = excluded.lease_generation`,
      ).run(date, this.ownerInstanceId, expires, now.toISOString(), generation);
      return generation;
      // IMMEDIATE takes the write lock up front, so a concurrent writer makes this wait (busy_timeout)
      // instead of failing the read-then-write upgrade with SQLITE_BUSY.
    }).immediate();
  }

  private renewLease(date: string, generation: number, now: Date): boolean {
    const expires = new Date(now.getTime() + DAILY_SCHEDULER_LEASE_MS).toISOString();
    const result = this.db.prepare(
      `UPDATE daily_scheduler_runs SET lease_expires_at = ? WHERE date = ? AND owner_instance_id = ? AND lease_generation = ? AND status = 'running' AND lease_expires_at > ?`,
    ).run(expires, date, this.ownerInstanceId, generation, now.toISOString());
    return result.changes === 1;
  }
}
