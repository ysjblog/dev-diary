import type { DB } from '../db/index.js';
import type { DailySchedulerRunResult } from './dailyScheduler.js';
import { DailySchedulerRuntime, type DailySchedulerRuntimeOptions } from './dailyScheduler.js';
import { resolveCanonicalActivityDataRoots } from './agentDetection.js';
import { createConfiguredScanProvider, runManualScan, type ManualScanResult, type ScanProvider } from './scans.js';
import { runIsolatedManualScan } from './manualScanIsolation.js';
import { DAILY_PROGRESS_READ_BUDGET_MS, progressReadOverdue, runProgressReader } from './progressReader.js';
import { runIsolatedProgressReader } from './progressReaderIsolation.js';
import {
  getSettings,
  recordScanOperation,
  startScanOperationHeartbeat,
  updateDailySchedulerState,
  type AppSettings,
  type SettingsRuntimeDefaults,
} from './settings.js';

export interface BackgroundCycleOptions extends Omit<DailySchedulerRuntimeOptions, 'now'> {
  progressReaderRoots?: { claudeRoots: string[]; codexRoots: string[] };
  now?: Date;
  scanProvider?: ScanProvider;
  scheduler?: DailySchedulerRuntime;
}

export interface BackgroundCycleResult {
  status: 'success' | 'skipped' | 'failed';
  started_at: string;
  completed_at: string;
  interval_minutes: number;
  next_interval_ms: number;
  scan: ManualScanResult | null;
  diary: DailySchedulerRunResult | null;
  message: string;
  antigravity_skipped: boolean;
  error_message: string | null;
}

const MIN_BACKGROUND_INTERVAL_MS = 60_000;

export function backgroundStartupDelayMs(raw = process.env.DEVDIARY_BACKGROUND_START_DELAY_MS): number {
  const value = Number(raw ?? 0);
  return Number.isFinite(value) ? Math.min(Math.max(Math.floor(value), 0), 120_000) : 0;
}

function nowIso(now: Date): string {
  return now.toISOString();
}

