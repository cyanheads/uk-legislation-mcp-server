/**
 * @fileoverview Tests for the bundle test-suite selector shared by
 * `scripts/clean-mcpb.ts` (the strip step) and `scripts/lint-packaging.ts`
 * (the post-bundle check): a `test/`, `tests/`, or `__tests__/` directory is
 * removed only at an installed package's root, and a `*.test.*` or `*.spec.*`
 * script anywhere under `node_modules/`, so a deeper `tests/` that is runtime
 * code, a package named `test`, and test data files survive the clean and pass
 * the check. The framework asserts the pair matches only in its own repository;
 * this suite holds the copies in this project to it.
 * @module tests/scripts/test-suite-entry.test
 */

import { describe, expect, it } from 'vitest';
import {
  filterTestSuiteEntries,
  TEST_SUITE_ENTRY as STRIP_ENTRY,
} from '../../scripts/clean-mcpb.js';
import { TEST_SUITE_ENTRY as CHECK_ENTRY } from '../../scripts/lint-packaging.js';

const KEPT = [
  'node_modules/cloudflare/resources/zero-trust/dex/tests/index.js',
  'node_modules/test/index.js',
  'node_modules/@scope/tests/index.js',
  'node_modules/example/fixtures/data.test.json',
  'node_modules/example/spec/helper.js',
  'tests/index.test.ts',
  'skills/uk-legislation-guide/SKILL.md',
  'dist/index.js',
];

const TEST_SUITES = [
  'node_modules/example/test/index.js',
  'node_modules/example/tests/fixtures/data.json',
  'node_modules/@scope/example/__tests__/unit.js',
  'node_modules/outer/node_modules/inner/tests/run.js',
  'node_modules/tests/tests/run.js',
  'node_modules/example/dist/util.test.js',
  'node_modules/example/lib/parser.spec.mjs',
  'node_modules/@scope/example/src/view.test.tsx',
];

const ALL = [...KEPT, ...TEST_SUITES];

describe('TEST_SUITE_ENTRY', () => {
  it('selects package-root test directories and test scripts, and keeps runtime and data files', () => {
    expect(filterTestSuiteEntries(ALL)).toEqual(TEST_SUITES);
  });

  it('matches the post-bundle linter selector entry for entry', () => {
    expect(CHECK_ENTRY.source).toBe(STRIP_ENTRY.source);
    expect(ALL.filter((entry) => CHECK_ENTRY.test(entry))).toEqual(TEST_SUITES);
  });
});
