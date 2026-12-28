import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

// Claude Code writes a synthetic assistant line when a subscription limit stops a turn:
//   "You've hit your session limit · resets 9am (Asia/Taipei)"
// Only that structured shape (isApiErrorMessage + error=rate_limit + exact text) counts as
// quota evidence; other rate_limit errors (e.g. long-context credit errors) never do.
const QUOTA_TEXT = /^You['’]ve hit your (?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)* )?limit · resets (?:([A-Z][a-z]{2}) (\d{1,2}), )?(\d{1,2})(?::(\d{2}))?\s?(am|pm) \(([A-Za-z_+\-]+(?:\/[A-Za-z0-9_+\-]+)+)\)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Entry types that never change whether the conversation is stalled.
// Fail-closed on purpose: an unknown type counts as conversation. When Claude Code adds a metadata type, list it here.
const TAIL_BOOKKEEPING = new Set(['queue-operation', 'last-prompt', 'ai-title', 'custom-title', 'artifact-autoreact-ledger', 'atis-latch', 'file-history-snapshot', 'file-history-delta', 'system', 'pr-link', 'mode', 'bridge-session', 'session-owner', 'cost-state', 'tools-used', 'relocated', 'agent-name', 'api-request', 'api-request-blob', 'api-request-shape', 'api-request-route', 'attachment', 'data-flow-records', 'data-flow-incomplete', 'frame-link', 'derived-from', 'artifact-comment-monitor']);
// Claude Desktop (v2.1.308+) does not write a rate_limit line when the limit nears: it injects a meta user note
// (usageLimitNote:'wrap_up') and the model then ends the turn politely. The reset time is not recorded locally,
// so it is estimated from the session-window length (5h upper bound) and the user can resume manually earlier.
const WRAP_UP_ESTIMATE_MS = 5 * 3_600_000;
const TAIL_READ_BYTES = 2 * 1024 * 1024;

export interface ClaudeQuotaEvidence { uuid: string; observedAtMs: number; resetAtMs: number; text: string; estimated?: boolean }

interface WallClock { y: number; mo: number; d: number; h: number; mi: number }

function tzOffsetMs(tz: string, atMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(atMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(atMs / 1000) * 1000;
}

function wallToUtc(tz: string, w: WallClock): number {
  const guess = Date.UTC(w.y, w.mo, w.d, w.h, w.mi);
  let utc = guess - tzOffsetMs(tz, guess);
  utc = guess - tzOffsetMs(tz, utc);
  return utc;
}

function wallOf(tz: string, atMs: number): WallClock {
  const o = new Date(atMs + tzOffsetMs(tz, atMs));
  return { y: o.getUTCFullYear(), mo: o.getUTCMonth(), d: o.getUTCDate(), h: o.getUTCHours(), mi: o.getUTCMinutes() };
}

/** Resolve the reset instant: an explicit date wins; a bare clock time is the first such time after the message. */
export function parseClaudeQuotaResetMs(text: string, observedAtMs: number): number | null {
  const m = QUOTA_TEXT.exec(text);
  if (!m) return null;
  const [, mon, day, hourText, minText, meridiem, tz] = m;
  const hour12 = Number(hourText);
  const minute = minText === undefined ? 0 : Number(minText);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const h = (hour12 % 12) + (meridiem === 'pm' ? 12 : 0);
  try {
    const now = wallOf(tz!, observedAtMs);
    if (mon) {
      const mo = MONTHS.indexOf(mon);
      if (mo < 0) return null;
      let utc = wallToUtc(tz!, { y: now.y, mo, d: Number(day), h, mi: minute });
      if (utc < observedAtMs - 86_400_000) utc = wallToUtc(tz!, { y: now.y + 1, mo, d: Number(day), h, mi: minute });
      return utc;
    }
    for (let add = 0; add < 3; add += 1) {
      const utc = wallToUtc(tz!, { y: now.y, mo: now.mo, d: now.d + add, h, mi: minute });
      if (utc > observedAtMs) return utc;
    }
  } catch { return null; }
  return null;
}

function readTail(path: string): string | null {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return null; }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_READ_BYTES);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    // A mid-file start lands inside a line; drop that partial first line.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { closeSync(fd); }
}

