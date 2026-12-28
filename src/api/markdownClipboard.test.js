import assert from 'node:assert/strict';
import test from 'node:test';
import { copyMarkdownToClipboard } from './markdownClipboard.js';

class FakeClipboardItem {
  constructor(parts) {
    this.parts = parts;
  }
}

test('copies exact Markdown as plain text alongside rendered HTML', async () => {
  const content = '# Memo\n\n**important**\n';
  const html = '<h1>Memo</h1><p><strong>important</strong></p>';
  const calls = [];
  const clipboard = {
    async write(items) { calls.push({ type: 'rich', items }); },
    async writeText(text) { calls.push({ type: 'plain', text }); },
  };

  const result = await copyMarkdownToClipboard(content, html, {
    clipboard,
    ClipboardItemType: FakeClipboardItem,
    BlobType: Blob,
  });

  assert.equal(result, 'rich');
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].items[0].parts).sort(), ['text/html', 'text/plain']);
  assert.equal(calls[0].items[0].parts['text/plain'].type, 'text/plain');
  assert.equal(await calls[0].items[0].parts['text/plain'].text(), content);
  assert.equal(await calls[0].items[0].parts['text/html'].text(), html);
});

test('falls back to exact Markdown plain text when rich clipboard is unavailable', async () => {
  const content = '## Keep source\n\n    code\n';
  const writes = [];
  const clipboard = { async writeText(text) { writes.push(text); } };

  const result = await copyMarkdownToClipboard(content, '<h2>Keep source</h2>', {
    clipboard,
    ClipboardItemType: null,
    BlobType: Blob,
  });

  assert.equal(result, 'plain');
  assert.deepEqual(writes, [content]);
});

test('falls back to plain text when rich clipboard write rejects', async () => {
  const content = '**fallback**';
  const writes = [];
  const clipboard = {
    async write() { throw new Error('HTML clipboard unsupported'); },
    async writeText(text) { writes.push(text); },
  };

  const result = await copyMarkdownToClipboard(content, '<strong>fallback</strong>', {
    clipboard,
    ClipboardItemType: FakeClipboardItem,
    BlobType: Blob,
  });

  assert.equal(result, 'plain');
  assert.deepEqual(writes, [content]);
});

test('surfaces complete clipboard failure and does not claim success', async () => {
  const clipboard = {
    async write() { throw new Error('rich denied'); },
    async writeText() { throw new Error('plain denied'); },
  };

  await assert.rejects(() => copyMarkdownToClipboard('memo', '<p>memo</p>', {
    clipboard,
    ClipboardItemType: FakeClipboardItem,
    BlobType: Blob,
  }), /plain denied/);
});
