// Projects Workspace API client (spec §11). The React UI consumes Core API
// snapshots only — it does not read project folders, parse logs, or compute
// aggregates itself. Git Status also comes from the Core read-only
// GitStatusSnapshot contract; React never shells out to git.

import { coreFetch } from './coreFetch.js';
import { formatTokens } from './dashboard.js';
import { withCoreStartupRetry } from './settings.js';

async function jsonOrThrow(res) {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 404) {
      throw new Error(body.message || 'Core runtime 可能是舊版或沒有載入最新 route；請重啟 DevDiary Core 後再重試。');
    }
    throw new Error(body.message || `Core API error (HTTP ${res.status})`);
  }
  return res.json();
}

/** Fetch the Workspace project list (left rail). */
export async function fetchProjectList() {
  const res = await coreFetch('/api/projects');
  return jsonOrThrow(res);
}

export async function fetchProjectListWithRetry(options = {}) {
  const fetcher = options.fetcher || fetchProjectList;
  return withCoreStartupRetry(fetcher, options);
}

function projectRangeQuery({ range = 'all', start = '', end = '' } = {}) {
  const params = new URLSearchParams({ range });
  if (range === 'custom') {
    params.set('start', start);
    params.set('end', end);
  }
  return params.toString();
}

/** Fetch one read-only project detail snapshot. */
export async function fetchProjectDetail(id, rangeOptions, signal) {
  const res = await coreFetch(`/api/projects/${id}?${projectRangeQuery(rangeOptions)}`, signal ? {signal,cache:"no-store"} : undefined);
  return jsonOrThrow(res);
}

export async function createProjectComment(id, { content, tags }, rangeOptions) {
  const res = await coreFetch(`/api/projects/${id}/comments?${projectRangeQuery(rangeOptions)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, tags }),
  });
  return jsonOrThrow(res);
}

export async function setProjectCommentPinned(id, commentId, pinned, rangeOptions) {
  const res = await coreFetch(`/api/projects/${id}/comments/${commentId}?${projectRangeQuery(rangeOptions)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pinned }),
  });
  return jsonOrThrow(res);
}

export async function updateProjectComment(id, commentId, content, rangeOptions) {
  const res = await coreFetch(`/api/projects/${id}/comments/${commentId}?${projectRangeQuery(rangeOptions)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  return jsonOrThrow(res);
}

export async function removeProjectComment(id, commentId, rangeOptions) {
  const res = await coreFetch(`/api/projects/${id}/comments/${commentId}?${projectRangeQuery(rangeOptions)}`, { method: 'DELETE' });
  return jsonOrThrow(res);
}

export async function runGlobalScan(rangeOptions) {
  const res = await coreFetch(`/api/scan?${projectRangeQuery(rangeOptions)}`, { method: 'POST' });
  return jsonOrThrow(res);
}

export async function runProjectScan(id, rangeOptions) {
  const res = await coreFetch(`/api/projects/${id}/scan?${projectRangeQuery(rangeOptions)}`, { method: 'POST' });
  return jsonOrThrow(res);
}

/** Map a Core list item to the shape the left rail / header render. */
export function toProjectListItem(p) {
  const last = typeof p.last_activity_at === 'string' ? new Date(p.last_activity_at) : null;
  const activityDate = last && Number.isFinite(last.getTime())
    ? last.toLocaleDateString('zh-TW', {timeZone:'Asia/Taipei'}) : null;
  return {
    id: p.id,
    name: p.name,
    status: p.tracking_status, // 'active' | 'idle'
    path: p.root_path,
    agents: Array.isArray(p.detected_agents) ? p.detected_agents : [],
    ...(activityDate ? {activityDate} : {}),
    ...(p.progress_pending_confirmation == null ? {} : { pendingConfirmation: p.progress_pending_confirmation }),
    logsCount: p.logs_count,
    tokenTotal: Number(p.token_total) || 0,
    tokensCount: formatTokens(p.token_total),
  };
}

export function toProjectListView(list) {
  return (Array.isArray(list) ? list : []).map(toProjectListItem);
}

/** Derive the Workspace metric-strip view (formatted tokens). */
export function toMetricStripView(strip) {
  if (!strip) {
    return { today: '—', week: '—', month: '—', all: '—', rangeTokens: '—', rangeSessions: 0, sessions: 0 };
  }
  return {
    today: formatTokens(strip.token_today),
    week: formatTokens(strip.token_week),
    month: formatTokens(strip.token_month),
    all: formatTokens(strip.token_all),
    rangeTokens: formatTokens(strip.range_token_total ?? strip.token_all),
    rangeSessions: strip.range_session_count ?? strip.session_count,
    sessions: strip.session_count,
  };
}

/** Map Core GitStatusSnapshot into the compact view shape rendered by the Git tab. */
export function toGitStatusView(snapshot) {
  if (!snapshot) {
    return {
      available: false,
      main: '—',
      branch: '—',
      relation: 'loading',
      workingTree: 'loading',
      upstreamHealth: 'loading',
      commits: [],
      worktrees: [],
      diff: { added: 0, changed: 0, deleted: 0 },
    };
  }
  return {
    available: !!snapshot.available,
    main: snapshot.main_branch || '—',
    branch: snapshot.current_branch || '—',
    relation: snapshot.branch_relationship || '—',
    workingTree: snapshot.working_tree_status || '—',
    upstreamHealth: snapshot.upstream_health || snapshot.unavailable_reason || '—',
    commits: Array.isArray(snapshot.recent_commits) ? snapshot.recent_commits : [],
    worktrees: Array.isArray(snapshot.linked_worktrees) ? snapshot.linked_worktrees : [],
    diff: {
      added: Number(snapshot.diff_added_lines) || 0,
      changed: Number(snapshot.diff_changed_lines) || 0,
      deleted: Number(snapshot.diff_deleted_lines) || 0,
    },
  };
}

/** Format an ISO/`YYYY-MM-DDTHH:mm:ssZ` timestamp for compact display. */
export function formatTs(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Format a duration in seconds as a compact string. */
export function formatDuration(seconds) {
  const s = Number(seconds) || 0;
  if (s <= 0) return '—';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}