function dateInTaipei(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function backgroundIntervalMs(settings: Pick<AppSettings, 'scan_interval_minutes'>): number {
  return Math.max(settings.scan_interval_minutes * 60_000, MIN_BACKGROUND_INTERVAL_MS);
}

function cycleResultBase(settings: AppSettings, startedAt: Date): Pick<BackgroundCycleResult, 'started_at' | 'interval_minutes' | 'next_interval_ms'> {
  return {
    started_at: nowIso(startedAt),
    interval_minutes: settings.scan_interval_minutes,
    next_interval_ms: backgroundIntervalMs(settings),
  };
}

function scanProviderFor(db: DB, settings: AppSettings, injected?: ScanProvider): ScanProvider {
  if (injected) return injected;
  return createConfiguredScanProvider({
    DEVDIARY_DB: settings.data_storage.active_db_path,
    DEVDIARY_SCAN_PROVIDER: settings.scan_provider.provider,
    DEVDIARY_SCAN_FALLBACK: settings.scan_provider.fallback,
  }, {
    dataRoots: Object.fromEntries(settings.agents.map((agent) => [agent.id, resolveCanonicalActivityDataRoots(agent.id, agent.sources)])),
  }, db);
}

export async function runBackgroundCycle(
  db: DB,
  runtime: () => SettingsRuntimeDefaults,
  options: BackgroundCycleOptions = {},
): Promise<BackgroundCycleResult> {
  const started = options.now ?? new Date();
  const runtimeDefaults = runtime();
  const settings = getSettings(db, runtimeDefaults);
  const base = cycleResultBase(settings, started);
  const completed = () => nowIso(new Date());
  const operation = recordScanOperation(db, runtimeDefaults, {
    phase: 'start',
    scope: 'background',
    started_at: base.started_at,
  }).operation;
  const stopHeartbeatTimer = startScanOperationHeartbeat(db, runtimeDefaults, operation);
  let heartbeatStopped = false;
  const stopHeartbeat = () => {
    if (heartbeatStopped) return;
    heartbeatStopped = true;
    stopHeartbeatTimer();
  };
  let finished = false;
  const persistResult = (result: BackgroundCycleResult): BackgroundCycleResult => {
    if (finished) return result;
    finished = true;
    stopHeartbeat();
    try {
      const state = recordScanOperation(db, runtimeDefaults, {
        phase: 'finish',
        operation,
        completed_at: result.completed_at,
        status: result.status,
        error: result.error_message,
        scanned_projects: result.scan?.scanned_projects.length ?? 0,
        inserted_sessions: result.scan?.inserted_sessions ?? 0,
      }).settings.background_scan;
      return { ...result, next_interval_ms: state.next_interval_ms ?? result.next_interval_ms };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Background scan state finalization failed.';
      return {
        ...result,
        status: 'failed',
        message: `${result.message} Scan state finalization failed.`,
        error_message: result.error_message ?? message,
      };
    }
  };

  const today = dateInTaipei(started);
  const projectRoots = settings.project_roots.length > 0 ? settings.project_roots : runtimeDefaults.projectRoots;
  let scan: ManualScanResult | null = null;
  let antigravitySkipped = false;
  let scanFailure: string | null = null;
  try {
    scan = options.scanProvider || runtimeDefaults.activeDbPath === ':memory:'
      ? runManualScan(db, {
          scope: 'global', today, provider: scanProviderFor(db, settings, options.scanProvider), projectRoots,
          projectDocFilenames: settings.project_doc_filenames, projectDocFolders: settings.project_doc_folders,
        })
      : await runIsolatedManualScan({
          dbPath: runtimeDefaults.activeDbPath,
          request: { scope: 'global', today },
        });
    if (scan.status === 'failed') {
      scanFailure = scan.error_message ?? 'Background scan failed.';
      updateDailySchedulerState(
        db,
        {
          last_run_date: today,
          last_run_at: nowIso(started),
          last_status: 'failed',
          last_error: scanFailure,
          last_project_count: 0,
        },
        runtimeDefaults,
      );
    }

    // AI health is checked only after the scheduler claims eligible diary work.
    const scheduler = options.scheduler ?? new DailySchedulerRuntime(db, runtime, {
      progressReader: options.progressReader,
      progressRefresh: options.progressRefresh,
      globalSummaryAgent: options.globalSummaryAgent,
      antigravityGate: options.antigravityGate,
      shutdownSignal: options.shutdownSignal,
    });
    const diary = await scheduler.tick(started);
    // The daily run reads progress; this only catches up when that run did not happen.
    if (scan.status === 'success' && (!process.env.VITEST || options.progressReaderRoots) && progressReadOverdue(db, started)) {
      try {
        const roots = (id: 'claude-code' | 'codex-cli') => {
          const agent = settings.agents.find(a => a.id === id);
          return agent ? resolveCanonicalActivityDataRoots(id, agent.sources) : [];
        };
        const reading = options.scanProvider || runtimeDefaults.activeDbPath === ':memory:' || process.env.VITEST
          ? await runProgressReader(db, { ...(options.progressReaderRoots ?? { claudeRoots: roots('claude-code'), codexRoots: roots('codex-cli') }), now: started })
          : await runIsolatedProgressReader({ dbPath: runtimeDefaults.activeDbPath, budgetMs: DAILY_PROGRESS_READ_BUDGET_MS });
        for (const code of reading.warnings) scan.warnings.push({ agent_name: 'progress', kind: code, source: 'progress', message: code });
      } catch { scan.warnings.push({ agent_name: 'progress', kind: 'progress_reader_failed', source: 'progress', message: 'progress_reader_failed' }); }
    }
    const failed = diary.status === 'failed' || scanFailure !== null;
    antigravitySkipped = settings.default_diary_agent === 'antigravity-cli' && Boolean(diary.error_message?.startsWith('AI_PROVIDER_UNAVAILABLE:'));
    const skipNote = antigravitySkipped ? ' (Antigravity 本輪已跳過 AI；原因請見日誌排程錯誤)'  : '';
    return persistResult({
      ...base,
      status: failed ? 'failed' : 'success',
      completed_at: completed(),
      scan,
      diary,
      message: (scanFailure
        ? 'Background scan failed, but daily diary generation was still attempted.'
        : failed
        ? 'Background diary generation failed after scan.'
        : diary.status === 'success'
          ? 'Background scan and diary generation completed.'
          : 'Background scan completed; daily diary did not run on this interval.') + skipNote,
      antigravity_skipped: antigravitySkipped,
      error_message: scanFailure ?? diary.error_message,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Background cycle failed.';
    return persistResult({
      ...base,
      status: 'failed',
      completed_at: completed(),
      scan,
      diary: null,
      message,
      antigravity_skipped: antigravitySkipped,
      error_message: message,
    });
  } finally {
    stopHeartbeat();
  }
}

export function formatBackgroundCycleLog(result: BackgroundCycleResult): string {
  return JSON.stringify({
    status: result.status,
    started_at: result.started_at,
    completed_at: result.completed_at,
    interval_minutes: result.interval_minutes,
    next_interval_ms: result.next_interval_ms,
    message: result.message,
    antigravity_skipped: result.antigravity_skipped,
    scan: result.scan
      ? {
          status: result.scan.status,
          scanned_projects: result.scan.scanned_projects.length,
          skipped_projects: result.scan.skipped_projects.length,
          inserted_sessions: result.scan.inserted_sessions,
          updated_daily_logs: result.scan.updated_daily_logs,
          warnings: result.scan.warnings.length,
        }
      : null,
    diary: result.diary
      ? {
          status: result.diary.status,
          date: result.diary.date,
          project_count: result.diary.project_count,
          daily_log_updated: result.diary.daily_log_updated,
          telemetry: result.diary.telemetry,
        }
      : null,
    error_message: result.error_message,
  });
}
