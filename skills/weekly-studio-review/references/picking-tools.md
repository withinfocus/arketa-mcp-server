# Picking a tool or report

Start with an answer tool. Each one answers a common owner question in one call, with the joins and math done. Fall back to `run_report` only for what the answer tools don't cover.

## Answer tools

| Question                              | Tool                 | Notes                                                                                  |
| ------------------------------------- | -------------------- | -------------------------------------------------------------------------------------- |
| What needs my attention this week?    | `studio_brief`       | Counts and rules, no names. Dollar figures overlap: never add them.                    |
| Who is behind those numbers?          | `clients_at_risk`    | Up to 25 people, with reason codes, last visit and whether you can email or text them. |
| How did last month go?                | `studio_kpis`        | Scorecard with change vs the previous period or the same period last year.             |
| What sold, and what was refunded?     | `sales_summary`      | By category, pricing option and client source, plus refunds and tips.                  |
| Tell me about one client              | `client_overview`    | Find the client first with `search_clients`.                                           |
| What needs attention on the schedule? | `schedule_attention` | Under-filled classes, waitlists, no teacher, up to 14 days ahead.                      |

Periods for `studio_kpis` and `sales_summary`: `last_7_days`, `last_30_days`, `this_month`, `last_month` (the default) or `this_year`, or a `startDate` and `endDate`. Set `compareTo` to `previousPeriod` (the default), `sameLastYear` or `none`.

## Operating data (what exists now, including the future)

- `get_studio_context`: studio name, timezone, currency, locations, instructors, service types and client tags. Call it first when you need ids.
- `get_schedule`: the class calendar for up to 35 days, with capacity and spots left. `get_class` for one class, `get_class_roster` for who is booked, checked in or waitlisted.
- `list_services`: class and appointment types. `list_offerings`: packs and memberships on sale, at list price.

## Reports (history)

Call `describe_report` once for a report's filters and date field, then `run_report`. Read `aggregates` for totals; pull rows only when you need names, with `fields` set and a small `limit`. You don't need `list_reports`: the table below and the server's catalog cover it.

| Question                                        | Report                                                               | Date field and range limit                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Revenue collected                               | `salesSuccessful`                                                    | Payment date, up to 366 days                                                  |
| Every payment, including failures and refunds   | `salesAll`                                                           | Payment date, up to 366 days                                                  |
| Refunds                                         | `salesRefunds`                                                       | Original payment date, up to 366 days                                         |
| Failed card payments                            | `salesFailedInvoicePayments`                                         | Payment date, up to 366 days                                                  |
| Revenue mix by product type                     | `salesByCategory`                                                    | Payment date, up to 366 days                                                  |
| Best-selling packs and memberships              | `salesByPricingOption`                                               | Payment date, up to 366 days                                                  |
| Revenue by how clients signed up                | `salesBySource`                                                      | Client creation date, up to 366 days                                          |
| Tips                                            | `salesTips`                                                          | Payment date, up to 366 days                                                  |
| Bookings, cancels, late cancels, no-shows       | `reservationsAll`                                                    | Class time, up to 93 days                                                     |
| Attendance by class, instructor or location     | `reservationsAttendance`                                             | Class time, up to 93 days                                                     |
| How full classes were (check-ins vs open spots) | `classAttendance`                                                    | Class time, up to 93 days                                                     |
| Visits by weekday, hour, class or client        | `attendanceAnalysis`                                                 | Class time, up to 93 days                                                     |
| Active, past-due or paused memberships          | `subscriptionsActive`, `subscriptionsPastDue`, `subscriptionsPaused` | Purchase, renewal or pause date                                               |
| Cancelled memberships (churn)                   | `subscriptionsCancelled`                                             | Purchase date; set `dateField` to `cancellation_date` for when they cancelled |
| Upcoming renewals                               | `subscriptionsRenewals`                                              | Renewal date (pass a future range)                                            |
| New clients and how they first came in          | `clientsFirstVisit`                                                  | First visit date, up to 366 days                                              |
| Lapsed, loyal or inactive clients               | `clientsLastVisit`                                                   | Filter on `days_since_last_visit`                                             |
| Visit frequency                                 | `clientVisitAverages`                                                | Up to 366 days                                                                |
| Second- and third-visit return rate             | `clientRetentionByVisit`                                             | First visit date, up to 731 days                                              |
| Where clients come from                         | `clientSources`                                                      | Client creation date                                                          |
| Packs that expired with credits left            | `expiredPackages`                                                    | Filter `expiration_reason` = expired and `remaining` > 0                      |
| Intro offer sales and conversion                | `introOffersAll`, `introOfferConversion`                             | Purchase date                                                                 |
| Referrals                                       | `referrals`                                                          | Referral date, up to 366 days                                                 |

Attendance reports read one class roster per class, so long ranges are slow. Keep them to a month or two unless the owner asks for more.

Not available from the Partner API (don't run them; give the reason): sales by class, revenue projections, MRR by month or plan, subscription payments, gym check-ins, credit balances, gift cards and Arketa's cohort retention. See `data-coverage.md`.
