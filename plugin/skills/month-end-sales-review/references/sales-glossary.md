# What each sales figure means

Use these definitions when you explain a number. They come from the tools' own coverage notes.

## From studio_kpis

| Figure                          | Meaning                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gross revenue                   | Successful payments in the period (succeeded or paid, not fully refunded).                                                                                          |
| Refunds                         | Money refunded on payments made in the period. Dated by the original payment.                                                                                       |
| Revenue after refunds           | Gross revenue minus refunds. This is what the tool reports instead of Arketa's net revenue, which also subtracts processing fees that the Partner API doesn't give. |
| Payments                        | Number of successful payments.                                                                                                                                      |
| Bookings                        | Every reservation for classes in the period, cancelled ones included (as Arketa counts them), waitlist entries excluded.                                            |
| Attendance                      | Visits by Arketa's rule: check-ins at a studio that checks in, otherwise past bookings that weren't cancelled.                                                      |
| New leads                       | Client records created in the period.                                                                                                                               |
| New clients                     | Clients whose first visit was in the period.                                                                                                                        |
| New memberships                 | Memberships whose start date is in the period.                                                                                                                      |
| Intro conversion rate           | Share of intro offers started in the period whose client has since bought a membership or pack. Recent periods keep rising as clients finish their intro offer.     |
| Active memberships              | Memberships active right now (a snapshot, not for the period).                                                                                                      |
| Recurring revenue at list price | Sum of list prices of active memberships that have one, per billing period. Equals MRR only if every plan bills monthly, which the data can't confirm.              |

## From sales_summary

| Breakdown      | Meaning                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Category       | Successful product sales by category (memberships, class packs, retail, ...). Drop-ins and bundles are class sales and are left out, as in Arketa. |
| Pricing option | Successful sales by pack, membership or product name, with units sold.                                                                             |
| Source         | Revenue from clients created in the period, by how they signed up, counted through today.                                                          |
| Refunds        | Total, count and the offerings refunded most.                                                                                                      |
| Tips           | Payments whose category or name mentions a tip. Tips added on top of another purchase aren't split out, so this can run low.                       |

Rows are the top 25 by amount; the total covers everything. A mid-cycle membership change can count as two sales in Arketa but one here, so membership units can be one lower than Arketa's report.

## Telling the story

- Lead with revenue after refunds, then explain the move with the biggest category or pricing option change.
- Separate one-off spikes (annual memberships, workshops, retail drops) from recurring revenue before calling something a trend.
- Compare to the same month last year when the studio is seasonal (January, summer, December).
- A rise in failed payments is a retention task, not a sales one. Hand it to `client-retention-outreach`.

## Notes for a bookkeeper

Include these when the owner is sending numbers on:

- Figures are gross of processing fees; fees and payouts come from the payment processor.
- Refunds sit in the month of the original sale.
- Prices for memberships and packs are list prices, not discounted amounts actually paid. Payment totals are actual amounts.
- Gift card sales, redemptions and account credit balances aren't included.
