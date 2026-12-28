// Streams one Claude Code JSONL transcript line by line and prints a compact
// per-session usage summary. Runs in a child process (like boundedFileReadWorker)
// so a hung or huge file cannot block Core, but unlike a whole-file read it has
// no small size ceiling: long-lived Claude sessions routinely exceed 16 MB.
import { createReadStream, statSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';

const MAX_REPORTED_MALFORMED = 50;
const path = process.argv[2];
const maxBytes = Number(process.argv[3]);
if (!path || !Number.isSafeInteger(maxBytes) || maxBytes < 1) process.exit(2);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const stringValue = (value) => (typeof value === 'string' && value.trim() ? value : null);
const numberValue = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

try {
  if (!statSync(path).isFile() || statSync(path).size > maxBytes) process.exit(3);
} catch {
  process.exit(4);
}

const fallbackId = basename(path).replace(/\.jsonl$/i, '');
const sessions = new Map();
const malformed = [];
let malformedCount = 0;
let lineNumber = 0;

try {
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    lineNumber += 1;
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      malformedCount += 1;
      if (malformed.length < MAX_REPORTED_MALFORMED) malformed.push(lineNumber);
      continue;
    }
    if (!isObject(row)) continue;
    const sessionId = stringValue(row.sessionId) ?? fallbackId;
    let entry = sessions.get(sessionId);
    if (!entry) {
      entry = { sessionId, cwd: null, model: 'unknown', start_time: null, end_time: null, responses: [], byId: new Map() };
      sessions.set(sessionId, entry);
    }
    const cwd = stringValue(row.cwd);
    // Keep the launch folder: Claude files the transcript under the folder the
    // session started in, and a later `cd` must not move it to another project.
    if (cwd && !entry.cwd) entry.cwd = cwd;
    const ts = stringValue(row.timestamp);
    if (ts && !Number.isNaN(Date.parse(ts))) {
      if (!entry.start_time || ts < entry.start_time) entry.start_time = ts;
      if (!entry.end_time || ts > entry.end_time) entry.end_time = ts;
    }
    const message = isObject(row.message) ? row.message : null;
    const usage = message && isObject(message.usage) ? message.usage : null;
    const model = message ? stringValue(message.model) : null;
    if (model) entry.model = model;
    if (!usage) continue;
    // Claude Code writes one row per content block and repeats the whole response's
    // usage on each, so a response is kept once with the largest value of each field.
    const id = stringValue(message.id);
    const values = [
      numberValue(usage.input_tokens),
      numberValue(usage.cache_creation_input_tokens) + numberValue(usage.cache_read_input_tokens),
      numberValue(usage.output_tokens),
      numberValue(usage.reasoning_tokens),
    ];
    const known = id ? entry.byId.get(id) : undefined;
    if (known) {
      values.forEach((value, i) => { known[i + 1] = Math.max(known[i + 1], value); });
      continue;
    }
    const response = [id, ...values];
    entry.responses.push(response);
    if (id) entry.byId.set(id, response);
  }
} catch {
  process.exit(4);
}

process.stdout.write(JSON.stringify({ sessions: Array.from(sessions.values(), ({ byId, ...entry }) => entry), malformed, malformedCount }));
