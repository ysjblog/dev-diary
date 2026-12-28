import { monitorHandoverInProgress } from './services/codexMonitorHandoverSimple.js';
import { preparePreRegistrationEvidence } from './services/codexPreRegistrationPlan.js';
import { isResumeInventoryReady } from './services/codexResumeInventory.js';
import { readTargetMonitoring } from './services/codexTargetMonitoring.js';
import { readResumeHeartbeat } from './services/codexResumeHeartbeat.js';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { basename, dirname, join } from 'node:path';
import type { DB } from './db/index.js';
import { getDashboardSnapshot } from './services/dashboard.js';
import { getProjectList, getProjectDetail, type ProjectDetailQuery } from './services/projects.js';
import { detectCliAgents, resolveCanonicalActivityDataRoots, type AgentDetectionSnapshot } from './services/agentDetection.js';
import { DailySchedulerRuntime } from './services/dailyScheduler.js';
import { AntigravitySessionGate } from './services/antigravitySession.js';
import { buildRedactedBackupExport } from './services/exports.js';
import { buildRuntimeHealth, CORE_API_CONTRACT_VERSION, type RuntimeHealthOptions } from './services/runtimeHealth.js';
import { buildSchedulerPreflight } from './services/schedulerPreflight.js';
import { ScanNotFoundError, createConfiguredScanProvider, resolveScanProviderPolicy, runManualScan } from './services/scans.js';
import { runProgressReader } from './services/progressReader.js';
import { refreshProjectProgress } from './services/progressGrouping.js';
import { refreshProgressEvidence } from './services/progressEvidence.js';
import { buildProgressSnapshot, countPendingConfirmation } from './services/progressSnapshot.js';
import { applyProgressAction, mergeProgressItems, splitProgressItem, ProgressActionError } from './services/progressActions.js';
import { runIsolatedProgressReader } from './services/progressReaderIsolation.js';
import { describeProgressProvider, progressAiState, resetChangedProgressConsent, runProgressPrompt, saveProgressConsent } from './services/progressProviders.js';
import type { ScanProvider, ScanProviderPolicy } from './services/scans.js';
import { ManualScanWorkerError, runIsolatedManualScan } from './services/manualScanIsolation.js';
import {
  SettingsValidationError,
  SettingsConflictError,
  addCustomAgent,
  getSettings,
  normalizeCanonicalAgentSources,
  removeCustomAgent,
  updateCanonicalAgentSources,
  updateCustomAgentEnabled,
  updateSettings,
  recordScanOperation,
  startScanOperationHeartbeat,
  BackgroundScanStateBusyError,
  type AppSettings,
} from './services/settings.js';
import { CustomAgentValidationError, customAgentFromProbe, probeCustomAgent } from './services/customAgents.js';
import {
  ProjectWriteNotFoundError,
  ProjectWriteValidationError,
  addProjectComment,
  deleteProjectComment,
  updateProjectComment,
} from './services/projectWrites.js';
import { RangeValidationError } from './domain/dateRange.js';
import type { RangeKey } from './domain/types.js';
import { normalizeAgentId } from './domain/agents.js';
import { taipeiDate } from './services/taipeiDate.js';
import { buildTrustedBrowserOrigins, createBrowserOriginMiddleware, createLoopbackHostMiddleware } from './services/browserOriginPolicy.js';
import {
  decodeExpectedCoreTargetHeader,
  parseCodexThreadDeepLink,
  type VerifiedCoreTargetSnapshot,
} from './services/codexDesktopResumeContracts.js';
import {
  createCodexDesktopResumeRepository,
  type VerifiedTargetRegistration,
} from './services/codexDesktopResumeRepository.js';
import { buildVerifiedRuntimeTargetSnapshot, verifyExpectedRuntimeTarget } from './services/runtimeManifest.js';
import { resolveCodexDesktopRegistration } from './services/codexDesktopSessionLookup.js';
import { listCodexDesktopThreads } from './services/codexDesktopThreadList.js';
import { createClaudeResumeRepository, defaultDesktopSessionsDir, type ClaudeResumeSources } from './services/claudeSessionResume.js';

const VALID_RANGES: RangeKey[] = ['all', '24h', '7d', '1m', 'custom'];

function todayUTC(): string {
  return taipeiDate();
}

function parsePositiveId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseRangeQuery(req: Request): ProjectDetailQuery | null {
  const range = String(req.query.range ?? 'all') as RangeKey;
  if (!VALID_RANGES.includes(range)) return null;
  return {
    range,
    customStart: req.query.start ? String(req.query.start) : null,
    customEnd: req.query.end ? String(req.query.end) : null,
  };
}

function parseDashboardRangeQuery(req: Request): ProjectDetailQuery | null {
  const range = String(req.query.range ?? '24h') as RangeKey;
  if (!VALID_RANGES.includes(range)) return null;
  return {
    range,
    customStart: req.query.start ? String(req.query.start) : null,
    customEnd: req.query.end ? String(req.query.end) : null,
  };
}

function sendRangeError(res: Response, err: unknown): Response | void {
  if (err instanceof RangeValidationError) {
    return res.status(400).json({ error: 'invalid_range', message: err.message });
  }
  if (err instanceof BackgroundScanStateBusyError || isSqliteBusyError(err)) {
    return res.status(503).json({ error: 'database_busy', message: '資料庫正在更新，掃描狀態尚未保存；請稍後再試。' });
  }
  throw err;
}

export function isSqliteBusyError(err: unknown): boolean {
  const sqliteCode = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  return sqliteCode === 'SQLITE_BUSY' || sqliteCode === 'SQLITE_LOCKED' || sqliteCode === 'database_busy';
}

