import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, normalize, relative, sep } from 'node:path';
import type { DB } from '../db/index.js';
import { rebuildTokenUsage } from '../db/tokenAccounting.js';
import { createCliLogScanProvider, type CliLogParserOptions } from './cliLogParser.js';
import { createSqliteFileScanCache } from './logFileScanCache.js';
import { discoverProjectsFromRoots, reconcileMissingProjects } from './projectDiscovery.js';
import { boundedReadUtf8 } from './boundedFileRead.js';
import { linkedWorktreePaths } from './gitWorktree.js';
import { recordWorktreePaths } from './worktreeConsolidation.js';

type ScanScope = 'global' | 'project';
type SkipReason = 'ignored' | 'scan_paused' | 'missing' | 'linked_worktree';

export interface ScannableProject {
  id: number;
  name: string;
  root_path: string;
  ignored: boolean;
  scan_paused: boolean;
  presence_status?: 'present' | 'missing';
  linked_worktree?: boolean;
  /** Worktree paths recorded for this repository, including removed ones. */
  worktree_paths?: string[];
}

export interface ScanSessionCandidate {
  agent_name: string;
  model: string;
  start_time: string;
  end_time: string | null;
  token_total: number;
  token_input: number;
  token_cached: number;
  token_output: number;
  token_reasoning: number;
  /** Usage found in this session's transcripts before responses shared with other sessions are assigned to one of them. */
  token_gross?: number;
  source_log_ref: string;
  command: string | null;
  duration: number | null;
  status: string;
  summary: string | null;
  parser_confidence?: number;
}

export interface ProjectScanCandidate {
  sessions: ScanSessionCandidate[];
  daily_summary: string | null;
  warnings?: ScanWarning[];
}

export interface ScanProvider {
  scanProject(project: ScannableProject, today: string): ProjectScanCandidate;
}

export interface ScanWarning {
  agent_name: string;
  kind: string;
  source: string;
  line?: number;
  message: string;
}

export interface ManualScanOptions {
  scope: ScanScope;
  projectId?: number;
  today: string;
  provider?: ScanProvider;
  projectRoots?: string[];
  projectDocFilenames?: string[];
  projectDocFolders?: string[];
}

export type ScanProviderMode = 'cli-logs' | 'mock';
export type ScanFallbackMode = 'mock' | 'none';

export interface ScanProviderPolicy {
  provider: ScanProviderMode;
  fallback: ScanFallbackMode;
}

export interface ScanProviderEnv {
  DEVDIARY_SCAN_PROVIDER?: string;
  DEVDIARY_SCAN_FALLBACK?: string;
  DEVDIARY_DB?: string;
}

export interface SkippedProject {
  project_id: number;
  reason: SkipReason;
}

export interface ManualScanResult {
  status: 'success' | 'failed';
  scope: ScanScope;
  project_id: number | null;
  started_at: string;
  completed_at: string;
  scanned_projects: number[];
  skipped_projects: SkippedProject[];
  inserted_sessions: number;
  updated_daily_logs: number;
  warnings: ScanWarning[];
  error_message: string | null;
}

export class ScanNotFoundError extends Error {
  code = 'not_found';
}

function nowIso(): string {
  return new Date().toISOString();
}

function mockProvider(): ScanProvider {
  return {
    scanProject(project, today) {
      const tokenTotal = 1_200 + project.id * 137;
      const tokenInput = Math.round(tokenTotal * 0.45);
      const tokenCached = Math.round(tokenTotal * 0.15);
      const tokenOutput = Math.round(tokenTotal * 0.25);
      const tokenReasoning = tokenTotal - tokenInput - tokenCached - tokenOutput;
      return {
        sessions: [
          {
            agent_name: 'codex-cli',
            model: 'gpt-5-codex',
            start_time: `${today}T12:${String(project.id).padStart(2, '0')}:00Z`,
            end_time: `${today}T12:${String(project.id + 10).padStart(2, '0')}:00Z`,
            token_total: tokenTotal,
            token_input: tokenInput,
            token_cached: tokenCached,
            token_output: tokenOutput,
            token_reasoning: tokenReasoning,
            source_log_ref: `mock-scan://p${project.id}/${today}/session/v1`,
            command: 'manual-scan',
            duration: 600,
            status: 'completed',
            summary: `Manual scan refreshed ${project.name}.`,
          },
        ],
        daily_summary: `${project.name} manual scan completed through DevDiary Core.`,
      };
    },
  };
}

