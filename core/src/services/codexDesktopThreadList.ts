import Database from 'better-sqlite3';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { maskOrDrop } from './maskConversationText.mjs';

const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_CANDIDATES = 300;
const MAX_TITLE = 80;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CodexThreadCandidate = { thread_id: string; title: string; project: string };

type Row = { id: string; rollout_path: string; cwd: string | null; title: string | null; updated_at: number };

function readIndexNames(path: string): Map<string, string> {
  const names = new Map<string, string>();
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const size = fstatSync(fd).size;
    const length = Math.min(size, MAX_INDEX_BYTES);
    const raw = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const count = readSync(fd, raw, offset, length - offset, size - length + offset);
      if (!count) break;
      offset += count;
    }
    const lines = raw.subarray(0, offset).toString('utf8').split('\n');
    if (size > length) lines.shift();
    for (const line of lines) {
      try {
        const value = JSON.parse(line);
        if (typeof value?.id === 'string' && typeof value?.thread_name === 'string') names.set(value.id, value.thread_name);
      } catch { /* A partial or foreign line carries no name. */ }
    }
  } catch { /* Without the index the stored title is used. */ } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return names;
}

// Registration can only read plain session files inside the session stores.
function isRegistrableFile(root: string, path: string): boolean {
  const file = resolve(path);
  if (!file.endsWith('.jsonl')) return false;
  if (!['sessions', 'archived_sessions'].some((area) => file.startsWith(join(root, area) + sep))) return false;
  try { return lstatSync(file).isFile(); } catch { return false; }
}

function cleanTitle(value: string, fallback: string): string {
  const text = value.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  const masked = text ? String(maskOrDrop(text) || '').trim() : '';
  return [...masked].slice(0, MAX_TITLE).join('').trim() || fallback;
}

function projectName(cwd: string, home: string): string {
  const folder = cwd.replace(/\/\.claude\/worktrees\/.*$/, '');
  const chats = join(home, 'Documents', 'Codex');
  if (folder === chats || folder.startsWith(chats + sep)) return 'Codex 聊天';
  return folder.split('/').filter(Boolean).at(-1) ?? '其他';
}

function readRows(root: string): Row[] {
  const path = join(root, 'state_5.sqlite');
  if (!lstatSync(root).isDirectory() || !lstatSync(path).isFile()) throw new Error('codex_thread_list_unavailable');
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 500 });
  try {
    return db.prepare(`SELECT id, rollout_path, cwd, title, updated_at FROM threads
      WHERE archived = 0 AND originator = 'Codex Desktop' AND source = 'vscode' AND thread_source = 'user'`).all() as Row[];
  } finally { db.close(); }
}

export function listCodexDesktopThreads(
  roots: string[], registeredIds: string[], options: { home?: string } = {},
): { available: boolean; candidates: CodexThreadCandidate[] } {
  const home = options.home ?? homedir();
  const seen = new Set(registeredIds);
  const found: Array<CodexThreadCandidate & { updated_at: number }> = [];
  let available = false;
  for (const configured of roots) {
    const root = resolve(configured);
    let rows: Row[];
    try { rows = readRows(root); } catch { continue; }
    available = true;
    const names = readIndexNames(join(root, 'session_index.jsonl'));
    for (const row of rows) {
      if (!UUID.test(row.id) || seen.has(row.id) || !isRegistrableFile(root, row.rollout_path)) continue;
      seen.add(row.id);
      const stored = (row.title ?? '').split('\n').find((line) => line.trim()) ?? '';
      found.push({
        thread_id: row.id,
        title: cleanTitle(names.get(row.id)?.trim() || stored, row.id.slice(0, 8)),
        project: projectName(row.cwd ?? '', home),
        updated_at: row.updated_at,
      });
    }
  }
  const candidates = found
    .sort((a, b) => b.updated_at - a.updated_at)
    .slice(0, MAX_CANDIDATES)
    .sort((a, b) => a.project.localeCompare(b.project) || b.updated_at - a.updated_at)
    .map(({ thread_id, title, project }) => ({ thread_id, title, project }));
  return { available, candidates };
}
