/**
 * @fileoverview Tests for the shared provision input and the `limit` count
 * field with its clamp. Provision: the JSON Schema both tools advertise for it,
 * the comma shorthand rewritten to its path before the pattern check (its one
 * log line and one counter increment), the forms left to the pattern's
 * rejection, the length cap, and the off switch. `limit`: the JSON Schema
 * `tools/list` advertises for the field in clamp and strict mode, the values it
 * accepts and rejects in each, and the clamp — the applied value, the notice
 * sentence, its one log line and one counter increment — with the composition
 * of that sentence into a branch's notice. `createCounter` is wrapped so the
 * increments can be read; nothing else is replaced.
 * @module tests/mcp-server/tools/definitions/_schemas.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  blankAsUnset,
  clampLimit,
  limitField,
  ProvisionInput,
  setProvisionCommas,
  setStrictLimits,
  withClamp,
} from '@/mcp-server/tools/definitions/_schemas.js';
import { getAmendmentsTool } from '@/mcp-server/tools/definitions/get-amendments.tool.js';
import { getDocumentTool } from '@/mcp-server/tools/definitions/get-document.tool.js';

const metric = vi.hoisted(() => ({ add: vi.fn(), created: [] as unknown[][] }));

vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return {
    ...actual,
    createCounter: (...args: unknown[]) => {
      metric.created.push(args);
      return { add: metric.add };
    },
  };
});

const CAP = 1000;
const input = z.object({ limit: limitField(CAP, 20, 'Results per page') });

/** The `limit` property as `tools/list` carries it: the SDK's conversion, then JSON on the wire. */
const advertised = () =>
  JSON.parse(JSON.stringify(input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })))
    .properties.limit;

/** The issues a `limit` value fails with, as `{ code, message }`; empty when it parses. */
function issuesOf(value: unknown) {
  const parsed = input.safeParse({ limit: value });
  return parsed.success ? [] : parsed.error.issues.map(({ code, message }) => ({ code, message }));
}

const TOO_SMALL = { code: 'too_small', message: 'Too small: expected number to be >=1' };
const NOT_INT = { code: 'invalid_type', message: 'Invalid input: expected int, received number' };
const TOO_BIG = { code: 'too_big', message: 'Too big: expected number to be <=1000' };

afterEach(() => {
  setStrictLimits(false);
  metric.add.mockClear();
  vi.restoreAllMocks();
});

