import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { maskConversationText } from './maskConversationText.mjs';

// Decides which earlier failures a passing "run all tests" command can clear.
// `covers` lists what a full run covers; `covered_by` lists the full runs that
// would include this run. Both hold hashes only. Anything not recognised with
// certainty gives an empty list, so the failure stays until the same command passes.
export const NO_COVERAGE = { covers: [], covered_by: [] };
// Variables that do not change which tests run.
const NEUTRAL_VARIABLE = /^(?:PATH|PYTHONDONTWRITEBYTECODE|PYTHONUNBUFFERED|NO_COLOR|FORCE_COLOR|TERM|COLUMNS)$/;
const VARIABLE = /^([A-Za-z_]\w*)=("[^"`(]*"|'[^']*'|[^\s"'`()]*)\s+/;
const REDIRECTION = /\s*(?:&>{1,2}|\d?>{1,2})\s*(?:&\d|"[^"]*"|'[^']*'|[^\s"'<>&]+)/g;

// Flags that keep a run complete, and filters that make it smaller. `=` at the
// end means the flag takes a value, joined with `=` or as the next word.
const JS_FLAGS = ['--run', '--reporter=', '--silent', '--verbose', '--no-color', '--color', '--coverage', '--bail=', '--pool=', '--no-file-parallelism', '--maxWorkers=', '--minWorkers=', '--testTimeout=', '--runInBand', '-i', '--ci'];
const TOOLS = {
  vitest: { flags: JS_FLAGS, filters: ['-t=', '--testNamePattern='] },
  jest: { flags: JS_FLAGS, filters: ['-t=', '--testNamePattern='] },
  pytest: { flags: ['-q', '-qq', '-v', '-vv', '-x', '-s', '-ra', '-rA', '-p=', '-n=', '-W=', '--tb=', '--color=', '--maxfail=', '--durations=', '--no-header', '--quiet', '--verbose'], filters: ['-k=', '--lf', '--last-failed', '--ff'] },
  unittest: { flags: ['-q', '-v', '-b', '-f', '-c', '--quiet', '--verbose', '--buffer', '--failfast'], filters: ['-k='] },
  cargo: { flags: ['-q', '--quiet'], filters: ['--test=', '--lib', '--no-fail-fast'] },
  swift: { flags: ['-q', '--quiet', '--parallel'], filters: ['--filter='] },
  script: { flags: ['-s', '--silent'], filters: [] },
};

// Each runner's own final summary, complete enough to show that nothing failed.
// The end of the output is enough; one check per runner, on text without colours.
const once = (text, re) => [...text.matchAll(re)].length === 1;
// Vitest prints the total in brackets. An interrupted run shows fewer results than that.
const complete = (counts, total) => [...counts.matchAll(/\d+/g)].reduce((sum, m) => sum + Number(m[0]), 0) === Number(total);
const ALL_PASSED = {
  // Failed files and unhandled errors are printed next to the count of tests, so
  // the lines before and after it must be present.
  vitest: text => {
    const m = /^[ \t]*Test Files +(\d+ passed(?: \| \d+ skipped)?) \((\d+)\)[ \t]*\n[ \t]*Tests +(\d+ passed(?: \| \d+ (?:skipped|todo))*) \((\d+)\)[ \t]*\n(?:[ \t]*Type Errors +no errors[ \t]*\n)?[ \t]*Start at /m.exec(text);
    return !!m && once(text, /^[ \t]*Tests +\d/gm) && complete(m[1], m[2]) && complete(m[3], m[4]);
  },
  jest: text => once(text, /^Tests: /gm) && /^Test Suites: +(?:\d+ skipped, )?\d+ passed, \d+ total[ \t]*\nTests: +(?:\d+ (?:skipped|todo), )*\d+ passed, \d+ total/m.test(text),
  pytest: text => once(text, /^(?:=+ )?\d+ (?:passed|failed|skipped|deselected|errors?)\b[^\n]{0,200} in [\d.]+s/gm) && /^(?:=+ )?\d+ passed(?:, \d+ (?:skipped|xfailed|xpassed|warnings?))* in [\d.]+s/m.test(text),
  unittest: text => once(text, /^Ran \d+ tests? in /gm) && /^Ran \d+ tests? in [^\n]{0,60}\n(?:[ \t]*\n){0,3}OK\b/m.test(text),
  cargo: text => /^test result: ok\. \d+ passed/m.test(text) && !/^error\b/m.test(text),
  swift: text => /Executed \d+ tests?, with 0 failures/.test(text) && !/✘|\berror:|\bfailed\b|unexpected signal/i.test(text),
};
const OUTPUT_END = 64 * 1024;

