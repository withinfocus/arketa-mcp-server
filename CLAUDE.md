# Claude Instructions for Arketa MCP Server

An MCP server for one fitness studio's Arketa data, built only on Arketa's public Partner API (`https://partner-api.arketa.com/v1/{partnerId}/...`). It mirrors the tools of Arketa's hosted Reporting MCP (`https://reporting-mcp.arketa.com/mcp`), so studios don't need Arketa's AI plan. The structure follows [tba-mcp-server](https://github.com/withinfocus/tba-mcp-server).

## Project Overview

- **Language**: TypeScript on Node.js 26 (strict, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`)
- **SDK**: MCP TypeScript SDK v2 (`@modelcontextprotocol/server`; `@modelcontextprotocol/client` is a dev dependency)
- **Package manager**: pnpm (version pinned in `packageManager`)
- **Transport**: stdio via `serveStdio()`
- **Validation**: Zod v4

## Ground rules

- **Never print, log or commit the API key.** `.env` holds real credentials and is gitignored. Tests use a mock API and placeholder values.
- **Keep client PII out of logs, test fixtures, docs and parity output.** Counts and ids are fine; names and emails are not.
- **Build only on the public Partner API.** Don't proxy or reverse-engineer the hosted Reporting MCP's backend. The `parity/` harness calls the hosted MCP only through its normal, signed-in OAuth interface.
- **Don't invent data the Partner API lacks.** Say what's missing in `coverageNotes` or `unavailableReports`, and keep README.md's "Differences from Arketa's Reporting MCP" section and `parity/known-gaps.mjs` in step.

## Source layout

- `src/index.ts` is the entry point. It:
  - checks `ARKETA_API_KEY` and `ARKETA_PARTNER_ID`;
  - reads `ARKETA_MCP_WRITES` and `ARKETA_MCP_SKILLS`;
  - loads skills once and serves `createServer()` over stdio.
- `src/server.ts` has `createServer(version, { skills, enableWrites })`, `toolsFor(enableWrites)` and `SERVER_INSTRUCTIONS`. It registers every tool from the two tables, adding write tools only when enabled.
- `src/tool-types.ts` defines the tool kinds:
  - `defineApiTool()` maps one tool to one Partner API request (`request`, `responseSchema`, optional `select`).
  - `defineRunTool()` runs its own logic (`run`).
  - `write: true` marks write tools.
- `src/tools.ts` is the Partner API tool table (`kind: 'api'` plus a few run tools), including the write tools.
- `src/reporting-tools.ts` holds the tools that mirror the hosted Reporting MCP:
  - answer tools: `studio_brief`, `clients_at_risk`, `studio_kpis`, `sales_summary`, `client_overview`, `schedule_attention`;
  - catalog tools: `get_studio_context`, `get_schedule`, `list_reports`, `describe_report`, `run_report` and the rest.
  - `computeRisks()` implements the at-risk rules, tuned against hosted results.
- `src/reports.ts` is the report catalog:
  - `ReportDefinition` entries with filters, aggregate and segment fields, `load()`, optional `transform()` and `derivedTotals()`;
  - `unavailableReports` with the reason and an alternative;
  - `runReport()`, which applies the date range, filters, aggregates and segments.
- `src/datasets.ts` turns Partner API records into report rows: payments, reservations (rosters joined with the reservations export), purchases, subscriptions and clients. It also holds the shared rules: visit rule, status labels, categories, intro offer and guest pass detection, credits.
- `src/data.ts` is the Partner API data layer:
  - paging (`{data, next_cursor}`);
  - month-chunked fetches for the 31-day window limit;
  - a TTL cache (`cached`, `clearCache`);
  - `mapLimit` concurrency, `historyStart()` and the studio context.
- `src/schemas.ts` has the Zod response schemas (loose objects, so undocumented fields pass through).
- `src/handlers.ts` has `executeTool()`: it runs a tool and formats JSON text content, returning `isError` results on failure.
- `src/time.ts` has studio-local date ranges and formatting.
- `src/utils.ts` has `log()` (stderr), env helpers and `makeApiRequest()`.
- `src/skills.ts` loads `skills/` for the MCP Skills extension.

## Partner API facts that shape the code

- **Rate limit and paging:** 25 requests per second. Payments and reservations accept `from`/`to` windows of at most 31 days, so `data.ts` fetches whole UTC months and caches each one.
- **Reservations:**
  - The `/reservations` export filters by booking time (`date_purchased`), not class time.
  - Class rosters (`/classes/{id}/reservations`) are exact per class, but cost one request each.
- **Visit rule:** at a studio that checks clients in, a visit is a check-in. Otherwise it's a past booking that wasn't canceled. This is detected from the data, and `ARKETA_COUNTS_CHECK_INS` overrides it.
- **Payments:**
  - `net_sales` is always 0 and there are no fees.
  - `normalized_category` is an array of keys (`subscription`, `classPack`, `retailProduct`, `dropin`, `bundle`).
- **Memberships:**
  - Active memberships never carry scheduled cancellation or pause dates.
  - `end_date` is the current billing period's end.
  - Unlimited packs store about 1,000,000 credits.
- `/offerings` returns nothing, so the catalog is rebuilt from purchases.

## Tests

- **Unit tests (Vitest, `tests/*.spec.ts`):**
  - tool table and listing, handlers, server, schemas, utils, time, data, datasets, reports and the reporting tools;
  - `tests/in-memory-client.ts` connects an SDK client to `createServer()`;
  - `tests/mock-arketa.ts` holds synthetic Partner API data.
- **Guard tests:**
  - `glama.spec.ts`: `glama.json`, `server.json` and `.env.example` match the code.
  - `plugin.spec.ts`: the plugin's skills, version, `npx` pin and env wiring.
  - `skills-content.spec.ts`: only real tool, field and report names; section structure; shared references in sync; strict load; npm packaging.
  - `skills.spec.ts`: each skill is served.
- **Integration tests (Playwright, `tests/integration/`):** the built server over stdio against a mock Partner API on a local port (`ARKETA_API_BASE_URL`). No credentials or network needed.

```bash
pnpm run build
pnpm run lint               # oxlint + prettier --check
pnpm run typecheck          # source and tests; Vitest does not check types
pnpm test
pnpm run test:integration
pnpm run test:all
```

Always run both suites before calling a change done.

## How to add a tool

1. For a single Partner API call, add a `defineApiTool()` entry to `src/tools.ts`. Use an input schema built from Zod with `.describe()` on each field, and a response schema in `src/schemas.ts`. For anything that joins or aggregates, use `defineRunTool()`. Mark writes with `write: true`.
2. If the tool mirrors a hosted one, put it in `src/reporting-tools.ts` with the hosted name and inputs (see `reference/reporting-mcp-tools.json`). Update its `mirrored` status there.
3. Add unit tests (tool listing plus a call through the in-memory client with mocked fetch). Update `glama.json` for read tools and add an integration test where it helps.
4. Run `pnpm run build && pnpm run docs:tools` to regenerate `docs/TOOLS.md`.

## How to add or change a report

1. Add a `ReportDefinition` to the right list in `src/reports.ts`:
   - Use the hosted report's id and field names where one exists.
   - `dateField` names the row field the range applies to.
   - Fill in `coverageNotes` with anything that differs from Arketa.
2. Build rows in `load()` from the helpers in `src/datasets.ts`. Use `transform()` for pivots and `derivedTotals()` for ratios.
3. If the Partner API can't support it, add it to `unavailableReports` with a reason and an alternative.
4. Add tests in `tests/reports.spec.ts`, run `pnpm run docs:tools`, and check parity (below).

## Skills

- Skills live in `skills/<name>/SKILL.md` plus `references/`. Shared references are edited only in `skills-src/shared/`; `pnpm run skills:sync` copies them into each skill and mirrors `skills/` into `plugin/skills/`.
- Every `SKILL.md` has frontmatter (`name`, `description`) and the sections `## When to use`, `## Steps`, `## What to deliver` and `## Limits`. Keep each under 200 lines.
- Name only real tools, fields and available reports. The guard test checks this.
- Skills draft client messages for the owner to send; they never send anything.

## Claude plugin

- `plugin/` is the `arketa` plugin: `.mcp.json` runs the pinned npm release with `npx`, takes the key and Partner ID from `userConfig`, and sets `ARKETA_MCP_SKILLS=off`. It's read-only (no `ARKETA_MCP_WRITES`).
- `.claude-plugin/marketplace.json` makes the repo a marketplace, pointing at the `latest` tag.
- The plugin version and `npx` pin must equal `package.json`'s version; the Bump Version workflow updates both. `plugin/.claude-plugin/icon.png` is the listing icon (Arketa's mark, 512x512, rendered from `assets/brand/arketa-icon.svg`); the directory reads it only on the first save in the developer portal.
- Validate with `claude plugin validate ./plugin` and `claude plugin validate .`.

## Parity with the hosted Reporting MCP

`parity/` compares this server with the hosted one for the same studio. It's run by hand (needs an Arketa sign-in with the AI plan), never in CI, and isn't packaged.

```bash
pnpm run build && pnpm run parity            # or: node --env-file=.env parity/run.mjs --local-only
```

New differences make it exit 1. Fix the server, or explain the gap in `parity/known-gaps.mjs` and README.md. See `parity/README.md`.

## Other scripts

- `scripts/smoke.mjs`: call tools on the built server against the real studio (`node --env-file=.env scripts/smoke.mjs <tool> '<json>'`). Its output can contain client data, so don't paste it anywhere public.
- `scripts/tools-doc.mjs` (`pnpm run docs:tools`): regenerates `docs/TOOLS.md`.
- `scripts/sync-skills.mjs` (`pnpm run skills:sync`).
