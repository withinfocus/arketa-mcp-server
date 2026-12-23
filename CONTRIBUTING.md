# Contributing to Arketa MCP Server

## Prerequisites

- Node.js 26
- pnpm 12+
- An Arketa Partner API key and Partner ID, only for trying the server against a real studio. The tests use a mock API and need neither.

## Development Setup

### 1. Clone and Install

```bash
git clone https://github.com/withinfocus/arketa-mcp-server.git
cd arketa-mcp-server
pnpm install --frozen-lockfile
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in your studio's key and Partner ID:

```bash
ARKETA_API_KEY=your_api_key_here
ARKETA_PARTNER_ID=your_partner_id_here
```

`.env` is gitignored. Never commit it, and keep client names and emails out of logs, fixtures and docs.

### 3. Build the Project

```bash
pnpm run build
```

## Development Workflow

1. Make code changes
2. Build the project: `pnpm run build`
3. Run linting: `pnpm run lint` (fix with `pnpm run lint:fix`)
4. Run unit tests: `pnpm test`
5. Run integration tests: `pnpm run test:integration`
6. Ensure both test suites pass before committing

## Available Commands

```bash
pnpm run build                    # Build TypeScript to dist/
pnpm run lint                     # Run Oxlint and Prettier
pnpm run lint:fix                 # Auto-fix linting issues
pnpm run typecheck                # Type-check the source and tests
pnpm test                         # Run Vitest unit tests
pnpm run test:watch               # Run tests in watch mode
pnpm run test:integration         # Run Playwright integration tests
pnpm run test:integration:ui      # Run with Playwright UI
pnpm run test:integration:debug   # Debug mode
pnpm run test:all                 # Run all tests (unit + integration)
pnpm run inspect                  # Launch MCP inspector for debugging
pnpm run skills:sync              # Copy shared skill references into every skill
pnpm run docs:tools               # Regenerate docs/TOOLS.md
pnpm run parity                   # Compare with Arketa's hosted Reporting MCP
```

## Testing

### Unit Tests (Vitest)

```bash
pnpm test                 # Run once
pnpm run test:watch       # Watch mode for development
```

Tests are located in `tests/*.spec.ts` and run against synthetic Partner API data in `tests/mock-arketa.ts`. They cover:

- The tool table and `tools/list` output (`tests/tools.spec.ts`)
- Tool calls through an in-memory SDK client (`tests/handlers.spec.ts`)
- The server factory (`tests/server.spec.ts`)
- Zod schemas, utilities and studio-local time (`tests/schemas.spec.ts`, `tests/utils.spec.ts`, `tests/time.spec.ts`)
- The data layer and report rows (`tests/data.spec.ts`, `tests/datasets.spec.ts`)
- The report catalog and the tools that mirror the hosted server (`tests/reports.spec.ts`, `tests/reporting-tools.spec.ts`)

### Integration Tests (Playwright)

```bash
pnpm run test:integration         # Run all integration tests
pnpm run test:all                 # Run both unit and integration tests
```

**Requirements:**

- Project must be built first (`pnpm run build`)
- No credentials or network: the tests start a mock Partner API on a local port and point the server at it with `ARKETA_API_BASE_URL`

See [tests/integration/README.md](tests/integration/README.md). Always run both test suites when making changes.

### Parity with the hosted Reporting MCP

`parity/` compares this server with Arketa's hosted Reporting MCP for the same studio. It needs an Arketa sign-in with the AI plan, runs only by hand, and never runs in CI. New differences make it exit 1: fix the server, or explain the gap in `parity/known-gaps.mjs` and in README.md's "Differences from Arketa's Reporting MCP" section. See [parity/README.md](parity/README.md).

## Project Structure

### Source Code

- `src/index.ts` - Main server entry point
  - Checks `ARKETA_API_KEY` and `ARKETA_PARTNER_ID`, and reads `ARKETA_MCP_WRITES` and `ARKETA_MCP_SKILLS`
  - Loads the skills catalog once and serves `createServer()` over stdio

- `src/server.ts` - Server factory
  - Exports `createServer(version, { skills, enableWrites })`, `toolsFor(enableWrites)` and `SERVER_INSTRUCTIONS`
  - Registers every tool from the two tool tables, adding write tools only when enabled

- `src/tool-types.ts` - Tool kinds
  - `defineApiTool()` maps one tool to one Partner API request (`request`, `responseSchema`, optional `select`)
  - `defineRunTool()` runs its own logic (`run`); `write: true` marks write tools

- `src/tools.ts` - Partner API tool table, including the write tools

- `src/reporting-tools.ts` - Tools that mirror the hosted Reporting MCP
  - Answer tools (`studio_brief`, `clients_at_risk`, `studio_kpis`, `sales_summary`, `client_overview`, `schedule_attention`) and catalog tools (`get_schedule`, `run_report` and the rest)
  - `computeRisks()` implements the at-risk rules

- `src/reports.ts` - Report catalog
  - `ReportDefinition` entries with filters, aggregate and segment fields, `load()`, and optional `transform()` and `derivedTotals()`
  - `unavailableReports` with the reason and an alternative, and `runReport()`

- `src/datasets.ts` - Turns Partner API records into report rows, plus the shared rules for visits, status labels, categories, intro offers and credits

- `src/data.ts` - Partner API data layer: paging, month-chunked fetches for the 31-day window limit, a TTL cache and the studio context

- `src/handlers.ts` - Tool execution
  - Exports `executeTool()`: runs a tool and returns the JSON as text content
  - Failures come back as `isError: true` results

- `src/schemas.ts` - Zod response schemas (loose objects, so undocumented fields pass through)

- `src/time.ts` - Studio-local date ranges and formatting

- `src/skills.ts` - Skills loader for the MCP Skills extension

- `src/utils.ts` - Utility functions
  - `log()` - Writes server logs to stderr (stdout carries the stdio JSON-RPC stream)
  - Environment helpers and `makeApiRequest()`

### Tests

- `tests/*.spec.ts` - Unit tests (see above)
- `tests/in-memory-client.ts` - Test helper that connects an SDK `Client` to `createServer()`
- `tests/mock-arketa.ts` - Synthetic Partner API data
- `tests/skills.spec.ts` - Unit tests for loading and serving skills
- `tests/plugin.spec.ts` - Guard tests for the Claude plugin: skills copy in sync, version and `npx` pin match `package.json`, env wiring
- `tests/glama.spec.ts` - Guard tests for `glama.json`, `server.json` and `.env.example`
- `tests/skills-content.spec.ts` - Guard tests for skill content: only real tool, field and report names, `SKILL.md` structure, shared references in sync, strict catalog load, and npm packaging
- `tests/integration/*.spec.ts` - Playwright integration tests: the built server over stdio against a mock Partner API

### Skills

- `skills/<name>/` - Studio skills served over MCP (`SKILL.md` plus `references/`), shipped in the npm package and Docker image
- `skills-src/shared/` - Shared reference files, copied into each skill by `scripts/sync-skills.mjs` (`pnpm run skills:sync`)

### Adding a New Tool or Report

A single Partner API call is one `defineApiTool()` entry in `src/tools.ts`; anything that joins or aggregates uses `defineRunTool()`. Reports are `ReportDefinition` entries in `src/reports.ts`. The steps are in the "How to add a tool" and "How to add or change a report" sections of [CLAUDE.md](CLAUDE.md). Run `pnpm run docs:tools` afterwards to regenerate `docs/TOOLS.md`.

### Adding or Editing a Skill

Skills live in `skills/<name>/SKILL.md`, with shared references kept once in `skills-src/shared/`. After editing a shared reference, run `pnpm run skills:sync` and commit the copies. The rules are in the "Skills" section of [CLAUDE.md](CLAUDE.md).

## Code Standards

- TypeScript with strict type checking
- Oxlint for code quality
- Prettier for formatting
- A pre-commit hook in `.githooks/` that formats and lints staged files (enable it with `git config include.path ../.githooks.gitconfig`)
- Vitest for unit testing
- Playwright for integration testing

## Submitting Changes

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Make your changes following the guidelines above
4. Run all tests (`pnpm run test:all`)
5. Commit your changes (`git commit -m 'Add amazing feature'`)
6. Push to the branch (`git push origin feature/amazing-feature`)
7. Open a Pull Request

## Questions or Issues?

- Open an issue on GitHub
- Review the [MCP specification](https://modelcontextprotocol.io/)
