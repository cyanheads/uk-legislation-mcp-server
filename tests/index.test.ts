/**
 * @fileoverview Tests for the server entry point: the options `src/index.ts`
 * passes to `createApp()`, and its `setup()`/`teardown()` lifecycle — the
 * startup robots.txt read, the request gap the pacer is built with, the
 * identifying User-Agent, service registration, and release of the pacer and
 * response cache, and the `limit` clamp switch: no server config is read while
 * the definitions load and emit their input schemas, and `setup()` turns strict
 * limits on from `UK_LEGISLATION_CLAMP_LIMITS`, and the provision comma rewrite
 * off from `UK_LEGISLATION_PROVISION_COMMAS`. `createApp` is replaced with a
 * capture; `createPacer` and `getServerConfig` are wrapped in pass-through
 * spies; the robots.txt parser, pacer, cache, client
 * and service are real. `setup()` hands the global `fetch` to both the
 * robots.txt read and the client, so the strict fetch fake is stubbed over it.
 * @module tests/index.test
 */

import type { createApp } from '@cyanheads/mcp-ts-core';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentText, errorOf, feed, fixture, ORIGIN, ok, status } from './helpers/upstream.js';

type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;
type Core = Parameters<NonNullable<AppOptions['setup']>>[0];

const captured = vi.hoisted(() => ({ options: undefined as AppOptions | undefined }));

vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
  createApp: async (options: AppOptions) => {
    captured.options = options;
  },
}));

vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return { ...actual, createPacer: vi.fn(actual.createPacer) };
});
const ROBOTS = `${ORIGIN}/robots.txt`;
const NUMBER_DPA = `${ORIGIN}/ukpga/2018/data.feed?number=12`;
const REPO = 'https://github.com/cyanheads/uk-legislation-mcp-server';
const USER_AGENT = `uk-legislation-mcp-server/9.9.9 (+${REPO}; ops@example.org)`;

/** The recorded robots.txt: only a `*` group, with `Crawl-delay: 5`. */
const recordedRobots = () => ok(fixture('robots/robots.txt'), { contentType: 'text/plain' });

/** A robots.txt that adds a group for this server's product token. */
function robotsWithGroup(crawlDelayS: number): Response {
  return ok(
    `User-agent: *\nCrawl-delay: 5\n\nUser-agent: uk-legislation-mcp-server\nCrawl-delay: ${crawlDelayS}\n`,
    { contentType: 'text/plain' },
  );
}

/** The pacer options `setup()` is expected to build, at a given gap. */
function pacerOptions(minStartGapMs: number) {
  return {
    name: 'legislation-gov-uk',
    minStartGapMs,
    maxConcurrent: 4,
    maxQueueDepth: 50,
    cooldown: { baseMs: 60_000, maxMs: 300_000 },
  };
}

let running: { core: Core; options: AppOptions } | undefined;

beforeEach(() => {
  vi.stubEnv('UK_LEGISLATION_CONTACT', 'ops@example.org');
  vi.stubEnv('UK_LEGISLATION_MIN_REQUEST_GAP_MS', undefined);
  vi.stubEnv('UK_LEGISLATION_CACHE_MAX_MB', undefined);
  vi.stubEnv('UK_LEGISLATION_CLAMP_LIMITS', undefined);
  vi.stubEnv('UK_LEGISLATION_PROVISION_COMMAS', undefined);
});

