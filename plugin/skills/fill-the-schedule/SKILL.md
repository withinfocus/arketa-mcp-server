---
name: fill-the-schedule
description: Find the classes that need help in the coming days (under-filled, waitlisted or with no teacher), check how those time slots have filled in the past, and plan how to fill them, including who to invite. Use when the owner asks "which classes are empty", "how do I fill Wednesday's 6am", "should I cut or move a class", "do we need another Saturday class" or "which classes have waitlists".
---

# Fill the schedule

Help the owner fill the classes coming up and make better schedule decisions, using live bookings for the next few days and attendance history for the same slots.

## When to use

- The owner asks which upcoming classes are empty, waitlisted or missing a teacher.
- The owner wants to fill a specific class, or decide whether to cut, move or add a class.

For the money side of the schedule (what sold), use `month-end-sales-review`. Sales per class aren't available.

## Steps

1. **Studio basics.** Call `get_studio_context` for the timezone, locations and instructors. Pass a location id to later calls when the owner names one location.
2. **What needs help now.** Call `schedule_attention` with `days` (default 3, up to 14) and, if the owner has a fill target, `minFillPercent` (default 50). It returns counts and the first 25 of each list:
   - No teacher: the most urgent. Tell the owner first; you can't see sub requests.
   - Under-filled: booked under the threshold, appointments excluded, uncapped classes never included.
   - Waitlisted: demand beyond capacity.
3. **Look closer at a class.** For a class the owner cares about, `get_class` gives capacity, spots left and waitlist length, and `get_class_roster` shows who is booked or waitlisted. For the wider week, use `get_schedule` (up to 35 days).
4. **Check the history of the slot.** Is the class usually this empty, or is this week unusual? Use `describe_report` once, then `run_report` over the last 4 to 8 weeks:
   - `classAttendance`: check-ins, no-shows and open spots per class.
   - `reservationsAttendance` filtered by `class_name` (the class name from `get_schedule`): visits per occurrence of that class, by instructor and location.
   - `attendanceAnalysis` with the `pivotField` parameter set to `day_of_week` or `hour`: which days and times fill best across the studio.
   - `reservationsAll` for late cancels and no-shows on the class, when fill looks fine but attendance doesn't.
5. **Find people to invite (optional).** People who regularly take that class type are the best invitees:
   - `run_report` `attendanceAnalysis` with the default client pivot, filtered by `class_name`, for the clients who come most.
   - `get_clients` for up to 100 of those ids at once, for names and whether they can be emailed or texted.
   - `get_class_booking_link` for a link the owner can share. It books nothing.

   Draft invitations only for the owner to send. Follow `references/client-privacy.md`.

6. **Recommend.** Use `references/fill-playbook.md` to suggest actions for each class: invite, promote, move, merge, add a session or leave it.

Attendance reports read one roster per class, so keep history to about two months. If a result says `truncated: true`, say so and narrow the range.

## What to deliver

1. **Needs a teacher** (if any), with day, time, class and location.
2. **Under-filled** table: class, time, booked of capacity, fill percent, and how it usually does (average from history).
3. **Waitlisted** classes, with waiting count and whether the waitlist repeats week to week.
4. **Plan**: one recommendation per class, tied to the numbers, plus any drafted invitations.

## Limits

Read `references/data-coverage.md`. In short:

- Substitute requests aren't available; "no teacher" is the only staffing signal.
- Sales per class aren't available, so don't rank classes by revenue. Use attendance.
- Booked counts come from capacity minus spots left and include active checkout holds.
- Livestream classes can't be filtered out.
- You can't book, cancel, move or create classes. The owner makes schedule changes in Arketa.

`references/picking-tools.md` lists the attendance reports and their 93-day range limit.
