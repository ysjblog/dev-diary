import { acquireWorkerLock } from './services/codexMonitorWorkerLock.js';
import { writeHandoverReadiness } from './services/codexMonitorReady.js';
import { createTrackedResumeTick } from './services/codexMonitorDrain.js';
import { createTargetMonitoringObserver, processStart } from './services/codexTargetMonitoring.js';
import { writeResumeHeartbeat } from './services/codexResumeHeartbeat.js';
import { accessSync, constants, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openBackgroundDb } from './db/index.js';
import { seedDatabase } from './db/seed.js';
import { defaultAppDataDir, resolveRuntimeConfig } from './runtimeConfig.js';
import { backgroundStartupDelayMs, formatBackgroundCycleLog, runBackgroundCycle } from './services/backgroundRunner.js';
import { AntigravitySessionGate } from './services/antigravitySession.js';
import { createClaudeDesktopRelaunch, createMacDesktopProbes, runClaudeResumeCycle } from './services/claudeDesktopRelaunch.js';
import { createBackgroundSingleFlight, createClaudeCliDispatcher, createClaudeLoginProbe, createClaudeQuotaProbe, createClaudeResumeEngine, defaultDesktopSessionsDir, type ClaudeDispatcher } from './services/claudeSessionResume.js';
import { resolveCanonicalAgentExecutable } from './services/agentDetection.js';
import { CODEX_DESKTOP_RESUME_TICK_MS, createCodexCliResumeDispatcher, createCodexDesktopResumeEngine } from './services/codexDesktopResumeEngine.js';
import { createCodexDesktopWakeDispatcher } from './services/codexDesktopWake.js';
import { createCodexResumeObserver } from './services/codexResumeObservation.js';
import { resolveCanonicalActivityDataRoots } from './services/agentDetection.js';
import { getSettings, updateSettings, type SettingsRuntimeDefaults } from './services/settings.js';
import type { DB } from './db/index.js';
import { taipeiDate } from './services/taipeiDate.js';
import { assertBackgroundRuntimeManifestCompatibleBeforeDb, resolveRuntimeManifestPath } from './services/runtimeManifest.js';

type Mode = 'run' | 'once';

interface CliOptions {
  mode: Mode;
  seedIfEmpty: boolean;
  enableForSmoke: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const [modeArg = 'run', ...rest] = argv;
  const mode = modeArg === 'once' ? 'once' : 'run';
  return {
    mode,
    seedIfEmpty: rest.includes('--seed-if-empty'),
    enableForSmoke: rest.includes('--enable-for-smoke'),
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireLegacyLock(appDir: string): () => void {
  mkdirSync(appDir, { recursive: true });
  const lockDir = join(appDir, 'background-runner.lock');
  const pidPath = join(lockDir, 'pid');
  try {
    mkdirSync(lockDir);
  } catch {
    const existingPid = Number(readFileSync(pidPath, 'utf8').trim());
    if (Number.isFinite(existingPid) && existingPid > 0 && isPidAlive(existingPid)) {
      throw new Error(`DevDiary background runner is already running with pid ${existingPid}`);
    }
    rmSync(lockDir, { recursive: true, force: true });
    mkdirSync(lockDir);
  }
  writeFileSync(pidPath, String(process.pid));
  const identity=statSync(lockDir,{bigint:true});
  return () => {
    try {
      const current=statSync(lockDir,{bigint:true});
      if(current.dev===identity.dev && current.ino===identity.ino && readFileSync(pidPath,'utf8').trim()===String(process.pid))rmSync(lockDir,{recursive:true,force:true});
    } catch { /* Never remove a lock whose identity is not ours. */ }
  };
}

export function sleepUntilNextBackgroundCycle(ms: number, isStopping: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(poll);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const poll = setInterval(() => {
      if (!isStopping()) return;
      finish();
    }, 250);
  });
}

export function resolveCodexDesktopCliPath(
  configured: string | null | undefined,
  desktopBundled: string | readonly string[] = [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ],
  fallbacks = ['/opt/homebrew/bin/codex', '/usr/local/bin/codex'],
): string | undefined {
  // Desktop packaging can change independently of its CLI interface. Keep
  // current and legacy layouts ahead of standalone installations; do not
  // execute arbitrary files discovered by a recursive search or shell PATH.
  const bundled = typeof desktopBundled === 'string' ? [desktopBundled] : desktopBundled;
  const candidates = [...bundled, configured, ...fallbacks].filter((value): value is string => Boolean(value));
  return candidates.find((value) => {
    try { accessSync(value, constants.X_OK); return statSync(value).isFile(); } catch { return false; }
  });
}

