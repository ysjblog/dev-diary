import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ProgressReaderResult } from './progressReader.js';

export interface IsolatedProgressReaderOptions { dbPath: string; budgetMs?: number; workerPath?: string; execPath?: string; execArgv?: string[]; signal?: AbortSignal }
export function runIsolatedProgressReader(options: IsolatedProgressReaderOptions): Promise<ProgressReaderResult> {
  const budgetMs = Math.max(0, Math.min(options.budgetMs ?? 60_000, 600_000));
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(options.signal.reason); return; }
    const child = spawn(options.execPath ?? process.execPath, [...(options.execArgv ?? process.execArgv), options.workerPath ?? fileURLToPath(new URL('./progressReaderWorker.ts', import.meta.url)), JSON.stringify({ budgetMs })], { env: { ...process.env, DEVDIARY_DB: options.dbPath }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderrSize = 0, settled = false;
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort); fn(); };
    const terminate = () => { child.kill('SIGTERM'); const force = setTimeout(() => child.kill('SIGKILL'), 250); force.unref(); };
    const onAbort = () => { terminate(); finish(() => reject(options.signal!.reason)); };
    const timer = setTimeout(() => { terminate(); finish(() => reject(new Error('progress_reader_timeout'))); }, budgetMs + 5000);
    timer.unref();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; if (Buffer.byteLength(stdout) > 1024 * 1024) { terminate(); finish(() => reject(new Error('progress_reader_invalid'))); } });
    child.stderr.on('data', (chunk: Buffer) => { stderrSize += chunk.length; if (stderrSize > 1024 * 1024) { terminate(); finish(() => reject(new Error('progress_reader_invalid'))); } });
    child.once('error', () => finish(() => reject(new Error('progress_reader_failed'))));
    child.once('close', code => finish(() => {
      if (code !== 0) { reject(new Error('progress_reader_failed')); return; }
      try {
        const result = JSON.parse(stdout) as ProgressReaderResult;
        if (!result || !['files_read','files_unreadable','files_remaining','turns_stored'].every(key => Number.isSafeInteger(result[key as keyof ProgressReaderResult]) && (result[key as keyof ProgressReaderResult] as number) >= 0) || !Array.isArray(result.warnings) || !result.warnings.every(w => typeof w === 'string' && /^[a-z_]+$/.test(w))) throw new Error();
        resolve(result);
      } catch { reject(new Error('progress_reader_invalid')); }
    }));
  });
}