function normalizedEnv(value: string | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

function shouldUseMockFallback(env: ScanProviderEnv): boolean {
  const raw = normalizedEnv(env.DEVDIARY_SCAN_FALLBACK);
  if (['0', 'false', 'no', 'none', 'off', 'disabled'].includes(raw)) return false;
  if (['1', 'true', 'yes', 'mock', 'on', 'enabled'].includes(raw)) return true;
  return !env.DEVDIARY_DB || env.DEVDIARY_DB === ':memory:';
}

export function resolveScanProviderPolicy(env: ScanProviderEnv = process.env): ScanProviderPolicy {
  const provider = normalizedEnv(env.DEVDIARY_SCAN_PROVIDER) === 'mock' ? 'mock' : 'cli-logs';
  return {
    provider,
    fallback: provider === 'mock' || shouldUseMockFallback(env) ? 'mock' : 'none',
  };
}

export function createConfiguredScanProvider(
  env: ScanProviderEnv = process.env,
  parserOptions: CliLogParserOptions = {},
  db?: DB,
): ScanProvider {
  const policy = resolveScanProviderPolicy(env);
  if (policy.provider === 'mock') return mockProvider();
  return createCliLogScanProvider({
    ...parserOptions,
    fileScanCache: parserOptions.fileScanCache ?? (db ? createSqliteFileScanCache(db) : undefined),
    fallbackProvider: policy.fallback === 'mock' ? mockProvider() : null,
  });
}

function defaultProvider(): ScanProvider {
  return createConfiguredScanProvider();
}

function projectRows(db: DB, scope: ScanScope, projectId?: number): ScannableProject[] {
  if (scope === 'project') {
    const row = db
      .prepare(`SELECT id, name, root_path, ignored, scan_paused, presence_status, linked_worktree FROM projects WHERE id = ?`)
      .get(projectId ?? -1) as Record<string, unknown> | undefined;
    if (!row) throw new ScanNotFoundError(`project ${projectId} not found`);
    return [toProject(row)];
  }
  return (db.prepare(`SELECT id, name, root_path, ignored, scan_paused, presence_status, linked_worktree FROM projects ORDER BY id`).all() as Record<string, unknown>[]).map(
    toProject,
  );
}

function toProject(row: Record<string, unknown>): ScannableProject {
  return {
    id: Number(row.id),
    name: String(row.name),
    root_path: String(row.root_path),
    ignored: Boolean(row.ignored),
    scan_paused: Boolean(row.scan_paused),
    presence_status: row.presence_status === 'missing' ? 'missing' : 'present',
    linked_worktree: Boolean(row.linked_worktree),
  };
}

function splitEligible(projects: ScannableProject[]): { eligible: ScannableProject[]; skipped: SkippedProject[] } {
  const eligible: ScannableProject[] = [];
  const skipped: SkippedProject[] = [];
  for (const p of projects) {
    if (p.presence_status === 'missing') {
      skipped.push({ project_id: p.id, reason: 'missing' });
    } else if (p.linked_worktree) {
      skipped.push({ project_id: p.id, reason: 'linked_worktree' });
    } else if (p.ignored) {
      skipped.push({ project_id: p.id, reason: 'ignored' });
    } else if (p.scan_paused) {
      skipped.push({ project_id: p.id, reason: 'scan_paused' });
    } else {
      eligible.push(p);
    }
  }
  return { eligible, skipped };
}

function safeProjectDocPath(projectRoot: string, relativePath: string): string | null {
  const raw = relativePath.trim();
  if (raw.startsWith('/')) return null;
  const trimmed = raw;
  if (!trimmed || trimmed.startsWith('/') || trimmed.split('/').includes('..')) return null;
  const root = normalize(projectRoot);
  const candidate = normalize(join(root, trimmed));
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) return null;
  return candidate;
}

const DOC_SCAN_MAX_BYTES = 512_000;
const DOC_SCAN_CONTENT_BYTES = 80_000;
const DOC_SCAN_MAX_FOLDER_FILES = 120;
const SKIPPED_DOC_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', 'coverage']);

function logicalProjectDocPath(name: string): string | null {
  const parts = name.replace(/\\/g, '/').split('/');
  if (!name || name.startsWith('/') || parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) return null;
  return parts.join('/');
}

function readProjectDoc(name: string, path: string): { name: string; content: string; updated_at: string } | null {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > DOC_SCAN_MAX_BYTES) return null;
  try {
    const content = boundedReadUtf8(path, { maxBytes: DOC_SCAN_CONTENT_BYTES }).slice(0, DOC_SCAN_CONTENT_BYTES);
    if (content.includes('\0')) return null;
    const logicalName = logicalProjectDocPath(name);
    if (!logicalName) return null;
    return { name: logicalName, content, updated_at: stat.mtime.toISOString() };
  } catch {
    return null;
  }
}

