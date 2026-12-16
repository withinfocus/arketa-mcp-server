# Arketa MCP Server

A Model Context Protocol (MCP) server that provides access to a fitness studio's [Arketa](https://www.arketa.com) data through Arketa's public Partner API.

It lets AI assistants and other MCP clients answer studio questions about sales, attendance, memberships, clients and the schedule, using your studio's own API key. It mirrors the tools of Arketa's hosted Reporting MCP, so you don't need Arketa's AI plan.

It's a community project. Arketa doesn't build or support it.

## Features

- **Answer Tools**: One-call answers for the weekly brief, clients at risk, the KPI scorecard, the sales summary, one client's overview and schedule attention
- **Hosted Parity**: 25 tools with the same names and inputs as Arketa's hosted Reporting MCP, and the same numbers where the Partner API has the data
- **History Reports**: 29 reports on sales, reservations, attendance, memberships, clients and intro offers, run with `run_report`
- **Live Schedule**: Classes with capacity and spots left, rosters, services and the pricing catalog
- **Optional Writes**: 18 write tools for scheduling classes, editing clients, booking, canceling and checking in, off unless you turn them on
- **Type Safety**: All responses validated with Zod schemas
- **Studio Skills**: Four skills for a weekly review, client outreach, month-end sales and filling the schedule

## For studio owners

The server ships four skills that tell Claude how to turn Arketa data into the work an owner or manager does each week. You don't need to know any tool names. Ask in your own words and the client loads the matching skill.

| Skill                       | Use it                 | What you get                                                                                                                               |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `weekly-studio-review`      | Monday morning         | What needs attention this week, last week against the week before, and the classes in the next few days that need help                     |
| `client-retention-outreach` | Any time               | The clients you're at risk of losing (past due, lapsed regulars, packs expiring unused, quiet intro offers) and a drafted message for each |
| `month-end-sales-review`    | At month end           | Revenue against last month and last year, what sold, refunds and failed payments, memberships gained and lost, intro offer conversion      |
| `fill-the-schedule`         | Before the coming week | Under-filled, waitlisted and uncovered classes, how those slots filled in the past, and a plan with who to invite                          |

Example prompts:

- "Give me my Monday review."
- "What should I focus on this week?"
- "Who hasn't been in for a while? Draft some check-in messages."
- "Which intro offer clients haven't come back?"
- "How did we do in November compared to last year?"
- "How much did we refund last month?"
- "Which classes this week are under half full?"
- "Should I move the Wednesday 6am class?"

The skills draft messages for you to send from Arketa; they never send anything. They say what the Partner API can't show, such as processing fees, scheduled cancellations and pauses, instead of guessing.