describe('ProvisionInput', () => {
  /** The field as both tools declare it. */
  const provisionField = z.object({ provision: blankAsUnset(ProvisionInput.optional()) });
  const PATTERN = '^[A-Za-z0-9.()/\\s-]+$';
  const PATTERN_ISSUE = {
    code: 'invalid_format',
    message:
      'Pass a provision path such as section/45/2/f or schedule/2/paragraph/3, or shorthand such as s. 45(2)(f) or Sch. 2 para. 3; uklaw_list_reference topic provision_paths lists the forms.',
  };
  const TOO_LONG = {
    code: 'too_big',
    message: 'Too big: expected string to have <=200 characters',
  };

  /** A tool's `provision` property as `tools/list` carries it. */
  const advertisedProvision = (tool: typeof getDocumentTool | typeof getAmendmentsTool) =>
    JSON.parse(
      JSON.stringify(tool.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })),
    ).properties.provision;

  /** The parsed provision, or the issues it fails with as `{ code, message }`. */
  function parseProvision(value: unknown) {
    const parsed = provisionField.safeParse({ provision: value });
    return parsed.success
      ? { value: parsed.data.provision }
      : { issues: parsed.error.issues.map(({ code, message }) => ({ code, message })) };
  }

  it.each([
    [
      getDocumentTool,
      'Provision path — section/45/2/f, regulation/5, article/28/3, schedule/2/paragraph/3, part/3/chapter/2, introduction — or citation shorthand (s. 45(2)(f), reg. 5, art. 28(3), Sch. 2 para. 3), normalized before the request. A trailing england, wales, scotland or ni segment (schedule/7/paragraph/15/ni) is the extent, as in an item URI. item may carry the same provision, not a different one, and another extent only when the text read at this one extends there too. A provision legislation.gov.uk serves at another path (article/14 of an Act it holds as section/14) is read there, and provision.path reports the served path, with a notice. Omit to read the item; an item-level outline lists the paths.',
    ],
    [
      getAmendmentsTool,
      "Keep only effects touching this provision of item (path or shorthand, e.g. section/45 or s. 45), including effects on the whole item; schedules keeps those inside any Schedule, annexes inside any Annex. body, attachments and an EU instrument's introduction are refused: pass a provision inside them. A provision item carries must be this one. Needs a full item path. legislation.gov.uk cannot filter by provision, so each call scans up to 1,500 effects; continue with next_cursor.",
    ],
  ])('advertises %s provision with the comma-free pattern, unchanged', (tool, description) => {
    expect(advertisedProvision(tool)).toEqual({
      type: 'string',
      maxLength: 200,
      pattern: PATTERN,
      description,
    });
  });

  it.each([
    ['Sch. 2, para. 3', 'schedule/2/paragraph/3'],
    ['Sch. 2,para. 3', 'schedule/2/paragraph/3'],
    ['Sch. 2, para. 3,', 'schedule/2/paragraph/3'],
    ['Sch. 2,, para. 3', 'schedule/2/paragraph/3'],
    ['SCH. 2, PARA. 3', 'schedule/2/paragraph/3'],
    ['  Pt 3, Ch. 2 ', 'part/3/chapter/2'],
    ['s. 45(2)(f),', 'section/45/2/f'],
    [`Sch. 2,${' '.repeat(186)}para. 3`, 'schedule/2/paragraph/3'],
    [`Sch. 2, para. 3${' '.repeat(190)}`, 'schedule/2/paragraph/3'],
  ])('rewrites %j to %s, with one log line and one count', (value, path) => {
    const info = vi.spyOn(logger, 'info');
    expect(parseProvision(value)).toEqual({ value: path });
    expect(info).toHaveBeenCalledExactlyOnceWith(
      'provision comma shorthand rewritten',
      expect.objectContaining({
        operation: 'ProvisionInput',
        extra: { from: value.trim(), to: path },
      }),
    );
    expect(metric.add).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each([
    ', Sch. 2 para. 3',
    'Sch., 2 para. 3',
    's. 45,(2)',
    's. 45(2),(f)',
    'schedule/2,/paragraph/3',
    's. 45, 46',
  ])('leaves %j to the pattern, which rejects it as before, with no log line or count', (value) => {
    const info = vi.spyOn(logger, 'info');
    expect(parseProvision(value)).toEqual({ issues: [PATTERN_ISSUE] });
    expect(info).not.toHaveBeenCalled();
    expect(metric.add).not.toHaveBeenCalled();
  });

  it.each(['Sch. 2 para. 3', 'section/45/2/f', 's. 45(2)(f)'])(
    'never rewrites %j, which has no comma',
    (value) => {
      const info = vi.spyOn(logger, 'info');
      expect(parseProvision(value)).toEqual({ value });
      expect(info).not.toHaveBeenCalled();
      expect(metric.add).not.toHaveBeenCalled();
    },
  );

  it('measures the 200-character cap on the value sent, not on the longer path its comma shorthand rewrites to', () => {
    const paras = Array.from({ length: 16 }, (_, i) => i + 1);
    const value = `Sch. 1, ${paras.map((n) => `para. ${n}`).join(', ')}`;
    const path = `schedule/1/${paras.map((n) => `paragraph/${n}`).join('/')}`;
    expect(value.length).toBeLessThanOrEqual(200);
    expect(path.length).toBeGreaterThan(200);
    expect(parseProvision(value)).toEqual({ value: path });
  });

  it('keeps the length rejection for comma shorthand over 200 characters, unrewritten', () => {
    const info = vi.spyOn(logger, 'info');
    expect(parseProvision(`Sch. 2,${' '.repeat(187)}para. 3`)).toEqual({
      issues: [TOO_LONG, PATTERN_ISSUE],
    });
    expect(info).not.toHaveBeenCalled();
    expect(metric.add).not.toHaveBeenCalled();
  });

  describe('switched off (UK_LEGISLATION_PROVISION_COMMAS=false)', () => {
    afterEach(() => setProvisionCommas(true));

    it('rejects comma shorthand at the pattern, with no log line or count', () => {
      setProvisionCommas(false);
      const info = vi.spyOn(logger, 'info');
      expect(parseProvision('Sch. 2, para. 3')).toEqual({ issues: [PATTERN_ISSUE] });
      expect(info).not.toHaveBeenCalled();
      expect(metric.add).not.toHaveBeenCalled();
    });

    it('still reads shorthand without a comma', () => {
      setProvisionCommas(false);
      expect(parseProvision('Sch. 2 para. 3')).toEqual({ value: 'Sch. 2 para. 3' });
    });
  });
});

