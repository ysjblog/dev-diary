// Streams Codex transcripts, plain (.jsonl) or compressed by Codex (.jsonl.zst),
// and prints per file only the rows the token parser needs. One process handles
// the whole batch: a history holds thousands of files, so one process per file
// would be too slow. Decompression stays in memory. Files not reached within the time budget are
// simply not printed; the caller leaves them uncached and the next scan resumes.
import { createReadStream, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { Transform, pipeline } from 'node:stream';
import zlib from 'node:zlib';

const maxBytes = Number(process.argv[2]);
const budgetMs = Number(process.argv[3]);
if (![maxBytes, budgetMs].every((n) => Number.isSafeInteger(n) && n > 0)) process.exit(2);
const deadline = Date.now() + budgetMs;
const MAX_REPORTED_MALFORMED = 50;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
// Most lines are message content; for those only the timestamp matters.
const PLAIN_ROW = /^\{"timestamp":"([^"\\]+)",.*\}$/s;
const NEEDED = /"(?:usage|token_count|total_token_usage|last_token_usage|session_meta|turn_context|task_started)"/;
// Codex appends these to old transcripts, sometimes months later, without anyone using the session.
const SETTINGS_ROW = '"type":"thread_settings_applied"';
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
/** [input, cached, output, reasoning] as Codex reports them: cached is part of input, reasoning part of output. */
const vector = (usage) => (isObject(usage) ? [
  num(usage.input_tokens) + num(usage.prompt_tokens),
  num(usage.cached_input_tokens) + num(usage.cache_read_input_tokens),
  num(usage.output_tokens) + num(usage.completion_tokens),
  num(usage.reasoning_tokens) + num(usage.reasoning_output_tokens),
] : null);
const size = (v) => v[0] + v[2];
const signature = (event) => JSON.stringify([event.total, event.last]);
const REPLAY_GAP_MS = 2_000;

/**
 * How many leading usage events a fork copied from its parent. Row timestamps
 * cannot tell on their own: Codex also rewrites whole transcripts, own usage
 * included, with one timestamp. So the parent's events decide; only when none
 * match (parent gone or rewritten) does the burst written at creation count as
 * copied, up to the first turn that started after the fork was made.
 */
function inheritedCount(events, createdMs, parentEvents) {
  const known = new Set(parentEvents.map(signature));
  let count = 0;
  while (count < events.length && known.has(signature(events[count]))) count += 1;
  if (count > 0 || Number.isNaN(createdMs)) return count;
  let previous = createdMs;
  for (const event of events) {
    if (!(event.at - previous <= REPLAY_GAP_MS) || event.turnStartedMs > createdMs + 1_000) break;
    previous = event.at;
    count += 1;
  }
  return count;
}

/**
 * Usage this transcript added itself, from running totals that may carry in,
 * restart, or alternate: two totals can take turns in one transcript, and then
 * the growth since the previous row belongs to the other one.
 */
function ownUsage(events, inherited) {
  const sum = [0, 0, 0, 0];
  const seen = new Set();
  const written = new Set();
  let previous = null;
  events.forEach(({ total, last }, i) => {
    let added = last ?? total;
    if (total) {
      const continuesEarlierTotal = last && size(last) > 0 && String(total) !== String(previous)
        && seen.has(String(total.map((value, k) => value - last[k])));
      if (previous && size(total) >= size(previous) && !continuesEarlierTotal) added = total.map((value, k) => Math.max(0, value - previous[k]));
      // Going back to an earlier point writes that point's row again.
      const row = signature({ total, last });
      if (last && written.has(row)) added = null;
      written.add(row);
      previous = total;
      seen.add(String(total));
    }
    if (i >= inherited && added) added.forEach((value, k) => { sum[k] += value; });
  });
  return { input_tokens: sum[0], cached_input_tokens: sum[1], output_tokens: sum[2], reasoning_output_tokens: sum[3] };
}