Skills are served through the [MCP Skills extension](https://modelcontextprotocol.io/extensions/skills/overview). Clients that support it include Claude, Claude Code 2.1.331 and later, and VS Code Copilot. Other MCP clients still get every tool, plus short guidance in the server's instructions. Set `ARKETA_MCP_SKILLS=off` to serve the tools without the skills.

## Differences from Arketa's Reporting MCP

Most results match the hosted server exactly: revenue, payments, account credits, bookings, attendance, late cancels, new leads and clients, schedule fill, class attendance, first and last visits, retention, intro offer sales, past-due members, lapsed regulars and cold intro offers. These are the differences, checked against the hosted server with the [parity harness](parity/README.md).

### What the Partner API doesn't have

- No processing fees or tax amounts, so there's no net revenue after fees. Hosted's `netRevenue` subtracts transaction fees and tax; here fee, tax and net-of-fee columns are missing, and revenue is gross or after refunds.
- No card refunds. On card payments the Partner API's `amount_refunded` holds only money refunded to account credit:
  - Those payments show as `credited` with `total_credited`, as on the hosted server, and don't reduce net sales.
  - A refund to the card leaves `amount_refunded` at 0, so card refunds are missing from `total_refunded` and from `refunds` in `sales_summary` and `studio_kpis`. Cash refunds are counted.
- No MRR or billing schedules:
  - These reports aren't available: MRR by month and by plan, revenue projections and subscription payments. Draft and $0 membership invoices are missing from `subscriptionsRenewals`.
  - The membership reports' `interval` is worked out from the gaps between a member's charges, so it's null for free plans, memberships still in their first period and charges billed to a family member.
- No scheduled cancellations, pauses or contract end dates on active memberships:
  - `clients_at_risk` and `studio_brief` can't flag `cancel_pending` (unless the API gives a cancel date) or `contract_ending`.
  - `subscriptionsToCancel`, `subscriptionsCancelled` and `subscriptionsPaused` undercount. Hosted counts a cancellation as soon as it's scheduled; here it shows only once the membership ends.
- No studio churn rules or dunning outcomes, so there's no `churn_risk` or `past_due_lost`.
- No sales-by-class, facility check-ins, account credit balances, gift cards or Arketa's internal retention report, so those reports return a reason and an alternative instead.
- No family accounts or credit history: `get_family_accounts`, `get_client_credit_history` and `request_capability` aren't available.
- The offerings endpoint returns nothing, so `list_offerings` rebuilds the catalog from purchase history, without billing cadence. Services carry only name, type and duration.
- No substitute teachers. A class keeps the instructor it was scheduled with, and hosted credits the sub who taught it, so per-instructor visit counts can differ.
- Instructors removed from the studio drop out of the instructor list. Reports take their names from past bookings, or show "Unknown instructor (id)" when there are none.
- No referrer on clients, so clients added by staff show as "Added by staff" instead of a traffic source.
- No revenue estimate per visit, so attendance reports have no estimated revenue columns.
- No booking channel (website, dashboard, app) on bookings, so `reservationsAttendance` merges rows hosted splits by `booking_location`.
- No location on purchases, so the membership reports have no `location_id`.
- Payments carry an offering's current name, while purchases keep the name it had when sold. Pricing option names in the booking and first-visit reports come from purchases, so a renamed offering can show its old name.
- No gym check-ins or on-demand views, no first-timer retention rule and no intro conversion eligibility flag, so those fields are missing from `clientVisitAverages`, `attendanceAnalysis` and `introOffersAll`.
- A few drop-in purchases that Arketa's own reports show are missing from the Partner API.

### Deliberate differences

- "Subscription update" payments count once; hosted counts them twice in sales by category and by pricing option.
- Intro offers last their real length, e.g. 21 days. Hosted treats them as 7 days, which changes `intro_expiring` and `introOffersAll`'s booking count and `expires_at`. `introOffersAll` has no `total_percent_converted`; `introOfferConversion` gives `percent_converted` per offer.
- `intro_stalled` can list a few more people, because hosted also uses an internal eligibility flag.
- `lapsed_regular` can list a borderline regular that hosted leaves out. Hosted also weighs whether visits were usually in the same class slot, and that rule couldn't be reproduced.
- `attendanceAnalysis` can count a few fewer classes and spots than hosted for a month, because the Partner API's class list returns fewer classes; visits and bookings match.
- Intro offers are recognized by their name.
- `studio_brief` lists every finding it supports, where hosted shows at most five.
- Some row fields have different names. `run_report` accepts hosted's names in `fields`, filters and `dateField` where there's a match, and `describe_report` lists them as `fieldAliases`:
  - `clientsFirstVisit`: `name`, `email` and `creation_date`.
  - `clientsLastVisit` and the sales reports: `email`.
  - `introOfferConversion`: `intro_offer_purchase_date`.
  - The membership reports: `id`, `subscription_id`, `subscription_created_date` and `next_renewal_date`.
  - Other fields hosted has, such as client billing details, aren't in the Partner API.
- In the booking reports `status` is hosted's label (`No Show`, `Late Canceled`); `status_code` is the short code. A filter value that isn't valid for the field fails with an error that names the other field.
- Report timestamps use the studio's UTC offset (`2026-11-01T09:00:00-05:00`), as on the hosted server.
- The payment reports follow hosted's field meanings: `category` is the array of category keys and `normalized_category` its label, and `payment_type` says `card` where the Partner API says `stripe` (kept in `raw_payment_type`). Filters on either category field accept keys or labels.

### Speed

The first call that needs history (`studio_kpis`, for example) loads it from the Partner API and can take 20 to 40 seconds. Results are cached, so later calls are fast.

## Installation

### Claude plugin

In Claude Code, install the plugin from this repository. It adds the server and the four skills, and asks for your API key and Partner ID:

```text
/plugin install arketa --marketplace withinfocus/arketa-mcp-server
```

The plugin runs the server on your computer, so it works in Claude Code and in Cowork sessions on your computer. It needs Node.js 26 or later. Claude keeps the key in your system's credential store, and the plugin is read-only. See [plugin/README.md](plugin/README.md).

### npm

```bash
npm install -g @withinfocus/arketa-mcp-server
```

### Docker

Pull the image from GitHub Container Registry:

```bash
docker pull ghcr.io/withinfocus/arketa-mcp-server:latest
```

Or build locally:

```bash
git clone https://github.com/withinfocus/arketa-mcp-server.git
cd arketa-mcp-server
docker build -t arketa-mcp-server .
```

## Configuration

1. Get your studio's Partner API key and Partner ID from Arketa. If you can't find them in your account, Arketa support can issue them.

2. Set them as environment variables:

```bash
export ARKETA_API_KEY=your_api_key_here
export ARKETA_PARTNER_ID=your_partner_id_here
```

Or create a `.env` file:

```bash
ARKETA_API_KEY=your_api_key_here
ARKETA_PARTNER_ID=your_partner_id_here
```

3. Optional settings:

| Variable                       | Purpose                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `ARKETA_MCP_WRITES`            | `on` registers the write tools (default off)                                  |
| `ARKETA_MCP_SKILLS`            | `off` stops serving skills (the plugin sets this)                             |
| `ARKETA_STUDIO_NAME`           | Studio name when the Partner API returns none                                 |
| `ARKETA_TIMEZONE`              | IANA timezone overriding the studio's own                                     |
| `ARKETA_HISTORY_START`         | Where studio history starts (YYYY-MM-DD), for lifetime reports                |
| `ARKETA_COUNTS_CHECK_INS`      | `true` or `false`: whether the studio checks clients in (detected when unset) |
| `ARKETA_BOOKING_LOOKBACK_DAYS` | How far before a class to look for its booking (default 90)                   |
| `ARKETA_MAX_ROSTER_CLASSES`    | Most class rosters one report reads (default 800)                             |
| `ARKETA_API_BASE_URL`          | Partner API base URL, for tests and proxies                                   |

[.env.example](.env.example) explains each one.

## Usage

### With npm

Add to your MCP client configuration (e.g., Claude Desktop):

```json
{
  "mcpServers": {
    "arketa": {
      "command": "npx",
      "args": ["-y", "@withinfocus/arketa-mcp-server"],
      "env": {
        "ARKETA_API_KEY": "your_api_key_here",
        "ARKETA_PARTNER_ID": "your_partner_id_here"
      }
    }
  }
}
```

### With Docker

Add to your MCP client configuration:

```json
{
  "mcpServers": {
    "arketa": {
      "command": "docker",
      "args": [
        "run",
        "--rm",
        "-i",
        "--init",
        "-e",
        "ARKETA_API_KEY=your_api_key_here",
        "-e",
        "ARKETA_PARTNER_ID=your_partner_id_here",
        "ghcr.io/withinfocus/arketa-mcp-server:latest"
      ]
    }
  }
}
```

Or run directly:

```bash
docker run --rm -i --init \
  -e ARKETA_API_KEY=your_api_key_here \
  -e ARKETA_PARTNER_ID=your_partner_id_here \
  ghcr.io/withinfocus/arketa-mcp-server:latest
```

## Available Tools

### Answer Tools (6 tools)

Answer a common owner question in one call, with the joins and math done.

**Tools**: `studio_brief`, `clients_at_risk`, `studio_kpis`, `sales_summary`, `client_overview`, `schedule_attention`

### Studio and Schedule (6 tools)

The studio's locations and instructors, the live class calendar, rosters, services and the pricing catalog.

**Tools**: `get_studio_context`, `get_schedule`, `get_class`, `get_class_roster`, `list_services`, `list_offerings`

### Clients and Payments (7 tools)

Client lookups, one client's bookings and purchases, segments, and single payments.

**Key tools**: `search_clients`, `get_client`, `get_client_purchases`, `get_client_reservations`, `find_payment`

### Forms (3 tools)

Waivers, intake forms and questionnaires, and the responses to them.

**Tools**: `list_forms`, `list_form_responses`, `get_client_forms`

### Reports (3 tools)

The catalog of 29 history reports, each report's filters and fields, and running one for a date range.

**Tools**: `list_reports`, `describe_report`, `run_report`

### Other Read Tools (8 tools)

Partner API reads beyond the hosted server: rooms, booking links, appointment availability, class eligibility, waivers and single reservations.

**Key tools**: `list_rooms`, `get_appointment_availability`, `check_class_eligibility`, `get_reservation`

### Write Tools (18 tools)

Registered only with `ARKETA_MCP_WRITES=on`. Schedule and rename classes, manage locations, rooms and instructors, create and edit clients and tags, book, cancel and check in.

**Key tools**: `schedule_class`, `create_client`, `update_client`, `book_class`, `cancel_reservation`, `check_in_reservation`

### Complete Documentation

- **[All Tools](docs/TOOLS.md)** - Complete reference for all 51 tools and 29 reports with parameters

## Quick Examples

### Check on the studio

```typescript
// What needs attention this week
studio_brief()

// Last month against the same month last year
studio_kpis(period: "last_month", compareTo: "sameLastYear")

// Sales by category, pricing option and source
sales_summary(period: "this_month")
```

### Find clients to reach out to

```typescript
// Past-due members and lapsed regulars
clients_at_risk(reasons: ["past_due", "lapsed_regular"])

// Everything about one client
client_overview(clientId: "client_id")
```

### Look at the schedule

```typescript
// Classes in the next week that need help
schedule_attention(days: 7)

// The live calendar for a date range
get_schedule(startDate: "2026-12-14", endDate: "2026-12-20")

// A history report for a month
run_report(report: "classAttendance", startDate: "2026-11-01", endDate: "2026-11-30")
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, testing guidelines, and how to add new tools and reports.

## Related Links

- [Arketa](https://www.arketa.com) - Studio management platform
- [Model Context Protocol](https://modelcontextprotocol.io/) - MCP specification
