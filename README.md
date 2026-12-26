<div align="center">
  <h1>@cyanheads/uk-legislation-mcp-server</h1>
  <p><b>Search and read UK legislation at any date, resolve citations, list amendments, track changes via MCP. STDIO or Streamable HTTP.</b>
  <div>6 Tools • 1 Resource</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.6-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/uk-legislation-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/uk-legislation-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/uk-legislation-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/uk-legislation-mcp-server/releases/latest/download/uk-legislation-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22uk-legislation-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fuk-legislation-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://uk-legislation.caseyjhand.com/mcp](https://uk-legislation.caseyjhand.com/mcp)

</div>

---

## Overview

The UK statute book from [legislation.gov.uk](https://www.legislation.gov.uk/): primary, secondary, and EU-origin legislation for the UK, England, Scotland, Wales, and Northern Ireland. Resolve citations, search by text or title, read any provision as it stands today, as enacted, or on a past date, and track amendments. No API key required.

### Tools

| Tool | Description |
|:---|:---|
| `uklaw_search_legislation` | Search by full text or title, or list by type and year, filtered by extent and point in time |
| `uklaw_get_document` | Read an item or provision as revised, as enacted or made, or on a date, with its editorial status, unapplied effects, dates and associated documents |
| `uklaw_get_amendments` | List the effects (amendments, repeals, commencements, modifications) recorded against an item or made by it |
| `uklaw_track_changes` | Read the legislation.gov.uk Publication Log for a window of up to 31 days |
| `uklaw_lookup_citation` | Resolve a citation, short title, or legislation.gov.uk URI to the canonical item and provision |
| `uklaw_list_reference` | Decode type codes, extents, version keywords, annotation letters, citation forms, and other vocabulary, offline |

### Resources

| Resource | Description |
|:---|:---|
| `skill://uk-legislation-guide/SKILL.md` | Agent Skill covering how to decide with the `uklaw_*` tools whether a provision is in force and current, its text on a date, what amended or commenced it, and what changed since a date |

The skill is served over MCP through the Agent Skills extension (`io.modelcontextprotocol/skills`, `skill://{+path}` template) and ships in `skills/` in the npm package, the Docker image, and the `.mcpb` bundle. The tools do not depend on it.

## Capability reference

### `uklaw_search_legislation` <sub>tool</sub>

- `text` (full text: AND/OR, "quoted phrases", stemming) and/or `title` (every word must occur), or neither to list by type and year; `limit` default 20, at most 1,000 (a larger value returns 1,000 with a notice), with `page`
- Filters: `types` (codes such as `ukpga`, `uksi`, `eur`, or the groups `all`, `primary`, `secondary`, `eu-origin`, `draft`; default `all`, which excludes drafts), `year` or `year_from` / `year_to` (1267–2100), `extent` (`england`, `wales`, `scotland`, `ni`) with `extent_match` (`applicable` or `exact`), and `as_of` (`YYYY-MM-DD`); `extent` and `as_of` cannot be combined
- Each result carries the `item` path to pass to `uklaw_get_document`; `has_more` flags more results and the notice gives the call that continues; `made_date` is kept as recorded, and the notice names results whose date falls outside the year in their item path; title searches and listings add `facets` (type counts and the newest 25 years)

---

### `uklaw_get_document` <sub>tool</sub>

- `item` is a full path (`ukpga/2018/12`, `uksi/2019/419`, `eur/2016/679`, regnal `ukpga/Eliz2/3-4/19`) or a legislation.gov.uk URI; `provision` a path (`section/45/2/f`, `schedule/2/paragraph/3`, `annex/1/1`, or `schedules` / `annexes` for all of them) or shorthand (`s. 45(2)(f)`, `Sch. 2 para. 3`, `Annex 1, para. 1`); `version` `current` (default), `enacted` (or `made`, `adopted`, `created`), or a `YYYY-MM-DD` date; `language` `en` or `cy`
- A provision held as a separate text per extent is read at one with one extent segment after the provision (`…/schedule/7/paragraph/15/ni`, in `item` or `provision`; with a different one in each, the `provision` text is returned only when its extent covers the `item` one); a read without one returns the first text, with a notice naming the URI that reads each other one. A provision legislation.gov.uk serves at another path (`article/14` of an Act held as `section/14`) is read there, with a notice
- `kind` is `full` (Markdown `text` with its `annotations`), `outline` (provision paths to read next, 100 per call from `outline_offset`), or `pdf_only` (`links.pdf`); text over 20,000 characters, or an item with more than 25 leaf provisions, comes back as an outline (a provision with no smaller provisions to list is returned whole up to 40,000 characters and in chunks past that), and `match_text` lists an item's provisions that contain a term
- `text_offset` reads a provision's whole text in chunks of at most 40,000 characters, an outlined one included: 0, then each next offset the notice names; a chunk inside a table repeats its header rows, and each carries the annotations and footnotes it references
- `editorial` gives the document status, outstanding effect count and caveat. `unapplied_effects` lists up to 20 records except on item outlines. Where an affected feed exists, provision reads also check enclosing and contained provisions, and item reads check the feed when the document shows no outstanding effects. An incomplete check leaves a lower bound. Without a feed, the count covers only effects attached to the document or fragment.
- `version.available` lists the versions to pass as `version`
- A provision read also returns `provision.enclosing`: the Part, Chapter, cross-heading, Schedule and (for a sub-provision) the section above it, outermost first, each with its `path`, `label` and `heading` as the version served gives them
- `item` adds `made_date` (a notice says when it falls outside the year in the item path), `laid` (`[{ date, legislature }]`) and `coming_into_force` (on a draft, the date it proposes); `associated_documents` lists the explanatory notes or memorandum, policy note, correction slips, impact assessments and other documents legislation.gov.uk publishes with the item (`kind`, `title`, `date`, `language`, `uri`), and `links.notes` its notes page, all linked and never fetched; `links.pdf` is the PDF in the language served

---

### `uklaw_get_amendments` <sub>tool</sub>

- `item` full or partial (`uksi`, `ukpga/2018`); `direction` `affected` (default: changes made to it) or `affecting` (changes it makes); filters `counterpart` (the other item, full or partial), `status` (`all`, `unapplied`, `applied`; default `all`), and `provision` (needs a full item; scans up to 1,500 effects per call, matching effects that name the provision under another of the item's paths, such as a pre-1963 Act's regnal path; `schedules` and `annexes` keep the effects inside any Schedule or Annex, and `body`, `attachments` and an EU instrument's `introduction` are rejected; a provision carried in an `item` URI must be the same one)
- `limit` default 20, at most 500, continued with `next_cursor`; each effect names both sides with their provisions, `in_force` dates, `applied` / `outstanding`, and `notes`; `total` counts effects before the provision filter (for a counterpart matched locally, the amended item's whole feed), and `scan` reports a scan's coverage
- legislation.gov.uk cannot filter by an amending item dated 2001 or earlier: as `counterpart` it is matched over the amended item's own feed, up to 1,500 effects per call, and with `direction` `affecting` it needs a `counterpart`
- Pre-1963 Acts are queried by calendar year (`ukpga/1925/20`) and drafts are not indexed: both fail as `regnal_item` / `draft_item`, with the route to take instead
- `unsupported_feed` identifies a filter legislation.gov.uk cannot serve. `ukci` and `ukmo` can filter changes they make (`affecting`) only. `uksro` and `eut` cannot filter either side directly. The local match for an older amending item still works when the amended item has a feed.

---

### `uklaw_track_changes` <sub>tool</sub>

- `start_date` (required) and `end_date` (defaults to `start_date`), a window of at most 31 days; filters `content_type` (`legislation`, `changes`, `draft`, `associated-documents`), `direction` (with `changes` only), `category` (`primary`, `secondary`, `eu-origin`; with `legislation` or `associated-documents` only), `item`, `new_only`, and `event` (`published`, `withdrawn`)
- `limit` default 40, at most 80, continued with `next_cursor`; `mode` is `day_walk` (days newest first, up to 4 upstream requests per call) or `item_log` (a full `item` path reads that item's own log and reports `read_back_to`)
- A `changes` event identifies an update. For the effects themselves, use `uklaw_get_amendments` with the event’s item and direction where supported (`uklaw_list_reference` topic `coverage`).

---

### `uklaw_lookup_citation` <sub>tool</sub>

- One `citation` of up to 300 characters: a numbered citation, a short title, or a legislation.gov.uk URI, optionally with a provision (forms below)
- Returns the canonical `item` path, plus `provision_found` for a cited provision, checked against the current version; a miss, an ambiguous title, or a citation whose URI and shorthand name different provisions is `found: false` with `guidance` or up to 20 `candidates`, not an error
- A short title written without its year resolves when exactly one item of primary legislation has that title with a year (the year supplied is named in `guidance`), and otherwise lists the items with that title and a year first; followed by its number (`Criminal Justice Act (c. 44)`), it resolves to the one item of primary legislation with that title and a year carrying that number

| Form | Examples | Resolves to |
|:---|:---|:---|
| UK Act by chapter | `2018 c. 12` | `ukpga/2018/12`; before 1963 the calendar year is searched and the regnal candidates returned |
| UK Local Act by chapter | `2007 c. ii`, `1991 c. xxii` | `ukla/2007/2`, `ukla/1991/22`; the roman chapter is read as the arabic path number |
| Northern Ireland Act | `2016 c. 5 (N.I.)`, `1954 c. 33 (N.I.)` | `nia/2016/5` (Acts of the Northern Ireland Assembly, from 2000), `apni/1954/33` (Acts of the Northern Ireland Parliament, 1921–1972); a year in neither range is `found: false` with guidance |
| UK Statutory Instrument | `S.I. 2019/419`, `SI 2019 No. 419`, `S.I. 2002/808 (W. 89)` | `uksi/2019/419`; alternative series numbers are ignored, and Welsh SIs of 2025 or earlier and NI Orders in Council canonicalize to `wsi` / `nisi`. `S.I. 2026/26` reads `uksi/2026/26` |
| Welsh Statutory Instrument (2026 on) | `W.S.I. 2026/2`, `WSI 2026/2`, `W.S.I. 2026 No. 2` | `wsi/2026/2` |
| Scottish Statutory Instrument | `S.S.I. 2020/123` | `ssi/2020/123` |
| Northern Ireland Statutory Rule | `S.R. 2020/12`, `S.R. 2020 No. 12` | `nisr/2020/12` |
| Scottish and Welsh Acts and Measures | `2020 asp 13`, `asp 2020/13`, `2016 anaw 1`, `2021 asc 1`, `2010 nawm 1` | `asp/2020/13`, `anaw/2016/1`, `asc/2021/1`, `mwa/2010/1` |
| EU-origin legislation | `Regulation (EU) 2016/679`, `Regulation (EC) No 1535/2003`, `Directive 95/46/EC`, `Decision (EU) 2019/419`; the issuing body may lead (`Council Regulation (EC) No 1/2003`) | `eur/2016/679`, `eur/2003/1535` (pre-2015 numbering is number/year), `eudr/1995/46`, `eudn/2019/419` |
| Defined name | `UK GDPR` | `eur/2016/679` |
| legislation.gov.uk URI | `https://www.legislation.gov.uk/ukpga/2018/12/section/45` | Split into item, provision, and version |
| Short title | `Data Protection Act 2018`, `Human Rights Act`, `Human Rights Act 1998 (c. 42)`, `Criminal Justice Act (c. 44)`, `Children and Young People (Scotland) Act 2014 (asp 8)`, `Charities Act (Northern Ireland) 2008 (c. 12) (N.I.)` | Resolved by title and year; a title written without its year resolves to the one item of primary legislation with that title and a year, else lists those items first as `candidates`. The item's own number written after the title — `(c. 42)`, `(S.I. 2018/625)`, `(S.S.I. …)`, `(S.R. 1997 No. 195)`, `(W.S.I. 2026/26)`, `(asp 8)`, a Local Act's `(c. ii)`, a Northern Ireland Act's `(c. 12) (N.I.)` — can recover a misspelt title. A conflicting number leaves the citation unresolved with `candidates`. An instrument’s `(C. 24)` is a commencement number and cannot identify an Act |

Any form can end with a provision (`s. 45(2)(f)`, `section 45`, `reg. 5`, `art. 28(3)`, `r. 7`, `r. 3.4`, `Sch. 2 para. 3`, `Sch. B1 para. 14`, `Pt 3`, `Pt XA`, `Annex II`, `Annex XVII, Appendix 3`, `Annex 1, para. 1`, parts optionally separated by commas), or start with one or more provisions joined by "of" (`Chapter 2 of Part 3 of the Data Protection Act 2018`), or by "to" after a Schedule, an Annex or an Appendix (`paragraph 3 of Schedule 2 to the Data Protection Act 2018`, `Appendix 3 to Annex XVII to Regulation (EC) No 1907/2006`). A provision written beside a URI must match the URI's own. `uklaw_list_reference` topic `citation_formats` returns the same list.

---

### `uklaw_list_reference` <sub>tool</sub>

- `topic`: `types`, `type_groups`, `extents`, `versions`, `document_status`, `annotation_types`, `effects`, `provision_paths`, `citation_formats`, `publication_log`, `coverage`, or `attribution`
- Offline, with no request to legislation.gov.uk; each entry is a `key`, `label`, `description`, and optional `details`

---

### `skill://uk-legislation-guide/SKILL.md` <sub>resource</sub>

- Markdown with YAML frontmatter: scope, identifier sources, the gates for in-force status, revised-text lag, container effects, dated reads, and date semantics, and workflows for commencement, point-in-time text, amendment history, and changes since a date
- Listed in `resources/list`; the `skill://{+path}` template reads any file under it

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

legislation.gov.uk-specific:

- Keyless client for legislation.gov.uk's API: CLML XML for documents, Atom feeds for search, effects, and the Publication Log
- Follows legislation.gov.uk's fair use policy: an identifying User-Agent on every request, one process-wide queue that spaces request starts (1 second apart by default) and adopts a longer robots.txt crawl delay set for this server, up to 60 seconds, and at most 4 upstream requests per tool call within a 45-second deadline
- Process-wide response cache, with lifetimes taken from upstream `max-age` (capped at one hour) and `If-Modified-Since` revalidation; while legislation.gov.uk refuses requests, an expired copy is served and named in the result's notice
- Citation shorthand (`s. 45(2)(f)`, `reg. 5`, `Sch. 2 para. 3`) normalized to provision paths; pre-1963 regnal paths and Welsh-language text (`language: "cy"`) supported
- PDF-only items are linked, never fetched, as legislation.gov.uk's robots.txt requires

Agent-friendly output:

- `editorial.document_status`, `caveat` and `outstanding_effects` explain what was checked. An item outline counts effects without listing them.
- `uklaw_lookup_citation` returns a miss as `found: false` with `guidance` or `candidates`, not as an error
- Each tool's typed error reasons (`provision_not_found`, `version_not_found`, `regnal_item`, …) carry a recovery hint naming the next call
- Every response that returns legislation includes `attribution`, the licence lines its content needs (see [License](#license))
- Upstream text is treated as data: legislation text, annotations, and effect notes are blockquoted in `content[]`, inline values are escaped, and URIs are percent-encoded

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http uk-legislation-mcp-server https://uk-legislation.caseyjhand.com/mcp
```

Every caller of the hosted instance shares one request queue, paced at one legislation.gov.uk request per second under its fair use policy. For sustained use, run your own instance.

Or run it locally:

```sh
claude mcp add uk-legislation-mcp-server -- npx -y @cyanheads/uk-legislation-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "uk-legislation-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/uk-legislation-mcp-server"]
    }
  }
}
```

No API key or account is needed. The legislation.gov.uk [fair use policy](https://www.legislation.gov.uk/fair-use-policy) asks non-browser clients to identify themselves, so set `UK_LEGISLATION_CONTACT` to an email or URL when you run a shared deployment. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `UK_LEGISLATION_CONTACT` | Email or URL appended to the User-Agent so legislation.gov.uk can reach the operator. Set it on shared deployments. | none |
| `UK_LEGISLATION_MIN_REQUEST_GAP_MS` | Minimum gap between upstream request starts, in ms, across the process; `250` at least. A longer robots.txt crawl delay for this server's User-Agent raises it. Replicas sharing one User-Agent divide the fair use limit, so use at least 250 ms × replica count. | `1000` |
| `UK_LEGISLATION_CACHE_MAX_MB` | Response cache size bound, in MB (`8`–`1024`). The bound counts memory held: a body with any character past U+00FF counts two bytes a character, a Latin-1 body one, and the state an oversized provision read keeps counts too. | `64` |
| `UK_LEGISLATION_CLAMP_LIMITS` | `true` serves a `limit` above a tool's cap at the cap, with a notice naming the requested and applied values; `false` advertises each cap as the schema `maximum` and rejects a larger `limit`. | `true` |
| `UK_LEGISLATION_PROVISION_COMMAS` | `true` rewrites comma-separated `provision` shorthand such as `Sch. 2, para. 3` to its path before validation, with an `info` log line per rewrite; `false` rejects it with `invalid_arguments`. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_HOST` | HTTP server host. | `127.0.0.1` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. `.env.example` and the Docker image set `stateless`. | `auto` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/uk-legislation-mcp-server.git
  cd uk-legislation-mcp-server && bun install
  cp .env.example .env   # optionally set UK_LEGISLATION_CONTACT
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/uk-legislation-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/uk-legislation-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/uk-legislation-mcp-server:latest"]`. To build locally, `docker build -t uk-legislation-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the six tools; `setup()` reads robots.txt and builds the pacer, response cache, client, and service. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `skills/` | The published `uk-legislation-guide` Agent Skill, served as an MCP resource via `createApp({ skills: 'skills' })`. |
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`), plus the shared input/output schemas and Markdown rendering helpers. |
| `src/services/legislation` | legislation.gov.uk service layer: HTTP client, response cache, citation and provision-path parsing, CLML and Atom parsers, reference data, attribution. |
| `tests/` | Unit tests mirroring `src/`, run against recorded CLML and Atom fixtures. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging and `ctx.fail` with a declared reason for expected failures
- Register new tools in `allToolDefinitions` in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

Legislation content from legislation.gov.uk is © Crown and database right, licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). EU-origin items also carry a European Union credit (© European Union, 1998-2020, re-used under Commission Decision 2011/833/EU), and pre-1987 statutory instruments contributed to legislation.gov.uk by Westlaw UK carry a Westlaw credit. Every tool that returns legislation lists the lines that apply to its content in `attribution`.