async function summarize(path) {
  const context = [];
  const plainUsage = [];
  const events = [];
  let forkedFrom = null;
  let createdMs = NaN;
  let turnStartedMs = NaN;
  const malformed = [];
  let first = null;
  let last = null;
  let lastContext = '';
  let lineNumber = 0;
  let bytes = 0;
  let failure = null;
  const input = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      done(bytes > maxBytes ? new Error('over_size') : null, chunk);
    },
  });
  const stages = path.endsWith('.zst') ? [zlib.createZstdDecompress()] : [];
  pipeline([createReadStream(path), ...stages, input], () => {});
  input.setEncoding('utf8');
  const lines = createInterface({ input, crlfDelay: Infinity });
  input.on('error', (error) => { failure = error; lines.close(); });
  const seen = (ts) => {
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) return;
    if (!first || ts < first) first = ts;
    if (!last || ts > last) last = ts;
  };

  for await (const line of lines) {
    lineNumber += 1;
    if (!line.trim() || line.includes(SETTINGS_ROW)) continue;
    const plain = NEEDED.test(line) ? null : PLAIN_ROW.exec(line);
    if (plain) { seen(plain[1]); continue; }
    let row;
    try { row = JSON.parse(line); } catch {
      if (malformed.length < MAX_REPORTED_MALFORMED) malformed.push(lineNumber);
      continue;
    }
    if (!isObject(row)) continue;
    seen(row.timestamp);
    const payload = isObject(row.payload) ? row.payload : {};
    const item = isObject(row.item) ? row.item : {};
    const info = isObject(payload.info) ? payload.info : {};
    if (row.type === 'session_meta' && Number.isNaN(createdMs)) {
      createdMs = Date.parse(payload.timestamp ?? row.timestamp);
      if (typeof payload.forked_from_id === 'string') forkedFrom = payload.forked_from_id;
    }
    if (payload.type === 'task_started') turnStartedMs = num(payload.started_at) * 1000 || NaN;
    if (row.type === 'session_meta' || row.type === 'turn_context') {
      const kept = { type: row.type, payload: { id: payload.id, cwd: payload.cwd, model: payload.model, timestamp: payload.timestamp } };
      const text = JSON.stringify(kept);
      if (text !== lastContext) context.push(kept);
      lastContext = text;
    }
    if (payload.usage || item.usage) plainUsage.push({ payload: { usage: payload.usage }, item: { usage: item.usage } });
    const total = vector(info.total_token_usage);
    const lastUsage = vector(info.last_token_usage);
    if (total || lastUsage) events.push({ at: Date.parse(row.timestamp), turnStartedMs, total, last: lastUsage });
  }
  if (failure) throw failure;
  return { first, last, context, plainUsage, events, forkedFrom, createdMs, malformed };
}

const input = JSON.parse(readFileSync(0, 'utf8'));
const parentCache = new Map();
/** Usage events of the session a fork came from; transcript names end with the session id. */
async function parentOf(sessionId) {
  if (!parentCache.has(sessionId)) {
    const parent = { events: [], unreadable: false };
    for (const path of input.all.filter((candidate) => basename(candidate).replace(/\.jsonl(\.zst)?$/, '').endsWith(sessionId))) {
      try { parent.events.push(...(await summarize(path)).events); } catch { parent.unreadable = true; }
    }
    parentCache.set(sessionId, parent);
  }
  return parentCache.get(sessionId);
}

async function report(path) {
  const file = await summarize(path);
  const parent = file.forkedFrom ? await parentOf(file.forkedFrom) : null;
  const inherited = parent ? inheritedCount(file.events, file.createdMs, parent.events) : 0;
  // Running totals already include usage reported any other way.
  const usage = file.events.some((event) => event.total) ? [] : file.plainUsage;
  if (file.events.length > 0) usage.push({ payload: { usage: ownUsage(file.events, inherited) } });
  return { rows: [{ timestamp: file.first }, { timestamp: file.last }, ...file.context, ...usage], malformed: file.malformed, provisional: parent?.unreadable };
}

for (const path of input.pending) {
  if (Date.now() >= deadline) break;
  let result;
  try { result = await report(path); } catch { result = { failed: true }; }
  process.stdout.write(`${JSON.stringify({ path, ...result })}\n`);
}