describe('limitField', () => {
  it('advertises an integer with its default and minimum and no maximum in clamp mode', () => {
    expect(advertised()).toEqual({
      type: 'integer',
      minimum: 1,
      default: 20,
      description: 'Results per page; default 20, at most 1,000.',
    });
  });

  it('advertises maximum at the cap in strict mode, with the same description', () => {
    setStrictLimits(true);
    expect(advertised()).toEqual({
      type: 'integer',
      minimum: 1,
      maximum: CAP,
      default: 20,
      description: 'Results per page; default 20, at most 1,000.',
    });
  });

  it.each([1, 20, CAP, CAP + 1, 5000, 1e20])('accepts %d in clamp mode, unchanged', (value) => {
    expect(input.parse({ limit: value }).limit).toBe(value);
  });

  it('defaults to 20 when omitted', () => {
    expect(input.parse({}).limit).toBe(20);
  });

  it.each([
    [0, [TOO_SMALL]],
    [-1, [TOO_SMALL]],
    [1.5, [NOT_INT]],
    [-1.5, [TOO_SMALL, NOT_INT]],
  ])('rejects %d in clamp mode', (value, issues) => {
    expect(issuesOf(value)).toEqual(issues);
  });

  it.each([
    [1, []],
    [CAP, []],
    [CAP + 1, [TOO_BIG]],
    [1e20, [TOO_BIG]],
    [0, [TOO_SMALL]],
    [1.5, [NOT_INT]],
  ])('in strict mode, %d fails with %j', (value, issues) => {
    setStrictLimits(true);
    expect(issuesOf(value)).toEqual(issues);
  });
});

describe('clampLimit', () => {
  it('creates one counter for comma rewrites and one for clamped calls', () => {
    expect(metric.created).toEqual([
      [
        'uklaw.provision.commas_rewritten',
        'Provision inputs whose comma-separated shorthand was rewritten to its path before validation',
        '{rewrites}',
      ],
      ['uklaw.limit.clamped', 'Tool calls whose limit was above the cap', '{calls}'],
    ]);
  });

  it.each([1, 20, CAP])('serves %d as asked, with no sentence, log line or count', (value) => {
    const ctx = createMockContext();
    expect(clampLimit('uklaw_search_legislation', value, CAP, ctx)).toEqual({ limit: value });
    expect((ctx.log as MockContextLogger).calls).toEqual([]);
    expect(metric.add).not.toHaveBeenCalled();
  });

  it.each([
    [CAP + 1, 'limit 1001 is above the cap; 1000 applied.'],
    [5000, 'limit 5000 is above the cap; 1000 applied.'],
    [1e20, 'limit 100000000000000000000 is above the cap; 1000 applied.'],
  ])('serves %d at the cap, with the sentence, one log line and one count', (value, sentence) => {
    const ctx = createMockContext();
    expect(clampLimit('uklaw_search_legislation', value, CAP, ctx)).toEqual({
      limit: CAP,
      clamp: sentence,
    });
    expect((ctx.log as MockContextLogger).calls).toEqual([
      {
        level: 'info',
        msg: 'limit above the cap',
        data: { requested: value, applied: CAP },
      },
    ]);
    expect(metric.add).toHaveBeenCalledExactlyOnceWith(1, {
      'mcp.tool.name': 'uklaw_search_legislation',
    });
  });

  it.each(['uklaw_get_amendments', 'uklaw_track_changes'])(
    'counts a clamped call under the tool name it is given: %s',
    (tool) => {
      clampLimit(tool, CAP + 1, CAP, createMockContext());
      expect(metric.add).toHaveBeenCalledExactlyOnceWith(1, { 'mcp.tool.name': tool });
    },
  );
});

describe('withClamp', () => {
  it('puts the clamp sentence in front of the branch notice', () => {
    expect(
      withClamp({ limit: CAP, clamp: 'limit 5000 is above the cap; 1000 applied.' }, 'X.'),
    ).toBe('limit 5000 is above the cap; 1000 applied. X.');
  });

  it('leaves the branch notice alone when nothing was clamped', () => {
    expect(withClamp({ limit: 20 }, 'X.')).toBe('X.');
  });

  it.each([
    [
      { limit: CAP, clamp: 'limit 5000 is above the cap; 1000 applied.' },
      'X.',
      'limit 5000 is above the cap; 1000 applied. X. D.',
    ],
    [{ limit: 20 }, 'X.', 'X. D.'],
    [
      { limit: CAP, clamp: 'limit 5000 is above the cap; 1000 applied.' },
      '',
      'limit 5000 is above the cap; 1000 applied. D.',
    ],
    [{ limit: 20 }, '', 'D.'],
  ])('puts a disclosure after the branch notice (%o, %j)', (served, notice, expected) => {
    expect(withClamp(served, notice, 'D.')).toBe(expected);
  });
});
