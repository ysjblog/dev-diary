import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { maskConversationText, maskOrDrop, maskAndTruncate } from '../src/services/maskConversationText.mjs';

const secret = 'abc' + 'DEF123456789xyz';
const samples = [
  `/Users/demo/MyProject/file`, `/a/b`, `~/folder/file`, `$HOME/folder/file`, `C:\\Users\\demo\\file`, `"/Volumes/My Drive/my file"`,
  'person' + '@example.test', `https://user:${secret}@example.test/a`, `https://example.test/?access_token=${secret}`,
  ...['api_key', 'apikey', 'token', 'access_token', 'refresh_token', 'password', 'passwd', 'pwd', 'secret', 'client_secret', 'private_key', 'AWS_SECRET_ACCESS_KEY', 'SOMETHING_TOKEN', 'source_log_ref'].map(k => `${k}=${secret}`),
  `"password":"${secret}"`, `Authorization: Bearer ${secret}`, `Basic ${secret}`,
  'eyJ' + 'abcdefghi.eyJabcdefgh.abcdefghijk',
  '-----BEGIN ' + 'PRIVATE KEY-----\n' + secret + '\n-----END ' + 'PRIVATE KEY-----',
  '-----BEGIN ' + 'PRIVATE KEY-----\n' + secret,
  ...['sk-proj-', 'sk-ant-', 'xoxb-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'AKIA', 'ASIA', 'AIza', 'ya29.'].map(p => p + secret),
];

describe('shared conversation masking', () => {
  it.each([...samples, `OPENAI_API_KEY=${secret}`, `password: ${secret}`, `密碼是 ${secret}`, `{"api_key":"${secret}"}`, `AWS_SECRET_ACCESS_KEY=${secret}`])('is idempotent for fixture %#', (input) => {
    const once = maskConversationText(input);
    expect(once.ok).toBe(true);
    if (once.ok) expect(maskConversationText(once.value)).toEqual(once);
  });
  it('does not trust an incomplete or extended placeholder', () => {
    for (const value of ['[redacted-', '[redacted-secret]extra', '[redacted-madeup]']) {
      expect(maskOrDrop(`password=${value}`)).toBe('password=[redacted-secret]');
    }
  });
  it.each([
    `密碼: "abc ${secret}`,
    `password: 'abc ${secret}`,
    `run --token \`abc ${secret}`,
    `?code=“abc ${secret}`,
    `curl -u "user:abc ${secret}`,
  ])('masks the entire unclosed quoted value: %s', (input) => {
    expect(maskOrDrop(input)).not.toContain(secret);
  });
  it.each(['SECRET_KEY', 'DJANGO_SECRET_KEY', 'secret_key', 'passphrase', 'credentials', 'password_hash', 'X-Amz-Signature'])('masks contained secret key %s', (key) => {
    for (const input of [`${key}=${secret}`, `${key} = "abc ${secret}"`, `?${key}=${secret}`]) {
      expect(maskOrDrop(input)).not.toContain(secret);
    }
  });
  it('masks full-width separators and Chinese prose separators', () => {
    for (const input of [`password：${secret}`, `密碼是 ${secret}`, `權杖為：${secret}`, `--token="abc ${secret}"`, `password=“abc ${secret}”`]) {
      expect(maskOrDrop(input)).not.toContain(secret);
    }
  });
  it('masks complete quoted paths while preserving routes and dates', () => {
    for (const input of ['"/Users/x/a b.txt"', `"/Users/a b/${secret}"`]) {
      const masked = maskOrDrop(input);
      expect(masked).not.toContain('b.txt');
      expect(masked).not.toContain(secret);
      expect(masked).toBe('"[redacted-path]"');
    }
    expect(maskOrDrop('"/api/projects/123" /2026/12/13 "/2026/12/13"')).toBe('"/api/projects/123" /2026/12/13 "/2026/12/13"');
  });
  it.each([
    ['quote slashes', '"' + '/'.repeat(4000), 200],
    ['home slashes', '"~' + '/'.repeat(4000), 200],
    ['path slashes', '"/' + 'a/'.repeat(2000), 200],
    ['key prefix', 'a'.repeat(200000) + '=value', 1000],
    ['unclosed quote', 'password="' + 'a'.repeat(200000), 1000],
  ])('handles %s in bounded time', (_name, input, limit) => {
    const moduleUrl = new URL('../src/services/maskConversationText.mjs', import.meta.url).href;
    const script = `import { maskConversationText } from ${JSON.stringify(moduleUrl)}; const s = performance.now(); maskConversationText(${JSON.stringify(input)}); if (performance.now() - s >= ${limit}) process.exit(1);`;
    expect(() => execFileSync(process.execPath, ['--input-type=module'], { input: script, timeout: 2000 })).not.toThrow();
  }, 5000);
  it.each(['postgres', 'redis', 'mongodb+srv', 'https'])('masks %s URL credentials while retaining host', (scheme) => {
    for (const credentials of [`user:${secret}`, `:${secret}`, secret]) {
      expect(maskOrDrop(`${scheme}://${credentials}@example.test/path`)).toBe(`${scheme}://[redacted-secret]@example.test/path`);
    }
  });
  it.each(['key', 'apikey', 'api_key', 'sig', 'signature', 'code', 'auth', 'token', 'access_token', 'client_secret', 'password'])('masks query parameter %s', (key) => {
    expect(maskOrDrop(`https://example.test/path?other=ok&${key}=${secret}&next=yes`)).toBe(`https://example.test/path?other=ok&${key}=[redacted-secret]&next=yes`);
    expect(maskOrDrop(`?${key}=${secret}`)).toBe(`?${key}=[redacted-secret]`);
    expect(maskOrDrop(`?${key}="${secret}"&next=yes`)).toBe(`?${key}=[redacted-secret]&next=yes`);
  });
  it.each(['--password', '--token', '--secret', '--api-key'])('masks command argument %s', (option) => {
    expect(maskOrDrop(`run ${option} ${secret} --safe`)).toBe(`run ${option} [redacted-secret] --safe`);
  });
  it('masks curl user credentials', () => {
    expect(maskOrDrop(`curl -u user:${secret} https://example.test`)).toBe('curl -u [redacted-secret] https://example.test');
  });
  it('masks quoted secrets containing escaped quotes', () => {
    const quoted = `first\\"${secret}`;
    expect(maskOrDrop(`?code="${quoted}"&next=yes`)).toBe('?code=[redacted-secret]&next=yes');
    expect(maskOrDrop(JSON.stringify({ 密碼: `first"${secret}` }))).not.toContain(secret);
    expect(maskOrDrop(`run --token "${quoted}"`)).toBe('run --token [redacted-secret]');
    expect(maskOrDrop(JSON.stringify({ password: `first"${secret}` }))).not.toContain(secret);
    expect(maskOrDrop(`?code="${quoted}`)).not.toContain(secret);
  });
  it.each(['密碼', '金鑰', '權杖'])('masks Chinese secret key %s', (key) => {
    for (const separator of ['=', ':', '：']) expect(maskOrDrop(`${key}${separator}${secret}`)).toBe(`${key}${separator}[redacted-secret]`);
    expect(maskOrDrop(`{"${key}":"${secret}"}`)).toBe(`{"${key}":[redacted-secret]}`);
  });
  it('preserves API routes and Chinese prose', () => {
    const input = '密碼頁面已完成 /api/projects/123 /api/users?view=all "/api/projects/123"';
    expect(maskOrDrop(input)).toBe(input);
  });
  it('drops oversized input instead of leaving a partially masked secret', () => {
    expect(maskConversationText(`?token=${secret}${'a'.repeat(1_000_000)}`)).toEqual({ ok: false });
  });
  it('masks a home path immediately following Chinese text', () => {
    expect(maskOrDrop('在~/secret/x')).toBe('在[redacted-path]');
  });
  it.each(['DB_PASSWORD', 'OPENAI_API_KEY', 'MY_API_KEY', 'client-secret', 'accessToken', 'clientSecret', 'APP_PRIVATE_KEY', 'cloudAccessKey'])('masks secret identifier %s', (name) => {
    expect(maskOrDrop(`${name}=${secret}`)).not.toContain(secret);
  });
  it.each(['Authorization', 'X-API-Key', 'Cookie', 'Set-Cookie'])('masks the full %s header', (name) => {
    expect(maskOrDrop(`${name}: custom ${secret}; extra=value`)).toBe(`${name}: [redacted-secret]`);
  });
  it('preserves prose and short harmless prefixes', () => {
    const input = 'Basic setup; Basic information is ready; token usage: 1234; max_tokens: 1000; tokens: 5; sk-a AIzaX ya29.a xoxb-a';
    expect(maskOrDrop(input)).toBe(input);
  });
  it.each(['檔案在/Users/demo/a', 'path:/Users/demo/a', 'file:///Users/demo/a', '位置/Users'])('masks paths in context %s', (input) => {
    expect(maskOrDrop(input)).not.toContain('/Users');
  });
  it('preserves Chinese slash prose and URL paths', () => {
    const input = '前端/後端/全端 https://example.test/Users/demo/a core/src/x.ts';
    expect(maskOrDrop(input)).toBe(input);
  });
  it.each(['a.', 'a-', 'eyJ-', 'a_'])('finishes on adversarial %s input', (part) => {
    const moduleUrl = new URL('../src/services/maskConversationText.mjs', import.meta.url).href;
    const script = `import { maskConversationText } from ${JSON.stringify(moduleUrl)}; maskConversationText(${JSON.stringify(part)}.repeat(Math.ceil(200000 / ${part.length})));`;
    expect(() => execFileSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 3000 })).not.toThrow();
  }, 5000);
  it.each(samples)('masks sensitive input %s', (input) => {
    const result = maskConversationText(input);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).not.toContain(input.includes(secret) ? secret : input.replaceAll('"', ''));
  });
  it('preserves ordinary text', () => {
    const input = '前端/後端 src/App.jsx core/src/x.ts https://example.test/a/b 2026/12/13 /openspec token usage: 1234 abcdef123456';
    expect(maskConversationText(input)).toEqual({ ok: true, value: input });
  });
  it('masks before truncation and drops failures', () => {
    expect(maskAndTruncate(`prefix token=${secret}`, 18)).not.toContain(secret.slice(0, 3));
    const bad = { toString() { throw new Error('bad'); } } as unknown as string;
    expect(maskConversationText(bad)).toEqual({ ok: false });
    expect(maskOrDrop(bad)).toBe('');
    expect(maskConversationText(null)).toEqual({ ok: true, value: '' });
  });
  it('runs the complete masking corpus in a plain node worker with the same results as Core', () => {
    const input = [...samples, 'ordinary text /api/projects/123', `token=${secret} /a/b`, `password=${secret}${'a'.repeat(1_000_000)}`];
    const script = `import { parentPort, workerData } from 'node:worker_threads'; import { maskConversationText } from ${JSON.stringify(new URL('../src/services/maskConversationText.mjs', import.meta.url).href)}; parentPort.postMessage(workerData.map(maskConversationText));`;
    const runner = `import { Worker } from 'node:worker_threads'; const w = new Worker(new URL('data:text/javascript,' + encodeURIComponent(${JSON.stringify(script)})), { workerData: ${JSON.stringify(input)} }); w.on('message', x => process.stdout.write(JSON.stringify(x)));`;
    expect(JSON.parse(execFileSync(process.execPath, ['--input-type=module'], { input: runner, encoding: 'utf8', timeout: 10000 }))).toEqual(input.map(maskConversationText));
  });
  it('handles large adversarial input promptly', () => {
    const start = Date.now();
    maskConversationText('a/'.repeat(100_000) + ' password=' + secret);
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

import { openDb } from '../src/db/index.js';
import { seedDatabase } from '../src/db/seed.js';
import { buildRedactedBackupExport } from '../src/services/exports.js';
import { DailySchedulerRuntime } from '../src/services/dailyScheduler.js';

describe('masking persistence boundaries', () => {
  it('masks scheduler failure messages before returning and storing them', async () => {
    const db = openDb(':memory:');
    const date = '2026-06-30';
    seedDatabase(db, { today: date });
    db.exec('DELETE FROM daily_logs');
    db.exec(`CREATE TRIGGER fail_summary BEFORE INSERT ON daily_logs BEGIN SELECT RAISE(FAIL, 'password=${secret}'); END`);
    const scheduler = new DailySchedulerRuntime(db, () => ({ activeDbPath: ':memory:', projectRoots: [] }), {
      globalSummaryAgent: null,
    });
    const result = await scheduler.runNow({ force: true, now: new Date('2026-06-30T12:00:00Z') });
    expect(result.error_message).toContain('[redacted-secret]');
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(db.prepare('SELECT error FROM daily_scheduler_runs WHERE date = ?').get(date))).not.toContain(secret);
    db.close();
  });
  it('masks the backup export even when the flag is false', async () => {
    const db = openDb(':memory:');
    const date = '2026-06-30';
    seedDatabase(db, { today: date });
    db.prepare('UPDATE daily_logs SET global_summary_user = ? WHERE date = ?').run(`password=${secret}`, date);
    expect(JSON.stringify(buildRedactedBackupExport(db, { includeComments: true, redactSensitiveValues: false }))).not.toContain(secret);
    db.close();
  });
});
