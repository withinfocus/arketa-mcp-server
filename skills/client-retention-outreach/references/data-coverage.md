# What the data can and can't tell you

This server reads one studio's data through Arketa's public Partner API. That API leaves out some things Arketa's own dashboard shows. Don't estimate, infer or fill in any of the gaps below. Say the number isn't available and point the owner to the Arketa dashboard.

## Not available

| Gap                                     | What to say or use instead                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Processing fees, net revenue after fees | Report gross revenue and revenue after refunds (`studio_kpis` gives both). Never subtract a guessed fee rate.                                                                               |
| MRR and MRR history                     | `studio_kpis` gives recurring revenue at list price per billing period. Call it "recurring revenue at list price", not MRR.                                                                 |
| Billing cadence                         | The membership reports' `interval` is worked out from the gaps between a member's charges. When it's null (free plans, first billing period), the cadence is unknown: don't assume monthly. |
| Scheduled cancellations                 | The API leaves cancel dates empty on most active memberships, so a member who asked to cancel usually doesn't show until the membership ends. Say the list is partial.                      |
| Pause details on active memberships     | Pause dates lag Arketa and can be wrong. `subscriptionsPaused` is a hint; tell the owner to confirm in the dashboard before acting.                                                         |
| Contract end dates                      | Not in the API. On an active membership the end date is only the current billing period's end.                                                                                              |
| Sales per class, revenue projections    | Payments aren't linked to classes or billing schedules. Use attendance reports for class performance.                                                                                       |
| Gift cards, account credit balances     | Not in the API.                                                                                                                                                                             |
| Substitute (sub) requests               | Not in the API. `schedule_attention` lists classes with no teacher, which is the closest signal.                                                                                            |
| Who taught a sub-taught class           | The API keeps the scheduled instructor, so per-instructor counts credit the original teacher, not the sub. Say so when comparing instructors.                                               |
| Open invoices, decline codes            | Not in the API. Failed payments come from `salesFailedInvoicePayments`, dated by when the payment was created.                                                                              |
| Refund dates and reasons                | Refunds are dated by the original payment.                                                                                                                                                  |
| Card refunds                            | Refunds to the card aren't in the API. Refunds to account credit show as `credited` with `total_credited`, and don't reduce net sales. Say refund totals cover cash refunds only.           |
| Booking channel                         | Whether a client booked on the website, the app or at the desk isn't in the API.                                                                                                            |
| Gym check-ins, on-demand views          | Not in the API. Visit counts cover classes and appointments only.                                                                                                                           |
| Segments, churn-risk scores             | Arketa's segments and studio retention rules aren't exposed. Use client tags (`find_clients_by_tag_or_segment`) and the rules `clients_at_risk` returns.                                    |

## Heuristics to name when they matter

- **Intro offers are recognized by name** (intro, first-timer, new student, trial, "21 Days for $49"). An intro offer with an unusual name is missed; a regular pack with "trial" in its name is counted. Say so when an intro figure drives a decision.
- **Prices are list prices.** Membership and pack prices are the public list price, not what the client actually paid after discounts.
- **Visits follow Arketa's rule.** At a studio that checks clients in, a visit is a check-in. At one that doesn't, a past booking that wasn't canceled counts too.
- **Removed instructors** are named from past bookings. If no booking names them, they show as "Unknown instructor (id)".
- **Fall-off rate is a ratio.** In `clientsLastVisit`, `fall_off_rate_percent` of -0.5 means half the client's usual monthly visits (as in Arketa), not -0.5%. It compares the last 30 days with the monthly average over the 6 months before.
- **Tips** are payments whose category or name mentions a tip. Tips added on top of another purchase aren't split out, so tip totals can run low.

## Rules for every answer

- **Never add up `studio_brief` dollar figures.** Its findings overlap (one member can be past due and lapsed). Quote each finding on its own.
- Quote `coverageNotes` from a result when they change how the owner should read a number.
- When a result says `truncated: true`, say the figure is partial and suggest a shorter date range.
- Dates are studio-local days, and end dates are inclusive. Money is in the currency's main unit (dollars, not cents).
- If a report comes back `available: false`, give its reason and its suggested alternative. Don't approximate it.