afterEach(async () => {
  await running?.options.teardown?.(running.core);
  running = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/**
 * Evaluates `src/index.ts` in a fresh module registry, over a strict fetch
 * fake serving `robots` and the Data Protection Act 2018 number feed, and
 * returns what it registered plus the modules it shares that registry with.
 */
async function boot(robots: Response) {
  const http = createFetchMock([
    { match: ROBOTS, respond: robots },
    { match: NUMBER_DPA, respond: feed('number-ukpga-2018-12.feed') },
  ]);
  vi.stubGlobal('fetch', http.fetch);

  vi.resetModules();
  /**
   * Registered per boot: a hoisted mock's module outlives `resetModules()`, so
   * the config it wraps would stay cached from the first boot.
   */
  vi.doMock('@/config/server-config.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/config/server-config.js')>();
    return { ...actual, getServerConfig: vi.fn(actual.getServerConfig) };
  });
  captured.options = undefined;
  await import('@/index.js');
  const options = captured.options as AppOptions | undefined;
  if (!options) throw new Error('src/index.ts did not call createApp()');

  const [
    { allToolDefinitions },
    { getLegislationService },
    { lookupCitationTool },
    utils,
    serverConfig,
  ] = await Promise.all([
    import('@/mcp-server/tools/definitions/index.js'),
    import('@/services/legislation/legislation-service.js'),
    import('@/mcp-server/tools/definitions/lookup-citation.tool.js'),
    import('@cyanheads/mcp-ts-core/utils'),
    import('@/config/server-config.js'),
  ]);

  const logger = { notice: vi.fn(), warning: vi.fn() };
  const core = { config: { mcpServerVersion: '9.9.9' }, logger } as unknown as Core;

  return {
    allToolDefinitions,
    core,
    createPacer: vi.mocked(utils.createPacer),
    getLegislationService,
    getServerConfig: vi.mocked(serverConfig.getServerConfig),
    http,
    logger,
    lookup: () => runToolContract(lookupCitationTool, { citation: '2018 c. 12' }),
    options,
    /** Runs `setup(core)`; a started server is torn down after the test. */
    async setup() {
      await options.setup!(core);
      running = { core, options };
    },
    teardown: () => options.teardown!(core),
  };
}

describe('createApp options', () => {
  it('registers the six tools and the skills tree, no resource or prompt definitions, under the repo name', async () => {
    const { options, allToolDefinitions } = await boot(recordedRobots());
    expect(Object.keys(options).sort()).toEqual([
      'instructions',
      'name',
      'prompts',
      'resources',
      'sessionMode',
      'setup',
      'skills',
      'teardown',
      'title',
      'tools',
      'usageReporting',
    ]);
    expect(options.skills).toBe('skills');
    expect(options.name).toBe('uk-legislation-mcp-server');
    expect(options.sessionMode).toBe('stateless');
    expect(options.title).toBe('uk-legislation-mcp-server');
    expect(options.tools).toBe(allToolDefinitions);
    expect(options.tools).toHaveLength(6);
    expect(options.resources).toEqual([]);
    expect(options.prompts).toEqual([]);
  });

  it('opts in to usage reports at the cyanheads receiver, which the user still has to enable', async () => {
    const { options } = await boot(recordedRobots());
    expect(options.usageReporting).toEqual({
      endpoint: 'https://telemetry.cyanheads.com/v1/reports',
    });
  });

  it('names every registered tool in the instructions, and no other', async () => {
    const { options, allToolDefinitions } = await boot(recordedRobots());
    const named = new Set(options.instructions?.match(/\buklaw_[a-z_]+/g));
    expect([...named].sort()).toEqual(allToolDefinitions.map((t) => t.name).sort());
  });
});

