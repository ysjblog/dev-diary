import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'turn-fixture-'));
const date = '2026-12-12T12:00:00.000Z';
function run(kind: string, rows: unknown[], limit = 100000, roots = ['/workspace']) {
  const file = join(dir, `${Math.random()}.jsonl`);
  writeFileSync(file, rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'));
  return spawnSync(process.execPath, [resolve(`src/services/${kind}TurnWorker.mjs`), file, String(limit), '2026-01-01T00:00:00Z', JSON.stringify(roots)], { encoding: 'utf8' });
}
const claude = (uuid: string, text: string, extra = {}) => ({ type: 'user', sessionId: 'session-a', uuid, timestamp: date, message: { role: 'user', content: text }, ...extra });
const meta = (id: string) => ({ timestamp: date, type: 'session_meta', payload: { id, cwd: '/workspace', git: { branch: 'main' } } });
const event = (item: unknown) => ({ timestamp: date, type: 'event_msg', payload: { type: 'item_completed', item } });

describe('transcript workers', () => {
  it('ignores automatic messages without replacing the human turn', () => {
    for (const marker of ['<side-sessions-event', '<ci-monitor-event', '<scheduled-task', '<cross-session-message', '<bash-input', '<bash-stdout', '<bash-stderr', '<command-message', '<command-args', "The user hasn't heard from you"]) {
      const rows = [claude('first', 'work'), claude('automatic', `<system-reminder>noise</system-reminder>${marker} noise`), { type: 'assistant', sessionId: 'session-a', timestamp: date, message: { stop_reason: 'end_turn', content: 'done' } }];
      const out = JSON.parse(run('claude', rows).stdout);
      expect(out.turns).toHaveLength(1); expect(out.turns[0]).toMatchObject({ turn_key: 'first', reply_text: 'done' });
    }
    for (const marker of ['<pasted_content', '<send_user_message_question_reply']) expect(JSON.parse(run('claude', [claude('human', marker)]).stdout).turns).toHaveLength(1);
  });
  it('reports both fork sessions and excludes Codex dispatched by Claude Code', () => {
    const out = JSON.parse(run('claude', [claude('copy', 'work', { sessionId: 'fork', forkedFrom: { sessionId: 'original', messageUuid: 'old' } })]).stdout);
    expect(out.turns[0]).toMatchObject({ session_id: 'original', contained_session_id: 'fork' });
    expect(out.sessions.map((s: any) => s.session_id).sort()).toEqual(['fork', 'original']);
    const dispatched = { ...meta('child'), payload: { id: 'child', originator: 'Claude Code' } };
    expect(JSON.parse(run('codex', [dispatched, event({ type: 'UserMessage', text: 'work' })]).stdout).turns).toHaveLength(0);
    expect(JSON.parse(run('codex', [meta('own'), event({ type: 'UserMessage', text: 'work' })]).stdout).turns[0].contained_session_id).toBe('own');
  });
  it('filters automatic Claude messages, preserves source session, masks before truncation and counts malformed lines', () => {
    const secret = 'sk-' + 'a'.repeat(30);
    const rows = [claude('one', 'a'.repeat(1194) + ' ' + secret), claude('n', 'notice', { origin: { kind: 'task-notification' } }), claude('m', 'meta', { isMeta: true }), claude('s', 'summary', { isCompactSummary: true }), claude('side', 'side', { isSidechain: true }), claude('tool', 'result', { toolUseResult: {} }), claude('prompt', 'SAFETY_CONSTRAINTS:\nSTRUCTURED_DATA:\n{}'), { type: 'assistant', sessionId: 'session-a', timestamp: date, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }, claude('two', 'next', { forkedFrom: { sessionId: 'original', messageUuid: 'old' }, sessionId: null }), '{bad'];
    const result = run('claude', rows); expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout); expect(out.malformed_count).toBe(1); expect(out.turns).toHaveLength(2);
    const first = out.turns.find((x: any) => x.turn_key === 'one'); expect(first.request_text).not.toContain(secret.slice(0, 5)); expect(first.finished).toBe(true);
    expect(out.turns.find((x: any) => x.turn_key === 'old')).toMatchObject({ session_id: 'original', finished: false });
  });
  it.each(['claude', 'codex'])('masks secrets across both request and reply limits in %s output', (kind) => {
    const token = 'sk-' + 'z'.repeat(30);
    const request = 'a'.repeat(1194) + ' ' + token;
    const reply = 'b'.repeat(1994) + ' ' + token;
    const rows = kind === 'claude'
      ? [claude('one', request), { type: 'assistant', sessionId: 'session-a', timestamp: date, message: { stop_reason: 'end_turn', content: reply } }]
      : [meta('s'), event({ type: 'UserMessage', text: request }), event({ type: 'AgentMessage', phase: 'final_answer', text: reply })];
    const result = run(kind, rows);
    expect(result.status).toBe(0);
    const turn = JSON.parse(result.stdout).turns[0];
    expect(turn.request_text.length).toBeLessThanOrEqual(1200);
    expect(turn.reply_text.length).toBeLessThanOrEqual(2000);
    expect(turn.request_text).toBe(('a'.repeat(1194) + ' [redacted-secret]').slice(0, 1200));
    expect(turn.reply_text).toBe(('b'.repeat(1994) + ' [redacted-secret]').slice(0, 2000));
    expect(result.stdout + result.stderr).not.toContain(token.slice(0, 8));
  });
  it('attributes Codex records to preceding session and associates final messages', () => {
    const rows = [meta('parent'), event({ type: 'UserMessage', content: [{ type: 'input_text', text: 'first' }] }), { timestamp: date, type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'answer' }] } }, meta('child'), event({ type: 'UserMessage', content: [{ type: 'input_text', text: 'second' }] })];
    const result = run('codex', rows); expect(result.status).toBe(0); const out = JSON.parse(result.stdout);
    expect(out.turns).toHaveLength(2); expect(out.turns.find((x: any) => x.session_id === 'parent')).toMatchObject({ reply_text: 'answer', finished: true }); expect(out.turns.find((x: any) => x.session_id === 'child').finished).toBe(false);
  });
  it('classifies commands conservatively and hashes relative test commands', () => {
    function fixture(root: string, cwd = root) { return [meta('s'), event({ type: 'UserMessage', content: [{ type: 'input_text', text: 'work' }] }), event({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'npm test'], cwd, status: 'completed', exit_code: 0, aggregated_output: 'Tests  3 passed (3)' }), event({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'git status && mystery'], cwd, status: 'completed', exit_code: 0, aggregated_output: '' })]; }
    const get = (root: string, cwd?: string) => JSON.parse(run('codex', fixture(root, cwd), 100000, [root]).stdout).turns[0];
    const a = get('/workspace/a'); const b = get('/workspace/b'); expect(a.test_runs[0]).toMatchObject({ outcome: 'passed', passed_count: 3 }); expect(a.test_runs[0].command_hash).toBe(b.test_runs[0].command_hash); expect(get('/workspace/a', '/workspace/a/sub').test_runs[0].command_hash).not.toBe(a.test_runs[0].command_hash); expect(a.edit_state).toBe('possible');
  });
  it('reports size and output bounds without disclosing paths', () => {
    const file = join(dir, 'oversize.jsonl'); writeFileSync(file, ''); truncateSync(file, 1024 ** 3 + 1);
    const p = spawnSync(process.execPath, [resolve('src/services/claudeTurnWorker.mjs'), file, '1000', date, '[]'], { encoding: 'utf8' }); expect(p.status).toBe(3); expect(p.stdout + p.stderr).not.toContain(file);
    const result = run('claude', Array.from({ length: 20 }, (_, i) => claude(String(i), 'x'.repeat(100))), 1200); expect(result.status).toBe(0); const out = JSON.parse(result.stdout); expect(out.partial).toBe(true); expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(1200); expect(out.turns[0].turn_key).toBe('19');
  });
  it.each([
    ['npx vitest run', 'Tests  4 passed (4)', 'passed'],
    ['npx jest', 'Tests: 2 passed, 2 total', 'passed'],
    ['npm test', 'Tests: 1 failed, 2 passed, 3 total', 'failed'],
    ['npm run test', 'Tests: 3 passed', 'passed'],
    ['pnpm test', 'Tests: 3 passed', 'passed'],
    ['yarn test', 'Tests: 3 passed', 'passed'],
    ['pytest', '3 passed in 0.2s', 'passed'],
    ['cargo test', 'test result: ok. 3 passed; 0 failed', 'passed'],
    ['go test ./...', 'ok example 0.1s', 'inconclusive'],
    ['swift test', 'Executed 3 tests, with 0 failures', 'passed'],
    ['node --test', '# pass 3\n# fail 0', 'passed'],
    ['xcodebuild test', 'Executed 3 tests, with 1 failure', 'failed'],
    ['npm test | cat', 'Tests: 1 failed, 1 passed', 'failed'],
  ])('classifies test summary for %s', (command, output, outcome) => {
    const rows = [meta('s'), event({ type: 'UserMessage', text: 'work' }), event({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', command], cwd: '/workspace', status: 'completed', exit_code: 0, aggregated_output: output })];
    const out = JSON.parse(run('codex', rows).stdout); expect(out.turns[0].test_runs[0].outcome).toBe(outcome);
  });
  it('treats write-capable shell syntax as possible and records edits, commits and change ids', () => {
    const rows = [meta('s'), event({ type: 'UserMessage', text: 'work' }), event({ type: 'CommandExecution', command: ['git', 'branch', '-D', 'topic'], cwd: '/workspace', status: 'completed' }), event({ type: 'FileChange', changes: { 'docs/readme.md': {}, 'openspec/changes/demo/tasks.md': {}, 'src/code.ts': {} } }), event({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', "git commit -m 'change'"], cwd: '/workspace', status: 'completed' })];
    const t = JSON.parse(run('codex', rows).stdout).turns[0]; expect(t.edit_state).toBe('possible'); expect(t.code_edited_at).toBe(date); expect(t.change_ids).toEqual(['demo']); expect(t.commit_attempts).toEqual([{ subject: 'change', at: date }]);
    const only = JSON.parse(run('codex', rows.slice(0, 3)).stdout).turns[0]; expect(only.edit_state).toBe('possible');
  });
  it('accepts consecutive Codex response user messages without item events', () => {
    const message = (role: string, text: string, phase?: string) => ({ timestamp: date, type: 'response_item', payload: { type: 'message', role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
    const out = JSON.parse(run('codex', [meta('s'), message('user', 'first'), message('assistant', 'done', 'final_answer'), message('user', 'second')]).stdout);
    expect(out.turns).toHaveLength(2); expect(out.turns[0].request_text).toBe('second');
  });

  it('drops oversized text and masks titles, branches, and commit subjects', () => {
    const secret = 'sk-' + 'z'.repeat(25);
    const rows = [{ type: 'custom-title', sessionId: 's', timestamp: date, customTitle: secret }, claude('long', 'x'.repeat(1000001), { sessionId: 's', gitBranch: secret }), { type: 'assistant', sessionId: 's', timestamp: date, message: { role: 'assistant', stop_reason: 'end_turn', content: 'done' } }];
    const out = JSON.parse(run('claude', rows).stdout); expect(out.turns[0].text_state).toBe('masking_failed'); expect(out.turns[0].request_text).toBe(''); expect(JSON.stringify(out)).not.toContain(secret);
  });
  it('does not hash commands with secrets or directories outside the root', () => {
    const secret = 'sk-' + 'z'.repeat(25);
    const rows = [meta('s'), event({ type: 'UserMessage', text: 'work' }), ...[['/outside', 'npm test'], ['/workspace', `npm test --token=${secret}`]].map(([cwd, command]) => event({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', command], cwd, status: 'completed', aggregated_output: '1 passed' }))];
    const out = JSON.parse(run('codex', rows).stdout); expect(out.turns[0].test_runs.map((x: any) => x.command_hash)).toEqual([null, null]); expect(JSON.stringify(out)).not.toContain(secret);
  });
  it('does not expose secret-bearing commit commands, test commands or test output', () => {
    const token = 'sk-' + 'z'.repeat(30);
    const command = (text: string) => event({ type: 'CommandExecution', command: ['/bin/sh', '-c', text], cwd: '/workspace', status: 'completed', exit_code: 0, aggregated_output: `1 passed password=${token}` });
    const rows = [meta('s'), event({ type: 'UserMessage', text: 'work' }), command(`git commit -m 'password=${token}'`), command(`npm test --token=${token}`)];
    const result = run('codex', rows);
    expect(result.status).toBe(0);
    const turn = JSON.parse(result.stdout).turns[0];
    expect(turn.commit_attempts[0].subject).toBe('password=[redacted-secret]');
    expect(turn.test_runs[0].command_hash).toBeNull();
    expect(result.stdout + result.stderr).not.toContain(token);
    expect(result.stdout).not.toContain('npm test');
    expect(result.stdout).not.toContain('1 passed');
  });
  it('marks unfinished unrecognised commands as unknown and excludes subagent threads', () => {
    const rows = [meta('s'), event({ type: 'UserMessage', text: 'work' }), event({ type: 'CommandExecution', command: ['mystery'], cwd: '/workspace', status: 'running' }), { ...meta('sub'), payload: { id: 'sub', source: 'subagent' } }, event({ type: 'UserMessage', text: 'ignored' })];
    const out = JSON.parse(run('codex', rows).stdout); expect(out.turns).toHaveLength(1); expect(out.turns[0].edit_state).toBe('unknown');
  });

  it('keeps heredoc subjects and does not count the plain commit as an edit', () => {
    const command = "git commit -m \"$(cat <<'END'\nfirst line\nbody\nEND\n)\"";
    const rows = [meta('s'), event({ type: 'UserMessage', text: 'work' }), event({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', command], cwd: '/workspace', status: 'completed' })];
    const t = JSON.parse(run('codex', rows).stdout).turns[0]; expect(t.commit_attempts).toEqual([{ subject: 'first line', at: date }]); expect(t.edit_state).toBe('known');
  });

});


describe('review regressions', () => {
  const output = (kind: string, rows: unknown[]) => JSON.parse(run(kind, rows).stdout).turns;
  const command = (value: string, extra = {}) => event({ type: 'CommandExecution', command: ['/bin/sh', '-c', value], cwd: '/workspace', status: 'completed', aggregated_output: '1 passed', ...extra });
  const start = () => [meta('s'), event({ type: 'UserMessage', text: 'work' })];
  it('handles shell comments without hiding following commands or treating mid-word hashes as comments', () => {
    const get = (cmd: string) => output('codex', [...start(), command(cmd)])[0];
    for (const cmd of ["git status # don't\nrm x # '", "ls # ; git commit -F - <<'EOF'\nrm x\nEOF", 'echo a#b\nrm x']) expect(get(cmd).edit_state, cmd).toBe('possible');
    expect(get("git status # it's fine\nnpm test")).toMatchObject({ edit_state: 'known', code_edited_at: null, test_runs: [{ outcome: 'passed', passed_count: 1 }] });
    expect(get('echo a#b')).toMatchObject({ edit_state: 'known', code_edited_at: null });
  });
  it('keeps quoted heredoc commit subjects without counting a plain commit as a code edit', () => {
    const get = (cmd: string) => output('codex', [...start(), command(cmd)])[0];
    for (const prefix of ['git -C "path with space" commit -m', 'git commit -am', 'git commit --message']) {
      const turn = get(`${prefix} "$(cat <<'EOF'\nsubject\nEOF\n)"`);
      expect(turn, prefix).toMatchObject({ edit_state: 'known', code_edited_at: null, commit_attempts: [{ subject: 'subject', at: date }] });
    }
    for (const cmd of ["echo -m \"$(cat <<'EOF'\nsubject\nEOF\n)\"", 'git commit -m "$(cat <<EOF\nsubject\nEOF\n)"']) expect(get(cmd).edit_state, cmd).toBe('possible');
  });
  it('recognises only standalone literal repository status inspections', () => {
    for (const cmd of ['git -C "/path with space" status --short', "git -C './example' status --porcelain",'git -C . status'])
      expect(output('codex',[...start(),command(cmd)])[0].edit_state,cmd).toBe('known');
    for (const cmd of ['git -C . status >f','git -C . status; touch f','git -C "$PWD" status','git -C . status --ignored','git -C . status\nrm f'])
      expect(output('codex',[...start(),command(cmd)])[0].edit_state,cmd).toBe('possible');
  });
  it('classifies the requested conservative shell forms', () => {
    const safe = [
      'git -c user.name=x -c user.email=y commit -m y', 'git -C "path with space" commit -m y', "echo 'a > b < c'",
      'git status \\\n --short',
      "git add a b\ngit commit -q -F - <<'EOF'\nsubject\n\nbody with > and ; and rm -rf\nEOF\ngit log --oneline -1",
      "git add -A && git commit -m \"$(cat <<'EOF'\nsubject\nEOF\n)\"",
      "cd \"/path with space\" && git add -A && git commit -q --no-verify -F - <<'EOF'\nsubject\nEOF",
      "cd /workspace && git commit -q -m \"$(cat <<'EOF'\nsubject\nEOF\n)\"",
      // Anything else on a line that holds a plain commit is part of committing, by the owner's 2026-12-18 decision.
      "git commit -F - <<'EOF'\nx\nEOF\nrm x", "git commit -m \"$(cat <<'EOF'\nsubject\nEOF\n)\" && rm x", 'git add a && git commit -q -m y && git push 2>&1',
    ];
    const unsafe = [
      'git status 2>&1 | head -5', 'ls a 2>/dev/null', 'git status 1>&2', 'git status >&2', 'git status >/dev/null', 'git status > /dev/null', 'git status 2> /dev/null', 'git status &>/dev/null', 'git status &> /dev/null',
      ...['<<"EOF"', '<<\\EOF', "<<-'EOF'"].map(op => `git commit -F - ${op}\nsubject\nEOF`),
      'git commit -F - <<EOF\nsubject\nEOF', "cat <<'EOF' > f\nx\nEOF", "python3 - <<'EOF'\nx\nEOF", "bash <<'EOF'\nx\nEOF",
      "git commit -F - <<'EOF' && rm x\nx\nEOF", "git commit -F - <<'EOF'\nx",
      "git commit -m \"$(cat <<'EOF'\nsubject\nEOF\nrm x\nEOF\n)\"", "git commit -m \"$(cat <<'EOF'\nsubject\nEOF\n) $(rm x)\"",
      "git commit --amend -F - <<'EOF'\nsubject\nEOF\ntouch f", "cd \"$X\" && git commit -F - <<'EOF'\nsubject\nEOF", "make && git commit -F - <<'EOF'\nsubject\nEOF",
      'echo a\nrm x', 'git commit -m "$(rm x)"', 'git log > file', 'git -c core.hooksPath=x commit -m y',
      "echo '$(x)'", "echo '${x}'", "echo '`x`'", 'git status >/dev/nullx', 'git status >&file', 'git status > out.txt', 'git status < /dev/null', 'git status <<< text',
      "echo 'git commit -F -' <<'EOF'\nbody\nEOF", "echo 'git commit -m ' \"$(cat <<'EOF'\nbody\nEOF\n)\"",
    ];
    for (const cmd of safe) expect(output('codex', [...start(), command(cmd)])[0], cmd).toMatchObject({ edit_state: 'known', code_edited_at: null });
    for (const cmd of unsafe) expect(output('codex', [...start(), command(cmd)])[0].edit_state, cmd).toBe('possible');
  });
  it('preserves the committed test hash and count for descriptor redirection', () => {
    const turn = output('codex', [...start(), command('npm test 2>&1 | tail -5')])[0];
    const hash = createHash('sha256').update('.\0npm test 2>&1').digest('hex');
    expect(turn.edit_state).toBe('possible');
    expect(turn.test_runs).toHaveLength(1);
    expect(turn.test_runs[0].command_hash).toBe(hash);
  });
  it('resolves only literal quoted cd targets for test hashes', () => {
    const get = (cmd: string, cwd = '/workspace') => output('codex', [...start(), command(cmd, { cwd })])[0];
    for (const quote of ["'", '"']) {
      const turn = get(`cd ${quote}path with space${quote} && npm test`);
      expect(turn).toMatchObject({ edit_state: 'known', code_edited_at: null });
      expect(turn.test_runs[0].command_hash).toBe(get('npm test', '/workspace/path with space').test_runs[0].command_hash);
      expect(get(`cd ${quote}/workspace/path with space${quote} && npm test`).test_runs[0].command_hash).toBe(turn.test_runs[0].command_hash);
    }
    for (const target of ['-', '~x', '"$X"', '"a`x`"', '"a\\b"']) {
      const turn = get(`cd ${target} && npm test`);
      expect(turn.edit_state).toBe('possible'); expect(turn.test_runs[0].command_hash).toBeNull();
    }
    expect(get("cd 'path with space' && cd 'sub dir' && npm test").test_runs[0].command_hash).toBe(get('npm test', '/workspace/path with space/sub dir').test_runs[0].command_hash);
    expect(get('npm test 2>/dev/null').test_runs[0].command_hash).not.toBe(get('npm test').test_runs[0].command_hash);
  });
  it('extracts commit subjects from shell command forms', () => {
    const cases = [
      ['git -c user.name=x -c user.email="a b" commit -m "subject"', ['subject']],
      ['git -C "/path with space" -c x=y commit -m s', ['s']],
      ['echo hi\ngit commit -m later', ['later']],
      ['cat <<<"x"\ngit commit -m after', ['after']],
      ['grep a <<< word\ngit commit -m after2', ['after2']],
      ['git -c x=y \\\n commit -m continued', ['continued']],
      ["git commit -q -F - <<'EOF'\n\nsubject\nbody\nEOF", ['subject']],
      ['git commit -F - <<EOF\nsubject\nEOF', ['subject']],
      ['git commit --file=- <<EOF\nsubject\nEOF', ['subject']],
      ['git commit -m "one; two | three && four\nbody" -m second', ['one; two | three && four']],
      ['git commit -qm "first"; git commit --message=second', ['first', 'second']],
      ['git commit -am "first|second" && git commit -m "next"', ['first|second', 'next']],
      ["git commit -m \"$(cat <<'EOF'\nsubject\nbody\nEOF\n)\"", ['subject']],
    ] as const;
    for (const [cmd, subjects] of cases) expect(output('codex', [...start(), command(cmd)])[0].commit_attempts.map((x: any) => x.subject), cmd).toEqual(subjects);
  });
  it('ignores commit text that is not a commit invocation with a message', () => {
    for (const cmd of ['echo "git commit -m x"', 'echo "text; git commit -m x"', "rg 'git commit -m'", "python3 - <<'PY'\ngit commit -m \"x\"\nPY", "cat >> notes <<'EOF'\ngit commit -m x\nEOF", '# git commit -m x', 'echo hi # git commit -m x', 'git commit --amend --no-edit', 'git commit -F somefile']) {
      expect(output('codex', [...start(), command(cmd)])[0].commit_attempts, cmd).toEqual([]);
    }
  });
  it('masks and limits commit subjects while preserving command safety and test evidence', () => {
    const token = 'sk-' + 'z'.repeat(30);
    const turn = output('codex', [...start(), command(`git commit -m "${token} ${'a'.repeat(1200)}" && npm test`)])[0];
    expect(turn.commit_attempts[0].subject).toBe(('[redacted-secret] ' + 'a'.repeat(1200)).slice(0, 1000));
    expect(turn).toMatchObject({ edit_state: 'known', code_edited_at: null, test_runs: [{ outcome: 'passed', passed_count: 1 }] });
  });
  const response = (text: string, kinds?: string[]) => ({ timestamp: '2026-12-12T12:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: kinds ? { content_item_kinds: kinds } : {} } });
  const context = { timestamp: date, type: 'turn_context', payload: { turn_id: 'turn-a' } };
  it('uses fork origin for copied requests and their tool results', () => {
    const original = output('claude', [claude('original', 'work')])[0];
    const rows = [claude('copy', 'work', { sessionId: 'copy-session', forkedFrom: { sessionId: 'session-a', messageUuid: 'original' } }), { type: 'assistant', sessionId: 'copy-session', forkedFrom: { sessionId: 'session-a' }, timestamp: date, cwd: '/workspace', message: { content: [{ type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'npm test' } }] } }, { type: 'user', sessionId: 'copy-session', forkedFrom: { sessionId: 'session-a' }, timestamp: date, message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: '1 passed' }] } }];
    expect(output('claude', rows)[0]).toMatchObject({ origin_key: original.origin_key, test_runs: [{ outcome: 'passed' }] });
  });
  it('deduplicates Codex forms by turn and text in either order and filters injected parts', () => {
    const item = event({ type: 'UserMessage', text: 'work' });
    for (const rows of [[item, response(' work ', ['user.text'])], [response(' work ', ['user.text']), item]]) expect(output('codex', [meta('s'), context, ...rows])).toHaveLength(1);
    const mixed = { ...response('injected', ['agents_md.instructions', 'user.text']), payload: { ...response('injected').payload, content: [{ type: 'input_text', text: 'injected' }, { type: 'input_text', text: 'real' }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['agents_md.instructions', 'user.text'] } } };
    expect(output('codex', [meta('s'), mixed, response('injected', ['unknown'])]).map((t: any) => t.request_text)).toEqual(['real']);
    for (const source of ['automation', { subagent: {} }]) expect(output('codex', [{ ...meta('s'), payload: { id: 's', thread_source: source } }, item])).toHaveLength(0);
  });
  it('marks raw Codex edit-capable calls unknown without completed evidence', () => {
    for (const type of ['function_call', 'custom_tool_call']) for (const name of ['exec', 'shell', 'shell_command', 'exec_command', 'local_shell', 'apply_patch']) {
      expect(output('codex', [...start(), { timestamp: date, type: 'response_item', payload: { type, name } }])[0].edit_state).toBe('unknown');
    }
  });
  it('never lowers unknown or possible after an edit', () => {
    for (const [cmd, expected] of [['mystery', 'possible'], ['mystery', 'unknown']] as const) {
      const status = expected === 'unknown' ? 'running' : 'completed';
      expect(output('codex', [...start(), command(cmd, { status, exit_code: null }), event({ type: 'FileChange', changes: { 'src/a.ts': {} } })])[0].edit_state).toBe(expected);
    }
  });
  it('treats delegated Claude tools and background commands conservatively', () => {
    for (const name of ['Agent', 'Task', 'Workflow', 'Bash']) {
      const input = name === 'Bash' ? { command: 'npm test', run_in_background: true } : {};
      const rows = [claude('a', 'work'), { type: 'assistant', sessionId: 'session-a', timestamp: date, cwd: '/workspace', message: { content: [{ type: 'tool_use', id: 'x', name, input }] } }, { type: 'user', sessionId: 'session-a', timestamp: date, message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: '1 passed' }] } }];
      const turn = output('claude', rows)[0];
      expect(turn.edit_state).toBe(name === 'Bash' ? 'unknown' : 'possible');
      if (name === 'Bash') expect(turn.test_runs[0]).toMatchObject({ outcome: 'inconclusive', ended_at: null });
    }
  });
  it('recognizes only safe shell forms and extracts combined commit flags', () => {
    for (const cmd of ['cd core', 'git add .', 'grep word file', 'rg word']) expect(output('codex', [...start(), command(cmd)])[0].edit_state).toBe('known');
    for (const cmd of ['vitest & rm -rf x', 'rg --pre tool word', 'echo hi > file', 'echo $(pwd)']) expect(output('codex', [...start(), command(cmd)])[0].edit_state).toBe('possible');
    expect(output('codex', [...start(), command('python -m pytest')])[0].test_runs).toHaveLength(1);
    for (const flag of ['-am', '-qm']) expect(output('codex', [...start(), command(`git commit ${flag} 'subject'`)])[0].commit_attempts[0].subject).toBe('subject');
  });
  it('hashes the effective directory after cd and rejects unknown targets', () => {
    const get = (cmd: string, cwd = '/workspace') => output('codex', [...start(), command(cmd, { cwd })])[0].test_runs[0].command_hash;
    expect(get('cd core && npm test')).toBe(get('npm test', '/workspace/core'));
    expect(get('cd core && npm test')).not.toBe(get('cd ui && npm test'));
    expect(get('cd "$DIR" && npm test')).toBeNull();
  });
  it('does not mistake lower-case fail for failure and supports node summaries and multiple runners', () => {
    const get = (cmd: string, text: string) => output('codex', [...start(), command(cmd, { aggregated_output: text })])[0].test_runs;
    expect(get('node --test', 'should not fail\nℹ pass 2\nℹ fail 0')[0]).toMatchObject({ outcome: 'passed', passed_count: 2 });
    expect(get('node --test', 'ℹ fail 1')[0].outcome).toBe('failed');
    expect(get('npm test && pytest', '2 passed').map((x: any) => x.outcome)).toEqual(['inconclusive', 'inconclusive']);
  });
  it('recognises tests run with variables, a program path, parentheses or unittest', () => {
    const get = (cmd: string, text = '3 passed') => output('codex', [...start(), command(cmd, { aggregated_output: text })])[0];
    for (const cmd of ['CI=1 npm test', "A='x y' B=2 npx vitest run", 'PATH=/opt/tools/bin:$PATH npx vitest run', 'engine/.venv/bin/python -m pytest -q', '/opt/tools/bin/python3.12 -m pytest', '"/opt/my tools/bin/python3" -m pytest', './node_modules/.bin/vitest run', 'node node_modules/vitest/vitest.mjs run', '(npm test | tail -5)', '(cd core && npm test)', 'python3 -m unittest discover'])
      expect(get(cmd).test_runs, cmd).toMatchObject([{ outcome: 'passed', passed_count: 3 }]);
    for (const cmd of ['CI=1 npm test', 'engine/.venv/bin/python -m pytest', '(cd core && npm test)', 'python3 -m unittest'])
      expect(get(cmd).edit_state, cmd).toBe('known');
    for (const cmd of ['tests/pytest/run.sh', './vitest.config.ts', 'echo python3 -m unittest', 'X=1 python3 build.py', 'python3 -m unittest_helper', 'node scripts/build.mjs vitest.mjs', 'runner=(npm test)', 'X="npm test" ls'])
      expect(get(cmd).test_runs, cmd).toHaveLength(0);
    expect(get('(rm -rf x; npm test)').edit_state).toBe('possible');
    expect(get('CI=1 npm test; rm -rf x').edit_state).toBe('possible');
  });
  it('keeps variables and directories in the identity of a test run', () => {
    const get = (cmd: string, cwd = '/workspace') => output('codex', [...start(), command(cmd, { cwd })])[0].test_runs.map((x: any) => x.command_hash);
    expect(get('CI=1 npm test')[0]).not.toBe(get('npm test')[0]);
    expect(get('CI=1 npm test')).toEqual(get('CI=1 npm test'));
    expect(get('X=$Y npm test')).toEqual([null]);
    expect(get('(npm test)')).toEqual(get('npm test'));
    expect(get('(cd core && npm test)')).toEqual(get('npm test', '/workspace/core'));
    expect(get('(cd core && npm test); npm test')).toEqual([get('npm test', '/workspace/core')[0], get('npm test')[0]]);
  });
  it('knows which failed runs a full passing test run covers', () => {
    const seen = new Map<string, any>();
    const run = (cmd: string, text = '3 passed', cwd = '/workspace') => {
      const key = JSON.stringify([cmd, text, cwd]);
      if (!seen.has(key)) seen.set(key, read(cmd, text, cwd));
      return seen.get(key);
    };
    const read = (cmd: string, text: string, cwd: string) => output('codex', [...start(), command(cmd, { cwd, aggregated_output: text })])[0].test_runs[0];
    const vitest = ' Test Files  84 passed (84)\n      Tests  1196 passed (1196)\n   Start at  10:00:00\n   Duration  9.00s';
    const script = (text: string) => `\n> pkg@1.0.0 test\n> ${text}\n\n`;
    const own = (cmd: string) => /unittest/.test(cmd) ? 'Ran 3 tests in 0.1s\n\nOK' : /pytest/.test(cmd) ? '3 passed in 0.1s' : /cargo/.test(cmd) ? 'test result: ok. 3 passed; 0 failed' : /npm/.test(cmd) ? script('vitest run') + vitest : vitest;
    const clears = (full: string, failed: string, text = own(full), failText = '1 failed') => {
      const pass = run(full, text), fail = run(failed, failText);
      return pass.covers.some((x: string) => fail.covered_by.includes(x));
    };
    for (const [full, failed] of [
      ['npx vitest run', 'npx vitest run test/a.test.ts 2>&1 | tail -5'], ['npx vitest run 2>&1 | tail -5', "npx vitest run test/a.test.ts -t 'some name'"],
      ['node node_modules/vitest/vitest.mjs run --reporter=dot', 'npx vitest run a b'], ['PATH=/opt/n/bin:$PATH npx vitest run', 'npx vitest run a'],
      ['pytest -q', 'pytest tests/test_a.py::test_x -q -p no:cacheprovider'], ['.venv/bin/python -m pytest tests -q', 'pytest tests/test_a.py -x -k name'],
      ['pytest', 'pytest tests'], ['pytest engine/tests', 'pytest /workspace/engine/tests/test_a.py'],
      ['python3 -m unittest discover -s tests -q', 'python3 -m unittest tests.test_a.Case -q'], ["python3 -m unittest discover -s tests -p 'test*.py'", 'python3 -m unittest discover -s tests'],
      ['python3 -m unittest discover', 'python3 -m unittest test_beats'], ['npm test', 'npm test -- a.test.ts'], ['npm run test', 'npm test'], ['cargo test', 'cargo test some_name'],
    ] as const) expect(clears(full, failed), `${full} / ${failed}`).toBe(true);
    for (const [full, failed] of [
      // Not a full run.
      ['npx vitest run test/b.test.ts', 'npx vitest run test/a.test.ts'], ["npx vitest run -t 'x'", 'npx vitest run a'], ['npx vitest run --changed', 'npx vitest run a'], ['npx vitest run --shard=1/2', 'npx vitest run a'],
      ['pytest -k x', 'pytest tests/test_a.py'], ['pytest tests/unit', 'pytest tests/unit/test_a.py'], ['pytest --lf', 'pytest'], ['npm test -- a', 'npm test'],
      ['python3 -m unittest tests.test_a', 'python3 -m unittest tests.test_a.Case'], ["python3 -m unittest discover -s tests -p 'test_scrape*.py'", 'python3 -m unittest tests.test_scrape_a'],
      // The failed run lies outside, or may lie outside, what the full run covers.
      ['pytest tests', 'pytest'], ['pytest tests', 'pytest engine/test_a.py'], ['pytest', 'pytest -m slow'], ['pytest', 'pytest ../other/test_a.py'], ['pytest', 'pytest checks.py'],
      ['npx vitest run', 'npx vitest run --config e2e.config.ts'], ['npx vitest run', 'pytest tests'], ['python3 -m unittest discover -s tests', 'python3 -m unittest tools.test_a'],
      ['npx vitest run', 'SLOW=1 npx vitest run a'], ['npx vitest run', 'export SLOW=1 && npx vitest run a'], ['npx vitest run', 'npx vitest run "$FILE"'], ['cargo test', 'cargo test -- --ignored'], ['pytest $ARGS', 'pytest'],
    ] as const) expect(clears(full, failed), `${full} / ${failed}`).toBe(false);
    // A package script counts only when the output shows the script and that script is itself a full run.
    for (const [cmd, text, expected] of [
      ['npm test', script('vitest run') + vitest, true], ['yarn test', '$ vitest run\n' + vitest, true],
      ['npm test', vitest, false], ['npm test', script('vitest run test/unit') + vitest, false], ['yarn test', '$ vitest run test/unit\n' + vitest, false],
      ['npm test', script('npx vitest@3 run test/unit') + vitest, false], ['npm test', script('vitest run') + vitest + '\nnpm error code 1', false],
    ] as const) expect(clears(cmd, 'npx vitest run a', text), `${cmd} ${text}`).toBe(expected);
    // Another directory is another suite, and only a passed run covers anything.
    expect(run('npx vitest run', vitest, '/workspace/core').covers).not.toEqual(run('npx vitest run', vitest).covers);
    expect(run('(cd core && npx vitest run)', vitest).covers).toEqual(run('npx vitest run', vitest, '/workspace/core').covers);
    // Another program on the same line may also print "passed"; the runner's own summary is required.
    expect(run('openspec validate --all && npx vitest run', '15 passed, 0 failed').covers).toEqual([]);
    expect(run('npx vitest run', '15 passed, 0 failed').covers).toEqual([]);
    expect(run('npx vitest run', vitest.replace(/(\d+ passed)/g, '\u001b[1m\u001b[32m$1\u001b[39m\u001b[22m')).covers).toHaveLength(1);
    // Output that is cut short, or that shows any trouble, does not prove that everything passed.
    for (const [cmd, text] of [
      ['npx vitest run 2>&1 | tail -4', '      Tests  1 passed (1)\n   Start at  10:00:00\n   Duration  9.00s'], ['npx vitest run | grep "Tests "', '      Tests  1 passed (1)'],
      ['npx vitest run | grep -E "Test Files|Tests "', ' Test Files  1 passed (1)\n      Tests  1 passed (1)'],
      ['npx vitest run', vitest.replace('84 passed (84)', '81 passed (84)')], ['npx vitest run', vitest.replace('(1196)', '(1200)')], ['npx jest', 'Test Suites: 2 passed, 2 of 5 total\nTests:       3 passed, 3 total'],
      ['npx vitest run | grep -vi error', vitest], ['npx vitest run | grep -E "Test Files|Tests|Start|Duration"', vitest], ['npm test | grep -v error', script('vitest run') + vitest], ['pytest | grep -oE "[0-9]+ passed.*"', '3 passed in 0.1s'],
      ['cargo test 2>/dev/null | tail -20', 'test result: ok. 3 passed; 0 failed'], ['swift test 2>/dev/null', 'Executed 3 tests, with 0 failures'],
      ['npx vitest run', vitest.replace('84 passed', '1 failed | 83 passed')], ['npx vitest run', vitest.replace('   Start', '\u001b[31m     Errors \u001b[39m \u001b[1m1 error\u001b[22m\n   Start')],
      ['npx jest | tail -4', 'Tests:       3 passed, 3 total\nSnapshots:   0 total\nTime:        1 s'], ['npx jest', 'Test Suites: 1 failed, 1 passed, 2 total\nTests:       3 passed, 3 total'],
      ['cargo test --no-fail-fast 2>&1 | tail -6', 'test result: ok. 3 passed; 0 failed'], ['cargo test', 'test result: ok. 3 passed; 0 failed\nerror: 1 target failed:'],
      ['pytest', '1 failed, 9 passed in 0.2s'], ['pytest', 'no summary'], ['pytest', '\u001b[32m9 passed\u001b[0m, \u001b[31m\u001b[1m1 error\u001b[0m in 0.3s'], ['pytest', '9 passed, 3 deselected in 0.3s'], ['pytest', '9 passed'],
      ['swift test', 'Executed 3 tests, with 0 failures (0 unexpected)\n✘ Test run with 2 tests failed after 0.1 seconds'], ['swift test', 'Executed 3 tests, with 0 failures (0 unexpected)\nerror: Exited with unexpected signal code 5'],
    ] as const) expect(run(cmd, text).covers, `${cmd}: ${text}`).toEqual([]);
    expect(run('npx jest', 'Test Suites: 2 passed, 2 total\nTests:       3 passed, 3 total\nSnapshots:   0 total').covers).toHaveLength(1);
    // The rest of the shell line must not leave the directory, variables, code or output in doubt.
    for (const cmd of [
      'cd core && npx vitest run 2>&1 | tail -8', 'export PATH=/x:$PATH && npx vitest run; npx tsc --noEmit; git status --short', "python3 - <<'EOF'\nopen('a','w')\nEOF\nnpx vitest run",
      'npx vitest run && git add -A && git commit -m "x"', 'source .venv/bin/activate && npx vitest run',
    ]) expect(run(cmd, vitest).covers, cmd).toHaveLength(1);
    for (const cmd of [
      'pushd core && npx vitest run', '{ cd core; npx vitest run; }', 'for d in core web; do cd /workspace/$d; npx vitest run; done', 'export PATH=/x:/y SKIP_SLOW=1 && npx vitest run', 'source .env.fast && npx vitest run', 'SKIP=1; npx vitest run', 'unset CI; npx vitest run',
      'npx vitest run > /tmp/full.log 2>&1; npm run test:unit', 'npx vitest run > /tmp/full.log 2>&1; cat /tmp/old.log', 'npx vitest run | tail -1; cat old.log', 'git stash && npx vitest run; git stash pop', 'cp a.bak a.ts && npx vitest run', 'npx vitest run; cp a.bak a.ts',
      "cat > README.md <<'EOF'\ncd core\nEOF\nnpx vitest run", 'npx vitest run | sed s/failed/passed/', 'eval "$X" && npx vitest run', 'echo "$(cp a b)" && npx vitest run', 'npx vitest run &',
    ]) expect(run(cmd, vitest).covers, cmd).toEqual([]);
    // A failure is attributed to a directory only when that directory is certain.
    for (const cmd of ['pushd core && npx vitest run a', '{ cd core; npx vitest run a; }', 'for d in core web; do cd $d; npx vitest run a; done', 'source .env && npx vitest run a']) expect(clears('npx vitest run', cmd), cmd).toBe(false);
    expect(clears('npx vitest run', 'cp a.bak a.ts; npx vitest run a')).toBe(true);
    // A plain assignment stays in the shell, unless it renames a setting that test tools read.
    expect(clears('npx vitest run', 'B=/tmp/a.bak; cp a.ts $B\nm(){ echo M; npx vitest run a 2>&1 | tail -1; cp $B a.ts; }\nm')).toBe(true);
    expect(clears('npx vitest run', 'CI=1; npx vitest run a')).toBe(false);
    expect(clears('npx vitest run', 'FOO=2 CI=1; npx vitest run a')).toBe(false);
    // One line of the unittest or pytest summary holds the whole verdict, so a filter cannot hide a failure.
    expect(run('python3 -m unittest discover -s tests 2>&1 | grep -E "^(Ran|OK|FAILED)"', 'Ran 3 tests in 0.1s\nOK').covers).toHaveLength(2);
    expect(run('npx vitest run', vitest.replace('84 passed (84)', '83 passed | 1 skipped (84)').replace('1196 passed', '1190 passed | 5 skipped | 1 todo')).covers).toHaveLength(1);
    expect(clears('npx vitest run', 'm(){ cd core; npx vitest run a; }; m')).toBe(false);
    // A narrower discovery pattern leaves out files without the underscore.
    const discover = "python3 -m unittest discover -s tests -p 'test_*.py'";
    expect(clears(discover, 'python3 -m unittest tests.test_a')).toBe(true);
    expect(clears(discover, 'python3 -m unittest tests.testfoo')).toBe(false);
    expect(clears(discover, 'python3 -m unittest discover -s tests')).toBe(false);
    // A filter without a target must not break reading the conversation.
    expect(run('python3 -m unittest -k foo', 'Ran 3 tests in 0.1s\n\nOK').covers).toEqual([]);
    expect(run('npm test; npm test').covers).toEqual([]);
    // Claude reports a failed shell line separately from its output.
    const claudeRun = (is_error: boolean) => output('claude', [claude('a', 'work'), { type: 'assistant', sessionId: 'session-a', timestamp: date, cwd: '/workspace', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'npx vitest run' } }] } }, { type: 'user', sessionId: 'session-a', timestamp: date, message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error, content: vitest }] } }])[0].test_runs[0];
    expect(claudeRun(false).covers).toHaveLength(1);
    expect(claudeRun(true).covers).toEqual([]);
  });
  it('records the branch of each test run, not of the turn, and only when it is certain', () => {
    // A main checkout has a .git folder; a linked worktree has a .git file.
    const base = mkdtempSync(join(tmpdir(), 'checkout-'));
    mkdirSync(join(base, '.git')); mkdirSync(join(base, 'core'));
    mkdirSync(join(base, '.claude/worktrees/x/core'), { recursive: true }); writeFileSync(join(base, '.claude/worktrees/x/.git'), 'gitdir: elsewhere');
    mkdirSync(join(base, 'sibling')); writeFileSync(join(base, 'sibling/.git'), 'gitdir: elsewhere');
    const branches = (steps: [string, string, string?, string?][], roots = [base], first = base) => {
      const rows: unknown[] = [claude('a', 'work', { gitBranch: 'main', cwd: first })];
      steps.forEach(([cmd, before, after = before, cwd = base], i) => rows.push(
        { type: 'assistant', sessionId: 'session-a', timestamp: date, cwd, gitBranch: before, message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: cmd } }] } },
        { type: 'user', sessionId: 'session-a', timestamp: date, cwd, gitBranch: after, message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: '3 passed' }] } }));
      const result = run('claude', rows, 100000, roots);
      return JSON.parse(result.stdout).turns[0].test_runs.map((r: any) => r.run_branch);
    };
    expect(branches([['npx vitest run a', 'main'], ['git checkout -b fix/a', 'main'], ['npx vitest run a', 'fix/a'], ['cd core && npx vitest run a', 'fix/a']])).toEqual(['main', 'fix/a', 'fix/a']);
    // Switched during the command, on its line, detached, or not recorded.
    expect(branches([['npx vitest run a', 'main', 'fix/a'], ['git checkout -b fix/a && npx vitest run a', 'main'], ['git -C . switch x; npx vitest run a', 'main'], ['git worktree add ../x && npx vitest run a', 'main'], ['npx vitest run a', 'HEAD'], ['npx vitest run a', '']])).toEqual([null, null, null, null, null, null]);
    // The recorded branch belongs to the working directory, not to another checkout the line enters.
    const roots = [base, join(base, '.claude/worktrees/x'), join(base, 'sibling')];
    for (const cmd of ['cd .claude/worktrees/x && npx vitest run a', `cd ${join(base, 'sibling')} && npx vitest run a`, 'cd .claude/worktrees/unlisted/core && npx vitest run a']) expect(branches([[cmd, 'main']], roots), cmd).toEqual([null]);
    // Claude may keep recording the main checkout's branch while working in a worktree.
    expect(branches([['npx vitest run a', 'fix/x', 'fix/x', join(base, '.claude/worktrees/x/core')], ['npx vitest run a', 'fix/x', 'fix/x', join(base, 'sibling')]], roots)).toEqual([null, null]);
    // A conversation that began in a worktree may keep its branch after moving to the main checkout.
    expect(branches([['npx vitest run a', 'fix/x']], roots, join(base, '.claude/worktrees/x'))).toEqual([null]);
    // Outside every known checkout, or in a folder that is not a checkout.
    expect(branches([['npx vitest run a', 'main', 'main', '/nowhere']], roots)).toEqual([null]);
    // Codex records only the branch at the start of the conversation.
    expect(output('codex', [...start(), command('npx vitest run a', { aggregated_output: '3 passed' })])[0].test_runs[0].run_branch).toBeNull();
  });
  it('reads long output and long commands without slowing down', () => {
    const at = Date.now();
    output('codex', [...start(), command('npx vitest run a', { aggregated_output: '1 passed '.repeat(20000) }), command('npx vitest run' + ' '.repeat(50000) + 'a', { aggregated_output: '1 passed' })]);
    expect(Date.now() - at).toBeLessThan(1000);
  });
  it('reads unittest results without counting skipped, failed or empty runs as passed', () => {
    const get = (text: string) => output('codex', [...start(), command('python3 -m unittest', { aggregated_output: text })])[0].test_runs[0];
    expect(get('....\n-----\nRan 368 tests in 1.234s\n\nOK\n')).toMatchObject({ outcome: 'passed', passed_count: 368 });
    expect(get('Ran 5 tests in 0.1s\r\n\r\nOK (skipped=2)')).toMatchObject({ outcome: 'passed', passed_count: 3 });
    expect(get('Ran 2 tests in 0.1s\n\nOK (skipped=2)').outcome).toBe('inconclusive');
    expect(get('Ran 0 tests in 0.0s\n\nOK').outcome).toBe('inconclusive');
    expect(get('Ran 5 tests in 0.1s\n\nFAILED (failures=1)').outcome).toBe('failed');
    expect(get('Ran 5 tests in 0.1s').outcome).toBe('inconclusive');
    expect(get('OK').outcome).toBe('inconclusive');
  });
  it('excludes sessions started by codex exec but keeps ones opened in the app', () => {
    const session = (extra: object) => { const row = meta('codex-a'); Object.assign(row.payload, extra); return [row, event({ type: 'UserMessage', id: 'u', text: 'work' })]; };
    expect(output('codex', session({ source: 'exec', originator: 'codex_exec', thread_source: 'user' }))).toHaveLength(0);
    expect(output('codex', session({ source: 'vscode', originator: 'Codex Desktop', thread_source: 'user' }))).toHaveLength(1);
    expect(output('codex', session({ source: 'cli' }))).toHaveLength(1);
  });
  it('filters provider prompts that earlier versions of the app sent for diaries', () => {
    const oldPrompt = ['Custom diary prompt', '', 'SAFETY_CONSTRAINTS:', '只根據下方 STRUCTURED_DATA 產生內容。', '', 'STRUCTURED_DATA:', 'date=2026-12-12'].join('\n');
    expect(output('claude', [claude('0', oldPrompt)])).toHaveLength(0);
  });
  it('retains completed Codex evidence and leaves safe background reads known', () => {
    const call = { timestamp: date, type: 'response_item', payload: { type: 'function_call', name: 'exec_command' } };
    expect(output('codex', [...start(), call, command('git status')])[0].edit_state).toBe('known');
    const rows = [claude('a', 'work'), { type: 'assistant', sessionId: 'session-a', timestamp: date, cwd: '/workspace', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'git status', run_in_background: true } }] } }, { type: 'user', sessionId: 'session-a', timestamp: date, message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } }];
    expect(output('claude', rows)[0].edit_state).toBe('known');
  });
  it('strips reminders and excludes interruptions and provider prompts', () => {
    const rows = [claude('a', '<system-reminder>noise</system-reminder>\nPlease fix this'), claude('b', '[Request interrupted by user for tool use]')];
    expect(output('claude', rows).map((t: any) => t.request_text)).toEqual(['Please fix this']);
  });
});