function collectFolderDocs(projectRoot: string, folder: string): Array<{ name: string; path: string }> {
  const folderPath = safeProjectDocPath(projectRoot, folder);
  if (!folderPath || !existsSync(folderPath)) return [];
  try {
    if (!statSync(folderPath).isDirectory()) return [];
  } catch {
    return [];
  }
  const root = normalize(projectRoot);
  const out: Array<{ name: string; path: string }> = [];
  const visit = (dir: string) => {
    if (out.length >= DOC_SCAN_MAX_FOLDER_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= DOC_SCAN_MAX_FOLDER_FILES) return;
      if (entry.name.startsWith('.') || SKIPPED_DOC_DIRS.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile()) {
        const name = relative(root, path);
        if (!name.startsWith('..') && !name.startsWith('/') && !name.includes(`${sep}..${sep}`)) {
          out.push({ name, path });
        }
      }
    }
  };
  visit(folderPath);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function scanProjectDocs(project: ScannableProject, filenames: string[] = [], folders: string[] = []): Array<{ name: string; content: string; updated_at: string }> {
  const docs: Array<{ name: string; content: string; updated_at: string }> = [];
  const seen = new Set<string>();
  for (const filename of filenames) {
    const path = safeProjectDocPath(project.root_path, filename);
    if (!path || seen.has(path) || !existsSync(path)) continue;
    const doc = readProjectDoc(filename.includes('/') ? filename : basename(filename), path);
    if (doc) {
      docs.push(doc);
      seen.add(path);
    }
  }
  for (const folder of folders) {
    for (const item of collectFolderDocs(project.root_path, folder)) {
      if (seen.has(item.path)) continue;
      const doc = readProjectDoc(item.name, item.path);
      if (doc) {
        docs.push(doc);
        seen.add(item.path);
      }
    }
  }
  return docs;
}

function replaceProjectDocs(db: DB, projectId: number, docs: Array<{ name: string; content: string; updated_at: string }>, timestamp: string): void {
  if (docs.length === 0) return;
  db.prepare(`DELETE FROM project_docs WHERE project_id = ?`).run(projectId);
  const insert = db.prepare(
    `INSERT INTO project_docs (project_id, name, content, updated_at)
     VALUES (?, ?, ?, ?)`,
  );
  for (const doc of docs) {
    insert.run(projectId, doc.name, doc.content, doc.updated_at || timestamp);
  }
}

const TOKEN_PARTS = ['token_total', 'token_input', 'token_cached', 'token_output', 'token_reasoning'] as const;

function upsertSession(db: DB, projectId: number, session: ScanSessionCandidate): { inserted: boolean; changed: boolean } {
  const inserted = db
    .prepare(
      `INSERT OR IGNORE INTO sessions (project_id, agent_name, model, start_time, end_time,
         token_total, token_input, token_cached, token_output, token_reasoning,
         summary, source_log_ref, parser_confidence, command, duration, status,
         redacted_log_excerpt, task_count, transcript_length)
       VALUES (@project_id, @agent_name, @model, @start_time, @end_time,
         @token_total, @token_input, @token_cached, @token_output, @token_reasoning,
         @summary, @source_log_ref, @parser_confidence, @command, @duration, @status,
         @redacted_log_excerpt, @task_count, @transcript_length)`,
    )
    .run({
      project_id: projectId,
      ...session,
      parser_confidence: session.parser_confidence ?? 1.0,
      redacted_log_excerpt: session.summary,
      task_count: 1,
      transcript_length: 0,
    });

  if (inserted.changes > 0) return { inserted: true, changed: true };

  const existing = db
    .prepare(
      `SELECT model, end_time, token_total, token_input, token_cached, token_output, token_reasoning, token_basis
       FROM sessions WHERE source_log_ref = ? AND project_id = ?`,
    )
    .get(session.source_log_ref, projectId) as (Pick<ScanSessionCandidate, 'model' | 'end_time' | (typeof TOKEN_PARTS)[number]> & { token_basis: string }) | undefined;
  if (!existing) return { inserted: false, changed: false };
  const estimated = existing.token_basis === 'estimated';
  // Less usage in the transcripts than recorded means part of them was removed: keep the record.
  // A lower total from complete transcripts means a shared response moved to another session.
  if (!estimated && (session.token_gross ?? session.token_total) < existing.token_total) return { inserted: false, changed: false };
  if (!estimated && TOKEN_PARTS.every((part) => session[part] === existing[part])) {
    if (session.end_time && session.end_time !== existing.end_time) {
      db.prepare(`UPDATE sessions SET end_time = ?, duration = ? WHERE source_log_ref = ? AND project_id = ?`)
        .run(session.end_time, session.duration, session.source_log_ref, projectId);
    }
    return { inserted: false, changed: false };
  }

  db.prepare(
    `UPDATE sessions
     SET model = ?, end_time = ?, token_total = ?, token_input = ?, token_cached = ?,
         token_output = ?, token_reasoning = ?, parser_confidence = ?, duration = ?,
         redacted_log_excerpt = ?, token_basis = 'measured'
     WHERE source_log_ref = ? AND project_id = ?`,
  ).run(
    session.model,
    session.end_time,
    session.token_total,
    session.token_input,
    session.token_cached,
    session.token_output,
    session.token_reasoning,
    session.parser_confidence ?? 1.0,
    session.duration,
    session.summary,
    session.source_log_ref,
    projectId,
  );
  return { inserted: false, changed: true };
}