describe('setup', () => {
  it('reads robots.txt under the identifying User-Agent, then registers the service', async () => {
    const app = await boot(recordedRobots());
    expect(() => app.getLegislationService()).toThrow('LegislationService not initialized');
    expect(app.createPacer).not.toHaveBeenCalled();

    await app.setup();

    expect(app.http.calls.map((c) => c.request.url)).toEqual([ROBOTS]);
    expect(app.http.calls[0]?.request.headers.get('user-agent')).toBe(USER_AGENT);
    expect(() => app.getLegislationService()).not.toThrow();

    const result = await app.lookup();
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ found: true, item: 'ukpga/2018/12' });
    expect(contentText(result)).toContain('ukpga/2018/12');
    expect(app.http.calls.map((c) => c.request.url)).toEqual([ROBOTS, NUMBER_DPA]);
    expect(app.http.calls[1]?.request.headers.get('user-agent')).toBe(USER_AGENT);
  });

  it('starts the first paced request a full gap after the robots.txt read', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const app = await boot(recordedRobots());
      await app.setup();
      const pending = app.lookup();
      await vi.advanceTimersByTimeAsync(999);
      expect(app.http.calls.map((c) => c.request.url)).toEqual([ROBOTS]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toMatchObject({ structuredContent: { found: true } });
      expect(app.http.calls.map((c) => c.request.url)).toEqual([ROBOTS, NUMBER_DPA]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds the pacer at the configured gap, ignoring the * group crawl delay', async () => {
    const app = await boot(recordedRobots());
    await app.setup();
    expect(app.createPacer).toHaveBeenCalledExactlyOnceWith(pacerOptions(1000));
    expect(app.logger.notice).not.toHaveBeenCalled();
    expect(app.logger.warning).not.toHaveBeenCalled();
  });

  it('raises the gap to a crawl delay robots.txt sets for this user agent', async () => {
    const app = await boot(robotsWithGroup(2));
    await app.setup();
    expect(app.createPacer).toHaveBeenCalledExactlyOnceWith(pacerOptions(2000));
    expect(app.logger.notice).toHaveBeenCalledExactlyOnceWith(
      'robots.txt sets a crawl delay for this user agent; raising the request gap',
      expect.objectContaining({ operation: 'setup', extra: { gapMs: 2000 } }),
    );
    expect(app.logger.warning).not.toHaveBeenCalled();
  });

  it.each([100_000, 1e300])(
    'caps a crawl delay of %d s for this user agent at 60 s, with a warning',
    async (crawlDelayS) => {
      const app = await boot(robotsWithGroup(crawlDelayS));
      await app.setup();
      expect(app.createPacer).toHaveBeenCalledExactlyOnceWith(pacerOptions(60_000));
      expect(app.logger.warning).toHaveBeenCalledExactlyOnceWith(
        'robots.txt sets a crawl delay over 60 s for this user agent; applying 60 s',
        expect.objectContaining({ operation: 'setup', extra: { crawlDelayS } }),
      );
      expect(app.logger.notice).toHaveBeenCalledExactlyOnceWith(
        'robots.txt sets a crawl delay for this user agent; raising the request gap',
        expect.objectContaining({ extra: { gapMs: 60_000 } }),
      );
    },
  );

  it('keeps a configured gap longer than the crawl delay', async () => {
    vi.stubEnv('UK_LEGISLATION_MIN_REQUEST_GAP_MS', '3000');
    const app = await boot(robotsWithGroup(2));
    await app.setup();
    expect(app.createPacer).toHaveBeenCalledExactlyOnceWith(pacerOptions(3000));
    expect(app.logger.notice).not.toHaveBeenCalled();
  });

  it('keeps the configured gap and still starts when robots.txt cannot be read', async () => {
    const app = await boot(status(500));
    await app.setup();
    expect(app.logger.warning).toHaveBeenCalledExactlyOnceWith(
      'robots.txt could not be read; keeping the configured request gap',
      expect.objectContaining({
        operation: 'setup',
        extra: { gapMs: 1000, error: 'robots.txt answered HTTP 500' },
      }),
    );
    expect(app.createPacer).toHaveBeenCalledExactlyOnceWith(pacerOptions(1000));
    expect(await app.lookup()).toMatchObject({ structuredContent: { found: true } });
  });

  it('leaves the contact out of the User-Agent when none is configured', async () => {
    vi.stubEnv('UK_LEGISLATION_CONTACT', undefined);
    const app = await boot(recordedRobots());
    await app.setup();
    expect(app.http.calls[0]?.request.headers.get('user-agent')).toBe(
      `uk-legislation-mcp-server/9.9.9 (+${REPO})`,
    );
  });

  it('fails startup on an invalid gap before any request, and the rollback teardown runs', async () => {
    vi.stubEnv('UK_LEGISLATION_MIN_REQUEST_GAP_MS', '100');
    const app = await boot(recordedRobots());
    await expect(app.options.setup!(app.core)).rejects.toThrow('UK_LEGISLATION_MIN_REQUEST_GAP_MS');
    expect(app.http.calls).toHaveLength(0);
    expect(app.createPacer).not.toHaveBeenCalled();
    expect(() => app.getLegislationService()).toThrow('LegislationService not initialized');
    expect(() => app.teardown()).not.toThrow();
  });
});

