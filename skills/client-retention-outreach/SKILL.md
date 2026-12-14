---
name: client-retention-outreach
description: Find the clients the studio is at risk of losing (past-due memberships, lapsed regulars, packs expiring unused, intro offers going quiet), look at each one, and draft personal messages for the owner to send from Arketa. Use when the owner asks "who should I reach out to", "who's slipping away", "who hasn't been in", "help me win people back" or "draft check-in messages".
---

# Client retention outreach

Turn the at-risk list into a short, prioritized set of people to contact, each with a drafted message the owner can edit and send. You never send anything.

## When to use

- The owner wants to know who to reach out to, or asks for win-back or check-in messages.
- A weekly review flagged past-due members, lapsed regulars or expiring packs and the owner wants the names.

For one named client ("how's Jane doing?"), go straight to step 3 with that client.

## Steps

1. **Get the list.** Call `clients_at_risk`. If the owner named a focus, pass it in `reasons`:
   - `past_due`: a membership's latest charge failed or it is past due.
   - `cancel_pending`: an active membership has a future cancel date (rarely visible; see Limits).
   - `lapsed_regular`: came at least weekly, then dropped off over the last 3 weeks.
   - `pack_expiring_unused`: a class pack expires within 30 days with credits left.
   - `intro_expiring`, `intro_stalled`, `intro_cold`: an intro offer that hasn't turned into a membership or pack.

   It returns up to 25 people ordered by their most urgent reason, with `totals` per reason, the `rules` behind them and `unsupportedReasons` it can't check. Mention `totalPeople` when it is more than the list shows.

2. **Prioritize.** Order the outreach by urgency, then by how reachable the person is:
   1. `past_due` (money is failing now; a card update usually fixes it).
   2. `pack_expiring_unused` and `intro_expiring` (a deadline is close).
   3. `lapsed_regular` (the habit is breaking; the sooner the better).
   4. `intro_stalled`, then `intro_cold`.

   Suggest the owner start with five to ten people, not all 25.

3. **Look at each person before drafting.** For each person you'll draft for, call `client_overview` with their id. Use it to make the message specific: their usual classes, last visit, next booking, credits left, membership name. If they already have a booking coming up, say so and suggest skipping or softening the message.
4. **Draft messages.** Write one message per person using `references/message-templates.md`. Follow `references/client-privacy.md`:
   - Email only when `canEmail` is true, text only when `canText` is true. When both are false, suggest a word at the front desk.
   - First name only, one clear next step, no amounts in texts, no guesses about why they stopped coming.
   - Never offer a discount, free class or freeze unless the owner has said they want to.
5. **Hand off.** Give the owner the list and drafts, and tell them to send from Arketa (client profile, then message) or their own email or phone. Offer to adjust tone or shorten.

If the owner wants a bigger list than 25, use `run_report` with `clientsLastVisit` (filter `days_since_last_visit`) or `expiredPackages` (filter `expiration_reason` = expired and `remaining` > 0), then `get_clients` for up to 100 ids at once. Don't call `client_overview` for every row.

## What to deliver

1. One line summarizing the totals by reason ("4 past due, 6 lapsed regulars, 3 packs expiring").
2. A table: name, reason, the key detail (last visit, credits left, expiry date), and channel (email, text or in person).
3. The drafts, grouped by reason, each headed with the person's first name and channel.
4. A reminder that nothing was sent, and anything the data couldn't check (below).

## Limits

Read `references/data-coverage.md` and `references/client-privacy.md`. In short:

- Never send messages, and never ask for a way to send them. Drafts are for the owner to send.
- `cancel_pending` is mostly empty: the Partner API leaves cancel dates blank on active memberships until they end. Say the list may miss members who have asked to cancel.
- `contract_ending`, `churn_risk` and `past_due_lost` aren't available (no contract end dates, no studio churn rules, no dunning outcome). Don't stand in for them.
- Pause details lag Arketa. If a lapsed regular might be on a pause, tell the owner to check the dashboard before sending.
- Intro offers are recognized by name, so an oddly named intro offer can be missed.
- Lapsed regulars can be missed when they booked far in advance (see the tool's `coverageNotes`).

`references/picking-tools.md` lists the reports for wider lists.
