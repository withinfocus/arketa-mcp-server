# Fill playbook

How to turn schedule numbers into a recommendation. Base each one on numbers the tools returned: this week's bookings from `schedule_attention` or `get_class`, and the slot's history from the attendance reports.

## Read the class first

| What you see                                                 | What it usually means                                     |
| ------------------------------------------------------------ | --------------------------------------------------------- |
| Under-filled this week, normally full                        | A one-off (holiday, weather, teacher change). Promote it. |
| Under-filled most weeks                                      | A slot or format problem. Consider moving or merging.     |
| Bookings fine, check-ins low (many no-shows or late cancels) | A commitment problem, not demand. Look at the policy.     |
| Waitlist most weeks                                          | Real demand. Consider a bigger room or another session.   |
| Waitlist this week only                                      | A popular teacher or event. Leave it.                     |
| No teacher                                                   | Urgent. The owner needs to find cover today.              |

Use at least four past occurrences before calling something a pattern. With fewer, say the history is thin.

## Actions, from lightest to heaviest

1. **Invite regulars of that class type.** Use the attendance reports to find people who take that class or teacher, then draft short invitations with the booking link from `get_class_booking_link`. Email only people with `canEmail`, text only people with `canText`.
2. **Invite people with credits.** Clients with pack credits left are the easiest yes. `clients_at_risk` with `reasons` = `pack_expiring_unused` lists those about to lose them.
3. **Promote it.** Suggest the owner feature the class in the studio's newsletter or social posts. Give the facts to include (time, teacher, spots left); don't write promises the studio hasn't made.
4. **Move or merge.** If a slot has run under about a third full for four or more weeks, compare it with the best-filling days and hours from `attendanceAnalysis` (`day_of_week`, `hour`) and suggest a better slot or merging with a similar class.
5. **Add a session.** If a class has had a waitlist three or more weeks running, suggest a second session next to it or a larger room (`list_rooms` gives room capacities for a location).
6. **Leave it.** A new class needs six to eight weeks to build. Say so when a class is new.

## Things not to suggest

- Discounts, free classes or new offers the owner hasn't mentioned.
- Cutting a class based on revenue: sales per class aren't available.
- Changing the schedule yourself. You can't book, move or create classes; the owner does that in Arketa.
- Messaging people who are already booked into the class (check `get_class_roster`).

## Invitation draft

> Hi [First name], [class] with [teacher] on [day] at [time] has a few spots open, and it looked like your kind of class. Here's the link if you'd like to join: [booking link]. Hope to see you there!

Keep it to the owner's voice, and give the owner the list of recipients and channels alongside the drafts.
