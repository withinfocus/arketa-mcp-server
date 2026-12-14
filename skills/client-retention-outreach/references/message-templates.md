# Message templates

Starting points, one per reason. Fill the brackets from `client_overview`, change the wording to the studio's voice, and keep each message to a few sentences. Texts should fit in one or two SMS (about 300 characters). Sign off with the owner's first name or the studio name, whichever the owner prefers.

## past_due

The card on file didn't go through. Keep it practical and friendly; most of these are expired cards.

Email:

> Subject: Quick card update for [Studio]
>
> Hi [First name], your last membership payment for [membership name] didn't go through, which usually means the card on file has expired or changed. You can update it in the [Studio] app or on our booking page under your account. If anything's off, just reply here and we'll sort it out. See you in class!

Text (no amounts):

> Hi [First name], it's [owner] from [Studio]. Your card on file didn't go through for your membership. Can you update it in the app when you get a sec? Thanks!

## pack_expiring_unused

They have credits that will expire. Lead with the date and the credits, and point at a class they like.

> Hi [First name], a heads-up: you have [n] classes left on your [pack name] and it expires on [date]. [Usual class] on [day] still has spots this week if you'd like to use one. Hope to see you soon!

## lapsed_regular

A regular who has dropped off. Say you miss them. Don't ask why, and don't mention how many classes they missed.

> Hi [First name], we've missed you at [usual class]! [Instructor] was asking about you. The schedule for the next couple of weeks is up whenever you're ready to come back in. Hope you're doing well.

If `client_overview` shows a booking coming up, skip the message or send a short "see you [day]!" instead.

## intro_expiring

Their intro offer ends within a week and they haven't bought a membership or pack.

> Hi [First name], it's been great having you in class these past few weeks. Your [intro offer name] wraps up on [date]. If you'd like to keep going, [membership or pack the owner chooses] is the easiest way to continue. Happy to help you pick what fits your schedule.

Only name an offer the owner has chosen. Use `list_offerings` for current list prices if the owner wants them in the message.

## intro_stalled and intro_cold

They started an intro offer and went quiet. Keep it light; an invitation, not a sales pitch.

> Hi [First name], hope you enjoyed your first classes at [Studio]! If you'd like a suggestion, [beginner-friendly class] on [day] is a great one to come back to. No pressure, we'd love to see you again.

For `intro_cold` (quiet for 30+ days), one message is enough. Don't follow up again unless the owner asks.

## In person

When neither `canEmail` nor `canText` is true, write a one-line talking point for the front desk instead: "Mention to [First name] that their pack has [n] classes left until [date]."
