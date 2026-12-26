/**
 * @fileoverview Thread CPU time of a synchronous call, for growth bounds a
 * count of scanned characters cannot see (backtracking inside one match, work
 * done without a regular expression). Tests compare the CPU of one input size
 * against a base size timed beside it, never against a bound in milliseconds.
 * @module tests/helpers/thread-cpu
 */

/** Least thread CPU milliseconds per call over `rounds` batches of at least `calls` calls. */
export function leastCpuMs(run: () => unknown, calls = 1, rounds = 3): number {
  let best = Number.POSITIVE_INFINITY;
  for (let round = 0; round < rounds; round += 1) {
    const started = process.threadCpuUsage();
    /**
     * Linux can account CPU in millisecond ticks. Measure at least four
     * ticks so rounding either end can't dominate a short baseline.
     */
    let measured = 0;
    let elapsedUs: number;
    do {
      const batch = measured || calls;
      for (let call = 0; call < batch; call += 1) run();
      measured += batch;
      const elapsed = process.threadCpuUsage(started);
      elapsedUs = elapsed.user + elapsed.system;
    } while (elapsedUs < 4_000);
    best = Math.min(best, elapsedUs / 1_000 / measured);
  }
  return best;
}
