/**
 * @fileoverview Per-call cost on a thread clock that advances in whole milliseconds.
 * @module tests/helpers/thread-cpu.test
 */
import { afterEach, expect, it, vi } from 'vitest';
import { leastCpuMs } from './thread-cpu.js';

afterEach(() => {
  vi.restoreAllMocks();
});

it('measures work below one clock tick without hiding growth between inputs', () => {
  let cpuUs = 0;
  vi.spyOn(process, 'threadCpuUsage').mockImplementation((start) => ({
    user: Math.floor(cpuUs / 1_000) * 1_000 - (start?.user ?? 0),
    system: 0,
  }));

  const cost = (us: number) =>
    leastCpuMs(() => {
      cpuUs += us;
    });

  expect(cost(125)).toBe(0.125);
  expect(cost(250)).toBe(0.25);
  expect(cost(8_000)).toBe(8);
});
