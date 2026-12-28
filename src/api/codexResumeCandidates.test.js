import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { groupByProject, codexDeepLink } from './codexResumeCandidates.js';

test('groups candidates by project, keeping the order Core sent', () => {
  assert.deepEqual(groupByProject([
    { thread_id: '1', project: 'a' }, { thread_id: '2', project: 'a' }, { thread_id: '3', project: 'b' },
  ]).map(([name, items]) => [name, items.map((i) => i.thread_id)]), [['a', ['1', '2']], ['b', ['3']]]);
});

test('a picked task registers through the ordinary deep link', () => {
  assert.equal(codexDeepLink('abc'), 'codex://threads/abc');
});

test('the Codex column offers the picker and keeps the deep link as a fallback', () => {
  const source = readFileSync(new URL('../components/CodexResumeColumn.jsx', import.meta.url), 'utf8');
  assert.match(source, /aria-label="選擇 Codex 任務"/);
  assert.match(source, /<optgroup/);
  assert.match(source, /<details/);
  assert.match(source, /aria-label="Codex 任務 deep link"/);
  assert.match(source, /15_000/);
});
