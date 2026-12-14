# Integration Tests for Arketa MCP Server

Playwright-based integration tests that spawn the built server (`dist/index.js`) over stdio and talk to it with raw JSON-RPC, the way an MCP client does.

The server never reaches Arketa. Each Playwright worker starts a small `node:http` server on a random local port that serves a synthetic Partner API, and points the spawned server at it with `ARKETA_API_BASE_URL`. No credentials or network access are needed, and the repository's `.env` is never read.

## Setup

1. Install dependencies:

```bash
pnpm install --frozen-lockfile
```

2. Build the project:

```bash
pnpm run build
```

## Running Tests

### All Integration Tests

```bash
pnpm run test:integration
```

### Debug Mode

```bash
pnpm run test:integration:debug
```

### UI Mode

```bash
pnpm run test:integration:ui
```

## Test Structure

### MCP Protocol Tests (`mcp-protocol.spec.ts`)

- `initialize` handshake: server name, version, capabilities and instructions
- `tools/list`: read-only tools by default, write tools only with `ARKETA_MCP_WRITES=on`
- A write tool reaching the API with a generated idempotency key
- Unknown methods and tools, bad arguments, malformed input and concurrent requests

### Answer Tool Tests (`answer-tools.spec.ts`)

- `get_studio_context`, `get_schedule`, `get_class_roster`
- `studio_brief`, `clients_at_risk`, `schedule_attention`
- `search_clients` then `client_overview`
- `studio_kpis`, `sales_summary`, `find_payment` and the forms tools

### Report Tests (`reports.spec.ts`)

- `list_reports` and `describe_report`
- `run_report` totals, segments, filters, projection, parameters and snapshot reports
- Paging (`next_cursor`) and the 31-day window limit on the requests the server sends

### Error Handling Tests (`error-handling.spec.ts`)

- Startup without credentials exits with an error
- API 401 and 404 responses, an unreachable API, and failed tool calls come back as `isError` results

### Skills Tests (`skills.spec.ts`)

- Lists and reads the skills in `skills/` with the SDK `Client` and `SkillsClient` on the 2026-07-28 protocol
- Legacy clients get every tool; `ARKETA_MCP_SKILLS=off` serves tools without skills

## Test Utilities

### MCPClient (`mcp-client.ts`)

Raw JSON-RPC client for the stdio protocol. It strips any `ARKETA_*` variables from the inherited environment, so a developer's own settings never leak into a test run.

### Mock Partner API (`mock-api-server.ts` and `../mock-arketa.ts`)

`../mock-arketa.ts` holds the synthetic studio (clients, purchases, subscriptions, payments, the reservations export, classes, rosters, availability, forms, services and more) and a router for the Partner API endpoints. Dates are relative to when the fixtures are built. Lists are paged a few records at a time, and `from`/`to` windows over 31 days are rejected as Arketa does. The unit tests use the same router as a mocked `fetch`.

All names, emails, phone numbers and IDs in the fixtures are made up.

### Setup (`setup.ts`)

Playwright fixtures: `mockApi` (one mock API per worker) and `mcpClient` (a started, initialized server per test).

## Environment Variables

- `CI`: Affects retry and reporter configuration
- The spawned server gets `ARKETA_API_KEY`, `ARKETA_PARTNER_ID` and `ARKETA_API_BASE_URL` for the mock, and `ARKETA_MCP_SKILLS=off` unless a test turns skills on
