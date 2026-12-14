# Arketa MCP Server

An MCP server for a fitness studio's [Arketa](https://www.arketa.com) data. You run it yourself, and it reads everything through Arketa's public Partner API with your studio's own API key. It mirrors the tools of Arketa's hosted Reporting MCP (same names, same inputs, and where the data allows, the same numbers) without needing Arketa's AI plan.

It's a community project. Arketa doesn't build or support it.

## Differences from Arketa's Reporting MCP

Most results match the hosted server exactly: revenue, payments, refunds, bookings, attendance, late cancels, new leads and clients, schedule fill, class attendance, first and last visits, retention, intro offer sales, past-due members, lapsed regulars and cold intro offers. These are the differences, checked against the hosted server with the [parity harness](parity/README.md).

### What the Partner API doesn't have

- No processing fees or tax amounts, so there's no net revenue after fees. `netRevenue`, fee, tax and net-of-fee columns are missing, and revenue is gross or after refunds.
- No MRR or billing schedules, so these reports aren't available: MRR by month and by plan, revenue projections and subscription payments. Draft and $0 membership invoices are missing from `subscriptionsRenewals`.
- No scheduled cancellations, pauses or contract end dates on active memberships:
  - `clients_at_risk` and `studio_brief` can't flag `cancel_pending` (unless the API gives a cancel date) or `contract_ending`.
  - `subscriptionsToCancel`, `subscriptionsCancelled` and `subscriptionsPaused` undercount.
- No studio churn rules or dunning outcomes, so there's no `churn_risk` or `past_due_lost`.
- No sales-by-class, facility check-ins, account credit, gift cards or Arketa's internal retention report, so those reports return a reason and an alternative instead.
- No family accounts or credit history: `get_family_accounts`, `get_client_credit_history` and `request_capability` aren't available.
- The offerings endpoint returns nothing, so `list_offerings` rebuilds the catalog from purchase history, without billing cadence. Services carry only name, type and duration.
- No referrer on clients, so clients added by staff show as "Added by staff" instead of a traffic source.
- No revenue estimate per visit, so attendance reports have no estimated revenue columns.
- A few drop-in purchases that Arketa's own reports show are missing from the Partner API.

### Deliberate differences

- "Subscription update" payments count once; hosted counts them twice in sales by category and by pricing option.
- Intro offers last their real length, e.g. 21 days. Hosted treats them as 7 days, which changes `intro_expiring` and intro booking counts.
- `intro_stalled` can list a few more people, because hosted also uses an internal eligibility flag.
- Intro offers are recognized by their name.
- `studio_brief` lists every finding it supports, where hosted shows at most five.

### Speed

The first call that needs history (`studio_kpis`, for example) loads it from the Partner API and can take 20 to 40 seconds. Results are cached, so later calls are fast.

## Features

- 25 tools that mirror the hosted Reporting MCP. The answer tools cover the weekly brief, clients at risk, the KPI scorecard, the sales summary, one client's overview and schedule attention. There's also the live schedule, rosters, client lookups, and a catalog of history reports run with `run_report`.
- 8 more read tools from the Partner API: rooms, booking links, appointment availability, waivers and single reservations.
- 18 write tools, off by default and registered only with `ARKETA_MCP_WRITES=on`. They schedule classes, edit clients, book, cancel and check in.
- Four skills, served over MCP and shipped in the Claude plugin:
  - `weekly-studio-review`
  - `client-retention-outreach`
  - `month-end-sales-review`
  - `fill-the-schedule`

The full list with parameters is in [docs/TOOLS.md](docs/TOOLS.md).

## Installation

You need your studio's Partner API key and Partner ID from Arketa. If you can't find them in your account, Arketa support can issue them.

### Claude plugin

In Claude Code:

```text
/plugin install arketa --marketplace withinfocus/arketa-mcp-server
```

Claude asks for the API key and Partner ID and keeps the key in your system's credential store. The plugin is read-only. See [plugin/README.md](plugin/README.md).

### npm

```bash
npx -y @withinfocus/arketa-mcp-server
```

### Docker

```bash
docker build -t arketa-mcp-server .
docker run -i --rm -e ARKETA_API_KEY -e ARKETA_PARTNER_ID arketa-mcp-server
```

## Configuration

| Variable                       | Required | Purpose                                                                       |
| ------------------------------ | -------- | ----------------------------------------------------------------------------- |
| `ARKETA_API_KEY`               | yes      | Partner API key                                                               |
| `ARKETA_PARTNER_ID`            | yes      | Your studio's Partner ID                                                      |
| `ARKETA_MCP_WRITES`            | no       | `on` registers the write tools (default off)                                  |
| `ARKETA_MCP_SKILLS`            | no       | `off` stops serving skills (the plugin sets this)                             |
| `ARKETA_STUDIO_NAME`           | no       | Studio name when the Partner API returns none                                 |
| `ARKETA_TIMEZONE`              | no       | IANA timezone overriding the studio's own                                     |
| `ARKETA_HISTORY_START`         | no       | Where studio history starts (YYYY-MM-DD), for lifetime reports                |
| `ARKETA_COUNTS_CHECK_INS`      | no       | `true` or `false`: whether the studio checks clients in (detected when unset) |
| `ARKETA_BOOKING_LOOKBACK_DAYS` | no       | How far before a class to look for its booking (default 90)                   |
| `ARKETA_MAX_ROSTER_CLASSES`    | no       | Most class rosters one report reads (default 800)                             |
| `ARKETA_API_BASE_URL`          | no       | Partner API base URL, for tests and proxies                                   |

[.env.example](.env.example) explains each one.

## Usage

### Claude Code

```bash
claude mcp add arketa -e ARKETA_API_KEY=... -e ARKETA_PARTNER_ID=... -- npx -y @withinfocus/arketa-mcp-server
```

### Claude Desktop and other MCP clients

```json
{
  "mcpServers": {
    "arketa": {
      "command": "npx",
      "args": ["-y", "@withinfocus/arketa-mcp-server"],
      "env": {
        "ARKETA_API_KEY": "your_key",
        "ARKETA_PARTNER_ID": "your_partner_id"
      }
    }
  }
}
```

Then ask in your own words, for example "How did last month go?", "Who's at risk of not renewing?" or "Which classes this week are under half full?"

## Checking parity with the hosted server

`parity/` compares this server with Arketa's hosted Reporting MCP for your studio. It covers the tool list, every report in either catalog, and the answer tools, with each difference labelled known or new. It needs a sign-in with the AI plan, runs only by hand, and isn't part of the package. See [parity/README.md](parity/README.md).

## Development

See [CLAUDE.md](CLAUDE.md) for the architecture, and how to add tools, reports and skills. In short:

```bash
pnpm install
pnpm run build
pnpm run lint
pnpm test                   # unit tests
pnpm run test:integration   # MCP over stdio against a mock Partner API
pnpm run docs:tools         # regenerate docs/TOOLS.md
```

## License

MIT
