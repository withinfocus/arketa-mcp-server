---
name: weekly-studio-review
description: A Monday-morning review of the studio for the owner. What needs attention this week, how last week went against the week before, and which classes in the next few days need a push or a teacher. Use when the owner asks "how are we doing", "what should I focus on this week", "give me my Monday review" or "catch me up on the studio".
---

# Weekly studio review

A one-page review the owner can read over coffee: what needs attention, how last week went, and what's coming up on the schedule. It ends with three to five concrete actions for the week.

## When to use

- The owner asks for a weekly, Monday or start-of-week review, or "what should I focus on".
- The owner comes back after time away and wants to catch up.

For a full month's money, use `month-end-sales-review`. For working through the people at risk one by one, use `client-retention-outreach`. For filling specific classes, use `fill-the-schedule`.

## Steps

1. **Studio basics.** Call `get_studio_context` for the studio name, timezone and currency. Use them in the header. Refer to the timezone by its common name ("Eastern Time"), not its id.
2. **What needs attention.** Call `studio_brief`. It ranks findings (past due, cancelling, lapsed regulars, packs expiring unused, intro offers going quiet) by estimated dollars at stake, and counts under-filled classes and classes with no teacher over the next 3 days.
   - Keep the order it returns. Quote each finding's count, people and `estimatedDollars` on its own line.
   - Never add the dollar figures together, and never give a "total at stake". One person can appear under several findings.
   - Name the rule behind each finding in plain words when the owner might not know it (for example what counts as a "lapsed regular").
3. **How last week went.** Call `studio_kpis` with `period` = `last_7_days` (`compareTo` defaults to the previous 7 days). If the owner wants a calendar week, pass `startDate` and `endDate` for Monday to Sunday instead.
   - Report gross revenue, revenue after refunds, bookings, attendance, late cancels, new clients and new memberships, each with its change.
   - Call out only changes that matter. A swing of one or two bookings in a small studio is noise; say so rather than calling it a trend.
   - Read its `coverageNotes`. Recurring revenue at list price is not MRR.
4. **The next few days.** Call `schedule_attention` (default 3 days; use `days` = 7 for a full-week view). List classes with no teacher first, then under-filled classes, then waitlists.
5. **People, only if asked or if one finding dominates.** `studio_brief` gives counts, not names. If the owner wants names, call `clients_at_risk` with the top finding's reason in `reasons` and a small `limit`, and follow `references/client-privacy.md`.
6. **Actions.** Finish with three to five actions for the week, each tied to a finding, a number or a class. See `references/review-template.md`.

If a call fails or returns `truncated: true`, say which part of the review is incomplete and carry on with the rest.

## What to deliver

Use the layout in `references/review-template.md`:

1. A header with the studio name, the date range and the timezone.
2. **This week's attention list** from `studio_brief`, one line per finding.
3. **Last week in numbers** from `studio_kpis`, as a short table with the change column.
4. **Coming up** from `schedule_attention`.
5. **Do this week**: the actions.

Keep it to one screen. Offer to go deeper on any section ("Want the names behind the 6 lapsed regulars?") instead of answering every possible follow-up up front.

## Limits

Read `references/data-coverage.md` before quoting money or membership figures. In short:

- `studio_brief` dollar figures overlap. Never sum them.
- Revenue is gross and after refunds only. Processing fees, and so net revenue after fees, aren't available.
- Scheduled cancellations are mostly invisible until a membership ends, so "cancelling" counts run low.
- Substitute requests aren't available; "no teacher" is the closest signal.
- Intro offers are recognized by name.

`references/picking-tools.md` lists which report answers a follow-up question.