export type TailState =
  | { kind: 'unreadable' }
  | { kind: 'active' }
  | { kind: 'stalled'; evidence: ClaudeQuotaEvidence };


const isToolResult = (entry: Record<string, any>) => Array.isArray(entry.message?.content) && entry.message.content.some((c: any) => c?.type === 'tool_result');
// Claude Code writes a background agent's completion notice as a user row (origin.kind='task-notification').
// It is not something the user typed: while no assistant row follows it, the conversation has not moved on.
const isTaskNotification = (entry: Record<string, any>) => entry.type === 'user' && entry.origin?.kind === 'task-notification';

/**
 * Walk back from the last real entry: if a usage-limit wrap-up note exists after the last genuine user prompt,
 * the session ended because of the quota (the model's tidy-up reply must not be mistaken for "finished").
 */
function wrapUpTail(lines: string[], from: number): TailState {
  for (let i = from; i >= 0; i -= 1) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let entry: Record<string, any>;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || entry.type !== 'user') continue;
    if (entry.isMeta === true && entry.usageLimitNote === 'wrap_up') {
      const observedAtMs = Date.parse(entry.timestamp);
      if (typeof entry.uuid !== 'string' || !Number.isFinite(observedAtMs)) return { kind: 'active' };
      return { kind: 'stalled', evidence: { uuid: entry.uuid, observedAtMs, resetAtMs: observedAtMs + WRAP_UP_ESTIMATE_MS, text: 'usage limit wrap-up', estimated: true } };
    }
    if (entry.isMeta !== true && !isToolResult(entry) && !isTaskNotification(entry)) return { kind: 'active' };
  }
  return { kind: 'active' };
}

/**
 * A session is only resumable when the quota message is the last real conversation entry.
 * Anything user/assistant written after it (the user already continued, or the app did)
 * means the session is not stalled, so a stale limit line can never trigger a second send.
 */
export function readClaudeTailState(path: string): TailState {
  const tail = readTail(path);
  if (tail === null) return { kind: 'unreadable' };
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let entry: Record<string, any>;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || typeof entry.type !== 'string' || TAIL_BOOKKEEPING.has(entry.type) || isTaskNotification(entry)) continue;
    if (entry.type !== 'assistant') return wrapUpTail(lines, i);
    const text = entry.message?.content?.[0]?.text;
    const observedAtMs = Date.parse(entry.timestamp);
    if (entry.isApiErrorMessage !== true || entry.error !== 'rate_limit' || typeof text !== 'string' || typeof entry.uuid !== 'string' || !Number.isFinite(observedAtMs)) return wrapUpTail(lines, i);
    const resetAtMs = parseClaudeQuotaResetMs(text, observedAtMs);
    return resetAtMs === null ? { kind: 'active' } : { kind: 'stalled', evidence: { uuid: entry.uuid, observedAtMs, resetAtMs, text } };
  }
  return { kind: 'active' };
}

/** True when a user entry newer than `afterMs` exists near the end of the transcript (the continuation landed). */
/** First assistant entry written after `afterMs`; `error` is the API error kind (e.g. authentication_failed) or null for a normal reply. */
export function firstAssistantAfter(path: string, afterMs: number): { error: string | null } | null {
  const tail = readTail(path);
  if (tail === null) return null;
  for (const line of tail.split('\n')) {
    if (!line.includes('"type":"assistant"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'assistant' && Date.parse(entry.timestamp) > afterMs) {
        return { error: entry.isApiErrorMessage === true && typeof entry.error === 'string' ? entry.error : null };
      }
    } catch { /* partial line */ }
  }
  return null;
}

export function hasUserEntryAfter(path: string, afterMs: number): boolean {
  const tail = readTail(path);
  if (tail === null) return false;
  for (const line of tail.split('\n')) {
    if (!line.includes('"type":"user"')) continue;
    try {
      const entry = JSON.parse(line);
      // Only a genuine prompt counts: tool results and injected meta notes are not the "繼續" we sent.
      if (entry.type === 'user' && entry.isMeta !== true && !isToolResult(entry) && !isTaskNotification(entry) && Date.parse(entry.timestamp) > afterMs) return true;
    } catch { /* partial line */ }
  }
  return false;
}