export async function waitForNextBackgroundDue(
  db: DB,
  runtime: () => SettingsRuntimeDefaults,
  isStopping: () => boolean,
  now: () => number = Date.now,
): Promise<void> {
  while (!isStopping()) {
    const state = getSettings(db, runtime()).background_scan;
    const due = state.next_due_at ? Date.parse(state.next_due_at) : now();
    const waitMs = Number.isFinite(due) ? Math.max(0, due - now()) : 0;
    if (waitMs <= 0) return;
    await sleepUntilNextBackgroundCycle(Math.min(30_000, waitMs), isStopping);
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const runtimeConfig = resolveRuntimeConfig();
  const appDir = defaultAppDataDir();
  assertBackgroundRuntimeManifestCompatibleBeforeDb(resolveRuntimeManifestPath());
  mkdirSync(appDir,{recursive:true});
  const workerDir=join(appDir,'codex-monitor');
  try {mkdirSync(workerDir,{mode:0o700});} catch(error) {if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const workerLock=acquireWorkerLock(workerDir);
  let releaseLegacy:()=>void;
  try {releaseLegacy=acquireLegacyLock(appDir);} catch(error){workerLock.close();throw error;}
  const releaseLock=()=>{try{releaseLegacy();}finally{workerLock.close();}};
  let db: DB;
  try {
    db = openBackgroundDb(runtimeConfig.dbPath);
  } catch (error) {
    releaseLock();
    throw error;
  }
  const runtime = () => ({
    activeDbPath: runtimeConfig.dbPath,
    projectRoots: runtimeConfig.projectRoots,
  });
  const codexRoots = () => {
    const agent = getSettings(db, runtime()).agents.find((item) => item.id === 'codex-cli');
    return agent ? resolveCanonicalActivityDataRoots('codex-cli', agent.sources) : [];
  };
  const codexDispatcher = async (threadId: string, context: { codexHome: string }) => {
    const settings = getSettings(db, runtime());
    const configured = settings.agents.find((item) => item.id === 'codex-cli')?.sources.executable.configured_path;
    // Desktop sessions must be resumed by the CLI shipped with the running
    // Desktop app when available. A user-configured standalone CLI can lag the
    // Desktop session format even when both installations share login state.
    const binary = resolveCodexDesktopCliPath(configured);
    return binary ? createCodexDesktopWakeDispatcher(createCodexCliResumeDispatcher(binary))(threadId, context) : { accepted: false, code: 'codex_cli_not_found' };
  };
  const codexObservation = createCodexResumeObserver({
    directory: join(appDir, 'codex-resume-diagnostics'),
    resolveSource: (digest) => {
      const row = db.prepare('SELECT thread_id,session_locator FROM codex_desktop_resume_targets WHERE target_key_digest=?')
        .get(digest) as { thread_id: string; session_locator: string } | undefined;
      const match = row && /^r([0-9]+)\/(.+)$/.exec(row.session_locator);
      const root = match ? codexRoots()[Number(match[1])] : undefined;
      return row && match && root ? { root, locator: match[2]!, threadId: row.thread_id } : null;
    },
  });
  const start=processStart(process.pid);
  if(start)writeHandoverReadiness(db,appDir,runtimeConfig.dbPath,process.pid,start);
  const targetObserver=start ? createTargetMonitoringObserver(db,appDir,runtimeConfig.dbPath,{pid:process.pid,start}) : undefined;
  const codexDesktopResume = createCodexDesktopResumeEngine(db, codexRoots, codexObservation.wrap(codexDispatcher), Date.now, targetObserver, ()=>workerLock.verify());
  const claudeSources = {
    projectRoots: () => {
      const agent = getSettings(db, runtime()).agents.find((item) => item.id === 'claude-code');
      return agent ? resolveCanonicalActivityDataRoots('claude-code', agent.sources).map((root) => join(root, 'projects')) : [];
    },
    desktopSessionsDir: defaultDesktopSessionsDir(),
  };
  const claudeDispatcher: ClaudeDispatcher = (request) => {
    const agent = getSettings(db, runtime()).agents.find((item) => item.id === 'claude-code');
    const binary = agent ? resolveCanonicalAgentExecutable('claude-code', agent.sources).path : null;
    return binary ? createClaudeCliDispatcher(binary, { logPath: join(appDir, 'claude-resume.log') })(request) : { accepted: false, code: 'claude_cli_not_found' };
  };
  const claudeLoginProbe = () => {
    const agent = getSettings(db, runtime()).agents.find((item) => item.id === 'claude-code');
    return createClaudeLoginProbe(agent ? resolveCanonicalAgentExecutable('claude-code', agent.sources).path : null)();
  };
  const claudeQuotaProbe = () => {
    const agent = getSettings(db, runtime()).agents.find((item) => item.id === 'claude-code');
    return createClaudeQuotaProbe(agent ? resolveCanonicalAgentExecutable('claude-code', agent.sources).path : null, undefined, Date.now, join(appDir, 'claude-resume.log'))();
  };
  const claudeResume = createClaudeResumeEngine(db, claudeSources, claudeDispatcher, Date.now, { loginProbe: claudeLoginProbe, quotaProbe: claudeQuotaProbe });
  const claudeRelaunch = createClaudeDesktopRelaunch(db, createMacDesktopProbes(), { verifyLock: () => workerLock.verify() });
  // Only the error code and first message line: enough to diagnose, never a transcript or a path list.
  const logClaudeError = (what: string) => (error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    const message = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200);
    process.stderr.write(`${new Date().toISOString()} DevDiary ${what} failed; other checks continue. (${typeof code === 'string' ? `${code}: ` : ''}${message})\n`);
  };
  let stopping = false;
  const shutdown = new AbortController();
  let resumeTickRunning = false;
  const claudeBackground = createBackgroundSingleFlight();
  let resumeTimer: NodeJS.Timeout | null = null;
  const runResumeTick = async (): Promise<void> => {
    if (resumeTickRunning || stopping) return;
    if (!workerLock.verify()) {stopping=true;process.exitCode=1;targetObserver?.clear();return;}
    resumeTickRunning = true;
    try {
      try { codexObservation.tick(); } catch {
        process.stderr.write('DevDiary resume observation tick failed; continuation behavior unchanged.\n');
      }
      // The Claude check can wait on a login probe, a quota probe and a send (minutes in the worst case),
      // so it runs on its own track and never holds up the Codex tick or the heartbeat.
      claudeBackground(() => runClaudeResumeCycle(claudeRelaunch, claudeResume, logClaudeError('Claude Desktop relaunch')), logClaudeError('Claude resume tick'));
      const result=await codexDesktopResume.tick();
      if(result==='skipped')targetObserver?.clear();
      writeResumeHeartbeat(appDir, Date.now(), process.pid, runtimeConfig.dbPath);
    } catch {
      // A failed check must not leave a previous target observation marked current.
      targetObserver?.clear();
      // A lightweight companion tick must never terminate the full background runner.
    } finally {
      resumeTickRunning = false;
    }
  };
  const trackedResumeTick = createTrackedResumeTick(runResumeTick);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stopping = true;
      shutdown.abort();
    });
  }

  try {
    if (options.seedIfEmpty) {
      const projectCount = (db.prepare(`SELECT COUNT(*) AS c FROM projects`).get() as { c: number }).c;
      if (projectCount === 0) {
        seedDatabase(db, { today: taipeiDate() });
      }
    }
    if (options.enableForSmoke) {
      updateSettings(db, { daily_scheduler: { enabled: true, run_time_local: '00:00' }, scan_interval_minutes: 5 }, runtime());
    }
    // 單一長生命週期的斷路器,在多輪 cycle 之間共用 cooldown:agy session 失效後
    // 不會每輪重複 probe / 彈登入視窗。
    const antigravityGate = new AntigravitySessionGate();
    await trackedResumeTick.run();
    if (options.mode === 'run') {
      resumeTimer = setInterval(() => { void trackedResumeTick.run(); }, CODEX_DESKTOP_RESUME_TICK_MS);
      resumeTimer.unref?.();
      await sleepUntilNextBackgroundCycle(backgroundStartupDelayMs(), () => stopping);
      // A manual scan may have completed while the runner was waiting to
      // start. Re-read the persisted due time before the first cycle too.
      await waitForNextBackgroundDue(db, runtime, () => stopping);
    }
    while (!stopping) {
      if(!workerLock.verify()){stopping=true;process.exitCode=1;break;}
      const result = await runBackgroundCycle(db, runtime, { antigravityGate, shutdownSignal: shutdown.signal });
      process.stdout.write(`${formatBackgroundCycleLog(result)}\n`);
      if (options.mode === 'once') {
        process.exitCode = result.status === 'failed' ? 1 : 0;
        break;
      }
      await waitForNextBackgroundDue(db, runtime, () => stopping);
    }
  } finally {
    if (resumeTimer) clearInterval(resumeTimer);
    try { await trackedResumeTick.drain(); } finally { db.close(); releaseLock(); }
  }
}

const entryUrl = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entryUrl) {
  main().catch((err) => {
    const appDir = defaultAppDataDir();
    mkdirSync(appDir, { recursive: true });
    const message = err instanceof Error ? err.message : String(err);
    writeFileSync(join(appDir, 'background-runner.last-error.log'), `${new Date().toISOString()} ${message}\n`);
    process.stderr.write(`DevDiary background runner failed: ${message}\n`);
    process.exit(1);
  });
}
