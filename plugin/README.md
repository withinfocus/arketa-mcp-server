# Arketa Studio Reporting

Your fitness studio's data from [Arketa](https://www.arketa.com), read through Arketa's public Partner API with your studio's own key, plus four skills for the jobs a studio owner does every week and month. This is a community plugin. Arketa doesn't build or support it.

## What you get

The plugin adds 33 read-only tools: answer tools that handle common owner questions in one call (a weekly brief, clients at risk, a KPI scorecard, a sales summary, one client's overview and what needs attention on the schedule), the live class schedule and rosters, client lookups, and a catalog of history reports for sales, attendance, memberships, new clients and intro offers. It can't change anything in Arketa. It also adds four skills:

| Skill                       | Use it                      | What you get                                                                                       |
| --------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| `weekly-studio-review`      | Monday morning              | What needs attention this week, last week against the week before, and the next few days' schedule |
| `client-retention-outreach` | When people start slipping  | Who is past due, lapsed or about to lose credits, with drafted messages for you to send            |
| `month-end-sales-review`    | At the start of each month  | Revenue against last month and last year, what sold, refunds, failed payments and churn            |
| `fill-the-schedule`         | Before a quiet or busy week | Under-filled, waitlisted and unstaffed classes, how those slots usually do, and who to invite      |

## Setup

1. Install [Node.js](https://nodejs.org) 26 or later. The plugin starts the server with `npx`, which comes with Node.js.
2. Get your studio's Partner API key and Partner ID from Arketa. If you can't find them in your account, Arketa support can issue them.
3. Install the plugin and paste the key and Partner ID when Claude asks for them. Claude keeps the key in your system's secure credential store. In Claude Code:

   ```text
   /plugin install arketa --marketplace withinfocus/arketa-mcp-server
   ```

The tools run on your computer, so they work in Claude Code and in Cowork sessions on your computer. Claude chat on the web, desktop, and mobile loads the skills but doesn't start local servers, so the skills there have no studio data to work with.

## Use it

Ask in your own words. You don't need tool or skill names.

- "Give me my Monday review."
- "Who should I reach out to this week? Draft the messages."
- "How did November go compared to last November?"
- "Wednesday's 6am looks empty. How do I fill it?"

The skills stick to what the Partner API can tell you. It has no processing fees, so revenue is gross and after refunds, never net of fees. It has no MRR or billing cadence, scheduled cancellations, pause details or contract end dates, and intro offers are recognized by name. The skills say so instead of guessing. They draft messages to clients for you to review and send from Arketa; nothing is ever sent for you.

## Data

- The plugin runs the [`@withinfocus/arketa-mcp-server`](https://www.npmjs.com/package/@withinfocus/arketa-mcp-server) package from npm on your computer. `npx` downloads it the first time.
- The server sends requests only to `partner-api.arketa.com`, with your key and Partner ID, and reads only your studio.
- Client names, contact details and history appear in your conversation when you ask about them. The plugin doesn't store or send them anywhere else.

Source, issues, and the full tool list: [github.com/withinfocus/arketa-mcp-server](https://github.com/withinfocus/arketa-mcp-server).
