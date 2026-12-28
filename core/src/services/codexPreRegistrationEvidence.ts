import { parseStrictCodexQuotaLine, type StrictQuotaEvidence } from './codexQuotaEvidence.js';

export type PreRegistrationEvidence =
  | { kind: 'none' }
  | { kind: 'unknown' }
  | { kind: 'candidate'; evidence: StrictQuotaEvidence; start: number; end: number };

/** Only complete, strictly parsed quota records can become pre-registration evidence. */
export function findUnresolvedPreRegistrationQuota(raw: Buffer, timezone: string, threadId?: string, withinDeadline:()=>boolean=()=>true): PreRegistrationEvidence {
  if (raw.length && raw.at(-1) !== 0x0a) return { kind: 'unknown' };
  let start = 0;
  let candidate: Extract<PreRegistrationEvidence, { kind: 'candidate' }> | null = null;
  let superseded = false;
  let candidateTurn: string | null = null;
  while (start < raw.length) {
    if(!withinDeadline())return {kind:'unknown'};
    const newline = raw.indexOf(0x0a, start);
    if (newline < 0) return { kind: 'unknown' };
    const end = newline + 1;
    const line = raw.subarray(start, end);
    let value: unknown;
    try { value = JSON.parse(line.toString('utf8')); } catch { return { kind: 'unknown' }; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'unknown' };
    const evidence = parseStrictCodexQuotaLine(line, timezone);
    const event=value as {type?:unknown;payload?:{type?:unknown;turn_id?:unknown;thread_id?:unknown;thread_settings?:unknown;item?:{type?:unknown}}};
    if (evidence) {
      candidate = { kind: 'candidate', evidence, start, end }; superseded = false;
      const turn=event.payload?.turn_id;
      candidateTurn=typeof turn==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(turn) ? turn : null;
    } else if (candidate) {
      const settings=event.payload?.type==='thread_settings_applied' && typeof event.payload.thread_id==='string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(event.payload.thread_id)
        && (threadId===undefined || event.payload.thread_id===threadId)
        && !!event.payload.thread_settings && typeof event.payload.thread_settings==='object' && !Array.isArray(event.payload.thread_settings);
      const bookkeeping=event.type==='event_msg' && (settings
        || (event.payload?.type==='item_completed' && candidateTurn!==null && event.payload.turn_id===candidateTurn && event.payload.item?.type==='CommandExecution'));
      if(!bookkeeping){candidate = null; superseded = true; candidateTurn=null;}
    }
    start = end;
  }
  return candidate ?? { kind: superseded ? 'unknown' : 'none' };
}