it('matches local Codex file URIs to the same literal test directory, failing closed on malformed or remote sources', () => {
  function evidence(cwd:string, exit_code=0) {
    const output=run('codex',[meta('s'),event({type:'UserMessage',text:'work'}),
      event({type:'CommandExecution',cwd,command:'npm test',status:'completed',exit_code,aggregated_output:'2 passed'})]);
    return JSON.parse(output.stdout).turns[0].test_runs[0];
  }
  const plain=evidence('/workspace/開發 log');
  expect(plain.command_hash).toBeTruthy();
  expect(evidence('file:///workspace/%E9%96%8B%E7%99%BC%20log')).toEqual(plain);
  expect(evidence('file:///workspace/core').command_hash).not.toBe(plain.command_hash);
  for(const cwd of ['file://server/workspace','file:///workspace/%2Fetc','file:///workspace/%00','file:///workspace?x','file:///workspace#x','file:///workspace/%zz','file:///other','file:///workspace/../other'])
    expect(evidence(cwd).command_hash,cwd).toBeNull();
  expect(evidence('file:///workspace',1).outcome).not.toBe('passed');
});

it('does not turn documentation inside a quoted heredoc into tests and equates only literal filter quoting',()=>{
  const commands=["cat > notes <<'DOC'\nnpm test 136 checks\nDOC\nnpm test -- example -t 'URI' 2>&1 | tail -5",
    'npm test -- example -t URI 2>&1','npm test -- example -t "URI" 2>&1','npm test -- example -t OTHER 2>&1',
    "npm test -- example -t 'a b' 2>&1", 'npm test -- example -t a b 2>&1'];
  const result=run('codex',[meta('s'),event({type:'UserMessage',text:'work'}),...commands.map(command=>
    event({type:'CommandExecution',command,cwd:'file:///workspace',status:'completed',exit_code:0,aggregated_output:'2 passed'}))]);
  const runs=JSON.parse(result.stdout).turns[0].test_runs;
  expect(runs).toHaveLength(6);
  expect(runs[0].outcome).toBe('passed');
  expect(runs[0].command_hash).toBe(runs[1].command_hash);
  expect(runs[1].command_hash).toBe(runs[2].command_hash);
  expect(runs[1].command_hash).not.toBe(runs[3].command_hash);
  expect(runs[4].command_hash).not.toBe(runs[5].command_hash);
});

