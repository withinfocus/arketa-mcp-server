---
name: month-end-sales-review
description: A month-end look at the studio's money. Revenue against last month and last year, what sold, refunds and failed payments, memberships gained and lost, and intro offer conversion. Use when the owner asks "how did we do in November", "month-end numbers", "what sold best", "how much did we refund", "sales vs last year" or is preparing numbers for a bookkeeper.
---

# Month-end sales review

A clear account of last month's sales for the owner, with the comparisons that matter and the caveats a bookkeeper would want. Default to the last full calendar month unless the owner names another.

## When to use

- At the start of a month, or whenever the owner asks how a month went for money.
- Before sending numbers to a bookkeeper or accountant (with the caveats below).

For a weekly pulse, use `weekly-studio-review`. This skill can't reconcile against bank deposits: it has no processing fees or payout data.

## Steps

1. **Studio basics.** Call `get_studio_context` for the currency and timezone.
2. **Headline numbers.** Call `studio_kpis` with `period` = `last_month` (or the month's `startDate` and `endDate`). A whole calendar month compares to the month before. Call it again with `compareTo` = `sameLastYear` when the owner asks about last year or the studio is seasonal.
   - Quote gross revenue, refunds, revenue after refunds, number of payments, new memberships, new clients and intro conversion, each with its change.
   - Quote the active membership count and recurring revenue at list price from its current snapshot. Call it "recurring revenue at list price", never MRR.
3. **What sold.** Call `sales_summary` for the same period. It returns totals plus breakdowns by category, pricing option and client source, refunds and tips, each against the comparison period.
   - Category and pricing option leave out class sales (drop-ins and bundles), as Arketa does. If drop-ins matter to the owner, use `run_report` with `salesSuccessful` and read the category split in its `aggregates` (`bySegment`).
   - The source breakdown is revenue from clients who signed up in the period, through today. It answers "which channels bring spenders", not "where this month's money came from".
4. **Problems to fix.** Use `describe_report` once per report, then `run_report`:
   - `salesFailedInvoicePayments` for the month: count and amount of failed payments. Point the owner to `client-retention-outreach` for past-due members.
   - `salesRefunds` if refunds moved noticeably. `sales_summary` already lists the top refunded offerings.
   - `subscriptionsCancelled` with `dateField` = `cancellation_date` for memberships that ended in the month. Say this misses cancellations still running out their final period.
5. **Growth signals, if the owner wants them.** `introOfferConversion` for the last few months (recent months keep converting), and `clientsFirstVisit` for how new clients first came in.
6. **Write it up** using `references/sales-glossary.md` for the exact meaning of each figure.

If any result has `truncated: true`, say the figure is partial and offer to rerun it over a shorter range.

## What to deliver

1. **Headline**: one or two sentences on the month (revenue after refunds and its change, the biggest mover).
2. **Scorecard** table from `studio_kpis`: this month, comparison, change.
3. **What sold**: top categories and pricing options from `sales_summary`, with the change for the top five.
4. **Leaks**: refunds, failed payments and cancelled memberships, with counts.
5. **Notes for the bookkeeper**: the caveats from Limits that apply to this month.
6. One or two suggested next steps, each tied to a number.

Round money to whole dollars in prose; keep cents in tables. Use the studio's currency.

## Limits

Read `references/data-coverage.md`. In short:

- Processing fees aren't available, so there's no net-after-fees figure. Gross and revenue after refunds are as far as it goes. Don't estimate fees.
- MRR isn't available. Recurring revenue at list price assumes nothing about billing cadence; don't convert it to monthly.
- Refunds are dated by the original payment, so a refund in this month for an older sale shows in the older month.
- Scheduled cancellations and pause details on active memberships aren't available. Membership churn shows only after a membership ends.
- Intro offers are recognized by name.
- Sales by class and revenue projections aren't available. Gift cards and account credit aren't either.

`references/picking-tools.md` lists the sales reports and their date fields.