describe('limit clamp switch', () => {
  type App = Awaited<ReturnType<typeof boot>>;
  const COUNT_TOOLS = ['uklaw_search_legislation', 'uklaw_get_amendments', 'uklaw_track_changes'];

  /** A definition's input JSON Schema, converted as the SDK does on every `tools/list`. */
  const inputSchema = (tool: App['allToolDefinitions'][number]) =>
    tool.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as {
      properties: Record<string, { maximum?: number }>;
    };

  /** The `limit` maximum each count tool advertises right now. */
  const maxima = (app: App) =>
    COUNT_TOOLS.map((name) => {
      const tool = app.allToolDefinitions.find((t) => t.name === name);
      if (!tool) throw new Error(`${name} is not registered`);
      return inputSchema(tool).properties.limit?.maximum;
    });

  it('reads no server config while the definitions load and emit their schemas; setup() sets strict mode', async () => {
    vi.stubEnv('UK_LEGISLATION_CLAMP_LIMITS', 'false');
    const app = await boot(recordedRobots());
    for (const tool of app.allToolDefinitions) inputSchema(tool);
    expect(app.getServerConfig).not.toHaveBeenCalled();
    expect(maxima(app)).toEqual([undefined, undefined, undefined]);

    await app.setup();
    expect(app.getServerConfig).toHaveBeenCalled();
    expect(maxima(app)).toEqual([1000, 500, 80]);
  });

  it.each([
    ['unset', undefined],
    ['true', 'true'],
  ])(
    'with UK_LEGISLATION_CLAMP_LIMITS %s, setup() leaves every limit without a maximum',
    async (_label, value) => {
      vi.stubEnv('UK_LEGISLATION_CLAMP_LIMITS', value);
      const app = await boot(recordedRobots());
      await app.setup();
      expect(app.getServerConfig).toHaveBeenCalled();
      expect(maxima(app)).toEqual([undefined, undefined, undefined]);
    },
  );
});

describe('provision comma switch', () => {
  type App = Awaited<ReturnType<typeof boot>>;
  const PROVISION_TOOLS = ['uklaw_get_document', 'uklaw_get_amendments'];

  /** What each provision tool's input schema makes of a comma shorthand provision. */
  const commaReads = (app: App) =>
    PROVISION_TOOLS.map((name) => {
      const tool = app.allToolDefinitions.find((t) => t.name === name);
      if (!tool) throw new Error(`${name} is not registered`);
      const parsed = tool.input.safeParse({ item: 'ukpga/2018/12', provision: 'Sch. 2, para. 3' });
      return parsed.success ? (parsed.data as { provision?: string }).provision : 'rejected';
    });

  it.each([
    ['unset', undefined],
    ['true', 'true'],
  ])(
    'with UK_LEGISLATION_PROVISION_COMMAS %s, setup() keeps comma shorthand rewritten',
    async (_label, value) => {
      vi.stubEnv('UK_LEGISLATION_PROVISION_COMMAS', value);
      const app = await boot(recordedRobots());
      await app.setup();
      expect(commaReads(app)).toEqual(['schedule/2/paragraph/3', 'schedule/2/paragraph/3']);
    },
  );

  it('with UK_LEGISLATION_PROVISION_COMMAS false, setup() turns the rewrite off', async () => {
    vi.stubEnv('UK_LEGISLATION_PROVISION_COMMAS', 'false');
    const app = await boot(recordedRobots());
    expect(commaReads(app)).toEqual(['schedule/2/paragraph/3', 'schedule/2/paragraph/3']);
    await app.setup();
    expect(commaReads(app)).toEqual(['rejected', 'rejected']);
  });
});

describe('teardown', () => {
  it('disposes the pacer and clears the cache, so a cached answer is no longer served', async () => {
    const app = await boot(recordedRobots());
    await app.setup();
    expect(await app.lookup()).toMatchObject({ structuredContent: { found: true } });
    expect(await app.lookup()).toMatchObject({ structuredContent: { found: true } });
    expect(app.http.calls).toHaveLength(2);

    await app.teardown();

    const after = await app.lookup();
    expect(errorOf(after).message).toContain('The legislation-gov-uk pacer has been disposed');
    expect(app.http.calls).toHaveLength(2);
  });
});
