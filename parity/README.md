# Parity check against Arketa's Reporting MCP

This folder compares this server with Arketa's hosted Reporting MCP (`https://reporting-mcp.arketa.com/mcp`) for the same studio. Run it by hand when you have Arketa's AI plan, for example before cancelling the plan or after Arketa ships new tools. CI doesn't run it, and nothing here ships in the npm package or Docker image.

## Run it

From the repository root, with `.env` holding your Partner API credentials:

```bash
pnpm run build
node --env-file=.env parity/run.mjs
```

The first run opens a browser so you can sign in to Arketa and approve the connection, the same way Claude Code connects. The signed-in account needs the AI plan. The client registration and tokens are saved in `parity/.auth/` (gitignored) and refreshed on later runs. Delete that folder to sign in again.

Options:

- `--month 2026-11` compares that month. The default is the last full month in the studio's timezone.
- `--local-only` runs only this server, which is handy as a smoke test without a sign-in.
- `--only <regex>` limits the run to matching case ids, such as `--only "studio_kpis|report:sales"`.

Set `ARKETA_REPORTING_MCP_URL` to point at a different hosted endpoint, and `PARITY_OAUTH_PORT` (default 8976) if that port is busy.

## What it compares

- Tools: it checks hosted tools against local ones. A hosted tool that's missing locally and isn't marked `"mirrored": "no"` in `reference/reporting-mcp-tools.json` is reported as new.
- Reports: it runs every report in either catalog (hosted `list_reports` plus local) for the month and compares the row count and each aggregate total. Snapshot reports that reject a date range run without one.
- Row fields: from each report's first row it records the field names (never the values) as `field:<name>` metrics.
  - A field hosted has and this server lacks is a difference, so a query written for hosted that would break here shows up.
  - Names this server accepts as aliases (`fieldAliases` in `describe_report`) count as present. Fields only this server has are extras.
  - Fields are skipped when either side returned no rows.
- Answer tools:
  - `studio_kpis` and `sales_summary` for the last month.
  - `clients_at_risk`, once per reason, comparing counts and client id sets.
  - `studio_brief` and `schedule_attention`.
  - `get_schedule` for the next 7 days.
  - Catalog counts from `list_services`, `list_forms` and `list_offerings`.
  - Studio identity from `get_studio_context`.

Each difference is known, new or an extra:

- Known means it matches an entry in `known-gaps.mjs`, which explains why the Partner API can't match.
- An extra is a metric or report only this server has. It isn't a gap.
- New means it's unexplained. Investigate it, then fix the server or add a known-gaps entry with the reason. Keep the README's "Differences from Arketa's Reporting MCP" section in step.

## Output

Each run writes `parity/out/<timestamp>/` (gitignored):

- `local.json` and `hosted.json` hold the reduced metrics from each server.
- `report.md` lists new differences, known differences and matches.

Outputs hold counts, totals, class ids, client ids and field names, never client names or contact details. The script prints a one-line summary plus any new differences. It exits 1 when there are new differences or new hosted tools.

Tools that read "now" (`clients_at_risk`, `studio_brief`, `schedule_attention`) run a few seconds apart on the two servers, so a booking made mid-run can show up as a one-off difference. Run it again before chasing one.
