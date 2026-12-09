/**
 * @fileoverview Thread CPU time of a synchronous call, for growth bounds a
 * count of scanned characters cannot see (backtracking inside one match, work
 * done without a regular expression). Tests compare the CPU of one input size
 * against a base size timed beside it, never against a bound in milliseconds.
 * @module tests/helpers/thread-cpu
 */

/** Least thread CPU milliseconds per call of `run`, over `rounds` batches of `calls` calls. */
export function leastCpuMs(run: () => unknown, calls = 1, rounds = 3): number {
  let best = Number.POSITIVE_INFINITY;
  for (let round = 0; round < rounds; round += 1) {
    const started = process.threadCpuUsage();
    for (let call = 0; call < calls; call += 1) run();
    const elapsed = process.threadCpuUsage(started);
    best = Math.min(best, (elapsed.user + elapsed.system) / 1_000 / calls);
  }
  return best;
}