describe('commit lines and certain edits', () => {
  const output = (rows: unknown[]) => JSON.parse(run('codex', rows).stdout).turns[0];
  const command = (value: string) => event({ type: 'CommandExecution', command: ['/bin/sh', '-c', value], cwd: '/workspace', status: 'completed', aggregated_output: '' });
  const start = () => [meta('s'), event({ type: 'UserMessage', text: 'work' })];
  it('does not count the rest of a line that contains a plain git commit as a code change', () => {
    for (const cmd of ['git add a.ts && git commit -q -m "subject" && git push 2>&1', 'cd /workspace && git add -A && git commit -m "subject"; git log --oneline | head -3', 'rm tmp.txt && git commit -m "subject"', 'set -e\nfiles=(a b)\ngit add "${files[@]}"\ngit commit -q -m "subject" 2>&1']) {
      expect(output([...start(), command(cmd)]), cmd).toMatchObject({ edit_state: 'known', code_edited_at: null, code_edited_known_at: null });
    }
  });
  it('still counts a commit whose own text can run code, and any line without a commit', () => {
    for (const cmd of ['git commit -m "$(rm x)"', 'git commit -m "`rm x`"', 'rm x && echo done']) {
      expect(output([...start(), command(cmd)]).code_edited_at, cmd).toBe(date);
    }
  });
  it('records a file-tool edit as a certain edit and a shell guess only as a possible one', () => {
    const file = output([...start(), event({ type: 'FileChange', changes: { 'src/a.ts': {} } })]);
    expect(file).toMatchObject({ edit_state: 'known', code_edited_at: date, code_edited_known_at: date });
    const guess = output([...start(), command('rm x')]);
    expect(guess).toMatchObject({ edit_state: 'possible', code_edited_at: date, code_edited_known_at: null });
    const both = output([...start(), event({ type: 'FileChange', changes: { 'src/a.ts': {} } }), command('rm x')]);
    expect(both).toMatchObject({ code_edited_at: date, code_edited_known_at: date });
  });
  it('does not treat commit-tree or a dry run as a commit line', () => {
    for (const cmd of ['git commit-tree abc && rm x', 'git commit --dry-run && npm run build'])
      expect(output([...start(), command(cmd)]).edit_state, cmd).toBe('possible');
  });
});
