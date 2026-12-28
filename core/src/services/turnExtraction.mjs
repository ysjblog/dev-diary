import { fileURLToPath } from 'node:url';
import { createReadStream, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline, Transform } from 'node:stream';
import * as zlib from 'node:zlib';
import { maskConversationText } from './maskConversationText.mjs';
import { NO_COVERAGE, lineState, testCoverage } from './testCoverage.mjs';
import { fileKey, locateFile } from './repoIdentity.mjs';
const hash = (s) => createHash('sha256').update(s).digest('hex');
const str = (v) => typeof v === 'string' && v.trim() ? v : null;
const masked = (v, max) => {
  try {
    const r = maskConversationText(v);
    return r.ok ? r.value.slice(0, max) : null;
  }
  catch {
    return null;
  }
};
const content = (value) => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(x => ['text', 'input_text', 'output_text'].includes(x?.type)).map(x => x.text ?? '').join('\n') : '';
const human = (text) => Boolean(text.trim()) && !/^\s*(?:<command-name>|<local-command-|<system-reminder>|<environment_context>|<task-notification>|<side-sessions-event|<ci-monitor-event|<scheduled-task|<cross-session-message|<bash-input|<bash-stdout|<bash-stderr|<command-message|<command-args|The user hasn't heard from you|\[Request interrupted by user|# AGENTS\.md|# (?:User|AGENTS\.md) instructions)/i.test(text) && !(text.includes('SAFETY_CONSTRAINTS:') && text.includes('STRUCTURED_DATA'));
const addUnique = (arr, value) => {
  const m = str(value) && masked(value, 200);
  if (m && !arr.includes(m)) arr.push(m);
};
const timestamp = (v) => str(v) && !Number.isNaN(Date.parse(v)) ? v : null;
function newTurn(session, key, at, text, branch) {
  const safe = masked(text, 1200);
  return {
    session_id: session,
    turn_key: key,
    origin_key: hash(`${session}\0${key}`),
    started_at: at,
    ended_at: null,
    request_text: safe ?? '',
    reply_text: null,
    text_state: safe === null ? 'masking_failed' : 'ok',
    finished: false,
    models: [],
    efforts: [],
    branch: branch ? masked(branch, 200) : null,
    commit_attempts: [],
    edit_state: 'known',
    code_edited_at: null,
    code_edited_known_at: null,
    // Code files edited by a file tool: a hash of repository and relative path with the
    // latest edit time. Null once any code edit could not be placed in a repository.
    edited_files: {},
    test_runs: [],
    change_ids: [],
  };
}
function reply(turn, text, at) {
  if (!text)
    return;
  const safe = masked(text, 2000);
  if (safe === null) {
    turn.text_state = 'masking_failed';
    turn.reply_text = null;
  }
  else
    turn.reply_text = safe;
  turn.finished = true;
  turn.ended_at = at;
}
function uncertain(turn, state) {
  if (state === 'unknown' || turn.edit_state === 'known')
    turn.edit_state = state;
}
function edited(turn, file, at, cwd) {
  if (!str(file)) {
    uncertain(turn, 'unknown');
    turn.edited_files = null;
    return;
  }
  const p = file.replaceAll('\\', '/');
  const match = p.match(/(?:^|\/)openspec\/changes\/([^/]+)\//);
  if (match && match[1] !== 'archive')
    addUnique(turn.change_ids, match[1]);
  if (/(?:^|\/)(?:docs|openspec)\//i.test(p) || /\.(?:md|mdx|txt|rst)$/i.test(p))
    return;
  if (!at) {
    uncertain(turn, 'unknown');
    turn.edited_files = null;
    return;
  }
  if (turn.edited_files) {
    const place = locateFile(p, cwd);
    // A path is hashed only when masking would leave it unchanged.
    if (!place || masked(place.path, 4096) !== place.path) turn.edited_files = null;
    else {
      const key = fileKey(place.identity, place.path);
      if (!turn.edited_files[key] || at > turn.edited_files[key]) turn.edited_files[key] = at;
    }
  }
  if (!turn.code_edited_at || at > turn.code_edited_at)
    turn.code_edited_at = at;
  // A file tool named the file, so this edit is certain, unlike a shell guess.
  if (!turn.code_edited_known_at || at > turn.code_edited_known_at)
    turn.code_edited_known_at = at;
}
function summary(output) {
  const text = (typeof output === 'string' ? output : content(output)).replace(/\x1b\[[\d;]*m/g, '');
  let passed = 0, failed = 0, found = false;
  const patterns = [/(\d+)\s+passed\b/gi, /(?:^|\n)\s*PASS\s+\d+\s+tests?\b/gi, /Executed\s+(\d+)\s+tests?,\s+with\s+(\d+)\s+failures?/gi, /test result:\s*ok\.\s*(\d+)\s+passed/gi, /(?:#|ℹ) pass\s+(\d+)/gi];
  for (const re of patterns)
    for (const m of text.matchAll(re)) {
      found = true;
      passed = Math.max(passed, Math.max(0, Number(m[1] ?? 0) - Number(m[2] ?? 0)));
      if (m[2])
        failed = Math.max(failed, Number(m[2]));
    }
  for (const m of text.matchAll(/(?:\b(\d+)\s+failed\b|\b(\d+)\s+failures?\b|(?:#|ℹ) fail\s+(\d+))/gi))
    failed = Math.max(failed, Number(m[1] ?? m[2] ?? m[3] ?? 1));
  // unittest prints the total, then OK on its own line. Skipped tests did not pass.
  for (const m of text.matchAll(/(?:^|\n)Ran (\d+) tests? in [^\r\n]*\s*\n\s*OK\b(?:[ \t]*\(([^)\n]*)\))?/g)) {
    found = true;
    passed = Math.max(passed, Number(m[1]) - Number(/\bskipped=(\d+)/.exec(m[2] ?? '')?.[1] ?? 0));
  }
  // pytest and vitest count errors outside a test separately from failures.
  if (/\b\d+ passed\b[^\n]{0,80}\b[1-9]\d* errors?\b|(?:^|\n)\s*Errors\s+[1-9]\d* errors?\b/.test(text) || /\bFAIL(?:ED)?\b/.test(text))
    failed = Math.max(failed, 1);
  return { outcome: failed ? 'failed' : found && passed > 0 ? 'passed' : 'inconclusive', passed_count: found ? passed : null };
}
// This scanner is deliberately separate from the conservative safety classifier below.
function commitSubjects(source) {
  const commands = [];
  let words = [], word = '', active = false, quote = '', pending = [], expecting = false;
  const endWord = () => {
    if (!active) return;
    if (expecting) {
      pending.push({ delimiter: word, strip: expecting === 'strip', command: words });
      expecting = false;
    }
    else words.push(word);
    word = ''; active = false;
  };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (c === '\\' && quote !== "'") {
      if (source[i + 1] === '\n') { i += 2; continue; }
      if (i + 1 < source.length) { word += source[i + 1]; active = true; i += 2; continue; }
    }
    if (quote) {
      if (c === quote) { quote = ''; i++; continue; }
    }
    else {
      if (c === "'" || c === '"') { quote = c; active = true; i++; continue; }
      if (c === '#' && !active) { while (i < source.length && source[i] !== '\n') i++; continue; }
      if (c === '<' && source[i + 1] === '<' && source[i + 2] === '<') { endWord(); i += 3; continue; }
      if (c === '<' && source[i + 1] === '<' && source[i + 2] !== '<') {
        endWord(); i += 2; expecting = source[i] === '-' ? 'strip' : true; if (source[i] === '-') i++; continue;
      }
      if (c === '\n' || c === ';' || c === '|' || c === '&') {
        endCommand(); i++;
        if (c === '\n' && pending.length) {
          for (const doc of pending) {
            let first = null;
            while (i < source.length) {
              let end = source.indexOf('\n', i); if (end < 0) end = source.length;
              let line = source.slice(i, end); if (doc.strip) line = line.replace(/^\t+/, '');
              i = end < source.length ? end + 1 : end;
              if (line === doc.delimiter) break;
              if (first === null && line.trim()) first = line;
            }
            doc.command.heredoc = first;
          }
          pending = [];
        }
        continue;
      }
      if (/\s/.test(c)) { endWord(); i++; continue; }
    }
    // Preserve the supported quoted $(cat <<EOF ... EOF) message without
    // treating its body as shell commands.
    if (c === '$' && source[i + 1] === '(' && quote !== "'") {
      const start = i;
      let depth = 1, innerQuote = '', escaped = false;
      i += 2;
      while (i < source.length && depth) {
        const ch = source[i++];
        if (escaped) { escaped = false; continue; }
        if (ch === '\\' && innerQuote !== "'") { escaped = true; continue; }
        if (innerQuote) { if (ch === innerQuote) innerQuote = ''; continue; }
        if (ch === "'" || ch === '"') { innerQuote = ch; continue; }
        if (ch === '(') depth++;
        if (ch === ')') depth--;
      }
      const sub = source.slice(start, i);
      const match = /^\$\(cat[ \t]+<<-?[ \t]*['"]?([A-Za-z_][A-Za-z_0-9]*)['"]?[ \t]*\r?\n([^\n]*)/.exec(sub);
      word += match ? match[2] : sub; active = true; continue;
    }
    word += c; active = true; i++;
  }
  endCommand();
  const subjects = [];
  for (const args of commands) {
    if (args[0] !== 'git') continue;
    let i = 1;
    while (i < args.length && args[i] !== 'commit') {
      const arg = args[i++];
      if (arg === '-c' || arg === '-C' || arg === '--git-dir' || arg === '--work-tree' || arg === '--namespace' || arg === '--config-env') i++;
      else if (!arg.startsWith('-')) break;
    }
    if (args[i++] !== 'commit') continue;
    let subject = null, stdin = false;
    for (; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--') break;
      if (arg === '--message' || /^-[a-zA-Z]*m$/.test(arg)) { if (subject === null) subject = args[i + 1] ?? null; i++; }
      else if (arg.startsWith('--message=')) { if (subject === null) subject = arg.slice(10); }
      else if (arg === '-F' || arg === '--file') { if (args[++i] === '-') stdin = true; }
      else if (arg === '--file=-' || arg === '-F-') stdin = true;
    }
    if (subject === null && stdin) subject = args.heredoc ?? null;
    if (subject !== null) subjects.push(subject.split('\n', 1)[0]);
  }
  return subjects;
}
// A quoted-delimiter heredoc used only as a git commit message is literal data.
// Replace just that message so the rest of the command is judged as usual;
// subjects are still read from the original text. Anything else is untouched.
const COMMIT_HEAD = String.raw`git\s+(?:(?:-C\s+(?:"[^"$\`\\]*"|'[^']*'|[^\s$\`'"\\;&|<>()]+)|-c\s+user\.(?:name|email)=[^\s$\`'"\\;&|<>()]+)\s+)*commit(?:\s+(?:-[a-zA-Z]+|--no-verify|--signoff))*`;
const COMMIT_MESSAGE = new RegExp(String.raw`(${COMMIT_HEAD}\s+(?:-m|-am|--message)\s+)"\$\(cat <<'([a-zA-Z_]\w*)'\n|(${COMMIT_HEAD}\s+-F\s+-\s+)<<'([a-zA-Z_]\w*)'\n`, 'g');
function literalCommitMessages(source) {
  let out = '', last = 0, m;
  COMMIT_MESSAGE.lastIndex = 0;
  while ((m = COMMIT_MESSAGE.exec(source))) {
    // Only at the start of a line, or after plain `cd <literal>` / `git add <paths>` steps joined by &&.
    const before = source.slice(source.lastIndexOf('\n', m.index - 1) + 1, m.index);
    if (!/^(?:\s*(?:cd\s+(?:"[^"$`\\]*"|'[^']*'|[\w./@:+=-]+)|git\s+add(?:\s+[\w./@:+=-]+)+)\s*&&\s*)*$/.test(before)) continue;
    const tag = m[2] || m[4], viaSubstitution = Boolean(m[2]);
    const lines = source.slice(m.index + m[0].length).split('\n');
    let used = 0, closed = false;
    for (const line of lines) { used += line.length + 1; if (line === tag) { closed = true; break; } }
    if (!closed) continue;
    let end = m.index + m[0].length + used;
    if (viaSubstitution) {
      if (source.slice(end, end + 2) !== ')"') continue;
      end += 2;
    }
    out += source.slice(last, m.index) + (m[1] || m[3]) + (viaSubstitution ? '"x"' : source[end - 1] === '\n' ? 'x\n' : 'x');
    last = end;
    COMMIT_MESSAGE.lastIndex = end;
  }
  return out + source.slice(last);
}
function shellParts(source) {
  const parts = [];
  let part = '', quote = '', unsafe = false;
  const end = () => { if (part.trim()) parts.push(part); else unsafe = true; part = ''; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\' && source[i + 1] === '\n' && quote !== "'") { part += ' '; i++; continue; }
    if (quote) {
      part += c;
      if (c === quote) quote = '';
      else if (c === '`' || (c === '$' && (quote === '"' || source[i + 1] === '(' || source[i + 1] === '{')) || (quote === '"' && c === '\\')) unsafe = true;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; part += c; continue; }
    if (c === '#' && (i === 0 || /[\s;|&]/.test(source[i - 1]))) {
      while (i + 1 < source.length && source[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '$' || c === '`' || c === '\\' || c === '\r') { unsafe = true; part += c; continue; }
    // A literal cat heredoc writes data, not commands. Keep the write
    // conservative, and do not apply this exception to executable stdin.
    if (c === '\n') {
      const doc = /^cat[ \t]+>{1,2}[ \t]*[\w./-]+[ \t]+<<'([a-zA-Z_]\w*)'[ \t]*$/.exec(part.trim());
      if (doc) {
        const marker = '\n' + doc[1];
        let end = source.indexOf(marker, i);
        while (end >= 0 && source[end + marker.length] && source[end + marker.length] !== '\n')
          end = source.indexOf(marker, end + marker.length);
        if (end >= 0) i = end + marker.length - 1;
      }
    }
    if (c === '<' || c === '>') { unsafe = true; part += c; continue; }
    if (c === '\n' || c === ';' || c === '|' || c === '&') {
      if (c === '&' && source[i + 1] !== '&') { unsafe = true; part += c; continue; }
      if (part.trim()) end();
      else if (c !== '\n') unsafe = true;
      if ((c === '&' || c === '|') && source[i + 1] === c) i++;
      continue;
    }
    part += c;
  }
  if (part.trim()) end();
  if (quote) unsafe = true;
  return { parts, unsafe };
}
// Codex records CommandExecution.cwd as a local file URI on newer clients.
// Decode once, before the existing project-root and masking checks. Never infer
// a fallback directory when the command supplied an invalid one.
function codexDirectory(cwd) {
  if (!str(cwd) || !cwd.startsWith('file:')) return cwd;
  if (!/^file:\/\/\/(?!\/)/.test(cwd) || /[?#\\\x00-\x1f]/.test(cwd)) return null;
  try {
    const path = fileURLToPath(cwd);
    return /[\x00-\x1f]/.test(path) ? null : path;
  } catch { return null; }
}
const COMMIT_PART = /^git\s+(?:(?:-C\s+(?:"[^"$`\\]*"|'[^']*'|[^\s]+)|-c\s+user\.(?:name|email)=[^\s]+)\s+)*commit(?=\s|$)(?!.*--dry-run)/;
function commitPart(part) { return COMMIT_PART.test(part); }
// Variables set only for this command. Command substitution is not accepted.
const ENV_PREFIX = /^(?:[A-Za-z_]\w*=(?:"[^"`(]*"|'[^']*'|[^\s"'`()])*\s+)+/;
// A leading directory (quoted when it has spaces) in front of the program name.
const PROGRAM_PATH = /^(?:"[^"$`]*\/([^"\/\s]+)"|'[^']*\/([^'\/\s]+)'|[^\s"'`$()=]*\/([^\s"'\/]+))(?=\s|$)/;
const TEST_COMMAND = /^(?:npx\s+)?(?:vitest|jest|pytest)\b(?![./-])|^(?:python[\d.]*\s+-m\s+(?:pytest|unittest)\b|npm\s+(?:test|run\s+test(?:\s|$))|(?:pnpm|yarn)\s+(?:run\s+)?test\b|cargo\s+test\b|go\s+test\b|swift\s+test\b|node\s+--test\b|node\s+(?:"[^"$`]*\/|[^\s"'`$]*\/)?vitest\.mjs"?(?:\s|$)|xcodebuild\s+test\b)/;
function isTest(command) {
  return TEST_COMMAND.test(command.replace(ENV_PREFIX, '').replace(PROGRAM_PATH, (_, a, b, c) => a ?? b ?? c));
}
// `(cd core && npm test)` is split into parts, so each part can hold one side of
// the parentheses. Return the bare command and how many subshells open and close.
function subshell(part) {
  const opens = /^(?:\(\s*)*/.exec(part)[0];
  let bare = part.slice(opens.length);
  const open = opens.replace(/\s/g, '').length;
  const plain = bare.replace(/"[^"]*"|'[^']*'/g, '');
  const extra = (plain.match(/\)/g) ?? []).length - (plain.match(/\(/g) ?? []).length;
  let close = 0;
  while (close < extra && /\)\s*$/.test(bare)) { bare = bare.replace(/\s*\)\s*$/, ''); close++; }
  return { bare, open, close };
}
// True when both directories belong to one main checkout: the same closest root,
// whose .git is a folder, and no worktree folder in between that the list of roots
// may not know. Claude may keep recording the main checkout's branch while it works
// in a linked worktree, so a branch recorded there is not trusted.
const mainCheckouts = new Map();
function isMainCheckout(root) {
  if (!mainCheckouts.has(root)) {
    let main = false;
    try { main = statSync(join(root, '.git')).isDirectory(); } catch {}
    mainCheckouts.set(root, main);
  }
  return mainCheckouts.get(root);
}
function sameCheckout(from, to, roots) {
  if (!from || !to) return false;
  const closest = dir => roots.filter(isAbsolute).map(root => resolve(root)).filter(root => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep)).sort((a, b) => b.length - a.length)[0];
  const root = closest(from);
  return !!root && root === closest(to) && isMainCheckout(root) && !/(?:^|\/)\.?worktrees?(?:\/|$)/.test(relative(root, from) + '/' + relative(from, to));
}
function commandEvidence(turn, raw, cwd, output, at, roots, executionFailed = false, reportedError = false, branch = null) {
  const command = Array.isArray(raw) ? (raw.length >= 3 && /(?:^|\/)(?:ba|z|fi)?sh$/.test(raw[0]) && /^-[a-z]*c$/.test(raw[1]) ? raw[2] : raw.join(' ')) : raw;
  if (!str(command)) {
    turn.edit_state = 'unknown';
    return;
  }
  for (const message of commitSubjects(command)) {
    const subject = masked(message, 1000);
    if (subject)
      turn.commit_attempts.push({ subject, at });
  }
  // Accept a single literal inspection only. Do not strip prefixes from compound commands.
  if (/^git -C (?:[A-Za-z0-9_./-]+|"[A-Za-z0-9_./ -]+"|'[A-Za-z0-9_./ -]+') status(?: --short| --porcelain)?$/.test(command))
    return;
  const line = literalCommitMessages(command);
  const parsed = shellParts(line);
  const parts = parsed.parts;
  let unsafe = parsed.unsafe || !parts.length;
  let workingDir = str(cwd) && isAbsolute(cwd) ? resolve(cwd) : null;
  const outer = [];
  const testCount = parts.filter(p => isTest(subshell(p.trim()).bare)).length;
  const startDir = workingDir;
  // The recorded branch no longer holds once the same line switches it.
  const runBranch = str(branch) && branch !== 'HEAD' && !/\b(?:git|gh)\b[^;&|\n]*\s(?:checkout|switch|worktree|stash|rebase|bisect|reset|merge|pull|cherry-pick)\b/.test(line) ? masked(branch, 200) : null;
  const state = testCount ? lineState(line, isTest, commitPart) : 'unknown';
  for (const part of parts) {
    const p = part.trim();
    const { bare, open, close } = subshell(p);
    for (let i = 0; i < open; i++) outer.push(workingDir);
    const test = isTest(bare);
    const cd = bare.match(/^cd\s+(?:([A-Za-z0-9_./-]+)|'([^']+)'|"([^"$`\\]+)")\s*$/);
    const cdPath = cd && (cd[1] || cd[2] || cd[3]);
    const literalCd = cdPath && cdPath !== '-' && !cdPath.startsWith('~');
    if (/^cd(?:\s|$)/.test(bare))
      workingDir = literalCd && workingDir ? resolve(workingDir, cdPath) : null;
    const commit = commitPart(p);
    const read = /^(?:git\s+(?:status|diff|log|show|rev-parse|ls-files|add)(?:\s|$)|git\s+branch\s*(?:$|--list(?:\s|$))|(?:pwd|ls|cat|head|tail|wc|echo|printf|true|false|grep|rg)(?:\s|$))/.test(p) && !/(?:^|\s)--(?:output|exec|upload-pack|ext-diff|paginate|config|pre)(?:=|\s|$)/.test(p);
    if (!test && !commit && !read && !literalCd)
      unsafe = true;
    if (test) {
      let commandHash = null, place = null;
      // A variable in the prefix may hold another value next time.
      const changing = ENV_PREFIX.exec(bare)?.[0].includes('$');
      if (workingDir)
        for (const root of roots) {
          if (!isAbsolute(root))
            continue;
          const rel = relative(resolve(root), workingDir);
          if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
            continue;
          // An optionally quoted simple filter is the same argv. Do not
          // normalize shell expansions, paths, redirections or argument order.
          const literal = bare.replace(/^([\w .\/-]+ -t )(['"])([a-zA-Z0-9_]+)\2(?=\s|$)/, '$1$3');
          const relativeCommand = literal.split(root.endsWith(sep) ? root : root + sep).join('');
          const relativeForm = `${rel || '.'}\0${relativeCommand}`;
          if (masked(relativeForm, relativeForm.length) === relativeForm)
            commandHash = changing ? null : hash(relativeForm);
          place = rel || '.';
          break;
        }
      const result = summary(output);
      if ((testCount > 1 || executionFailed) && result.outcome === 'passed')
        result.outcome = 'inconclusive';
      const coverage = place !== null && state !== 'unknown'
        ? testCoverage(bare, place, workingDir, typeof output === 'string' ? output : content(output), state === 'plain' && !reportedError && !!at && result.outcome === 'passed')
        : NO_COVERAGE;
      turn.test_runs.push({ command_hash: commandHash, ...coverage, ...result, ended_at: at, run_branch: sameCheckout(startDir, workingDir, roots) ? runBranch : null });
    }
    // A directory change inside parentheses ends with them.
    for (let i = 0; i < close && outer.length; i++) workingDir = outer.pop();
  }
  // Whatever else shares a shell line with a plain `git commit` (add, push, log,
  // cleanup) is the tail of committing, not new work. A commit part whose own
  // text can expand into code (`$`, backtick, backslash, an unquoted heredoc) does not qualify.
  const commitLine = parts.some(part => commitPart(part.trim())) && !parts.some(part => commitPart(part.trim()) && /[$`\\]|<</.test(part));
  if (unsafe && !commitLine) {
    if (!at)
      uncertain(turn, 'unknown');
    else {
      uncertain(turn, 'possible');
      if (!turn.code_edited_at || at > turn.code_edited_at)
        turn.code_edited_at = at;
    }
  }
}
const MAX_INPUT = 1024 ** 3;
// Codex compresses older transcripts. Decompress in memory only, and apply the
// size limit to the decompressed bytes. Errors are kept for the caller, because
// readline would otherwise wait for more input.
function transcriptLines(path) {
  const state = { error: null };
  const source = createReadStream(path);
  let input = source;
  if (path.endsWith('.zst')) {
    let size = 0;
    input = new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        done(size > MAX_INPUT ? new Error('over_size') : null, chunk);
      },
    });
    pipeline(source, zlib.createZstdDecompress(), input, () => {});
  }
  input.setEncoding('utf8');
  const lines = createInterface({ input, crlfDelay: Infinity });
  input.on('error', (error) => { state.error = error; lines.close(); });
  return { lines, state };
}
export async function runWorker(kind) {
  const [path, limitArg, since, rootsArg] = process.argv.slice(2);
  const limit = Number(limitArg);
  let roots;
  try {
    roots = JSON.parse(rootsArg);
  }
  catch {
    process.stderr.write('invalid_arguments');
    process.exitCode = 2;
    return;
  }
  if (!path || !Number.isSafeInteger(limit) || limit < 1 || !timestamp(since) || !Array.isArray(roots) || roots.some(x => typeof x !== 'string')) {
    process.stderr.write('invalid_arguments');
    process.exitCode = 2;
    return;
  }
  try {
    const stat = statSync(path);
    if (!stat.isFile())
      throw new Error();
    if (stat.size > MAX_INPUT) {
      process.stderr.write('over_size');
      process.exitCode = 3;
      return;
    }
  }
  catch {
    process.stderr.write('unreadable');
    process.exitCode = 4;
    return;
  }
  const sessions = new Map(), turns = [], current = new Map(), pending = new Map(), seenUsers = new Map(), codexEvidence = new Map();
  let malformed = 0, position = 0, codexSession = null, subagent = false, context = {};
  // Folder where each Claude conversation began; its recorded branch belongs there.
  const firstCwd = new Map();
  const session = (id, at) => {
    if (!id)
      return null;
    if (!sessions.has(id))
      sessions.set(id, { session_id: id, title: null, first_at: at, last_at: at });
    const s = sessions.get(id);
    if (at && (!s.first_at || at < s.first_at))
      s.first_at = at;
    if (at && (!s.last_at || at > s.last_at))
      s.last_at = at;
    return s;
  };
  const begin = (id, key, at, text, branch, source, turnId, containedId = id) => {
    text = text.replace(/^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)+\s*/i, '').trim();
    if (!id || !at || !human(text))
      return;
    const dedupKey = source && turnId ? JSON.stringify([id, turnId, text]) : null;
    const previous = dedupKey && seenUsers.get(dedupKey);
    if (previous && previous.source !== source)
      return previous.turn;
    const t = newTurn(id, key || hash(`${id}\0${position}\0${at}`), at, text, branch);
    t.contained_session_id = containedId;
    turns.push(t);
    current.set(id, t);
    if (dedupKey)
      seenUsers.set(dedupKey, { source, turn: t });
    return t;
  };
  try {
    const { lines, state } = transcriptLines(path);
    for await (const line of lines) {
      position++;
      if (!line.trim())
        continue;
      let row;
      try {
        row = JSON.parse(line);
      }
      catch {
        malformed++;
        continue;
      }
      if (!row || typeof row !== 'object') {
        malformed++;
        continue;
      }
      const at = timestamp(row.timestamp);
      if (kind === 'claude') {
        const id = str(row.forkedFrom?.sessionId) ?? str(row.sessionId);
        const containedId = str(row.sessionId) ?? id;
        const s = session(id, at);
        session(containedId, at);
        if (id && str(row.cwd) && !firstCwd.has(id))
          firstCwd.set(id, row.cwd);
        if (!s || row.isSidechain)
          continue;
        if (row.type === 'custom-title') {
          const title = str(row.customTitle) ?? str(row.title);
          if (title)
            s.title = masked(title, 120);
          continue;
        }
        const t = current.get(id), msg = row.message ?? {}, blocks = Array.isArray(msg.content) ? msg.content : [];
        if (row.type === 'user' && msg.role === 'user' && !row.isMeta && !row.isCompactSummary && !row.isVisibleInTranscriptOnly && !row.toolUseResult && (!row.origin?.kind || row.origin.kind === 'human') && row.promptSource !== 'system' && !blocks.some(x => x.type === 'tool_result'))
          begin(id, str(row.forkedFrom?.messageUuid) ?? str(row.uuid), at, content(msg.content), row.gitBranch, undefined, undefined, containedId);
        else if (row.type === 'assistant' && t) {
          addUnique(t.models, msg.model);
          addUnique(t.efforts, row.effort);
          if (['end_turn', 'stop_sequence'].includes(msg.stop_reason))
            reply(t, content(msg.content), at);
          for (const block of blocks)
            if (block.type === 'tool_use') {
              if (['Edit', 'Write', 'NotebookEdit'].includes(block.name))
                edited(t, block.input?.file_path ?? block.input?.notebook_path, at, row.cwd);
              if (block.name === 'Bash')
                pending.set(block.id, { turn: t, command: block.input?.command, cwd: row.cwd, branch: sameCheckout(firstCwd.get(id) ?? row.cwd, row.cwd, roots) ? row.gitBranch : null, background: block.input?.run_in_background === true });
              if (['Agent', 'Task', 'Workflow'].includes(block.name))
                pending.set(block.id, { turn: t, delegated: true });
            }
        }
        else if (row.type === 'user')
          for (const block of blocks)
            if (block.type === 'tool_result' && pending.has(block.tool_use_id)) {
              const p = pending.get(block.tool_use_id);
              if (p.delegated) {
                uncertain(p.turn, at ? 'possible' : 'unknown');
                if (at && (!p.turn.code_edited_at || at > p.turn.code_edited_at))
                  p.turn.code_edited_at = at;
              }
              else {
                const before = p.turn.test_runs.length;
                commandEvidence(p.turn, p.command, p.cwd, block.content, p.background ? null : at, roots, false, block.is_error === true, p.branch === row.gitBranch ? p.branch : null);
                if (p.background && p.turn.test_runs.length > before) {
                  uncertain(p.turn, 'unknown');
                  for (const run of p.turn.test_runs.slice(before))
                    run.outcome = 'inconclusive';
                }
              }
              pending.delete(block.tool_use_id);
            }
      }
      else {
        const p = row.payload ?? {};
        if (row.type === 'session_meta') {
          codexSession = str(p.id);
          // `codex exec` is run by schedules and by other agents, not typed by a person.
          subagent = p.originator === 'Claude Code' || p.source === 'exec' || /sub.?agent|automation/i.test(JSON.stringify([p.source, p.thread_source]));
          context = { cwd: p.cwd, branch: p.git?.branch };
          session(codexSession, at);
          continue;
        }
        const id = codexSession;
        if (!id || subagent)
          continue;
        session(id, at);
        let t = current.get(id);
        if (row.type === 'turn_context') {
          context = { ...context, ...p };
          if (t && p.turn_id && t.turn_key === p.turn_id) {
            addUnique(t.models, p.model);
            addUnique(t.efforts, p.effort);
          }
          continue;
        }
        if (row.type === 'event_msg' && p.type === 'task_started') {
          context.turn_id = str(p.turn_id);
          continue;
        }
        if (row.type === 'event_msg' && p.type === 'item_completed') {
          const item = p.item ?? {};
          if (item.type === 'UserMessage') {
            t = begin(id, str(item.id) ?? str(context.turn_id), at, content(item.content ?? item.message ?? item.text), context.branch, 'item', str(context.turn_id));
            if (t) {
              addUnique(t.models, context.model);
              addUnique(t.efforts, context.effort);
            }
          }
          else if (t && item.type === 'CommandExecution') {
            codexEvidence.set(t, true);
            const finished = item.status === 'completed' || item.exit_code != null;
            const failed = !finished || (item.exit_code != null && item.exit_code !== 0) ||
              (item.status != null && item.status !== 'completed');
            commandEvidence(t, item.command, codexDirectory(item.cwd ?? context.cwd), item.aggregated_output,
              finished ? at : null, roots, failed);
          }
          else if (t && item.type === 'FileChange') {
            codexEvidence.set(t, true);
            for (const file of Object.keys(item.changes ?? {}))
              edited(t, file, at, codexDirectory(item.cwd ?? context.cwd));
          }
          else if (t && item.type === 'AgentMessage' && item.phase === 'final_answer')
            reply(t, content(item.content ?? item.text), at);
        }
        else if (t && row.type === 'event_msg' && p.type === 'task_complete' && str(p.last_agent_message))
          reply(t, p.last_agent_message, at);
        else if (t && row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type) && ['exec', 'shell', 'shell_command', 'exec_command', 'local_shell', 'apply_patch'].includes(p.name)) {
          if (!codexEvidence.has(t))
            codexEvidence.set(t, false);
        }
        else if (row.type === 'response_item' && p.type === 'message') {
          if (p.role === 'assistant' && p.phase === 'final_answer' && t)
            reply(t, content(p.content), at);
          else if (p.role === 'user') {
            const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
            const request = Array.isArray(kinds) ? content(Array.isArray(p.content) ? p.content.filter((_, i) => kinds[i] === 'user.text') : []) : content(p.content);
            const created = begin(id, str(p.id) ?? str(p.internal_chat_message_metadata_passthrough?.turn_id) ?? str(context.turn_id), at, request, context.branch, 'response', str(p.internal_chat_message_metadata_passthrough?.turn_id) ?? str(context.turn_id));
            if (created) {
              addUnique(created.models, context.model);
              addUnique(created.efforts, context.effort);
            }
          }
        }
      }
    }
    if (state.error) throw state.error;
  }
  catch (error) {
    const overSize = error?.message === 'over_size';
    process.stderr.write(overSize ? 'over_size' : 'unreadable');
    process.exitCode = overSize ? 3 : 4;
    return;
  }
  for (const p of pending.values()) {
    if (p.delegated)
      uncertain(p.turn, 'unknown');
    else
      commandEvidence(p.turn, p.command, p.cwd, '', null, roots);
  }
  for (const [turn, hasEvidence] of codexEvidence)
    if (!hasEvidence)
      uncertain(turn, 'unknown');
  const eligible = turns.filter(t => Date.parse(t.started_at) >= Date.parse(since) || (t.ended_at && Date.parse(t.ended_at) >= Date.parse(since))).reverse().sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const result = { sessions: [...sessions.values()], turns: [], malformed_count: malformed, partial: false };
  for (const t of eligible) {
    result.turns.push(t);
    if (Buffer.byteLength(JSON.stringify(result)) > limit) {
      result.turns.pop();
      result.partial = true;
      break;
    }
  }
  while (Buffer.byteLength(JSON.stringify(result)) > limit && result.turns.length) {
    result.turns.pop();
    result.partial = true;
  }
  while (Buffer.byteLength(JSON.stringify(result)) > limit && result.sessions.length) {
    result.sessions.pop();
    result.partial = true;
  }
  if (Buffer.byteLength(JSON.stringify(result)) > limit) {
    process.stderr.write('output_limit');
    process.exitCode = 2;
    return;
  }
  process.stdout.write(JSON.stringify(result));
}
