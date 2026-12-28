import type { DailySchedulerRuntime, DailySchedulerRunResult } from './dailyScheduler.js';

export interface SchedulerRecoveryState {
  lastTickAt: number | null;
}

export interface SchedulerRecoveryOptions {
  intervalMs: number;
  recoveryThresholdMs?: number;
  now?: Date;
  /** Called when a tick fails; the failure is contained so it can never terminate Core. */
  onError?: (error: unknown) => void;
}

export interface SchedulerRecoveryTickResult {
  recovery: boolean;
  elapsed_ms: number | null;
  /** Resolves to null when the tick failed (already reported through onError). */
  result: Promise<DailySchedulerRunResult | null>;
}

export function runSchedulerTickWithRecovery(
  scheduler: DailySchedulerRuntime,
  state: SchedulerRecoveryState,
  options: SchedulerRecoveryOptions,
): SchedulerRecoveryTickResult {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const elapsed = state.lastTickAt === null ? null : nowMs - state.lastTickAt;
  const threshold = options.recoveryThresholdMs ?? options.intervalMs * 2.5;
  const recovery = elapsed !== null && elapsed > threshold;
  state.lastTickAt = nowMs;
  return {
    recovery,
    elapsed_ms: elapsed,
    // A transient failure (for example SQLITE_BUSY while the background runner holds the write lock)
    // used to surface as an unhandled rejection and kill Core; the next interval simply tries again.
    result: Promise.resolve()
      .then(() => scheduler.tick(now))
      .catch((error: unknown) => {
        options.onError?.(error);
        return null;
      }),
  };
}
