# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.2.6](changelog/0.2.x/0.2.6.md) — 2026-12-26

Document reads explain gaps in changes feed coverage. Citation lookup keeps conflicting titles as candidates and distinguishes commencement numbers from Act chapters.

## [0.2.5](changelog/0.2.x/0.2.5.md) — 2026-12-10

uklaw_get_document checks an extent in item against the text read at a different extent in provision, and an item read counts the effects its unapplied changes feed records when its document carries none outstanding (ukpga/Eliz2/3-4/19 reports 2 outstanding, 0.2.4: 0).

## [0.2.4](changelog/0.2.x/0.2.4.md) — 2026-12-09

uklaw_lookup_citation reads the number printed after a title, resolves a year-less title that one Act carries, and reads W.S.I. numbers and provisions chained with of; Annex and Appendix shorthand is read in provision inputs and citations; unapplied effects recorded at a shared calendar path reach pre-1963 Acts; usage reports are opt-in.

## [0.2.3](changelog/0.2.x/0.2.3.md) — 2026-11-29

An extent segment reads a provision's per-extent text, text_offset reads oversized provisions in chunks, amending items dated 2001 or earlier are matched over the amended item's feed, comma shorthand in provision is accepted, and notices disclose off-year made dates and expired cached copies.

## [0.2.2](changelog/0.2.x/0.2.2.md) — 2026-11-25

Citation shorthand reads letter-prefixed numbers and a Schedule before "to", a provision read lists its enclosing Parts, Chapters and headings, an item read adds made, laid and in-force dates and associated documents, and an over-cap limit is served at the cap, with higher caps on search and amendments.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-10-29

A redirected item path (pre-1963 calendar year, Welsh SI as uksi) is read at its served path, a provision read lists effects on its enclosing and contained provisions, an old item-log window is found by page search, and several dated-read and notice fixes.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-28

Publishes the uk-legislation-guide Agent Skill over MCP as skill://uk-legislation-guide/SKILL.md, moves to mcp-ts-core 0.13.18 (which fixes a per-request HTTP memory leak under Bun in 0.13.16), and trims the .mcpb to runtime files.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-10-25

Update mcp-ts-core to 0.13.16 and preserve literal text in inline Markdown output.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-10-09

mcp-ts-core 0.13.8 → 0.13.14: numeric strings and null for optional fields are repaired instead of rejected, tool errors carry a request id, HTTP defaults to stateless sessions in source, server.json lists the public hosted endpoint, and its npm HTTP entry now starts the HTTP transport.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-09-26

First published release: six read-only tools over legislation.gov.uk to search UK legislation, read it as current, enacted or dated text, resolve citations, list amendments, and follow the Publication Log.
