# uk-legislation-mcp-server - Directory Structure

Generated on: 2026-12-26 14:50:08

```text
uk-legislation-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   ├── secret_scanning.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── uk-legislation-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── _markdown.ts
│   │           ├── _schemas.ts
│   │           ├── get-amendments.tool.ts
│   │           ├── get-document.tool.ts
│   │           ├── index.ts
│   │           ├── list-reference.tool.ts
│   │           ├── lookup-citation.tool.ts
│   │           ├── search-legislation.tool.ts
│   │           └── track-changes.tool.ts
│   ├── services/
│   │   └── legislation/
│   │       ├── atom/
│   │       │   ├── changes-feed.ts
│   │       │   ├── common.ts
│   │       │   ├── publication-log.ts
│   │       │   └── search-feed.ts
│   │       ├── clml/
│   │       │   ├── effects.ts
│   │       │   ├── metadata.ts
│   │       │   ├── outline.ts
│   │       │   ├── provision-heading.ts
│   │       │   └── render.ts
│   │       ├── attribution.ts
│   │       ├── citations.ts
│   │       ├── cursor.ts
│   │       ├── fragment-state.ts
│   │       ├── legislation-client.ts
│   │       ├── legislation-service.ts
│   │       ├── provision-path.ts
│   │       ├── reference-data.ts
│   │       ├── response-cache.ts
│   │       ├── robots.ts
│   │       ├── types.ts
│   │       ├── urls.ts
│   │       └── xml.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── clml/
│   │   │   ├── anaw-2016-1-section-1-welsh.xml
│   │   │   ├── anaw-2016-1-section-7-1.xml
│   │   │   ├── apni-1954-33-section-1-2006-01-01.xml
│   │   │   ├── eur-2006-1907-annex-XVII-appendix-3.xml
│   │   │   ├── eur-2006-1907-introduction.xml
│   │   │   ├── eur-2009-1223-annex-II.xml
│   │   │   ├── eur-2011-1007-contents.xml
│   │   │   ├── eur-2016-679-annex-1-1.xml
│   │   │   ├── eur-2016-679-annexes.xml
│   │   │   ├── eur-2016-679-article-28.xml
│   │   │   ├── eur-2016-679-introduction.xml
│   │   │   ├── ssi-2026-1-contents-made.xml
│   │   │   ├── ukci-2016-1-section-1.xml
│   │   │   ├── ukdsi-2026-9780348288018-contents.xml
│   │   │   ├── ukla-Eliz2-4-5-1-contents-enacted.xml
│   │   │   ├── ukpga-1972-68-contents-1991-02-01.xml
│   │   │   ├── ukpga-1972-68-section-2-1991-02-01.xml
│   │   │   ├── ukpga-1986-42-introduction-enacted.xml
│   │   │   ├── ukpga-1986-67-contents-enacted.xml
│   │   │   ├── ukpga-1986-67-introduction-enacted.xml
│   │   │   ├── ukpga-1989-41-part-XA-crossheading-regulations.xml
│   │   │   ├── ukpga-1998-29-section-1.xml
│   │   │   ├── ukpga-2006-46-section-29.xml
│   │   │   ├── ukpga-2010-15-section-14.xml
│   │   │   ├── ukpga-2018-12-contents-text-processor.xml
│   │   │   ├── ukpga-2018-12-contents.xml
│   │   │   ├── ukpga-2018-12-schedule-1-paragraph-2-2.xml
│   │   │   ├── ukpga-2018-12-section-45-2-f.xml
│   │   │   ├── ukpga-2018-12-section-45-2018-05-24.xml
│   │   │   ├── ukpga-2018-12-section-45-2019-01-01.xml
│   │   │   ├── ukpga-2018-12-section-45-enacted.xml
│   │   │   ├── ukpga-2018-12-section-45.xml
│   │   │   ├── ukpga-2018-12-section-65.xml
│   │   │   ├── ukpga-Eliz2-3-4-19-contents.xml
│   │   │   ├── ukpga-Eliz2-3-4-19-schedule-FIRST.xml
│   │   │   ├── ukpga-Eliz2-3-4-19-section-61.xml
│   │   │   ├── ukpga-Eliz2-3-4-19-section-70.xml
│   │   │   ├── ukpga-Geo5-15-16-20-contents.xml
│   │   │   ├── ukpga-Geo5-15-16-20-section-1-1991-02-01.xml
│   │   │   ├── ukpga-Geo5-15-16-20-section-205.xml
│   │   │   ├── ukpga-Geo5-15-16-20-section-84.xml
│   │   │   ├── ukpga-Geo6-9-10-18-body.xml
│   │   │   ├── ukpga-Geo6-9-10-18-section-3.xml
│   │   │   ├── ukpga-Geo6and1Eliz2-15-16-52-section-37.xml
│   │   │   ├── uksi-1984-458-contents-made.xml
│   │   │   ├── uksi-1984-458-made.xml
│   │   │   ├── uksi-1985-2081-contents-made.xml
│   │   │   ├── uksi-1986-1078-regulation-1.xml
│   │   │   ├── uksi-1998-3132-part-77-crossheading-1.xml
│   │   │   ├── uksi-1998-3132-rule-77.3.xml
│   │   │   ├── uksi-2013-2033-schedule-7-paragraph-15-england.xml
│   │   │   ├── uksi-2013-2033-schedule-7-paragraph-15-ni.xml
│   │   │   ├── uksi-2013-2033-schedule-7-paragraph-15-scotland.xml
│   │   │   ├── uksi-2013-2033-schedule-7-paragraph-15-wales.xml
│   │   │   ├── uksi-2013-2033-schedule-7-paragraph-15.xml
│   │   │   ├── uksi-2019-1434-regulation-2-made.xml
│   │   │   ├── uksi-2019-419-contents-2020-12-31.xml
│   │   │   ├── uksi-2019-419-contents.xml
│   │   │   ├── uksi-2019-419-regulation-5-2019-03-01.xml
│   │   │   ├── uksi-2026-1156-contents-made.xml
│   │   │   ├── uksi-2026-82-regulation-3-b-made.xml
│   │   │   ├── uksro-1947-2662-contents-made.xml
│   │   │   ├── wsi-2002-808-contents.xml
│   │   │   ├── wsi-2024-1337-article-1-made.xml
│   │   │   ├── wsi-2024-1337-contents-made.xml
│   │   │   └── wsi-2024-1337-made.xml
│   │   ├── feeds/
│   │   │   ├── changes-affected-eur-2016-679-affecting-ukpga-2025-18.feed
│   │   │   ├── changes-affected-ukpga-1925-20-affecting-ukpga-2023-52.feed
│   │   │   ├── changes-affected-ukpga-1925-20.feed
│   │   │   ├── changes-affected-ukpga-1936-6.feed
│   │   │   ├── changes-affected-ukpga-1968-60.feed
│   │   │   ├── changes-affected-ukpga-1978-23.feed
│   │   │   ├── changes-affected-ukpga-1986-45-affecting-ukpga-2020-12-page-5.feed
│   │   │   ├── changes-affected-ukpga-2018-12-affecting-ukpga-2025-18.feed
│   │   │   ├── changes-affected-ukpga-2018-12.feed
│   │   │   ├── changes-affected-uksi-2020-1609.feed
│   │   │   ├── changes-affecting-ukci.feed
│   │   │   ├── changes-affecting-uksi-2026.feed
│   │   │   ├── changes-empty.feed
│   │   │   ├── changes-unapplied-affected-ukpga-1925-20.feed
│   │   │   ├── changes-unapplied-affected-ukpga-1945-18.feed
│   │   │   ├── changes-unapplied-affected-ukpga-1952-52.feed
│   │   │   ├── changes-unapplied-affected-ukpga-1955-19.feed
│   │   │   ├── changes-unapplied-affected-ukpga-2006-46.feed
│   │   │   ├── changes-unapplied-affected-ukpga-2018-12.feed
│   │   │   ├── changes-unapplied-affected-uksi-1998-3132.feed
│   │   │   ├── changes-unapplied-scan-page-1.feed
│   │   │   ├── changes-unapplied-scan-page-2.feed
│   │   │   ├── changes-unapplied-scan-page-3.feed
│   │   │   ├── changes-unapplied-scan-page-4.feed
│   │   │   ├── listing-all.feed
│   │   │   ├── listing-ukpga-1986.feed
│   │   │   ├── listing-uksi-page-10000.feed
│   │   │   ├── number-apni-1954-33.feed
│   │   │   ├── number-asp-2014-8.feed
│   │   │   ├── number-asp-2014-9.feed
│   │   │   ├── number-eur-2016-679.feed
│   │   │   ├── number-nia-2016-21.feed
│   │   │   ├── number-nia-2016-5.feed
│   │   │   ├── number-ukla-1955-1.feed
│   │   │   ├── number-ukla-2007-2.feed
│   │   │   ├── number-ukpga-1955-19.feed
│   │   │   ├── number-ukpga-1986-45.feed
│   │   │   ├── number-ukpga-1988-33.feed
│   │   │   ├── number-ukpga-1988-34.feed
│   │   │   ├── number-ukpga-1998-29.feed
│   │   │   ├── number-ukpga-1998-42.feed
│   │   │   ├── number-ukpga-1998-999.feed
│   │   │   ├── number-ukpga-1999-29.feed
│   │   │   ├── number-ukpga-2018-12.feed
│   │   │   ├── number-uksi-2002-808.feed
│   │   │   ├── number-uksi-2018-625.feed
│   │   │   ├── number-uksi-2020-565.feed
│   │   │   ├── number-uksi-2026-26.feed
│   │   │   ├── number-wsi-2017-1098.feed
│   │   │   ├── number-wsi-2026-26.feed
│   │   │   ├── primary-title-children-and-young-people-scotland-act.feed
│   │   │   ├── primary-title-criminal-justice-act-number-39.feed
│   │   │   ├── primary-title-criminal-justice-act-number-44.feed
│   │   │   ├── primary-title-criminal-justice-act.feed
│   │   │   ├── primary-title-data-protection-act.feed
│   │   │   ├── primary-title-equality-act.feed
│   │   │   ├── primary-title-finance-act-number-11.feed
│   │   │   ├── primary-title-human-rights-act.feed
│   │   │   ├── primary-title-well-being-of-future-generations-wales-act.feed
│   │   │   ├── search-bilingual.feed
│   │   │   ├── search-text-processor.feed
│   │   │   ├── search-title-data-protection.feed
│   │   │   ├── search-ukpga-2010-2020-text-processor.feed
│   │   │   ├── search-ukpga-2018-title-data.feed
│   │   │   ├── search-zero-hits.feed
│   │   │   ├── update-2026-09-24-changes-primary-empty.feed
│   │   │   ├── update-2026-09-24-legislation-new.feed
│   │   │   ├── update-2026-09-24-page-2.feed
│   │   │   ├── update-2026-09-24.feed
│   │   │   ├── update-changes-affected-ukpga-2018-12.feed
│   │   │   ├── update-ukpga-2018-12-page-1.feed
│   │   │   ├── update-ukpga-2018-12-page-52.feed
│   │   │   ├── update-ukpga-2018-12-page-53.feed
│   │   │   ├── update-ukpga-2018-12-page-54.feed
│   │   │   ├── update-ukpga-2018-12-page-55.feed
│   │   │   ├── update-ukpga-2018-12-page-56.feed
│   │   │   ├── update-ukpga-2018-12-page-57.feed
│   │   │   ├── update-ukpga-2018-12-page-64.feed
│   │   │   ├── update-ukpga-2018-12-page-72.feed
│   │   │   └── update-ukpga-2018-12-page-73.feed
│   │   ├── html/
│   │   │   ├── id-item-303.html.txt
│   │   │   ├── id-title-300.html.txt
│   │   │   ├── id-title-301.html.txt
│   │   │   ├── id-title-children-and-young-people-scotland-act-300.html.txt
│   │   │   ├── id-title-criminal-justice-act-300.html.txt
│   │   │   ├── id-title-equality-act-300.html.txt
│   │   │   ├── id-title-human-rights-act-300.html.txt
│   │   │   ├── id-title-justice-ni-2016-300.html.txt
│   │   │   ├── id-title-well-being-of-future-generations-wales-act-300.html.txt
│   │   │   ├── id-ukla-Eliz2-4-5-1.headers.txt
│   │   │   ├── id-ukpga-1955-19-300.html.txt
│   │   │   ├── not-found.html.txt
│   │   │   ├── redirect-307.html.txt
│   │   │   ├── search-page-beyond-307.html.txt
│   │   │   ├── ukpga-1955-19-section-1-300.html.txt
│   │   │   └── welsh-301.html.txt
│   │   └── robots/
│   │       └── robots.txt
│   ├── fuzz/
│   │   └── tools.fuzz.test.ts
│   ├── helpers/
│   │   ├── scan-work.ts
│   │   ├── thread-cpu.test.ts
│   │   ├── thread-cpu.ts
│   │   └── upstream.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── _markdown.test.ts
│   │           ├── _schemas.test.ts
│   │           ├── get-amendments.tool.test.ts
│   │           ├── get-document.tool.test.ts
│   │           ├── index.test.ts
│   │           ├── list-reference.tool.test.ts
│   │           ├── lookup-citation.tool.test.ts
│   │           ├── search-legislation.tool.test.ts
│   │           └── track-changes.tool.test.ts
│   ├── scripts/
│   │   ├── agent-doc-entry.test.ts
│   │   └── test-suite-entry.test.ts
│   ├── services/
│   │   └── legislation/
│   │       ├── clml/
│   │       │   ├── effects.test.ts
│   │       │   ├── metadata.test.ts
│   │       │   ├── outline.test.ts
│   │       │   ├── provision-heading.test.ts
│   │       │   └── render.test.ts
│   │       ├── atom.test.ts
│   │       ├── citations.test.ts
│   │       ├── cursor.test.ts
│   │       ├── legislation-client.test.ts
│   │       ├── legislation-service.test.ts
│   │       ├── provision-path.test.ts
│   │       ├── reference-data.test.ts
│   │       ├── response-cache.test.ts
│   │       ├── robots.test.ts
│   │       ├── urls.test.ts
│   │       └── xml.test.ts
│   ├── setup/
│   │   ├── network-tripwire.test.ts
│   │   └── network-tripwire.ts
│   └── index.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