// Programs that cannot change the shell's directory or variables, or project code.
const SAFE_STEP = /^(?:git\s+(?:status|diff|log|show|rev-parse|ls-files|add|push)|git\s+branch\s+--show-current|pwd|ls|wc|echo|printf|true|grep|rg|cat|head|tail|sleep|date|(?:npx\s+)?(?:tsc|vue-tsc|eslint)|openspec\s+validate|npm\s+run\s+(?:typecheck|type-check|lint|build)|(?:bash|zsh)\s+-n|node\s+(?:-v|--version|--check)|python[\d.]*\s+--version)(?=\s|$)(?!.*\s--(?:fix|output|exec|ext-diff|pre)\b)/;
// A filter could hide trouble that is printed on a line of its own. Only unittest
// and pytest put the whole verdict in the lines that are checked.
const END_ONLY = /^(?:tail|cat)(?=\s|$)/;
const OUTPUT_FILTER = /^(?:tail|cat|(?:grep|egrep|rg)(?!.*\s(?:-\w*[or]|--only-matching|--replace)))(?=\s|$)/;
const ONE_VERDICT = /(?:^|[\s/])(?:pytest|unittest)(?=\s|$)/;
const LITERAL_CD = /^cd\s+(?:[\w./@+-]+|'[^']+'|"[^"$`\\]+")$/;
const STRUCTURE = /^(?:(?:\{|do|then|else|elif|if|while|until|time|!|function\s+\w+|\w+\s*\(\s*\))\s*(?=\s|$|\{))+\{?\s*/;
const STATE_CHANGE = /^(?:cd|pushd|popd|source|\.|eval|exec|export|unset|set|setopt|shopt|alias|declare|typeset|local|readonly|trap|case)(?=\s|$)/;
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=(?:"[^"]*"|'[^']*'|[^\s"'])*(?:\s+|$)/;
// Settings that are often exported already and that test tools read.
const INHERITED = /^(?:CI|NODE|NPM|PY|VITEST|JEST|CARGO|RUST|SWIFT|TEST|DATABASE|DEBUG|TZ|LANG|LC_|HOME|TMPDIR)\w*\+?=/i;

// Split a shell line into steps with the operator in front of each one.
function steps(source) {
  const out = [];
  let text = '', op = '', quote = '';
  const end = (next) => { if (text.trim()) { out.push({ op, text: text.trim() }); op = next; } else if (next !== '\n') op = next; text = ''; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\' && quote !== "'") { text += source[i + 1] === '\n' ? ' ' : c + (source[i + 1] ?? ''); i++; continue; }
    if (quote) { if (c === quote) quote = ''; text += c; continue; }
    if (c === "'" || c === '"') { quote = c; text += c; continue; }
    if (c === '#' && (i === 0 || /[\s;|&]/.test(source[i - 1]))) { while (i + 1 < source.length && source[i + 1] !== '\n') i++; continue; }
    if (c === '&' && (source[i - 1] === '>' || source[i + 1] === '>')) { text += c; continue; }
    if (c === '\n' || c === ';' || c === '|' || c === '&') {
      if (c === '&' && source[i + 1] !== '&') return null;
      const double = source[i + 1] === c && c !== '\n';
      end(double ? c + c : c);
      if (double) i++;
      continue;
    }
    text += c;
  }
  if (quote) return null;
  end('');
  return out;
}

/**
 * How far the rest of a shell line can be trusted.
 * 'unknown': the directory or variables of the test are not certain.
 * 'known': they are certain. 'plain': also nothing on the line can change the
 * code under test, replace its output or print another run's summary.
 */
export function lineState(source, isTest, isCommit) {
  let inline = false, body = false;
  // Nobody types this; the patterns below would be slow on it.
  if (/\s{500}/.test(source)) return 'unknown';
  // Heredoc text is input, not commands. The parser of test commands reads it
  // line by line, so text that looks like a directory change or a test is not certain.
  const text = source.replace(/<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n([\s\S]*?)(?:^|\n)[ \t]*\2(?=\n|$)/g, (_, quote, _tag, tail, content) => {
    if (!quote) inline = true;
    if (content.split('\n').some(line => /^\s*(?:cd|pushd|popd|export|source)\b/.test(line) || isTest(line.trim()))) body = true;
    return ` <<DOC${tail}`;
  });
  const list = steps(text);
  if (!list || body) return 'unknown';
  let plain = !inline, structured = false, tested = false, piped = null;
  for (const { op, text: raw } of list) {
    let step = raw.replace(/^(?:\(\s*)+/, '');
    const opened = raw.length !== step.length;
    if (STRUCTURE.test(step) || /^(?:for|select|case|function)\s|^(?:do|then|else|\{)/.test(step)) { structured = true; plain = false; step = step.replace(STRUCTURE, ''); }
    if (!(/\(/.test(step.replace(/"[^"]*"|'[^']*'/g, '')))) step = step.replace(/(?:\s*\))+$/, '');
    if (/^(?:ba|z)?sh\b.*<<DOC/.test(step)) return 'unknown';
    if (isTest(step)) {
      if (op === '|') plain = false;
      if (/<<|(?:^|[^<>&\d])\d?&?>{1,2}\s*(?!&\d|\/dev\/null(?:\s|$))/.test(step.replace(/"[^"]*"|'[^']*'/g, 'x'))) plain = false;
      // cargo and swift print crashes and build errors to the error output only.
      if (/(?:^|[\s/])(?:cargo|swift)\s+test\b.*(?:2|&)>/.test(step.replace(/2>&1/g, ''))) plain = false;
      tested = true; piped = step;
      continue;
    }
    if (op === '|' && piped !== null) {
      if (!(ONE_VERDICT.test(piped) ? OUTPUT_FILTER : END_ONLY).test(step) || /<<|>|`|\$\(/.test(step.replace(/"[^"$`]*"|'[^']*'/g, 'x'))) plain = false;
      continue;
    }
    piped = null;
    if (STATE_CHANGE.test(step)) {
      if (structured) return 'unknown';
      const names = /^export\s/.test(step) ? step.slice(6).replace(/"[^"]*"|'[^']*'/g, 'x').trim().split(/\s+/) : null;
      const allowed = LITERAL_CD.test(step) || /^set\s+-[eux]+(?:o\s+pipefail)?$|^set\s+-o\s+pipefail$/.test(step)
        || /^(?:source|\.)\s+(?:"[^"$`]*\/bin\/activate"|[\w./-]*\/?bin\/activate)$/.test(step)
        || names?.every(name => /^\w+=/.test(name) && NEUTRAL_VARIABLE.test(name.split('=', 1)[0]));
      if (!allowed) return 'unknown';
      if (/`|\$\(/.test(step)) plain = false;
      continue;
    }
    const assigned = [];
    let after = step;
    for (let m; (m = ASSIGNMENT.exec(after)); after = after.slice(m[0].length)) assigned.push(m[0]);
    if (assigned.length && !after) {
      // Not exported, so the test does not see it unless the variable was exported before.
      if (assigned.some(text => INHERITED.test(text))) return 'unknown';
      plain = false;
      continue;
    }
    if (isCommit(step)) continue;
    const bare = step.replace(/"[^"$`]*"|'[^']*'/g, 'x');
    const input = !tested && !opened && /^(?:python[\d.]*|node)\s+-(?=\s|$)[^>|]*<<DOC|^cat\s+(?:>{1,2}\s*\S+\s+<<DOC|<<DOC\s*>{1,2}\s*\S+)\s*$/.test(step);
    const quiet = bare.replace(/\d?>{1,2}\s*(?:&\d|\/dev\/null)/g, '');
    const prints = /^(?:cat|head|tail|grep|rg)\s/.test(step) && op !== '|' && /\.(?:log|txt|out|output)\b|\/tmp\//.test(step);
    if (!input && (!SAFE_STEP.test(step) || /[<>`]|\$\(/.test(quiet) || prints)) plain = false;
  }
  return plain ? 'plain' : 'known';
}

function words(text) {
  const out = [];
  let rest = text.trim();
  while (rest) {
    const m = /^(?:"[^"$`\\]*"|'[^']*'|[^\s"'`$\\;&|<>()])+/.exec(rest);
    if (!m || (m[0].length < rest.length && !/\s/.test(rest[m[0].length]))) return null;
    out.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
    rest = rest.slice(m[0].length).trim();
  }
  return out;
}

function program(args) {
  let [name, ...rest] = args;
  if (name === 'npx') [name, ...rest] = rest;
  name = posix.basename(name ?? '');
  if (/^python[\d.]*$/.test(name) && rest[0] === '-m') { name = rest[1]; rest = rest.slice(2); }
  else if (name === 'node' && posix.basename(rest[0] ?? '') === 'vitest.mjs') { name = 'vitest'; rest = rest.slice(1); }
  else if (/^(?:npm|pnpm|yarn)$/.test(name)) {
    if (rest[0] === 'run') rest = rest.slice(1);
    if (rest[0] !== 'test') return null;
    name = 'script'; rest = rest.slice(1);
  }
  else if (name === 'cargo' || name === 'swift') { if (rest[0] !== 'test') return null; rest = rest.slice(1); }
  if (name === 'vitest' && rest[0] === 'run') rest = rest.slice(1);
  else if (name === 'vitest' && /^(?:watch|dev|related|bench|list|init)$/.test(rest[0] ?? '')) return null;
  return Object.hasOwn(TOOLS, name) ? { tool: name, args: rest } : null;
}

// Split the arguments into targets and "was it filtered". Null for an unknown flag.
function parse(tool, args) {
  const { flags, filters } = TOOLS[tool];
  const targets = [];
  let filtered = false;
  const known = (list, arg) => {
    const name = arg.split('=', 1)[0];
    if (arg === name && list.includes(arg)) return 1;
    if (list.includes(`${name}=`)) return arg === name ? 2 : 1;
    return 0;
  };
  for (let i = 0; i < args.length;) {
    if (args[i] === '--' && tool === 'script') { i++; continue; }
    if (!args[i].startsWith('-')) { targets.push(args[i++]); continue; }
    const flag = known(flags, args[i]), filter = known(filters, args[i]);
    if (!flag && !filter) return null;
    if (filter) filtered = true;
    i += flag || filter;
  }
  return { targets, filtered };
}

const isTestDirectory = (path) => path === '.' || /(?:^|\/)tests?$/.test(path);
// '.' and every parent directory called test or tests.
const parents = (path) => path.split('/').map((_, i, all) => all.slice(0, i + 1).join('/')).filter(p => /(?:^|\/)tests?$/.test(p));
const shared = (lists) => lists.length ? lists.reduce((a, b) => a.filter(x => b.includes(x))) : [];
// `discover -p 'test_*.py'` leaves out files such as testfoo.py, so it is a smaller scope.
const underscore = (path) => `${path}/test_*.py`;

function pathInside(target, directory) {
  const path = posix.relative(directory, posix.resolve(directory, target)) || '.';
  return path === '..' || path.startsWith('../') ? null : path;
}

/** Returns { covers, coveredBy } as readable scopes, or null when not certain. */
function scopes(tool, args, directory) {
  if (tool === 'unittest') {
    if (!args.some(a => !a.startsWith('-')) || args[0] === 'discover') {
      let start = '.', pattern = 'test*.py';
      const rest = [];
      const input = args[0] === 'discover' ? args.slice(1) : args;
      for (let i = 0; i < input.length; i++) {
        if (input[i] === '-s' || input[i] === '--start-directory') start = input[++i];
        else if (input[i] === '-p' || input[i] === '--pattern') pattern = input[++i];
        else rest.push(input[i]);
      }
      const parsed = parse(tool, rest);
      if (!parsed || parsed.targets.length || !start || !pattern) return null;
      const path = pathInside(start, directory);
      if (!path || !/^test/.test(pattern)) return null;
      const covers = parsed.filtered || !isTestDirectory(path) ? [] : pattern === 'test*.py' ? [path, underscore(path)] : pattern === 'test_*.py' ? [underscore(path)] : [];
      return { covers, coveredBy: /^test_/.test(pattern) ? [path, underscore(path)] : [path] };
    }
    const parsed = parse(tool, args);
    if (!parsed) return null;
    const lists = parsed.targets.map(target => {
      const parts = target.replace(/\.py$/, '').split(/[./]/).filter(Boolean);
      const module = parts.findIndex(p => /^test/.test(p) && !/^tests?$/.test(p));
      if (module < 0) return [];
      const directory = parts.slice(0, module).join('/') || '.';
      return !isTestDirectory(directory) ? [] : /^test_/.test(parts[module]) ? [directory, underscore(directory)] : [directory];
    });
    return { covers: [], coveredBy: shared(lists) };
  }
  const parsed = parse(tool, args);
  if (!parsed) return null;
  const { targets, filtered } = parsed;
  if (tool !== 'pytest') return { covers: filtered || targets.length ? [] : ['.'], coveredBy: ['.'] };
  if (!targets.length) return { covers: filtered ? [] : ['.'], coveredBy: ['.'] };
  const paths = targets.map(t => pathInside(t.split('::', 1)[0], directory));
  if (paths.some(p => !p || (p.endsWith('.py') && !/(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/.test(p)))) return null;
  return {
    covers: !filtered && paths.length === 1 && !targets[0].includes('::') && isTestDirectory(paths[0]) ? paths : [],
    coveredBy: ['.', ...shared(paths.map(parents))],
  };
}

/**
 * @param {string} command one bare test command, without the surrounding shell line
 * @param {string} place identifies the directory inside the project
 * @param {string} directory absolute working directory
 * @param {string} output recorded output
 * @param {boolean} complete the run passed and nothing else on its shell line leaves that in doubt
 */
export function testCoverage(command, place, directory, output, complete) {
  const shown = output.slice(-OUTPUT_END).replace(/\x1b\[[\d;]*m/g, '').replace(/\r\n/g, '\n');
  const variables = [];
  let rest = command.trim();
  for (let m; (m = VARIABLE.exec(rest)); rest = rest.slice(m[0].length)) {
    if (NEUTRAL_VARIABLE.test(m[1])) continue;
    if (m[2].includes('$')) return NO_COVERAGE;
    variables.push(`${m[1]}=${m[2].replace(/^(["'])(.*)\1$/, '$2')}`);
  }
  const read = (text) => {
    const args = words(text.replace(REDIRECTION, ' '));
    const run = args?.length ? program(args) : null;
    const found = run && scopes(run.tool, run.args, directory);
    return found ? { tool: run.tool, ...found } : null;
  };
  const run = read(rest);
  if (!run) return NO_COVERAGE;
  // Text that masking would change may hold a secret, so not even its hash is stored.
  const identity = [place, ...variables, ...run.coveredBy].join('\n');
  const masked = maskConversationText(identity);
  if (!masked.ok || masked.value !== identity) return NO_COVERAGE;
  const id = (tool, scope) => createHash('sha256').update(JSON.stringify(['suite', place, variables.sort(), tool, scope])).digest('hex');
  let covers = [];
  if (complete && run.covers.length) {
    if (run.tool !== 'script') {
      if (ALL_PASSED[run.tool](shown)) covers = run.covers.map(scope => id(run.tool, scope));
    } else {
      // A package script hides the runner. It counts only when the output shows the
      // script, and that script is one full run whose summary is complete.
      const text = /^> \S+@\S+ [^\n]*\n> ([^\n]+)$/m.exec(shown)?.[1] ?? /^\$ ([^\n]+)$/m.exec(shown)?.[1];
      const inner = text ? read(text) : null;
      if (inner?.covers.length && inner.tool !== 'script' && ALL_PASSED[inner.tool](shown) && !/^npm (?:ERR!|error)|ELIFECYCLE|error Command failed/m.test(shown))
        covers = [...run.covers.map(scope => id(run.tool, scope)), ...inner.covers.map(scope => id(inner.tool, scope))];
    }
  }
  return { covers, covered_by: run.coveredBy.map(scope => id(run.tool, scope)) };
}