export function runManualScan(db: DB, opts: ManualScanOptions): ManualScanResult {
  const startedAt = nowIso();
  const provider = opts.provider ?? defaultProvider();
  if (opts.scope === 'global' && opts.projectRoots?.length) {
    discoverProjectsFromRoots(db, opts.projectRoots, { now: startedAt });
    reconcileMissingProjects(db, opts.projectRoots, { now: startedAt });
  }
  const projects = projectRows(db, opts.scope, opts.projectId);
  const { eligible, skipped } = splitEligible(projects);

  const base: Omit<ManualScanResult, 'status' | 'completed_at' | 'error_message'> = {
    scope: opts.scope,
    project_id: opts.scope === 'project' ? opts.projectId ?? null : null,
    started_at: startedAt,
    scanned_projects: [],
    skipped_projects: skipped,
    inserted_sessions: 0,
    updated_daily_logs: 0,
    warnings: [],
  };

  try {
    // Reading logs and documents can take over a minute on a large history. It must stay outside any write transaction:
    // the resume runner and the Core API share this database and give up after SQLITE_BUSY_TIMEOUT_MS.
    const registered = eligible.map((project) => ({ project, paths: linkedWorktreePaths(project.root_path) }));
    const targets = db.transaction(() => registered.map(({ project, paths }) => (
      { ...project, worktree_paths: recordWorktreePaths(db, project, startedAt, paths) }
    ))).immediate();
    const reads = targets.map((target) => ({
      target,
      scanned: provider.scanProject(target, opts.today),
      docs: scanProjectDocs(target, opts.projectDocFilenames, opts.projectDocFolders),
    }));

    const run = db.transaction(() => {
      const result = { ...base, scanned_projects: [] as number[], skipped_projects: [...skipped], warnings: [] as ScanWarning[] };
      // A project may have been hidden, paused, moved or removed while its files were being read.
      const live = splitEligible(projectRows(db, opts.scope, opts.projectId));
      const liveRoots = new Map(live.eligible.map((project) => [project.id, project.root_path]));
      for (const { target, scanned, docs } of reads) {
        if (liveRoots.get(target.id) !== target.root_path) {
          result.skipped_projects.push(...live.skipped.filter((entry) => entry.project_id === target.id));
          continue;
        }
        replaceProjectDocs(db, target.id, docs, startedAt);
        result.warnings.push(...(scanned.warnings ?? []));
        result.scanned_projects.push(target.id);
        const changedAgents = new Set<string>();
        for (const session of scanned.sessions) {
          const upsert = upsertSession(db, target.id, session);
          if (upsert.inserted) result.inserted_sessions++;
          if (!upsert.changed) continue;
          changedAgents.add(session.agent_name);
        }
        // A session can be continued days after it started, so its end counts. Recomputed on every scan, so stored dates correct themselves.
        db.prepare(
          `UPDATE projects SET last_activity_at = COALESCE(
             (SELECT MAX(COALESCE(end_time, start_time)) FROM sessions WHERE project_id = projects.id), last_activity_at)
           WHERE id = ?`,
        ).run(target.id);
        for (const agentName of changedAgents) rebuildTokenUsage(db, target.id, agentName);
      }
      return result;
    });
    const result = run.immediate();
    return {
      ...result,
      status: 'success',
      completed_at: nowIso(),
      error_message: null,
    };
  } catch (err) {
    return {
      ...base,
      status: 'failed',
      completed_at: nowIso(),
      error_message: err instanceof Error ? err.message : String(err),
    };
  }
}