function sendWriteError(res: Response, err: unknown): Response | void {
  if (err instanceof ProjectWriteValidationError) {
    return res.status(400).json({ error: err.code, message: err.message });
  }
  if (err instanceof ProjectWriteNotFoundError) {
    return res.status(404).json({ error: err.code, message: err.message });
  }
  if (err instanceof RangeValidationError) {
    return res.status(400).json({ error: 'invalid_range', message: err.message });
  }
  if (isSqliteBusyError(err)) {
    return res.status(503).json({
      error: 'database_busy',
      message: '資料庫正在更新，備忘錄尚未變更；請稍後再試。',
    });
  }
  throw err;
}

function parseBooleanQuery(raw: unknown, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = String(raw).toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

/**
 * Build the local HTTP API consumed by the Tauri/React UI (spec §6.3).
 * Local-only; never exposed as a remote network service.
 */
export interface CreateServerOptions {
  runProgressReader?: typeof runProgressReader;
  refreshProjectProgress?: typeof refreshProjectProgress;
  progressProviderEnv?: NodeJS.ProcessEnv;
  runProgressPrompt?: typeof runProgressPrompt;
  progressReaderRoots?: { claudeRoots: string[]; codexRoots: string[] };
  scanProvider?: ScanProvider;
  scanProviderPolicy?: ScanProviderPolicy;
  agentDetector?: () => Promise<AgentDetectionSnapshot>;
  dailyScheduler?: DailySchedulerRuntime;
  projectRoots?: string[];
  dbPath?: string;
  runtime?: RuntimeHealthOptions;
  additionalBrowserOrigins?: readonly string[];
  verifyCodexResumeMutationTarget?: (snapshot: VerifiedCoreTargetSnapshot) => boolean;
  resolveCodexResumeRegistration?: (
    threadId: string,
    displayName: string,
  ) => VerifiedTargetRegistration | Promise<VerifiedTargetRegistration>;
  resolveCodexResumeRoots?: () => string[];
  claudeResumeSources?: ClaudeResumeSources;
  runtimeManifestPath?: string;
  resumeHeartbeatDir?: string;
}

export function createServer(db: DB, opts: CreateServerOptions = {}): Express {
  const trustedBrowserOrigins = buildTrustedBrowserOrigins(opts.additionalBrowserOrigins);
  const app = express();
  app.use(createLoopbackHostMiddleware());
  app.use(createBrowserOriginMiddleware(trustedBrowserOrigins));
  app.use('/api/codex/desktop-resume', (req: Request, res: Response, next) => {
    const legacyPath = req.path === '/register' || req.path === '/stop';
    if (req.method === 'GET' || req.method === 'OPTIONS' || legacyPath) return next();
    if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return next();
    try {
      const snapshot = decodeExpectedCoreTargetHeader(req.get('x-devdiary-expected-core-target'));
      const verified = opts.verifyCodexResumeMutationTarget
        ? opts.verifyCodexResumeMutationTarget(snapshot)
        : Boolean(opts.runtimeManifestPath && opts.runtime && verifyExpectedRuntimeTarget(opts.runtimeManifestPath, {
          host: '127.0.0.1', port: opts.runtime.port ?? null, pid: opts.runtime.pid ?? process.pid,
          startedAt: opts.runtime.startedAt ?? '',
        }, snapshot));
      if (!verified) {
        return res.status(409).json({ error: 'runtime_target_changed', message: 'Core runtime 已變更，請重新整理後再試。' });
      }
      return next();
    } catch {
      return res.status(409).json({ error: 'runtime_target_changed', message: 'Core runtime 已變更，請重新整理後再試。' });
    }
  });
  app.use(express.json());
  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'PUT' && req.path === '/api/settings/progress-ai' && error instanceof SyntaxError && 'body' in error) {
      return res.status(400).json({ error: 'invalid_body', message: '請提供有效的進度 AI 同意設定。' });
    }
    return next(error);
  });

  const settingsRuntime = () => ({
    activeDbPath: opts.dbPath ?? ':memory:',
    projectRoots: opts.projectRoots ?? [],
    scanProviderPolicy:
      opts.scanProviderPolicy ??
      resolveScanProviderPolicy({
        DEVDIARY_DB: opts.dbPath ?? ':memory:',
        DEVDIARY_SCAN_PROVIDER: process.env.DEVDIARY_SCAN_PROVIDER,
        DEVDIARY_SCAN_FALLBACK: process.env.DEVDIARY_SCAN_FALLBACK,
      }),
  });
  const resetProgressConsentForSettings = (settings: ReturnType<typeof getSettings>) => {
    resetChangedProgressConsent(db, describeProgressProvider(settings, opts.progressProviderEnv ?? process.env));
  };
  const codexDesktopResumeV8 = createCodexDesktopResumeRepository(db);
  const resumeSnapshot = () => db.transaction(() => {
    const snapshot=codexDesktopResumeV8.snapshot();
    const checks=opts.resumeHeartbeatDir ? readTargetMonitoring(opts.resumeHeartbeatDir,db,opts.dbPath ?? '') : {};
    let roots:string[]=[];
    try {const agent=getSettings(db,settingsRuntime()).agents.find(item=>item.id==='codex-cli');
      roots=opts.resolveCodexResumeRoots?.() ?? (agent ? resolveCanonicalActivityDataRoots('codex-cli',agent.sources) : []);
    } catch { /* Treat unavailable inventory authority as not ready. */ }
    return {...snapshot, pre_registration_ready:isResumeInventoryReady(db,roots), handover_in_progress:monitorHandoverInProgress(db), monitor_last_tick_ms:opts.resumeHeartbeatDir ? readResumeHeartbeat(opts.resumeHeartbeatDir,Date.now(),undefined,opts.dbPath ?? '') : null,
      targets:snapshot.targets.map(target=>({...target,monitor_check:checks[target.target_key_digest] ?? null}))};
  })();
  const publicSettings = (settings: AppSettings) => ({
    ...settings,
    codex_desktop_resume: resumeSnapshot(),
  });

  const scanProviderFor = (settings: AppSettings): ScanProvider | undefined => {
    if (opts.scanProvider) return opts.scanProvider;
    return createConfiguredScanProvider({
      DEVDIARY_DB: settings.data_storage.active_db_path,
      DEVDIARY_SCAN_PROVIDER: settings.scan_provider.provider,
      DEVDIARY_SCAN_FALLBACK: settings.scan_provider.fallback,
    }, {
      dataRoots: Object.fromEntries(settings.agents.map((agent) => [agent.id, resolveCanonicalActivityDataRoots(agent.id, agent.sources)])),
    }, db);
  };
  const executeManualScan = async (settings: AppSettings, request: { scope: 'global' | 'project'; projectId?: number; today: string }) => {
    const dbPath = settingsRuntime().activeDbPath;
    const inProcess = Boolean(opts.scanProvider || dbPath === ':memory:' || process.env.VITEST);
    const result = inProcess
      ? runManualScan(db, {
        scope: request.scope, projectId: request.projectId, today: request.today,
        provider: scanProviderFor(settings), projectRoots: request.scope === 'global' ? settings.project_roots : undefined,
        projectDocFilenames: settings.project_doc_filenames, projectDocFolders: settings.project_doc_folders,
      }) : await runIsolatedManualScan({ dbPath, request });
    if (result.status === 'success' && (!process.env.VITEST || opts.progressReaderRoots)) {
      try {
        const roots = (id: 'claude-code' | 'codex-cli') => {
          const agent = settings.agents.find(a => a.id === id);
          return agent ? resolveCanonicalActivityDataRoots(id, agent.sources) : [];
        };
        const reading = inProcess
          ? await runProgressReader(db, { ...(opts.progressReaderRoots ?? { claudeRoots: roots('claude-code'), codexRoots: roots('codex-cli') }) })
          : await runIsolatedProgressReader({ dbPath });
        for (const code of reading.warnings) result.warnings.push({ agent_name: 'progress', kind: code, source: 'progress', message: code });
      } catch { result.warnings.push({ agent_name: 'progress', kind: 'progress_reader_failed', source: 'progress', message: 'progress_reader_failed' }); }
    }
    return result;
  };
  const detectConfiguredAgents = async (): Promise<AgentDetectionSnapshot> => {
    if (opts.agentDetector) return opts.agentDetector();
    const settings = getSettings(db, settingsRuntime());
    return detectCliAgents({
      sourceSettings: Object.fromEntries(settings.agents.map((agent) => [agent.id, agent.sources])),
      projects: getProjectList(db).map((project) => ({ id: project.id, root_path: project.root_path })),
    });
  };
  const assertProductDataRoots = (id: 'claude-code' | 'codex-cli' | 'antigravity-cli', roots: string[]) => {
    const forbidden = id === 'claude-code' ? new Set(['projects']) : id === 'codex-cli' ? new Set(['sessions', 'archived_sessions']) : new Set(['log', 'brain']);
    const knownClaudeEncoded = id === 'claude-code'
      ? new Set(getProjectList(db).flatMap((project) => [
        project.root_path.replace(/[\/\s]+/g, '-').replace(/[^A-Za-z0-9.-]/g, '-'),
        project.root_path.replace(/[\/\s]+/g, '-').replace(/[^A-Za-z0-9._-]/g, '-'),
      ]))
      : new Set<string>();
    for (const root of roots) {
      if (forbidden.has(basename(root)) || (id === 'claude-code' && basename(dirname(root)) === 'projects' && knownClaudeEncoded.has(basename(root)))) {
        throw new SettingsValidationError(`agents.${id}.sources.activity_logs.configured_data_roots must be a product data root, not a derived scan folder`);
      }
    }
  };
  const dailyScheduler =
    opts.dailyScheduler ??
    new DailySchedulerRuntime(db, settingsRuntime, {
      progressRefresh: opts.refreshProjectProgress,
      runProgressPrompt: opts.runProgressPrompt,
      progressProviderEnv: opts.progressProviderEnv,
      progressReader: opts.runProgressReader ? async () => opts.runProgressReader!(db, opts.progressReaderRoots ?? { claudeRoots: [], codexRoots: [] }) : undefined,
      antigravityGate: new AntigravitySessionGate(),
    });

  const runtimeStartedAt = opts.runtime?.startedAt ?? new Date().toISOString();

  app.get('/api/health', (_req: Request, res: Response) => {
    const health = buildRuntimeHealth({
      port: opts.runtime?.port ?? Number(process.env.DEVDIARY_PORT ?? 4317),
      startedAt: runtimeStartedAt,
      pid: opts.runtime?.pid,
      projectRoots: opts.projectRoots ?? [],
      dbPath: opts.dbPath ?? ':memory:',
    });
    const verifiedCoreTarget = opts.runtimeManifestPath && opts.runtime
      ? buildVerifiedRuntimeTargetSnapshot(opts.runtimeManifestPath, {
        host: '127.0.0.1', port: opts.runtime.port ?? null, pid: opts.runtime.pid ?? process.pid,
        startedAt: opts.runtime.startedAt ?? runtimeStartedAt,
      })
      : null;
    res.json({ ...health, verified_core_target: verifiedCoreTarget });
  });

  app.get('/api/dashboard', (req: Request, res: Response) => {
    const range = String(req.query.range ?? '24h') as RangeKey;
    if (!VALID_RANGES.includes(range)) {
      return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    }
    try {
      const snapshot = getDashboardSnapshot(db, {
        range,
        today: todayUTC(),
        customStart: req.query.start ? String(req.query.start) : null,
        customEnd: req.query.end ? String(req.query.end) : null,
      });
      res.json(snapshot);
    } catch (err) {
      if (err instanceof RangeValidationError) {
        return res.status(400).json({ error: 'invalid_range', message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/projects', (_req: Request, res: Response) => {
    res.json(getProjectList(db, todayUTC()).map(project => ({ ...project, progress_pending_confirmation: countPendingConfirmation(db, project.id) })));
  });

  app.get('/api/settings/progress-ai', (_req: Request, res: Response) => {
    res.json(progressAiState(db, { loadSettings: () => getSettings(db, settingsRuntime()), env: opts.progressProviderEnv }));
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    res.json(publicSettings(getSettings(db, settingsRuntime())));
  });

  app.patch('/api/settings', (req: Request, res: Response) => {
    try {
      if (req.body && typeof req.body === 'object' && Object.hasOwn(req.body, 'progress_ai')) {
        return res.status(400).json({ error: 'dedicated_route_required', message: '進度 AI 同意設定只能透過專用設定修改。' });
      }
      if (req.body && typeof req.body === 'object' && Object.hasOwn(req.body, 'codex_desktop_resume')) {
        return res.status(400).json({ error: 'dedicated_route_required', message: 'Codex Desktop 自動續跑只能透過專用設定頁修改。' });
      }
      const settings = updateSettings(db, req.body ?? {}, settingsRuntime());
      resetProgressConsentForSettings(settings);
      return res.json(publicSettings(settings));
    } catch (err) {
      if (err instanceof SettingsValidationError) {
        return res.status(400).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.put('/api/settings/progress-ai', async (req: Request, res: Response) => {
    const body: unknown = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'invalid_body', message: '請提供有效的進度 AI 同意設定。' });
    }
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some((key) => !['enabled', 'agent_id', 'consent_fingerprint'].includes(key))
      || typeof input.enabled !== 'boolean'
      || (input.agent_id !== undefined && (typeof input.agent_id !== 'string' || !input.agent_id))
      || (input.consent_fingerprint !== undefined && (typeof input.consent_fingerprint !== 'string' || !input.consent_fingerprint))
      || (input.enabled && (typeof input.agent_id !== 'string' || typeof input.consent_fingerprint !== 'string'))) {
      return res.status(400).json({ error: 'invalid_body', message: '請提供有效的進度 AI 同意設定。' });
    }
    const deps = { loadSettings: () => getSettings(db, settingsRuntime()), env: opts.progressProviderEnv };
    try {
      saveProgressConsent(db, input as { enabled: boolean; agent_id?: string; consent_fingerprint?: string }, deps);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'progress_consent_changed') {
        return res.status(409).json({ error: 'progress_consent_changed', message: '使用的 AI 已變更，請重新確認同意內容。' });
      }
      throw error;
    }
    if (!input.enabled) return res.json(progressAiState(db, deps));
    let verified = false;
    let reason: string | undefined;
    try {
      const result = await (opts.runProgressPrompt ?? runProgressPrompt)(db, { ...deps, prompt: 'Reply OK.' });
      verified = result.status === 'ok';
      if (result.status === 'skipped') reason = result.reason;
    } catch { /* A failed check must never enable sending conversation text. */ }
    return res.json(progressAiState(db, { ...deps, verification: { fingerprint: input.consent_fingerprint as string, verified, reason } }));
  });

  app.get('/api/codex/desktop-resume', (_req: Request, res: Response) => {
    res.json({ ok: true, codex_desktop_resume: resumeSnapshot() });
  });

  const sendCodexV8Error = (res: Response, error: unknown) => {
    const code = error instanceof Error ? error.message : 'codex_resume_failed';
    if (code === 'monitor_handover_in_progress') return res.status(409).json({ error:code, message:'背景服務交接尚未完成，暫時無法修改監看設定。' });
    if (code === 'codex_resume_target_not_found') return res.status(404).json({ error: code, message: '找不到指定的 Codex 任務。' });
    if (code === 'duplicate_codex_resume_target' || code === 'codex_resume_action_in_progress') {
      return res.status(409).json({ error: code, message: code === 'duplicate_codex_resume_target' ? '這個 Codex 任務已註冊。' : '續跑動作執行中，設定未變更。' });
    }
    if (code.startsWith('invalid_')) return res.status(400).json({ error: code, message: 'Codex Desktop 續跑資料格式無效。' });
    return res.status(503).json({ error: 'resume_probe_incomplete', message: '無法完整證明 Codex session 身分，未註冊。' });
  };

  app.patch('/api/codex/desktop-resume', (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') {
        return res.status(400).json({ error: 'invalid_codex_global_patch', message: '只接受 enabled boolean。' });
      }
      codexDesktopResumeV8.setGlobalEnabled(body.enabled);
      return res.json({ ok: true, codex_desktop_resume: resumeSnapshot() });
    } catch (error) { return sendCodexV8Error(res, error); }
  });

  app.get('/api/codex/desktop-resume/candidates', (_req: Request, res: Response) => {
    try {
      const agent = getSettings(db, settingsRuntime()).agents.find((item) => item.id === 'codex-cli');
      const roots = opts.resolveCodexResumeRoots?.() ?? (agent ? resolveCanonicalActivityDataRoots('codex-cli', agent.sources) : []);
      const registered = codexDesktopResumeV8.snapshot().targets.map((target) => target.thread_id);
      return res.json({ ok: true, ...listCodexDesktopThreads(roots, registered) });
    } catch {
      return res.json({ ok: true, available: false, candidates: [] });
    }
  });

  app.post('/api/codex/desktop-resume/targets', async (req: Request, res: Response) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'deep_link,display_name') {
        return res.status(400).json({ error: 'invalid_codex_registration', message: '只接受 deep_link 與 display_name。' });
      }
      const threadId = parseCodexThreadDeepLink(body.deep_link);
      const codexAgent = getSettings(db, settingsRuntime()).agents.find((agent) => agent.id === 'codex-cli');
      if (!opts.resolveCodexResumeRegistration && !codexAgent) throw new Error('resume_probe_incomplete');
      const registration = opts.resolveCodexResumeRegistration
        ? await opts.resolveCodexResumeRegistration(threadId, body.display_name)
        : resolveCodexDesktopRegistration(threadId, body.display_name,
          resolveCanonicalActivityDataRoots('codex-cli', codexAgent!.sources));
      const roots=opts.resolveCodexResumeRoots?.() ?? (codexAgent ? resolveCanonicalActivityDataRoots('codex-cli',codexAgent.sources) : []);
      const plan=opts.resolveCodexResumeRegistration && !opts.resolveCodexResumeRoots ? {kind:'none' as const} : preparePreRegistrationEvidence(db,registration,roots);
      if(plan.kind==='candidate')codexDesktopResumeV8.registerVerifiedTarget(plan.registration,plan.evidenceId);
      else codexDesktopResumeV8.registerVerifiedTarget(registration,undefined,plan.kind==='unknown');
      return res.json({ ok: true, codex_desktop_resume: resumeSnapshot() });
    } catch (error) { return sendCodexV8Error(res, error); }
  });

  app.patch('/api/codex/desktop-resume/targets/:threadId', (req: Request, res: Response) => {
    try {
      codexDesktopResumeV8.patchTarget(String(req.params.threadId), req.body);
      return res.json({ ok: true, codex_desktop_resume: resumeSnapshot() });
    } catch (error) { return sendCodexV8Error(res, error); }
  });

  app.delete('/api/codex/desktop-resume/targets/:threadId', (req: Request, res: Response) => {
    try {
      codexDesktopResumeV8.deleteTarget(String(req.params.threadId));
      return res.json({ ok: true, codex_desktop_resume: resumeSnapshot() });
    } catch (error) { return sendCodexV8Error(res, error); }
  });

  app.post('/api/codex/desktop-resume/register', (_req: Request, res: Response) => {
    return res.status(410).json({ error: 'legacy_resume_route', message: '請改用多任務 deep-link 註冊。' });
  });

  app.post('/api/codex/desktop-resume/stop', (_req: Request, res: Response) => {
    return res.status(410).json({ error: 'legacy_resume_route', message: '請改用全域或個別任務控制。' });
  });

  const claudeResumeSources: ClaudeResumeSources = opts.claudeResumeSources ?? {
    projectRoots: () => {
      const agent = getSettings(db, settingsRuntime()).agents.find((item) => item.id === 'claude-code');
      return agent ? resolveCanonicalActivityDataRoots('claude-code', agent.sources).map((root) => join(root, 'projects')) : [];
    },
    desktopSessionsDir: defaultDesktopSessionsDir(),
  };
  const claudeResume = createClaudeResumeRepository(db, claudeResumeSources);
  const sendClaudeResumeError = (res: Response, error: unknown) => {
    const code = error instanceof Error ? error.message : 'claude_resume_failed';
    const known: Record<string, [number, string]> = {
      invalid_claude_session_ref: [400, '請貼上 Claude Desktop 的 session ID（local_ 開頭）或 Claude Code session UUID。'],
      invalid_claude_resume_patch: [400, '只接受單一欄位：enabled 或 display_name。'],
      claude_transcript_not_found: [404, '找不到這個 session 的對話紀錄，未註冊。'],
      claude_desktop_session_not_found: [404, '在 Claude Desktop 找不到這個 session（需要它的專案路徑才能續跑），未註冊。'],
      claude_resume_target_not_found: [404, '找不到指定的 Claude session。'],
      claude_resume_not_waiting: [409, '這個 session 目前不在「等待額度恢復」狀態，無法提前續跑。'],
      duplicate_claude_resume_target: [409, '這個 Claude session 已註冊。'],
    };
    const [status, message] = known[code] ?? [500, 'Claude 續跑設定失敗。'];
    return res.status(status).json({ error: known[code] ? code : 'claude_resume_failed', message });
  };
  app.get('/api/claude/session-resume', (_req: Request, res: Response) => {
    res.json({ ok: true, claude_session_resume: claudeResume.snapshot() });
  });
  app.get('/api/claude/session-resume/candidates', (_req: Request, res: Response) => {
    res.json({ ok: true, candidates: claudeResume.candidates() });
  });
  app.patch('/api/claude/session-resume', (req: Request, res: Response) => {
    const body = req.body;
    const key = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 ? Object.keys(body)[0] : null;
    if ((key !== 'enabled' && key !== 'relaunch_desktop') || typeof body[key] !== 'boolean') {
      return res.status(400).json({ error: 'invalid_claude_global_patch', message: '只接受單一 boolean 欄位：enabled 或 relaunch_desktop。' });
    }
    if (key === 'enabled') claudeResume.setGlobalEnabled(body[key]);
    else claudeResume.setRelaunchEnabled(body[key]);
    return res.json({ ok: true, claude_session_resume: claudeResume.snapshot() });
  });
  app.post('/api/claude/session-resume/targets', (req: Request, res: Response) => {
    try {
      claudeResume.register(req.body?.session_ref, req.body?.display_name);
      return res.json({ ok: true, claude_session_resume: claudeResume.snapshot() });
    } catch (error) { return sendClaudeResumeError(res, error); }
  });
  app.patch('/api/claude/session-resume/targets/:sessionId', (req: Request, res: Response) => {
    try {
      claudeResume.patchTarget(String(req.params.sessionId), req.body);
      return res.json({ ok: true, claude_session_resume: claudeResume.snapshot() });
    } catch (error) { return sendClaudeResumeError(res, error); }
  });
  app.post('/api/claude/session-resume/targets/:sessionId/resume-now', (req: Request, res: Response) => {
    try {
      claudeResume.resumeNow(String(req.params.sessionId));
      return res.json({ ok: true, claude_session_resume: claudeResume.snapshot() });
    } catch (error) { return sendClaudeResumeError(res, error); }
  });
  app.delete('/api/claude/session-resume/targets/:sessionId', (req: Request, res: Response) => {
    try {
      claudeResume.deleteTarget(String(req.params.sessionId));
      return res.json({ ok: true, claude_session_resume: claudeResume.snapshot() });
    } catch (error) { return sendClaudeResumeError(res, error); }
  });

  app.get('/api/agents/detect', async (_req: Request, res: Response) => {
    try {
      return res.json(await detectConfiguredAgents());
    } catch {
      return res.status(500).json({ error: 'agent_detection_failed', message: 'Agent detection failed.' });
    }
  });

  app.post('/api/agents/detect', async (_req: Request, res: Response) => {
    try {
      return res.json(await detectConfiguredAgents());
    } catch {
      return res.status(500).json({ error: 'agent_detection_failed', message: 'Agent detection failed.' });
    }
  });

  app.put('/api/agents/:id/executable-source', async (req: Request, res: Response) => {
    const id = normalizeAgentId(String(req.params.id));
    if (!id) return res.status(404).json({ error: 'agent_not_found', message: 'Unknown canonical agent.' });
    try {
      const current = getSettings(db, settingsRuntime());
      const agent = current.agents.find((item) => item.id === id)!;
      const executable = req.body?.mode === 'auto'
        ? { mode: 'auto' as const, configured_path: null }
        : { mode: req.body?.mode, configured_path: req.body?.configured_path };
      const sources = normalizeCanonicalAgentSources({ executable, activity_logs: agent.sources.activity_logs }, `agents.${id}.sources`);
      if (sources.executable.mode === 'custom') {
        const probe = await detectCliAgents({ sourceSettings: { [id]: sources } });
        const result = probe.agents.find((item) => item.id === id)!;
        if (result.source_status?.executable.probe_status !== 'connected') {
          return res.status(400).json({ error: 'executable_probe_failed', message: result.error_message ?? 'CLI executable probe failed.' });
        }
      }
      const settings = updateCanonicalAgentSources(db, id, sources, settingsRuntime(), req.body?.expected_revision);
      const source_status = (await detectConfiguredAgents()).agents.find((item) => item.id === id)?.source_status;
      return res.json({ agent: settings.agents.find((item) => item.id === id), source_status, revision: settings.revision, updated_at: settings.updated_at });
    } catch (err) {
      if (err instanceof SettingsConflictError) return res.status(409).json({ error: err.code, message: err.message });
      if (err instanceof SettingsValidationError) return res.status(400).json({ error: err.code, message: err.message });
      throw err;
    }
  });

  app.put('/api/agents/:id/activity-log-source', async (req: Request, res: Response) => {
    const id = normalizeAgentId(String(req.params.id));
    if (!id) return res.status(404).json({ error: 'agent_not_found', message: 'Unknown canonical agent.' });
    try {
      const current = getSettings(db, settingsRuntime());
      const agent = current.agents.find((item) => item.id === id)!;
      const { mode, configured_data_roots } = req.body ?? {};
      const sources = normalizeCanonicalAgentSources({ executable: agent.sources.executable, activity_logs: { mode, configured_data_roots } }, `agents.${id}.sources`);
      assertProductDataRoots(id, sources.activity_logs.configured_data_roots);
      const settings = updateCanonicalAgentSources(db, id, sources, settingsRuntime(), req.body?.expected_revision);
      const source_status = (await detectConfiguredAgents()).agents.find((item) => item.id === id)?.source_status;
      return res.json({ agent: settings.agents.find((item) => item.id === id), source_status, revision: settings.revision, updated_at: settings.updated_at });
    } catch (err) {
      if (err instanceof SettingsConflictError) return res.status(409).json({ error: err.code, message: err.message });
      if (err instanceof SettingsValidationError) return res.status(400).json({ error: err.code, message: err.message });
      throw err;
    }
  });

  app.post('/api/agents/custom/probe', async (req: Request, res: Response) => {
    try {
      return res.json(await probeCustomAgent(req.body ?? {}));
    } catch (err) {
      if (err instanceof CustomAgentValidationError) {
        return res.status(400).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/agents/custom', async (req: Request, res: Response) => {
    try {
      const probe = await probeCustomAgent(req.body ?? {});
      if (probe.status !== 'connected') {
        return res.status(400).json({ error: 'custom_agent_probe_failed', message: probe.error_message ?? 'Custom agent probe failed.', probe });
      }
      const providerInput = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
      const settings = addCustomAgent(db, {
        ...customAgentFromProbe(probe),
        ...(providerInput.provider_kind === undefined ? {} : { provider_kind: providerInput.provider_kind as 'ollama' }),
        ...(providerInput.ollama === undefined ? {} : { ollama: providerInput.ollama as never }),
      }, settingsRuntime());
      resetProgressConsentForSettings(settings);
      return res.json(settings);
    } catch (err) {
      if (err instanceof CustomAgentValidationError || err instanceof SettingsValidationError) {
        return res.status(400).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.patch('/api/agents/custom/:id', (req: Request, res: Response) => {
    try {
      if (!req.body || typeof req.body.enabled !== 'boolean') {
        return res.status(400).json({ error: 'custom_agent_validation_error', message: 'enabled must be boolean' });
      }
      const settings = updateCustomAgentEnabled(db, String(req.params.id), req.body.enabled, settingsRuntime());
      resetProgressConsentForSettings(settings);
      return res.json(settings);
    } catch (err) {
      if (err instanceof SettingsValidationError) {
        return res.status(404).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/agents/custom/:id', (req: Request, res: Response) => {
    try {
      const settings = removeCustomAgent(db, String(req.params.id), settingsRuntime());
      resetProgressConsentForSettings(settings);
      return res.json(settings);
    } catch (err) {
      if (err instanceof SettingsValidationError) {
        return res.status(404).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/scheduler/daily', (_req: Request, res: Response) => {
    return res.json(dailyScheduler.getStatus());
  });

  const schedulerPreflight = async () => {
    const settings = getSettings(db, settingsRuntime());
    return buildSchedulerPreflight({
      settings,
      core: {
        contract_version: `core-api-v${CORE_API_CONTRACT_VERSION}`,
        db_path: settings.data_storage.active_db_path,
        project_roots: settings.project_roots,
      },
      agentDetector: detectConfiguredAgents,
    });
  };

  app.get('/api/scheduler/daily/preflight', async (_req: Request, res: Response) => {
    return res.json(await schedulerPreflight());
  });

  app.post('/api/scheduler/daily/run', async (_req: Request, res: Response) => {
    const preflight = await schedulerPreflight();
    const result = await dailyScheduler.runNow({ force: true, preflight });
    return res.status(result.status === 'failed' ? 500 : 200).json(result);
  });

  app.get('/api/exports/backup', (req: Request, res: Response) => {
    const settings = getSettings(db, settingsRuntime());
    const includeComments = parseBooleanQuery(req.query.include_comments, settings.privacy.include_comments_in_exports);
    const bundle = buildRedactedBackupExport(db, {
      includeComments,
      redactSensitiveValues: settings.privacy.redact_sensitive_values,
    });
    const stamp = taipeiDate();
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="devdiary-backup-redacted-${stamp}.json"`);
    return res.json(bundle);
  });

  app.post('/api/scan', async (req: Request, res: Response) => {
    const rangeQuery = parseDashboardRangeQuery(req);
    if (!rangeQuery) return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    const today = todayUTC();
    const settings = getSettings(db, settingsRuntime());
    let operation;
    try {
      operation = recordScanOperation(db, settingsRuntime(), { phase: 'start', scope: 'global' }).operation;
    } catch (err) {
      if (err instanceof BackgroundScanStateBusyError) return res.status(503).json({ error: err.code, message: '資料庫正在更新，掃描尚未開始；請稍後再試。' });
      throw err;
    }
    const stopHeartbeat = startScanOperationHeartbeat(db, settingsRuntime(), operation);
    let scan;
    try {
      scan = await executeManualScan(settings, { scope: 'global', today });
    } catch (err) {
      stopHeartbeat();
      // A thrown scan still owns one terminal cleanup attempt; recovery handles a
      // transient SQLite-busy cleanup on a later Core read.
      try { recordScanOperation(db, settingsRuntime(), { phase: 'finish', operation, status: 'failed', error: 'Scan aborted unexpectedly.' }); } catch { /* safe later reconciliation */ }
      if (err instanceof ManualScanWorkerError) {
        return res.status(err.code === 'scan_timeout' ? 504 : 500).json({ error: err.code, message: err.message });
      }
      throw err;
    }
    stopHeartbeat();
    let scanState;
    try {
      scanState = recordScanOperation(db, settingsRuntime(), {
        phase: 'finish', operation, completed_at: scan.completed_at,
        status: scan.status === 'success' ? 'success' : 'failed', error: scan.error_message,
        scanned_projects: scan.scanned_projects.length, inserted_sessions: scan.inserted_sessions,
      }).settings.background_scan;
    } catch (err) {
      if (err instanceof BackgroundScanStateBusyError) return res.status(503).json({ error: err.code, message: '資料庫正在更新，掃描已完成但狀態尚未保存；請稍後再試。' });
      throw err;
    }
    if (scan.status === 'failed') return res.status(500).json({ error: 'scan_failed', message: scan.error_message, scan, background_scan: scanState });
    try {
      return res.json({
        scan,
        dashboard: getDashboardSnapshot(db, {
          range: rangeQuery.range ?? '24h',
          today,
          customStart: rangeQuery.customStart,
          customEnd: rangeQuery.customEnd,
        }),
        projects: getProjectList(db, today),
        background_scan: scanState,
      });
    } catch (err) {
      return sendRangeError(res, err);
    }
  });

  app.post('/api/projects/:id/scan', async (req: Request, res: Response) => {
    const projectId = parsePositiveId(req.params.id);
    if (projectId === null) return res.status(400).json({ error: 'invalid_id', message: 'project id must be a positive integer' });
    const rangeQuery = parseRangeQuery(req);
    if (!rangeQuery) return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    const projectExists = db.prepare(`SELECT 1 FROM projects WHERE id = ?`).get(projectId);
    if (!projectExists) return res.status(404).json({ error: 'not_found', message: `Project ${projectId} not found` });
    const today = todayUTC();
    try {
      const settings = getSettings(db, settingsRuntime());
      let scan;
      const operation = recordScanOperation(db, settingsRuntime(), { phase: 'start', scope: 'project', project_id: projectId }).operation;
      const stopHeartbeat = startScanOperationHeartbeat(db, settingsRuntime(), operation);
      try {
        scan = await executeManualScan(settings, { scope: 'project', projectId, today });
      } catch (err) {
        stopHeartbeat();
        try { recordScanOperation(db, settingsRuntime(), { phase: 'finish', operation, status: 'failed', error: 'Scan aborted unexpectedly.' }); } catch { /* recovered later */ }
        if (err instanceof ManualScanWorkerError) {
          return res.status(err.code === 'scan_timeout' ? 504 : 500).json({ error: err.code, message: err.message });
        }
        throw err;
      }
      stopHeartbeat();
      const scanState = recordScanOperation(db, settingsRuntime(), {
        phase: 'finish', operation, completed_at: scan.completed_at,
        status: scan.status === 'success' ? 'success' : 'failed', error: scan.error_message,
        scanned_projects: scan.scanned_projects.length, inserted_sessions: scan.inserted_sessions,
      }).settings.background_scan;
      if (scan.status === 'failed') return res.status(500).json({ error: 'scan_failed', message: scan.error_message, scan, background_scan: scanState });
      return res.json({
        scan,
        dashboard: getDashboardSnapshot(db, { range: '24h', today }),
        projects: getProjectList(db, today),
        project_detail: getProjectDetail(db, projectId, today, rangeQuery),
        background_scan: scanState,
      });
    } catch (err) {
      if (err instanceof ScanNotFoundError) {
        return res.status(404).json({ error: err.code, message: err.message });
      }
      return sendRangeError(res, err);
    }
  });

  app.post('/api/projects/:id/comments', (req: Request, res: Response) => {
    const projectId = parsePositiveId(req.params.id);
    if (projectId === null) return res.status(400).json({ error: 'invalid_id', message: 'project id must be a positive integer' });
    const rangeQuery = parseRangeQuery(req);
    if (!rangeQuery) return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    try {
      return res.status(201).json(addProjectComment(db, projectId, req.body ?? {}, todayUTC(), rangeQuery));
    } catch (err) {
      return sendWriteError(res, err);
    }
  });

  app.patch('/api/projects/:id/comments/:commentId', (req: Request, res: Response) => {
    const projectId = parsePositiveId(req.params.id);
    const commentId = parsePositiveId(req.params.commentId);
    if (projectId === null) return res.status(400).json({ error: 'invalid_id', message: 'project id must be a positive integer' });
    if (commentId === null) return res.status(400).json({ error: 'invalid_id', message: 'comment id must be a positive integer' });
    const rangeQuery = parseRangeQuery(req);
    if (!rangeQuery) return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    try {
      return res.json(updateProjectComment(db, projectId, commentId, req.body ?? {}, todayUTC(), rangeQuery));
    } catch (err) {
      return sendWriteError(res, err);
    }
  });

  app.delete('/api/projects/:id/comments/:commentId', (req: Request, res: Response) => {
    const projectId = parsePositiveId(req.params.id);
    const commentId = parsePositiveId(req.params.commentId);
    if (projectId === null) return res.status(400).json({ error: 'invalid_id', message: 'project id must be a positive integer' });
    if (commentId === null) return res.status(400).json({ error: 'invalid_id', message: 'comment id must be a positive integer' });
    const rangeQuery = parseRangeQuery(req);
    if (!rangeQuery) return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    try {
      return res.json(deleteProjectComment(db, projectId, commentId, todayUTC(), rangeQuery));
    } catch (err) {
      return sendWriteError(res, err);
    }
  });

  app.post('/api/projects/:id/progress/refresh', async (req: Request, res: Response) => {
    const id = parsePositiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'invalid_id' });
    if (!db.prepare('SELECT 1 FROM projects WHERE id=?').get(id)) return res.status(404).json({ error: 'not_found' });
    const settings = getSettings(db, settingsRuntime());
    const roots = (agentId: 'claude-code' | 'codex-cli') => {
      const agent = settings.agents.find(a => a.id === agentId);
      return agent ? resolveCanonicalActivityDataRoots(agentId, agent.sources) : [];
    };
    let reading: unknown;
    try {
      if (opts.runProgressReader || opts.progressReaderRoots || settingsRuntime().activeDbPath === ':memory:') {
        reading = await (opts.runProgressReader ?? runProgressReader)(db, opts.progressReaderRoots ?? { claudeRoots: roots('claude-code'), codexRoots: roots('codex-cli') });
      } else {
        reading = await runIsolatedProgressReader({ dbPath: settingsRuntime().activeDbPath });
      }
    } catch {
      const row = db.prepare("SELECT MAX(read_at) AS last_read_at FROM progress_sources WHERE state IN ('read','partial')").get() as { last_read_at: string | null };
      const timestamp = row.last_read_at ? Date.parse(row.last_read_at) : NaN;
      reading = { error: 'progress_reader_failed', last_read_at: row.last_read_at, age_ms: Number.isFinite(timestamp) ? Math.max(0, Date.now() - timestamp) : null };
    }
    try {
      const counts = await (opts.refreshProjectProgress ?? refreshProjectProgress)(db, id, { loadSettings: () => getSettings(db, settingsRuntime()), env: opts.progressProviderEnv, runProgressPrompt: opts.runProgressPrompt });
      if (counts.reason === 'progress_refresh_running') return res.status(409).json({ error: 'progress_refresh_running' });
      return res.json({ snapshot: buildProgressSnapshot(db, id), counts, reading });
    } catch (error) {
      if (isSqliteBusyError(error)) return res.status(503).json({ error: 'database_busy' });
      return res.status(500).json({ error: 'progress_refresh_failed' });
    }
  });

  const progressAction = (kind: 'action' | 'merge' | 'split') => async (req: Request, res: Response, next: NextFunction) => {
    const projectId = parsePositiveId(req.params.id);
    const itemId = parsePositiveId(req.params.itemId);
    if (projectId === null || itemId === null) return res.status(400).json({ error: 'invalid_id' });
    try {
      if (kind === 'action') applyProgressAction(db, projectId, itemId, req.body);
      else if (kind === 'merge') mergeProgressItems(db, projectId, itemId, req.body);
      else splitProgressItem(db, projectId, itemId, req.body);
      if (kind !== 'action') { try { await refreshProgressEvidence(db, projectId); } catch { /* Evidence is best effort. */ } }
      return res.json({ snapshot: buildProgressSnapshot(db, projectId) });
    } catch (error) {
      if (error instanceof ProgressActionError) {
        const status = error.code === 'progress_item_not_found' ? 404 : error.code === 'progress_item_conflict' ? 409 : error.code === 'database_busy' ? 503 : 400;
        return res.status(status).json({ error: error.code });
      }
      if (isSqliteBusyError(error)) return res.status(503).json({ error: 'database_busy' });
      return next(error);
    }
  };
  app.patch('/api/projects/:id/progress/items/:itemId', progressAction('action'));
  app.post('/api/projects/:id/progress/items/:itemId/merge', progressAction('merge'));
  app.post('/api/projects/:id/progress/items/:itemId/split', progressAction('split'));

  app.get('/api/projects/:id', (req: Request, res: Response) => {
    const raw = req.params.id ?? '';
    const projectId = parsePositiveId(raw);
    if (projectId === null) {
      return res.status(400).json({ error: 'invalid_id', message: 'project id must be a positive integer' });
    }
    const rangeQuery = parseRangeQuery(req);
    if (!rangeQuery) return res.status(400).json({ error: 'invalid_range', message: `range must be one of ${VALID_RANGES.join(', ')}` });
    try {
      const snapshot = getProjectDetail(db, projectId, todayUTC(), rangeQuery);
      if (!snapshot) {
        return res.status(404).json({ error: 'not_found', message: `project ${raw} not found` });
      }
      res.json({ ...snapshot, progress: buildProgressSnapshot(db, projectId) });
    } catch (err) {
      return sendRangeError(res, err);
    }
  });

  return app;
}
