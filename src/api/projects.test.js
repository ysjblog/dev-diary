import assert from 'node:assert/strict';
import test from 'node:test';
import { updateProjectComment, toMetricStripView, toProjectListItem } from './projects.js';

test('toProjectListItem preserves raw token totals for dashboard rankings', () => {
  assert.deepEqual(
    toProjectListItem({
      id: 7,
      name: 'Project A',
      tracking_status: 'active',
      root_path: '/tmp/project-a',
      detected_agents: ['codex-cli'],
      logs_count: 12,
      token_total: 1234567,
    }),
    {
      id: 7,
      name: 'Project A',
      status: 'active',
      path: '/tmp/project-a',
      agents: ['codex-cli'],
      logsCount: 12,
      tokenTotal: 1234567,
      tokensCount: '1.23M',
    },
  );
});

test('toProjectListItem consumes active/idle tracking_status from Core without recalculating it', () => {
  assert.equal(
    toProjectListItem({
      id: 8,
      name: 'Idle Project',
      tracking_status: 'idle',
      root_path: '/tmp/idle',
      detected_agents: [],
      logs_count: 1,
      token_total: 0,
    }).status,
    'idle',
  );
});

test('toMetricStripView carries no diary summary status', () => {
  const view = toMetricStripView({ token_today: 1, token_week: 2, token_month: 3, token_all: 4, range_token_total: 1, range_session_count: 0, session_count: 0 });
  assert.equal(Object.hasOwn(view, 'summaryStatus'), false);
  assert.equal(Object.hasOwn(view, 'summaryOutcome'), false);
});

test('comment edit helper sends the exact Markdown source through the existing scoped PATCH route', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, async json() { return { comments: [] }; } };
  };

  try {
    const content = '# Memo\n\n    preserve indentation\n';
    await updateProjectComment(3, 9, content, { range: 'custom', start: '2026-07-01', end: '2026-07-01' });
    assert.equal(calls[0].url, '/api/projects/3/comments/9?range=custom&start=2026-07-01&end=2026-07-01');
    assert.equal(calls[0].options.method, 'PATCH');
    assert.equal(calls[0].options.body, JSON.stringify({ content }));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
