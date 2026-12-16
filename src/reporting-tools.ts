/**
 * Tools with the same names and arguments as Arketa's hosted Reporting MCP,
 * computed from the public Partner API. Each result carries `coverageNotes`
 * saying what the Partner API could not supply, so a model never mistakes a
 * gap for a zero.
 */
import { z } from 'zod';
import {
  type ArketaClass,
  type Client,
  type ClientPurchase,
  type StudioContext,
  allClients,
  allForms,
  allPurchases,
  allSubscriptions,
  classesBetween,
  getAvailabilities,
  getAvailability,
  getClass,
  getClient,
  getClientPayments,
  getClientPurchases,
  getClientReservations,
  getClientSubscriptions,
  getClientTags,
  getForm,
  getPayment,
  getRoster,
  getStudioContext,
  listRooms,
  mapLimit,
  reservationsCreatedBetween,
  roundMoney,
  submissionsFor,
  toMajor,
} from './data.js';
import {
  type Row,
  clientName,
  creditsLeft,
  isFailedPayment,
  isGuestPass,
  isVisit,
  studioChecksIn,
  isSuccessfulPayment,
  isIntroOffer,
  isLateCancel,
  isUnlimitedCredits,
  isCollectedRow,
  instructorName,
  paymentRows,
  paymentStatus,
  purchasePrice,
  reservationRows,
  rosterStatus,
  splitRefund,
} from './datasets.js';
import {
  describeReport,
  listReports,
  runReport,
  unavailableReportError,
} from './reports.js';
import {
  type CompareTo,
  type DateRange,
  type NamedPeriod,
  comparisonRange,
  localDateTime,
  namedPeriod,
  resolveRange,
} from './time.js';
import { type RunToolDefinition, defineRunTool } from './tool-types.js';
import { ArketaApiError, makeApiRequest, seg } from './utils.js';

const DAY_MS = 86_400_000;

const ClientIdSchema = z
  .string()
  .trim()
  .min(1)
  .describe('The client id, e.g. from search_clients results.');
const ClassIdSchema = z
  .string()
  .trim()
  .min(1)
  .describe('The class id, e.g. from get_schedule results.');
const DateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T.+)?$/, 'Use YYYY-MM-DD or ISO 8601');
const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const PeriodInput = {
  period: z
    .enum([
      'last_7_days',
      'last_30_days',
      'this_month',
      'last_month',
      'this_year',
    ])
    .optional()
    .describe(
      "A named period in the studio's timezone (default last_month). Ignored when startDate and endDate are given.",
    ),
  startDate: DaySchema.optional().describe(
    "Period start, YYYY-MM-DD, inclusive, in the studio's timezone. Give with endDate.",
  ),
  endDate: DaySchema.optional().describe(
    'Period end, YYYY-MM-DD, inclusive. At most 366 days after startDate.',
  ),
  compareTo: z
    .enum(['previousPeriod', 'sameLastYear', 'none'])
    .optional()
    .describe(
      'What to compare against (default previousPeriod). previousPeriod is the same length immediately before; a whole calendar month compares to the month before.',
    ),
};

function periodRanges(
  args: {
    period?: NamedPeriod | undefined;
    startDate?: string | undefined;
    endDate?: string | undefined;
    compareTo?: CompareTo | undefined;
  },
  tz: string,
): { current: DateRange; previous: DateRange | undefined } {
  let current: DateRange;
  if (args.startDate && args.endDate) {
    current = resolveRange(args.startDate, args.endDate, tz);
    if ((current.to.getTime() - current.from.getTime()) / DAY_MS > 367) {
      throw new Error('endDate can be at most 366 days after startDate.');
    }
  } else if (args.startDate || args.endDate) {
    throw new Error('Give both startDate and endDate, or a period.');
  } else {
    current = namedPeriod(args.period ?? 'last_month', tz);
  }
  return {
    current,
    previous: comparisonRange(current, args.compareTo ?? 'previousPeriod', tz),
  };
}

const span = (r: DateRange) => ({ startDate: r.startDate, endDate: r.endDate });

function change(current: number, previous: number | undefined) {
  if (previous === undefined) return { value: current };
  return {
    value: current,
    previous,
    change: roundMoney(current - previous),
    changePercent:
      previous === 0
        ? null
        : roundMoney(((current - previous) / previous) * 100, 1),
  };
}

// ---------------------------------------------------------------------------
// Shared lookups
// ---------------------------------------------------------------------------

function tagsFor(
  client: Client,
  ctx: StudioContext,
): Array<{ id: string | null; name: string }> {
  const byName = new Map(ctx.tags.map((t) => [t.name.toLowerCase(), t.id]));
  return (client.tags ?? []).map((tag) => {
    if (ctx.tagNames.has(tag)) return { id: tag, name: ctx.tagNames.get(tag)! };
    return { id: byName.get(tag.toLowerCase()) ?? null, name: tag };
  });
}

function reachability(client: Client) {
  const active = !client.removed;
  return {
    canEmail:
      active &&
      Boolean(client.email) &&
      client.email_marketing_opt_in !== false,
    canText:
      active && Boolean(client.phone) && client.sms_marketing_opt_in === true,
  };
}

function compactClient(client: Client, ctx: StudioContext) {
  return {
    id: client.id,
    name: clientName(client),
    email: client.email ?? null,
    phone: client.phone ?? null,
    removed: client.removed ?? false,
    createdAt: client.created_at ?? null,
    marketingOptIn: {
      email: client.email_marketing_opt_in ?? null,
      sms: client.sms_marketing_opt_in ?? null,
    },
    tags: tagsFor(client, ctx),
    emailReachable: reachability(client).canEmail,
    smsReachable: reachability(client).canText,
  };
}

function classSummary(c: ArketaClass, ctx: StudioContext) {
  return {
    id: c.id,
    name: c.name,
    startsAt: c.starts_at,
    startsAtLocal: localDateTime(new Date(c.starts_at), ctx.timezone),
    durationMinutes: c.duration_minutes,
    instructors: c.instructor_ids.map((id) => ({
      id,
      name: ctx.instructorNames.get(id) ?? null,
    })),
    location: c.location_id
      ? {
          id: c.location_id,
          name: ctx.locationNames.get(c.location_id) ?? null,
        }
      : null,
    roomId: c.room_id ?? null,
    serviceId: c.service_id ?? null,
    experienceType: c.experience_type ?? null,
    canceled: c.canceled,
  };
}

function fill(
  availability: {
    capacity: number | null;
    remaining: number | null;
    waitlist_count: number | null;
  } | null,
) {
  if (!availability)
    return {
      capacity: null,
      booked: null,
      spotsRemaining: null,
      waitlistCount: null,
    };
  const { capacity, remaining } = availability;
  return {
    capacity,
    booked:
      capacity !== null && remaining !== null ? capacity - remaining : null,
    spotsRemaining: remaining,
    waitlistCount: availability.waitlist_count,
  };
}

function purchaseView(p: ClientPurchase, ctx: StudioContext) {
  const offering = p.offering_id
    ? ctx.offeringById.get(p.offering_id)
    : undefined;
  return {
    id: p.id,
    name: p.name ?? null,
    offeringId: p.offering_id ?? null,
    type: p.type ?? null,
    status: p.status ?? null,
    price: p.price ?? offering?.price ?? null,
    creditsRemaining: creditsLeft(p.remaining_uses),
    unlimitedCredits: isUnlimitedCredits(p.remaining_uses),
    startsAt: p.starts_at ?? null,
    expiresAt: p.expires_at ?? null,
    neverExpires: !p.expires_at,
  };
}

const isUsable = (p: ClientPurchase, now: Date) =>
  ['active', 'pending', 'paused', 'past_due'].includes(
    (p.status ?? '').toLowerCase(),
  ) &&
  (!p.expires_at || new Date(p.expires_at) > now) &&
  (p.remaining_uses === null ||
    p.remaining_uses === undefined ||
    p.remaining_uses > 0 ||
    /sub|member/.test((p.type ?? '').toLowerCase()));

async function clientPurchasesMerged(clientId: string) {
  const [purchases, subscriptions] = await Promise.all([
    getClientPurchases(clientId),
    getClientSubscriptions(clientId).catch(() => ({
      records: [],
      truncated: false,
    })),
  ]);
  const byId = new Map<string, ClientPurchase>();
  for (const p of [...purchases.records, ...subscriptions.records])
    byId.set(p.id, p);
  return [...byId.values()].sort((a, b) =>
    String(b.starts_at ?? '').localeCompare(String(a.starts_at ?? '')),
  );
}

const isNotFound = (error: unknown) =>
  error instanceof ArketaApiError && error.status === 404;

// ---------------------------------------------------------------------------
// Risk rules (clients_at_risk and studio_brief)
// ---------------------------------------------------------------------------

const RISK_REASONS = [
  'past_due',
  'past_due_lost',
  'cancel_pending',
  'contract_ending',
  'churn_risk',
  'lapsed_regular',
  'pack_expiring_unused',
  'intro_expiring',
  'intro_stalled',
  'intro_cold',
] as const;
type RiskReason = (typeof RISK_REASONS)[number];

const SUPPORTED_RULES: Partial<Record<RiskReason, string>> = {
  past_due:
    "A membership's latest charge in the last 45 days failed, or the membership is past due.",
  cancel_pending:
    'An active membership has a future cancellation date (the Partner API rarely gives one before the membership ends).',
  pack_expiring_unused:
    'A class pack (not a guest pass) expires within 30 days with credits unused.',
  lapsed_regular:
    'Came at least weekly over the 9 weeks before the last 3 (or since their first visit), dropped to a third of that or less over the last 3 weeks, and has not been in for 7 days.',
  intro_expiring:
    'An intro offer used at least once ends within 7 days, and the client has not bought a membership or pack since.',
  intro_stalled:
    'An intro offer used at least once, started 10-45 days ago, not converted, with no visit or upcoming booking this past week.',
  intro_cold:
    'An intro offer used at least once, started 45-120 days ago, not converted, with no visit in 30 days and nothing booked.',
};
const UNSUPPORTED_RULES: Partial<Record<RiskReason, string>> = {
  past_due_lost: 'Arketa-internal dunning outcome; not in the Partner API.',
  churn_risk:
    "Uses the studio's own retention rules, which the Partner API does not expose.",
  contract_ending:
    "The Partner API gives no contract end date, and on an active membership end_date is the current billing period's end.",
};

interface RiskFinding {
  clientId: string;
  reason: RiskReason;
  detail: string;
  /** Dollars at stake when a list price is known. */
  dollars: number | null;
  membership: string | null;
  status: string | null;
}

async function computeRisks(
  ctx: StudioContext,
): Promise<{ findings: RiskFinding[]; truncated: boolean }> {
  const now = new Date();
  const t = now.getTime();
  const [subs, purchases, payments, bookings] = await Promise.all([
    allSubscriptions(),
    allPurchases(),
    paymentRows(
      { from: new Date(t - 45 * DAY_MS), to: now, startDate: '', endDate: '' },
      ctx,
    ),
    reservationsCreatedBetween(new Date(t - 150 * DAY_MS), now),
  ]);
  const findings: RiskFinding[] = [];
  const name = (s: { name?: string | null | undefined }) =>
    s.name ?? 'Membership';

  // past_due: a membership's latest charge in the last 45 days failed, or
  // the membership itself is past due.
  const latestCharge = new Map<string, Row>();
  for (const p of payments.rows) {
    if (p['category_key'] !== 'subscription' || !p['client_id']) continue;
    const key = `${String(p['client_id'])}|${String(p['pricing_option'] ?? p['description'])}`;
    const seen = latestCharge.get(key);
    if (!seen || String(p['creation_date']) > String(seen['creation_date']))
      latestCharge.set(key, p);
  }
  const pastDue = new Set<string>();
  for (const p of latestCharge.values()) {
    if (!isFailedPayment(p['status'] as string)) continue;
    const clientId = p['client_id'] as string;
    pastDue.add(clientId);
    findings.push({
      clientId,
      reason: 'past_due',
      detail: `${String(p['pricing_option'] ?? 'Membership')} payment of ${String(p['total_amount'])} failed on ${String(p['creation_date_local']).slice(0, 10)}`,
      dollars: p['total_amount'] as number,
      membership: (p['pricing_option'] as string | null) ?? null,
      status: p['status'] as string,
    });
  }
  for (const s of subs.records) {
    if (!s.client_id || pastDue.has(s.client_id)) continue;
    if (/past_?due/.test((s.status ?? '').toLowerCase())) {
      findings.push({
        clientId: s.client_id,
        reason: 'past_due',
        detail: `${name(s)} is past due`,
        dollars: purchasePrice(s, ctx),
        membership: s.name ?? null,
        status: s.status ?? null,
      });
    }
  }

  // cancel_pending: only when the Partner API gives a future cancel date.
  for (const s of subs.records) {
    if (!s.client_id || !/active/i.test(s.status ?? '') || isIntroOffer(s.name))
      continue;
    if (s.cancel_at_date && new Date(s.cancel_at_date) > now) {
      findings.push({
        clientId: s.client_id,
        reason: 'cancel_pending',
        detail: `${name(s)} cancels ${s.cancel_at_date.slice(0, 10)}`,
        dollars: purchasePrice(s, ctx),
        membership: s.name ?? null,
        status: s.status ?? null,
      });
    }
  }

  // pack_expiring_unused: a class pack with credits left expiring within 30 days.
  for (const p of purchases.records) {
    if (
      !p.client_id ||
      /sub|member/i.test(p.type ?? '') ||
      !/active/i.test(p.status ?? '')
    )
      continue;
    if (isGuestPass(p.name) || isIntroOffer(p.name)) continue;
    const left = creditsLeft(p.remaining_uses) ?? 0;
    if (!p.end_date || left <= 0) continue;
    const end = new Date(p.end_date).getTime();
    if (end > t && end <= t + 30 * DAY_MS) {
      findings.push({
        clientId: p.client_id,
        reason: 'pack_expiring_unused',
        detail: `${left} credit(s) on ${p.name ?? 'a pack'} expire ${p.end_date.slice(0, 10)}`,
        dollars: null,
        membership: p.name ?? null,
        status: p.status ?? null,
      });
    }
  }

  // Visits and upcoming bookings per client, from the reservations export.
  const statuses = bookings.records.map((r) => rosterStatus(r));
  const checksIn = studioChecksIn(statuses);
  const visitTimes = new Map<string, number[]>();
  const upcoming = new Set<string>();
  const introBookings = new Map<string, number[]>();
  bookings.records.forEach((r, i) => {
    if (!r.client_id || !r.class_time) return;
    const at = new Date(r.class_time);
    const status = statuses[i]!;
    if (r.purchase_id && status !== 'canceled' && status !== 'waitlisted') {
      introBookings.set(r.purchase_id, [
        ...(introBookings.get(r.purchase_id) ?? []),
        at.getTime(),
      ]);
    }
    if (at > now && status === 'booked') upcoming.add(r.client_id);
    if (isVisit(status, at, now, checksIn)) {
      visitTimes.set(r.client_id, [
        ...(visitTimes.get(r.client_id) ?? []),
        at.getTime(),
      ]);
    }
  });
  const visitsBetween = (clientId: string, fromDays: number, toDays: number) =>
    (visitTimes.get(clientId) ?? []).filter(
      (v) => v >= t - fromDays * DAY_MS && v < t - toDays * DAY_MS,
    ).length;

  // lapsed_regular: came at least weekly over the 9 weeks before the last 3
  // (or since their first visit, if newer, with at least 2 weeks of history),
  // then a third of that or less over the last 3 weeks, and not in for 7 days.
  for (const [clientId, times] of visitTimes) {
    const windowStart = Math.max(t - 84 * DAY_MS, Math.min(...times));
    const weeks = (t - 21 * DAY_MS - windowStart) / (7 * DAY_MS);
    if (weeks < 2) continue;
    const baseline = times.filter(
      (v) => v >= windowStart && v < t - 21 * DAY_MS,
    ).length;
    const weeklyRate = baseline / weeks;
    if (weeklyRate < 1) continue;
    const recent = visitsBetween(clientId, 21, 0);
    if (recent <= weeklyRate && visitsBetween(clientId, 7, 0) === 0) {
      findings.push({
        clientId,
        reason: 'lapsed_regular',
        detail: `${baseline} visits in the ${Math.round(weeks)} weeks before the last 3, ${recent} since`,
        dollars: null,
        membership: null,
        status: null,
      });
    }
  }

  // Intro offers (recognized by name) that have not converted.
  const all = [...subs.records, ...purchases.records];
  const converted = (clientId: string, after: string) =>
    all.some(
      (p) =>
        p.client_id === clientId &&
        String(p.start_date ?? '') > after &&
        !isIntroOffer(p.name) &&
        !isGuestPass(p.name) &&
        (p.price ?? 1) > 0,
    );
  const seenIntro = new Set<string>();
  for (const p of all) {
    if (
      !p.client_id ||
      !p.start_date ||
      !isIntroOffer(p.name) ||
      seenIntro.has(p.id)
    )
      continue;
    seenIntro.add(p.id);
    if (converted(p.client_id, p.start_date)) continue;
    // Only intro offers that were actually used: a booking on it after purchase
    // and before it ended or was cancelled. A cancellation stamped within an hour
    // of purchase just turns off auto-renew, so it does not end the offer.
    const startMs = new Date(p.start_date).getTime();
    const cancelMs = p.cancellation_date
      ? new Date(p.cancellation_date).getTime()
      : Infinity;
    const stopMs = Math.min(
      p.end_date ? new Date(p.end_date).getTime() : Infinity,
      cancelMs > startMs + 3_600_000 ? cancelMs : Infinity,
    );
    const used = (introBookings.get(p.id) ?? []).some(
      (at) => at >= startMs && at < stopMs,
    );
    if (!used) continue;
    const ageDays = (t - new Date(p.start_date).getTime()) / DAY_MS;
    const end = p.end_date ? new Date(p.end_date).getTime() : null;
    const base = {
      clientId: p.client_id,
      dollars: purchasePrice(p, ctx),
      membership: p.name ?? null,
      status: p.status ?? null,
    };
    const quietWeek =
      visitsBetween(p.client_id, 7, 0) === 0 && !upcoming.has(p.client_id);
    if (
      /active/i.test(p.status ?? '') &&
      end &&
      end > t &&
      end <= t + 7 * DAY_MS
    ) {
      findings.push({
        ...base,
        reason: 'intro_expiring',
        detail: `${p.name ?? 'Intro offer'} ends ${p.end_date!.slice(0, 10)}, not converted`,
      });
    } else if (ageDays >= 10 && ageDays < 45 && quietWeek) {
      findings.push({
        ...base,
        reason: 'intro_stalled',
        detail: `${p.name ?? 'Intro offer'} started ${p.start_date.slice(0, 10)}, no visit or booking this past week`,
      });
    } else if (
      ageDays >= 45 &&
      ageDays < 120 &&
      visitsBetween(p.client_id, 30, 0) === 0 &&
      !upcoming.has(p.client_id)
    ) {
      findings.push({
        ...base,
        reason: 'intro_cold',
        detail: `${p.name ?? 'Intro offer'} started ${p.start_date.slice(0, 10)}, not converted and quiet for 30 days`,
      });
    }
  }
  return {
    findings,
    truncated:
      subs.truncated ||
      purchases.truncated ||
      payments.truncated ||
      bookings.truncated,
  };
}

const REASON_ORDER: RiskReason[] = [
  'past_due',
  'cancel_pending',
  'intro_expiring',
  'pack_expiring_unused',
  'lapsed_regular',
  'intro_stalled',
  'intro_cold',
];

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const ROSTER_STATUSES = [
  'checkedIn',
  'booked',
  'waitlisted',
  'canceled',
] as const;

export const reportingTools: RunToolDefinition[] = [
  defineRunTool({
    name: 'get_studio_context',
    title: 'Get Studio Context',
    description:
      "Get the studio's operating context: identity (name, timezone, currency), locations with rooms, instructors, service types and client tags. Call this early: the instructor and location ids here are the ids used in report filters (instructor_id, location_id) and get_schedule.",
    inputSchema: z.object({}),
    run: async () => {
      const ctx = await getStudioContext();
      const locations = await Promise.all(
        ctx.locations.map(async (l) => ({
          id: l.id,
          name: l.name,
          rooms: await listRooms(l.id).then(
            (rooms) =>
              rooms.map((r) => ({
                id: r.id,
                name: r.name,
                capacity: r.capacity,
              })),
            () => null,
          ),
        })),
      );
      const experienceTypes = [
        ...new Set(ctx.services.map((s) => s.experience_type)),
      ];
      return {
        studio: {
          id: ctx.studio.id,
          name: ctx.studio.name,
          timezone: ctx.timezone,
          currency: ctx.currency,
        },
        locations,
        instructors: ctx.instructors.map((i) => ({ id: i.id, name: i.name })),
        experienceTypes,
        services: ctx.services.map((s) => ({
          id: s.id,
          name: s.name,
          experienceType: s.experience_type,
        })),
        tags: ctx.tags,
        coverageNotes: [
          'Service categories are not in the Partner API; experienceTypes (Class, Workshop, Event, Appointment) are the closest grouping.',
          ...(Object.keys(ctx.unavailable).length
            ? [
                `Could not load: ${Object.keys(ctx.unavailable).join(', ')} (check the key's scopes).`,
              ]
            : []),
        ],
        sources: [
          'Arketa Partner API GET /studio, /locations, /locations/{id}/rooms, /instructors, /services, /offerings, /tags',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'get_schedule',
    title: 'Get Schedule',
    description:
      "Get the studio's class schedule (the live calendar, including FUTURE classes) for a date range, with instructor, location, capacity, booked count and spots remaining per class. Dates are in the studio's timezone. For historical attendance analysis use run_report instead. The `name` of a class here matches the report filter `class_name`.",
    inputSchema: z.object({
      startDate: DateSchema.describe(
        "Range start (YYYY-MM-DD or ISO), interpreted in the studio's timezone.",
      ),
      endDate: DateSchema.describe(
        'Range end (YYYY-MM-DD or ISO), max 35 days after startDate. Bare dates cover the whole local day.',
      ),
      includeCanceled: z
        .boolean()
        .optional()
        .describe('Include canceled classes (default false).'),
      instructorId: z
        .string()
        .optional()
        .describe(
          'Only classes taught by this instructor (id from get_studio_context).',
        ),
      instructorIds: z
        .array(z.string())
        .max(50)
        .optional()
        .describe(
          'Only classes taught by any of these instructors. Combines with instructorId.',
        ),
      locationId: z
        .string()
        .optional()
        .describe(
          'Only classes at this location (id from get_studio_context).',
        ),
      locationIds: z
        .array(z.string())
        .max(50)
        .optional()
        .describe(
          'Only classes at any of these locations. Combines with locationId.',
        ),
      roomIds: z
        .array(z.string())
        .max(50)
        .optional()
        .describe(
          'Only classes in any of these rooms ("none" = no room assigned).',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe('Max classes to return (default 200, max 500).'),
    }),
    run: async (args) => {
      const ctx = await getStudioContext();
      const range = resolveRange(args.startDate, args.endDate, ctx.timezone);
      if ((range.to.getTime() - range.from.getTime()) / DAY_MS > 36) {
        throw new Error('endDate can be at most 35 days after startDate.');
      }
      const instructors = new Set([
        ...(args.instructorIds ?? []),
        ...(args.instructorId ? [args.instructorId] : []),
      ]);
      const locations = new Set([
        ...(args.locationIds ?? []),
        ...(args.locationId ? [args.locationId] : []),
      ]);
      const rooms = new Set(args.roomIds ?? []);
      const { records, truncated } = await classesBetween(range.from, range.to);
      const matching = records.filter(
        (c) =>
          (args.includeCanceled || !c.canceled) &&
          (!instructors.size ||
            c.instructor_ids.some((id) => instructors.has(id))) &&
          (!locations.size ||
            (c.location_id && locations.has(c.location_id))) &&
          (!rooms.size || rooms.has(c.room_id ?? 'none')),
      );
      const limit = args.limit ?? 200;
      const shown = matching.slice(0, limit);
      const availability = await getAvailabilities(
        shown.filter((c) => !c.canceled).map((c) => c.id),
      );
      return {
        range: { ...span(range), timezone: ctx.timezone },
        totalClasses: matching.length,
        returned: shown.length,
        truncated: truncated || matching.length > shown.length,
        classes: shown.map((c) => ({
          ...classSummary(c, ctx),
          ...fill(availability.get(c.id) ?? null),
        })),
        coverageNotes: [
          'booked is capacity minus spots remaining (it includes active checkout holds); both are null for uncapped classes.',
          'Livestream filtering ("live") is not available in the Partner API.',
        ],
        sources: [
          'Arketa Partner API GET /classes, /classes/{id}/availability',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'get_class',
    title: 'Get Class',
    description:
      'Get a single scheduled class by id (use get_schedule to find ids): time, instructor, location, capacity, spots remaining, waitlist length and limit, and the hosted booking link.',
    inputSchema: z.object({ classId: ClassIdSchema }),
    run: async ({ classId }) => {
      const ctx = await getStudioContext();
      const c = await getClass(classId);
      const [availability, bookingUrl] = await Promise.all([
        getAvailability(classId).catch(() => null),
        makeApiRequest({ path: `/classes/${seg(classId)}/booking-link` }).then(
          (r) => (r as { data?: { url?: string } })?.data?.url ?? null,
          () => null,
        ),
      ]);
      return {
        ...classSummary(c, ctx),
        ...fill(availability),
        waitlistLimit: availability?.waitlist_limit ?? null,
        availableSpotIds: availability?.available_spot_ids ?? null,
        bookingUrl,
        coverageNotes: [
          'Description, booking flags and pricing option names are not in the Partner API.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'get_class_roster',
    title: 'Get Class Roster',
    description:
      "Get who is in one scheduled class: per reservation the client's name and clientId, status (checkedIn; booked = reserved but not checked in yet; waitlisted; canceled), lateCancel, checkedInAt, bookedAt and spot, plus counts per status. Pass status to list only one group.",
    inputSchema: z.object({
      classId: ClassIdSchema,
      status: z
        .enum(ROSTER_STATUSES)
        .optional()
        .describe(
          'Only reservations in this state. Counts always cover the whole roster.',
        ),
    }),
    run: async ({ classId, status }) => {
      const roster = await getRoster(classId);
      const entries = roster.map((r) => ({
        reservationId: r.id,
        clientId: r.client_id ?? null,
        name: r.client ? clientName(r.client) : null,
        status: rosterStatus(r),
        lateCancel: isLateCancel(r),
        checkedInAt: r.checked_in_at ?? null,
        bookedAt: r.created_at ?? null,
        spot: r.spot_name ?? null,
      }));
      const counts = Object.fromEntries(
        ROSTER_STATUSES.map((s) => [
          s,
          entries.filter((e) => e.status === s).length,
        ]),
      );
      return {
        classId,
        counts,
        reservations: status
          ? entries.filter((e) => e.status === status)
          : entries,
        coverageNotes: [
          'Guest, paid and waitlist position are not in the Partner API.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'list_services',
    title: 'List Services',
    description:
      "List the studio's configured services (the class, appointment, event and workshop types classes are scheduled from) with experience type and duration. The `name` values are the valid `class_name` filter values for reports. For what is actually scheduled use get_schedule.",
    inputSchema: z.object({
      category: z
        .string()
        .optional()
        .describe('Not supported by the Partner API; ignored with a note.'),
      experienceType: z
        .string()
        .optional()
        .describe(
          'Filter by experience type: "Class", "Event", "Workshop" or "Appointment".',
        ),
      includeHidden: z
        .boolean()
        .optional()
        .describe('Hidden services are never returned by the Partner API.'),
    }),
    run: async ({ category, experienceType }) => {
      const ctx = await getStudioContext();
      const services = ctx.services.filter(
        (s) =>
          !experienceType ||
          s.experience_type.toLowerCase() === experienceType.toLowerCase(),
      );
      return {
        services: services.map((s) => ({
          id: s.id,
          name: s.name,
          experienceType: s.experience_type,
          durationMinutes: s.duration_minutes,
        })),
        coverageNotes: [
          'Price, capacity, category and assigned locations/instructors are not in the Partner API.',
          ...(category
            ? [
                `category filter '${category}' ignored: categories are not in the Partner API.`,
              ]
            : []),
        ],
      };
    },
  }),

  defineRunTool({
    name: 'list_offerings',
    title: 'List Offerings',
    description:
      "List the studio's public class packs and memberships with their list price in the studio currency's main unit (e.g. dollars, never divide it). This is the catalog of what's on sale, not sales history: for what actually sold use run_report.",
    inputSchema: z.object({
      type: z
        .enum(['pack', 'subscription', 'bundle', 'challenge'])
        .optional()
        .describe('Only offerings of this type.'),
      includeInactive: z
        .boolean()
        .optional()
        .describe('Inactive offerings are never returned by the Partner API.'),
    }),
    run: async ({ type }) => {
      const ctx = await getStudioContext();
      if (ctx.offerings.length) {
        return {
          offerings: ctx.offerings.filter((o) => !type || o.type === type),
          source: 'catalog',
          coverageNotes: [
            'Only active, public packs and memberships: bundles, challenges, guest passes, intro offers and code-restricted offers are excluded by the Partner API, as are credits, expiry and billing cadence.',
          ],
        };
      }
      // The Partner API catalog is empty for some studios: rebuild it from
      // what clients have bought.
      const [subs, purchases] = await Promise.all([
        allSubscriptions(),
        allPurchases(),
      ]);
      const byOffering = new Map<
        string,
        {
          name: string | null;
          type: string | null;
          price: number | null;
          sold: number;
          lastSold: string;
          active: number;
        }
      >();
      // /purchases also lists memberships: count each purchase once.
      const unique = new Map(
        [...subs.records, ...purchases.records].map((p) => [p.id, p]),
      );
      for (const p of unique.values()) {
        const key = p.offering_id ?? `name:${p.name ?? ''}`;
        const entry = byOffering.get(key) ?? {
          name: p.name ?? null,
          type: p.type ?? null,
          price: null,
          sold: 0,
          lastSold: '',
          active: 0,
        };
        const started = p.start_date ?? '';
        if (started >= entry.lastSold) {
          entry.lastSold = started;
          entry.name = p.name ?? entry.name;
          if (typeof p.price === 'number') entry.price = p.price;
        } else if (entry.price === null && typeof p.price === 'number') {
          entry.price = p.price;
        }
        entry.sold++;
        if (/active/i.test(p.status ?? '')) entry.active++;
        byOffering.set(key, entry);
      }
      const offerings = [...byOffering.entries()]
        .map(([key, o]) => ({
          offeringId: key.startsWith('name:') ? null : key,
          name: o.name,
          type: o.type,
          price: o.price,
          timesSold: o.sold,
          activeNow: o.active,
          lastSold: o.lastSold || null,
          guestPass: isGuestPass(o.name),
          introOffer: isIntroOffer(o.name),
        }))
        .filter((o) => !type || o.type === type)
        .sort((a, b) => String(b.lastSold).localeCompare(String(a.lastSold)));
      return {
        offerings,
        source: 'purchase history',
        coverageNotes: [
          "The Partner API returned no catalog for this studio, so offerings are rebuilt from clients' purchases: only pricing options someone has bought appear, deactivated ones included (see lastSold). price is the most recent price paid where known. Credits, expiry and billing cadence are not available; Arketa's dashboard has the configured catalog.",
        ],
      };
    },
  }),

  defineRunTool({
    name: 'list_forms',
    title: 'List Forms',
    description:
      "List the studio's forms with id, name, enabled state and question schema (id, question, type, required, options). This is the blank form catalog, not submitted answers: use list_form_responses for those.",
    inputSchema: z.object({
      includeDeleted: z
        .boolean()
        .optional()
        .describe('Deleted forms are never returned by the Partner API.'),
    }),
    run: async () => {
      const forms = await allForms();
      const detailed = await mapLimit(forms, async (f) => {
        const detail = await getForm(f.form_id).catch(() => null);
        return {
          formId: f.form_id,
          name: f.form_name ?? detail?.title ?? null,
          enabled: f.is_enabled ?? null,
          createdAt: f.created_at ?? null,
          revision: detail?.revision ?? null,
          acceptsSubmissions: detail?.accepts_submissions ?? null,
          questions: detail?.fields ?? null,
        };
      });
      return {
        forms: detailed,
        coverageNotes: [
          'questions is null for form types the Partner API cannot describe (checkout, one-time, consent, custom field and signature forms). What a form applies to is not available.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'list_form_responses',
    title: 'List Form Responses',
    description:
      'List form submissions, newest first: by default across all forms, or pass formId (from list_forms) for one. Each has the form name, respondent (name and email), submission date and answers. For one client use get_client_forms.',
    inputSchema: z.object({
      formId: z
        .string()
        .optional()
        .describe(
          'Only responses for this form (formId from list_forms). Omit for all forms.',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe('Max responses to return (default 100, max 500).'),
    }),
    run: async ({ formId, limit }) => {
      const max = limit ?? 100;
      const forms = await allForms();
      const names = new Map(forms.map((f) => [f.form_id, f.form_name ?? null]));
      const targets = formId ? [formId] : forms.map((f) => f.form_id);
      const lists = await mapLimit(targets, (id) =>
        submissionsFor(id).then((s) => s.records),
      );
      const all = lists
        .flat()
        .sort((a, b) =>
          String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')),
        );
      const shown = all.slice(0, max);
      const clientIds = [
        ...new Set(
          shown
            .map((s) => s.client_id)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const clients = new Map(
        (await mapLimit(clientIds, (id) => getClient(id).catch(() => null)))
          .filter((c): c is Client => c !== null)
          .map((c) => [c.id, c]),
      );
      return {
        total: all.length,
        returned: shown.length,
        responses: shown.map((s) => {
          const c = s.client_id ? clients.get(s.client_id) : undefined;
          return {
            submissionId: s.submission_id,
            formId: s.form_id ?? null,
            formName: s.form_id ? (names.get(s.form_id) ?? null) : null,
            clientId: s.client_id ?? null,
            name: c ? clientName(c) : null,
            email: c?.email ?? null,
            submittedAt: s.created_at ?? null,
            answers: s.answers,
          };
        }),
      };
    },
  }),

  defineRunTool({
    name: 'get_client_forms',
    title: "Get a Client's Forms",
    description:
      "Get the forms one client has filled out, with their answers and submission dates, across all of the studio's forms. Use search_clients/get_client to find the clientId.",
    inputSchema: z.object({ clientId: ClientIdSchema }),
    run: async ({ clientId }) => {
      const forms = await allForms();
      const lists = await mapLimit(forms, async (f) =>
        (await submissionsFor(f.form_id)).records
          .filter((s) => s.client_id === clientId)
          .map((s) => ({
            submissionId: s.submission_id,
            formId: f.form_id,
            formName: f.form_name ?? null,
            submittedAt: s.created_at ?? null,
            answers: s.answers,
          })),
      );
      const waiver = await makeApiRequest({
        path: `/clients/${seg(clientId)}/waiver`,
      }).then(
        (r) => (r as { data?: unknown }).data ?? null,
        () => null,
      );
      return {
        clientId,
        submissions: lists
          .flat()
          .sort((a, b) =>
            String(b.submittedAt ?? '').localeCompare(
              String(a.submittedAt ?? ''),
            ),
          ),
        waiver,
        coverageNotes: [
          'Signed waivers appear only as filed/filed_at under waiver; their contents are not in the Partner API.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'search_clients',
    title: 'Search Clients',
    description:
      'Find clients in this studio. Provide `email` for an exact lookup, or `query` for a case-insensitive search across name, email and phone. Returns a compact summary per client with their id (pass it to get_client) and tags. A 0-match name search does not prove a client does not exist: ask for their email and retry with `email`.',
    inputSchema: z.object({
      email: z
        .string()
        .trim()
        .optional()
        .describe('Exact email address to look up.'),
      query: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Free-text search across name, email and phone.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Max clients to return (default 20, max 100).'),
    }),
    run: async ({ email, query, limit }) => {
      const ctx = await getStudioContext();
      const max = limit ?? 20;
      if (!email && !query) throw new Error('Give email or query.');
      if (email) {
        const response = (await makeApiRequest({
          method: 'POST',
          path: '/clients/search',
          body: { email, limit: max },
          retry: true,
        })) as {
          data: Array<{ id: string }>;
        };
        const clients = await mapLimit(response.data, (m) =>
          getClient(m.id).catch(() => null),
        );
        const found = clients.filter((c): c is Client => c !== null);
        return {
          total: found.length,
          clients: found.map((c) => compactClient(c, ctx)),
        };
      }
      const needle = query!.toLowerCase();
      const digits = needle.replace(/\D/g, '');
      const terms = needle.split(/\s+/).filter(Boolean);
      const { records, truncated } = await allClients();
      const matches = records.filter((c) => {
        if (c.removed) return false;
        const hay = [c.first_name, c.last_name, c.email]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (terms.every((t) => hay.includes(t))) return true;
        return (
          digits.length >= 4 &&
          (c.phone ?? '').replace(/\D/g, '').includes(digits)
        );
      });
      return {
        total: matches.length,
        clients: matches.slice(0, max).map((c) => compactClient(c, ctx)),
        ...(truncated
          ? {
              coverageNotes: [
                'The client list was too large to scan completely; search by email for an exact match.',
              ],
            }
          : {}),
      };
    },
  }),

  defineRunTool({
    name: 'get_client',
    title: 'Get Client',
    description:
      "Get a single client's profile by id (use search_clients to find the id): name, contact details, date of birth, marketing opt-ins, lifecycle stage and current tags as { id, name }. For several ids use get_clients.",
    inputSchema: z.object({ clientId: ClientIdSchema }),
    run: async ({ clientId }) => {
      const ctx = await getStudioContext();
      const [client, tags] = await Promise.all([
        getClient(clientId),
        getClientTags(clientId).catch(() => null),
      ]);
      return {
        id: client.id,
        name: clientName(client),
        firstName: client.first_name ?? null,
        lastName: client.last_name ?? null,
        email: client.email ?? null,
        phone: client.phone ?? null,
        dateOfBirth: client.date_of_birth ?? null,
        gender: client.gender ?? null,
        removed: client.removed ?? false,
        createdAt: client.created_at ?? null,
        updatedAt: client.updated_at ?? null,
        lifecycleStageId: client.lifecycle_stage_id ?? null,
        marketingOptIn: {
          email: client.email_marketing_opt_in ?? null,
          sms: client.sms_marketing_opt_in ?? null,
        },
        tags: tags ?? tagsFor(client, ctx),
        ...reachability(client),
      };
    },
  }),

  defineRunTool({
    name: 'get_clients',
    title: 'Get Clients',
    description:
      'Profiles for up to 100 client ids in one call: use this after a report returns client ids, never get_client once per id. Returns a compact summary per client (name, email, phone, marketing opt-in, tags, created) plus emailReachable and smsReachable. Unknown ids come back in missingIds.',
    inputSchema: z.object({
      clientIds: z
        .array(z.string().min(1))
        .min(1)
        .max(100)
        .describe('The client ids to look up, e.g. from a report (1 to 100).'),
    }),
    run: async ({ clientIds }) => {
      const ctx = await getStudioContext();
      const ids = [...new Set(clientIds)];
      const results = await mapLimit(ids, (id) =>
        getClient(id).then(
          (c) => c,
          (error) => {
            if (isNotFound(error)) return null;
            throw error;
          },
        ),
      );
      const found = results.filter((c): c is Client => c !== null);
      return {
        clients: found.map((c) => compactClient(c, ctx)),
        missingIds: ids.filter((_, i) => results[i] === null),
        coverageNotes: [
          'emailReachable means an email on file and no email marketing opt-out; smsReachable means a phone on file and SMS marketing opt-in.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'get_client_purchases',
    title: "Get a Client's Purchases",
    description:
      "Get one client's packs and memberships with name, type, list price, credits remaining, status and expiry (`neverExpires: true` when it has none). Defaults to the full history (most recent first); pass activeOnly=true for only currently-usable purchases. price is the public list price in the currency's main unit.",
    inputSchema: z.object({
      clientId: ClientIdSchema,
      activeOnly: z
        .boolean()
        .optional()
        .describe(
          'Only currently-usable purchases (unexpired, packs with credits remaining).',
        ),
      includeFamily: z
        .boolean()
        .optional()
        .describe('Family accounts are not in the Partner API; ignored.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe('Max purchases to return (default 100, max 500).'),
    }),
    run: async ({ clientId, activeOnly, limit }) => {
      const ctx = await getStudioContext();
      const now = new Date();
      const merged = await clientPurchasesMerged(clientId);
      const filtered = activeOnly
        ? merged.filter((p) => isUsable(p, now))
        : merged;
      return {
        clientId,
        total: filtered.length,
        purchases: filtered
          .slice(0, limit ?? 100)
          .map((p) => purchaseView(p, ctx)),
        coverageNotes: [
          'price is the public list price (null for private offerings); the amount actually paid is not linked to purchases in the Partner API.',
          'Family-member purchases, next billing date and pause/cancel details are not in the Partner API.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'get_client_reservations',
    title: "Get a Client's Reservations",
    description:
      "Get one client's booking history, most recent first: class name, start time, instructor, location, status (checkedIn, booked, waitlisted, canceled) and late-cancel flag. Pass startDate/endDate (class dates, studio timezone) to bound the range. For studio-wide attendance use run_report.",
    inputSchema: z.object({
      clientId: ClientIdSchema,
      startDate: DateSchema.optional().describe(
        'Only bookings for classes on/after this date (YYYY-MM-DD or ISO), studio timezone.',
      ),
      endDate: DateSchema.optional().describe(
        'Only bookings for classes on/before this date (YYYY-MM-DD or ISO), studio timezone.',
      ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe('Max reservations to return (default 100, max 500).'),
    }),
    run: async ({ clientId, startDate, endDate, limit }) => {
      const ctx = await getStudioContext();
      const { records } = await getClientReservations(clientId);
      const range = resolveRange(
        startDate ?? '1970-01-01',
        endDate ?? '2999-12-31',
        ctx.timezone,
      );
      const inRange = records
        .filter((r) => {
          if (!r.starts_at) return !startDate && !endDate;
          const t = new Date(r.starts_at);
          return t >= range.from && t < range.to;
        })
        .sort((a, b) =>
          String(b.starts_at ?? '').localeCompare(String(a.starts_at ?? '')),
        );
      const shown = inRange.slice(0, limit ?? 100);
      const classIds = [
        ...new Set(
          shown
            .map((r) => r.class_id)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const classes = new Map(
        (await mapLimit(classIds, (id) => getClass(id).catch(() => null)))
          .filter((c): c is ArketaClass => c !== null)
          .map((c) => [c.id, c]),
      );
      return {
        clientId,
        total: inRange.length,
        reservations: shown.map((r) => {
          const c = r.class_id ? classes.get(r.class_id) : undefined;
          return {
            reservationId: r.id,
            classId: r.class_id ?? null,
            className: c?.name ?? null,
            startsAt: r.starts_at ?? null,
            startsAtLocal: r.starts_at
              ? localDateTime(new Date(r.starts_at), ctx.timezone)
              : null,
            instructors: c
              ? c.instructor_ids.map((id) => instructorName(id, ctx))
              : null,
            location: c?.location_id
              ? (ctx.locationNames.get(c.location_id) ?? null)
              : null,
            experienceType: r.experience_type ?? null,
            status: rosterStatus(r),
            lateCancel: isLateCancel(r),
            checkedInAt: r.checked_in_at ?? null,
            bookedAt: r.created_at ?? null,
          };
        }),
        coverageNotes: [
          'Paid flag, reservation type and waitlist position are not in the Partner API.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'client_overview',
    title: 'Client Overview',
    description:
      "Everything about one client in one call: profile and reachability (canEmail/canText), active memberships and packs, credits left, classesAttended, last visit and next booking, and spend over the last year. Use it for 'tell me about Jane', 'does she have credits left', 'how many classes has she been to'. Use search_clients to find the clientId. Money is in the currency's main unit.",
    inputSchema: z.object({ clientId: ClientIdSchema }),
    run: async ({ clientId }) => {
      const ctx = await getStudioContext();
      const now = new Date();
      const yearAgo = new Date(now.getTime() - 365 * DAY_MS);
      const [client, tags, purchases, reservations, payments] =
        await Promise.all([
          getClient(clientId),
          getClientTags(clientId).catch(() => null),
          clientPurchasesMerged(clientId),
          getClientReservations(clientId),
          getClientPayments(clientId, yearAgo, now).catch(() => null),
        ]);
      const visits = reservations.records
        .filter((r) => r.starts_at)
        .map((r) => ({
          r,
          status: rosterStatus(r),
          at: new Date(r.starts_at!),
        }));
      const attended = visits.filter(
        (v) =>
          v.status === 'checkedIn' || (v.status === 'booked' && v.at < now),
      );
      const last = attended.sort((a, b) => b.at.getTime() - a.at.getTime())[0];
      const next = visits
        .filter((v) => v.status === 'booked' && v.at >= now)
        .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
      const nextClass = next?.r.class_id
        ? await getClass(next.r.class_id).catch(() => null)
        : null;
      const usable = purchases.filter((p) => isUsable(p, now));
      const spend = payments
        ? payments.records
            .filter(
              (p) =>
                isSuccessfulPayment(p.status) ||
                (/partial/i.test(p.status ?? '') &&
                  (p.amount_refunded ?? 0) < (p.amount ?? 0)),
            )
            .reduce(
              (sum, p) =>
                sum +
                toMajor(
                  (p.amount ?? 0) -
                    splitRefund(
                      p.payment_type,
                      p.status,
                      p.amount_refunded ?? 0,
                    ).refunded,
                  p.currency ?? ctx.currency,
                ),
              0,
            )
        : null;
      return {
        client: {
          ...compactClient(client, ctx),
          tags: tags ?? tagsFor(client, ctx),
          dateOfBirth: client.date_of_birth ?? null,
        },
        ...reachability(client),
        memberships: usable
          .filter((p) => /sub|member/.test((p.type ?? '').toLowerCase()))
          .map((p) => purchaseView(p, ctx)),
        packs: usable
          .filter((p) => !/sub|member/.test((p.type ?? '').toLowerCase()))
          .map((p) => purchaseView(p, ctx)),
        creditsRemaining: usable.reduce(
          (sum, p) => sum + (creditsLeft(p.remaining_uses) ?? 0),
          0,
        ),
        hasUnlimitedCredits: usable.some((p) =>
          isUnlimitedCredits(p.remaining_uses),
        ),
        pastPurchases: {
          count: purchases.length - usable.length,
          mostRecent: purchases.find((p) => !isUsable(p, now))?.name ?? null,
        },
        classesAttended: attended.length,
        lastVisit: last
          ? {
              at: last.r.starts_at,
              local: localDateTime(last.at, ctx.timezone),
            }
          : null,
        nextBooking: next
          ? {
              at: next.r.starts_at,
              local: localDateTime(next.at, ctx.timezone),
              classId: next.r.class_id ?? null,
              className: nextClass?.name ?? null,
            }
          : null,
        spendLast365Days: spend === null ? null : roundMoney(spend),
        currency: ctx.currency,
        omitted: ['outstandingInvoices'],
        coverageNotes: [
          'classesAttended counts check-ins and past bookings that were not canceled, from the reservations the Partner API returns for this client.',
          'spendLast365Days is successful payments minus refunds over the last 365 days; open invoices are not in the Partner API.',
          ...(payments === null
            ? ['Payments could not be read (the key may lack commerce:read).']
            : []),
        ],
      };
    },
  }),

  defineRunTool({
    name: 'find_clients_by_tag_or_segment',
    title: 'Find Clients by Tag',
    description:
      "List the clients who have a client tag (by name or id), with the total. Segments are not available from the Partner API. Pass a client's id to get_client for the full profile.",
    inputSchema: z.object({
      tag: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("The client tag's name (or id)."),
      segment: z
        .string()
        .optional()
        .describe(
          'Not available from the Partner API; returns an explanation.',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe(
          'How many clients to list (default 25, max 100); the total is always counted.',
        ),
    }),
    run: async ({ tag, segment, limit }) => {
      if (!tag) {
        throw new Error(
          segment
            ? `Segments (such as '${segment}') are not available from the Arketa Partner API. Use a tag instead, or run_report subscriptionsActive for active members and clientsLastVisit for lapsed clients.`
            : 'Give tag (segments are not available from the Partner API).',
        );
      }
      const ctx = await getStudioContext();
      const wanted = tag.toLowerCase();
      const ids = new Set(
        ctx.tags
          .filter((t) => t.name.toLowerCase() === wanted || t.id === tag)
          .flatMap((t) => [t.id.toLowerCase(), t.name.toLowerCase()]),
      );
      ids.add(wanted);
      const { records, truncated } = await allClients();
      const matches = records.filter(
        (c) =>
          !c.removed && (c.tags ?? []).some((t) => ids.has(t.toLowerCase())),
      );
      return {
        tag,
        total: matches.length,
        clients: matches
          .slice(0, limit ?? 25)
          .map((c) => compactClient(c, ctx)),
        ...(truncated
          ? {
              coverageNotes: [
                'The client list was too large to scan completely; the total is a lower bound.',
              ],
            }
          : {}),
      };
    },
  }),

  defineRunTool({
    name: 'find_payment',
    title: 'Find Payment',
    description:
      'Look up one payment by its payment id, or by Stripe invoice id (in_...): amount, refunds, status, date, client, category, pricing option, channel and seller. Invoice lookups scan recent payments (searchDays, default 90). Order ids and order numbers are not searchable through the Partner API; find those charges with run_report salesAll by date and amount.',
    inputSchema: z.object({
      paymentId: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe('Payment id, e.g. from a salesAll row.'),
      invoiceId: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe(
          'Stripe invoice id (in_...). Found by scanning recent payments.',
        ),
      searchDays: z
        .number()
        .int()
        .min(1)
        .max(366)
        .optional()
        .describe('How many days back an invoiceId search scans (default 90).'),
      orderId: z
        .string()
        .optional()
        .describe('Not searchable through the Partner API.'),
      orderNumber: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Not searchable through the Partner API.'),
    }),
    run: async ({ paymentId, invoiceId, searchDays }) => {
      const ctx = await getStudioContext();
      let id = paymentId;
      if (!id && invoiceId) {
        const days = searchDays ?? 90;
        const to = new Date();
        const { rows } = await paymentRows(
          {
            from: new Date(to.getTime() - days * DAY_MS),
            to,
            startDate: '',
            endDate: '',
          },
          ctx,
        );
        const match = rows.find((r) => r['invoice_id'] === invoiceId);
        if (!match) {
          throw new Error(
            `No payment with invoice id ${invoiceId} in the last ${days} days. Pass a larger searchDays (up to 366), or search run_report salesAll by date and amount.`,
          );
        }
        id = match['payment_id'] as string;
      }
      if (!id) {
        throw new Error(
          'Pass paymentId or invoiceId. Order ids and order numbers are not searchable through the Arketa Partner API; find the charge with run_report salesAll (filter by date, client_id or total_amount) to get its payment_id.',
        );
      }
      const p = await getPayment(id);
      const currency = p.currency?.toUpperCase() || ctx.currency;
      const amount = p.amount_dollars ?? toMajor(p.amount, currency);
      const { refunded, credited } = splitRefund(
        p.payment_type,
        p.status,
        p.amount_refunded_dollars ?? toMajor(p.amount_refunded, currency),
      );
      return {
        paymentId: p.id,
        status: paymentStatus(p.status, amount, refunded, credited),
        rawStatus: p.status ?? null,
        amount,
        amountRefunded: refunded,
        amountCredited: credited,
        tax: p.tax ?? null,
        currency,
        createdAt: p.created_at ?? null,
        createdAtLocal: p.created_at
          ? localDateTime(new Date(p.created_at), ctx.timezone)
          : null,
        description: p.description ?? null,
        category: p.normalized_category ?? null,
        pricingOption: p.offering_name ?? null,
        channel: p.source ?? null,
        paymentType: p.payment_type ?? null,
        location: p.location_name ?? null,
        seller: p.seller_name ?? null,
        promoCode: p.promo_code ?? null,
        invoiceId: p.invoice_id ?? null,
        client: p.client ?? null,
        coverageNotes: [
          'Category, pricing option, channel, seller and invoice id are undocumented Partner API fields, null when Arketa omits them. Family-account billing links are not in the Partner API.',
          "On card payments the Partner API's amount_refunded is the amount refunded to account credit, reported here as amountCredited (status 'credited'). Card refunds made in Stripe are not in the Partner API, so amountRefunded only covers cash and other non-card refunds.",
        ],
      };
    },
  }),

  defineRunTool({
    name: 'list_reports',
    title: 'List Reports',
    description:
      'Catalog of report datasets grouped by business domain, including the Arketa reports this server cannot compute (marked available: false with the reason and the closest alternative). Match the question to a report, call describe_report for its filters, then run_report.',
    inputSchema: z.object({}),
    run: async () => listReports(),
  }),

  defineRunTool({
    name: 'describe_report',
    title: 'Describe Report',
    description:
      'Describe a single report dataset: the filterable fields (type and valid operators), the date field a startDate/endDate range applies to, the aggregate and segment fields, parameters, and what it cannot cover. Use this before run_report to build valid filters.',
    inputSchema: z.object({
      report: z
        .string()
        .min(1)
        .describe(
          "Report id from list_reports, e.g. 'salesAll' or 'reservationsAll'.",
        ),
    }),
    run: async ({ report }) => {
      const description = describeReport(report);
      if (!description) throw new Error(unavailableReportError(report));
      return description;
    },
  }),

  defineRunTool({
    name: 'run_report',
    title: 'Run Report',
    description:
      "Run a report and return aggregates over the FULL result plus a sample of rows. Provide a date range (startDate/endDate, inclusive studio-local days, applied to the report's date field) and/or filters. For totals, averages and top-N, read `aggregates` instead of pulling rows. When you need rows, pass `fields` and keep `limit` small. Use describe_report first for valid filters.",
    inputSchema: z.object({
      report: z
        .string()
        .min(1)
        .describe("Report id from list_reports, e.g. 'salesAll'."),
      startDate: DateSchema.optional().describe(
        'Inclusive range start: YYYY-MM-DD (a studio-local day) or ISO.',
      ),
      endDate: DateSchema.optional().describe(
        'Inclusive range end: YYYY-MM-DD (a studio-local day) or ISO.',
      ),
      dateField: z
        .string()
        .optional()
        .describe(
          "Override which date field the range targets (defaults to the report's main date).",
        ),
      filters: z
        .array(
          z.object({
            field: z
              .string()
              .describe('Filter field name (see describe_report).'),
            operator: z.enum(['=', '>', '<', '>=', '<=', 'in']),
            value: z
              .union([
                z.string(),
                z.number(),
                z.boolean(),
                z.array(z.union([z.string(), z.number()])),
              ])
              .describe("Scalar for =/</>; array for 'in'."),
          }),
        )
        .optional()
        .describe('Additional filters (ANDed together).'),
      fields: z
        .array(z.string())
        .min(1)
        .optional()
        .describe(
          'Projection: return only these row fields. Aggregates are unaffected.',
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .optional()
        .describe(
          'Max rows to return (default 50, max 2000). Aggregates always reflect the full result.',
        ),
      parameters: z
        .array(
          z.object({
            name: z.string(),
            value: z.union([z.string(), z.number(), z.boolean()]),
          }),
        )
        .optional()
        .describe(
          "Named choices a report exposes (e.g. attendanceAnalysis pivotField). See describe_report's parameters.",
        ),
    }),
    run: (args) => runReport(args),
  }),

  defineRunTool({
    name: 'studio_kpis',
    title: 'Studio KPIs',
    description:
      "One-call scorecard for a period: gross and net revenue, refunds, bookings, visits, new clients and new memberships, each with the previous value and change, plus current active members and MRR at list prices. Use it for 'how did last month go', 'compare October to September'. Revenue is in the currency's main unit. Read coverageNotes.",
    inputSchema: z.object(PeriodInput),
    run: async (args) => {
      const ctx = await getStudioContext();
      const { current, previous } = periodRanges(args, ctx.timezone);
      const [subs, clients] = await Promise.all([
        allSubscriptions(),
        allClients(),
      ]);
      const reportCount = async (report: string, range: DateRange) =>
        (
          await runReport({
            report,
            startDate: range.startDate,
            endDate: range.endDate,
            limit: 1,
            fields: ['client_id'],
          })
        ).totalRows;
      const introConversion = async (range: DateRange) => {
        const result = await runReport({
          report: 'introOffersAll',
          startDate: range.startDate,
          endDate: range.endDate,
          limit: 2000,
          fields: ['intro_offer_converted'],
        });
        const rows = result.rows as Row[];
        return rows.length
          ? roundMoney(
              (rows.filter((r) => r['intro_offer_converted']).length /
                rows.length) *
                100,
              1,
            )
          : 0;
      };
      const metricsFor = async (range: DateRange) => {
        const [payments, reservations, firstVisits, intro] = await Promise.all([
          paymentRows(range, ctx),
          reservationRows(range, ctx),
          reportCount('clientsFirstVisit', range),
          introConversion(range),
        ]);
        // Gross is salesSuccessful's total, as in Arketa: fully refunded
        // payments are left out, partly refunded ones are kept.
        const successful = payments.rows.filter(isCollectedRow);
        const gross = successful.reduce(
          (s, r) => s + (r['total_amount'] as number),
          0,
        );
        const afterRefunds = successful.reduce(
          (s, r) => s + (r['net_sales'] as number),
          0,
        );
        const refunds = payments.rows.reduce(
          (s, r) => s + (r['total_refunded'] as number),
          0,
        );
        const inRange = (iso: string | null | undefined) => {
          if (!iso) return false;
          const t = new Date(iso);
          return t >= range.from && t < range.to;
        };
        return {
          values: {
            grossRevenue: roundMoney(gross),
            refunds: roundMoney(refunds),
            revenueAfterRefunds: roundMoney(afterRefunds),
            payments: successful.length,
            bookings: reservations.rows.filter(
              (r) => r['status_code'] !== 'waitlisted',
            ).length,
            attendance: reservations.rows.filter((r) => r['is_visit']).length,
            lateCancels: reservations.rows.filter((r) => r['late_cancel'])
              .length,
            newLeads: clients.records.filter(
              (c) => inRange(c.created_at) && !c.removed,
            ).length,
            newClients: firstVisits,
            newSubscriptions: subs.records.filter((s) => inRange(s.start_date))
              .length,
            introConversionRate: intro,
          },
          notes: [...payments.notes, ...reservations.notes],
          truncated: payments.truncated || reservations.truncated,
        };
      };
      const now = await metricsFor(current);
      const before = previous ? await metricsFor(previous) : undefined;
      const metrics = Object.fromEntries(
        Object.entries(now.values).map(([k, v]) => [
          k,
          change(v, before?.values[k as keyof typeof now.values]),
        ]),
      );
      const active = subs.records.filter(
        (s) => (s.status ?? '').toLowerCase() === 'active',
      );
      const priced = active.filter((s) => purchasePrice(s, ctx) !== null);
      return {
        period: span(current),
        comparison: previous
          ? { compareTo: args.compareTo ?? 'previousPeriod', ...span(previous) }
          : null,
        currency: ctx.currency,
        metrics,
        current: {
          activeMemberships: active.length,
          recurringRevenueAtListPrice: priced.length
            ? roundMoney(
                priced.reduce((s, x) => s + (purchasePrice(x, ctx) ?? 0), 0),
              )
            : null,
          membershipsWithKnownPrice: priced.length,
        },
        omitted: ['netRevenue', 'mrrByMonth'],
        truncated: now.truncated || Boolean(before?.truncated),
        coverageNotes: [
          "grossRevenue is salesSuccessful's total, as in Arketa: collected payments, including ones refunded to account credit, without fully refunded ones. Arketa's netRevenue subtracts transaction fees and tax, which the Partner API does not give, so revenueAfterRefunds (gross less partial refunds) is reported instead. refunds is all money returned, for cash and other non-card payments: account credits are not refunds, and card refunds made in Stripe are not in the Partner API.",
          "bookings counts every reservation for classes in the period, canceled ones included, as Arketa does; attendance counts visits by Arketa's rule (check-ins at a studio that checks in).",
          "newLeads is client records created in the period; newClients is clients whose first visit was in the period (Arketa's milestone 1); newSubscriptions uses the membership start date.",
          'introConversionRate is the share of intro offers started in the period whose client has since bought a membership or pack; intro offers are recognized by name.',
          'Leads, intro-offer conversion and MRR history are not in the Partner API. recurringRevenueAtListPrice sums the price of active memberships that have one, per billing period; billing cadence is not in the Partner API, so it equals MRR only when every plan bills monthly.',
          ...new Set([...now.notes, ...(before?.notes ?? [])]),
        ],
        sources: [
          'Arketa Partner API GET /payments, /classes, /classes/{id}/reservations, /clients, /subscriptions, /offerings',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'sales_summary',
    title: 'Sales Summary',
    description:
      "Sales for a period broken down by category, pricing option and client source, plus refunds and tips, each against a comparison period. Use it for 'sales by category vs last month', 'which pricing options sold most', 'how much did we refund'. Rows are the top 25 by amount (total covers all). Amounts are in the currency's main unit. Category and pricing option leave out class sales (drop-ins, bundles), as Arketa does. The source breakdown is revenue by the client's acquisition source, windowed by when the client was created, not when they paid.",
    inputSchema: z.object({
      ...PeriodInput,
      breakdowns: z
        .array(
          z.enum(['category', 'pricingOption', 'source', 'refunds', 'tips']),
        )
        .optional()
        .describe('Which breakdowns to include (default all five).'),
    }),
    run: async (args) => {
      const ctx = await getStudioContext();
      const { current, previous } = periodRanges(args, ctx.timezone);
      const wanted = new Set(
        args.breakdowns ?? [
          'category',
          'pricingOption',
          'source',
          'refunds',
          'tips',
        ],
      );
      const report = (id: string, range: DateRange) =>
        runReport({
          report: id,
          startDate: range.startDate,
          endDate: range.endDate,
          limit: 2000,
        });
      const breakdown = async (
        id: string,
        key: string,
        amountField: string,
      ) => {
        const [now, before] = await Promise.all([
          report(id, current),
          previous ? report(id, previous) : undefined,
        ]);
        const rows = now.rows as Row[];
        const prior = new Map(
          ((before?.rows ?? []) as Row[]).map((r) => [
            String(r[key]),
            Number(r[amountField] ?? 0),
          ]),
        );
        const sum = (list: Row[]) =>
          roundMoney(list.reduce((s, r) => s + Number(r[amountField] ?? 0), 0));
        return {
          rows: rows.slice(0, 25).map((r) => ({
            key: r[key] ?? 'unknown',
            amount: r[amountField],
            ...(previous
              ? { previousAmount: prior.get(String(r[key])) ?? 0 }
              : {}),
            count: r['count'] ?? r['total_transactions'] ?? null,
            ...(r['net_sales'] !== undefined
              ? { netSales: r['net_sales'] }
              : {}),
          })),
          total: sum(rows),
          ...(before ? { previousTotal: sum(before.rows as Row[]) } : {}),
          truncated: rows.length > 25 || now.truncated,
        };
      };
      const isTip = (r: Row) =>
        [
          ...((r['category'] as string[]) ?? []),
          ...((r['offering_name'] as string[]) ?? []),
        ].some((v) => /\btips?\b|gratuity/i.test(String(v)));
      const totalsFor = async (range: DateRange) => {
        const { rows, truncated } = await paymentRows(range, ctx);
        const ok = rows.filter(isCollectedRow);
        const refunded = rows.filter(
          (r) => (r['total_refunded'] as number) > 0,
        );
        const credited = rows.filter(
          (r) => (r['total_credited'] as number) > 0,
        );
        const tips = ok.filter(isTip);
        return {
          truncated,
          refunded,
          credited,
          tips,
          totals: {
            gross: roundMoney(
              ok.reduce((s, r) => s + (r['total_amount'] as number), 0),
            ),
            refunds: roundMoney(
              refunded.reduce((s, r) => s + (r['total_refunded'] as number), 0),
            ),
            payments: ok.length,
            tips: roundMoney(
              tips.reduce((s, r) => s + (r['net_sales'] as number), 0),
            ),
          },
        };
      };
      const [now, before, category, pricingOption, source] = await Promise.all([
        totalsFor(current),
        previous ? totalsFor(previous) : undefined,
        wanted.has('category')
          ? breakdown('salesByCategory', 'category', 'amount')
          : undefined,
        wanted.has('pricingOption')
          ? breakdown('salesByPricingOption', 'offering_name', 'amount')
          : undefined,
        wanted.has('source')
          ? breakdown('salesBySource', 'source', 'total_revenue')
          : undefined,
      ]);
      const topRefunded = new Map<string, number>();
      for (const r of now.refunded) {
        const k = String(r['pricing_option'] ?? r['description'] ?? 'unknown');
        topRefunded.set(
          k,
          (topRefunded.get(k) ?? 0) + (r['total_refunded'] as number),
        );
      }
      return {
        period: span(current),
        comparison: previous
          ? { compareTo: args.compareTo ?? 'previousPeriod', ...span(previous) }
          : null,
        currency: ctx.currency,
        totals: Object.fromEntries(
          Object.entries(now.totals).map(([k, v]) => [
            k,
            change(v, before?.totals[k as keyof typeof now.totals]),
          ]),
        ),
        breakdowns: {
          ...(category ? { category } : {}),
          ...(pricingOption ? { pricingOption } : {}),
          ...(source ? { source } : {}),
          ...(wanted.has('refunds')
            ? {
                refunds: {
                  total: now.totals.refunds,
                  ...(before
                    ? {
                        previousTotal: before.totals.refunds,
                        previousCount: before.refunded.length,
                      }
                    : {}),
                  count: now.refunded.length,
                  topOfferings: [...topRefunded.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 10)
                    .map(([key, amount]) => ({
                      key,
                      amount: roundMoney(amount),
                    })),
                  credited: {
                    total: roundMoney(
                      now.credited.reduce(
                        (s, r) => s + (r['total_credited'] as number),
                        0,
                      ),
                    ),
                    count: now.credited.length,
                  },
                },
              }
            : {}),
          ...(wanted.has('tips')
            ? {
                tips: {
                  total: now.totals.tips,
                  count: now.tips.length,
                  ...(before
                    ? {
                        previousTotal: before.totals.tips,
                        previousCount: before.tips.length,
                      }
                    : {}),
                },
              }
            : {}),
        },
        truncated: now.truncated || Boolean(before?.truncated),
        coverageNotes: [
          'Category and pricing option match salesByCategory and salesByPricingOption: successful product sales, counted in units. Arketa counts some mid-cycle membership changes as two sales, so a membership count can be one lower here.',
          "Source is revenue by the client's acquisition source, windowed by when the client was created (payments counted through today), as in salesBySource.",
          'Refunds are dated by the original payment date (the Partner API has no refund date). Tips are payments whose category or offering mentions a tip.',
          'Refunds are money returned to the client; payments refunded to account credit are counted separately under refunds.credited, as Arketa leaves them out of refunds. Card refunds made in Stripe are not in the Partner API, so card refunds are missing from refunds.',
        ],
        sources: ['Arketa Partner API GET /payments, /clients'],
      };
    },
  }),

  defineRunTool({
    name: 'schedule_attention',
    title: 'Schedule Attention',
    description:
      "Under-filled classes, classes with waitlists and classes with no teacher in the next few days, read live from the schedule. Use it for 'what needs attention in the next 3 days', 'any classes with no teacher', 'which classes have waitlists'. Canceled classes are excluded and appointments never count as under-filled. Each list shows the first 25 by start time; counts are complete.",
    inputSchema: z.object({
      days: z
        .number()
        .int()
        .min(1)
        .max(14)
        .optional()
        .describe('How many days ahead to look from now (default 3, max 14).'),
      locationId: z
        .string()
        .optional()
        .describe(
          'Only classes at this location (id from get_studio_context).',
        ),
      minFillPercent: z
        .number()
        .min(0)
        .max(100)
        .optional()
        .describe(
          'A class is under-filled when it is less than this percent full (default 50).',
        ),
    }),
    run: async ({ days, locationId, minFillPercent }) => {
      const ctx = await getStudioContext();
      const now = new Date();
      const to = new Date(now.getTime() + (days ?? 3) * DAY_MS);
      const threshold = minFillPercent ?? 50;
      const { records } = await classesBetween(
        new Date(Math.floor(now.getTime() / 1000) * 1000),
        to,
      );
      const classes = records.filter(
        (c) => !c.canceled && (!locationId || c.location_id === locationId),
      );
      const availability = await getAvailabilities(classes.map((c) => c.id));
      const withFill = classes.map((c) => {
        const a = availability.get(c.id) ?? null;
        const f = fill(a);
        const percent =
          f.capacity && f.booked !== null
            ? roundMoney((f.booked / f.capacity) * 100, 1)
            : null;
        return { c, f, percent };
      });
      const view = (x: (typeof withFill)[number]) => ({
        ...classSummary(x.c, ctx),
        ...x.f,
        fillPercent: x.percent,
      });
      const underFilled = withFill.filter(
        (x) =>
          x.percent !== null &&
          x.percent < threshold &&
          (x.c.experience_type ?? '').toLowerCase() !== 'appointment',
      );
      const waitlists = withFill.filter((x) => (x.f.waitlistCount ?? 0) > 0);
      const noTeacher = withFill.filter((x) => x.c.instructor_ids.length === 0);
      return {
        window: {
          from: localDateTime(now, ctx.timezone),
          to: localDateTime(to, ctx.timezone),
          timezone: ctx.timezone,
        },
        classesChecked: classes.length,
        counts: {
          underFilled: underFilled.length,
          waitlisted: waitlists.length,
          noTeacher: noTeacher.length,
        },
        underFilled: underFilled.slice(0, 25).map(view),
        waitlisted: waitlists.slice(0, 25).map(view),
        noTeacher: noTeacher.slice(0, 25).map(view),
        omitted: ['openSubRequests'],
        coverageNotes: [
          'Substitution requests are not in the Partner API.',
          'Fill is capacity minus spots remaining; uncapped classes are never under-filled.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'clients_at_risk',
    title: 'Clients at Risk',
    description:
      'Who might not renew: past-due memberships, memberships set to cancel or ending soon, lapsed regulars and packs about to expire with credits left. Returns up to 25 people ordered by their most urgent reason, with reason codes, details, last visit, membership, canEmail and canText, plus totals and the rule behind each reason. Filter with reasons, e.g. ["past_due"].',
    inputSchema: z.object({
      reasons: z
        .array(z.enum(RISK_REASONS))
        .min(1)
        .optional()
        .describe('Only these reasons; omit for all of them.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(25)
        .optional()
        .describe('How many people to return (1 to 25, default 25).'),
    }),
    run: async ({ reasons, limit }) => {
      const ctx = await getStudioContext();
      const wanted = new Set<RiskReason>(reasons ?? RISK_REASONS);
      const { findings, truncated } = await computeRisks(ctx);
      const relevant = findings.filter((f) => wanted.has(f.reason));
      const byClient = new Map<string, RiskFinding[]>();
      for (const f of relevant)
        byClient.set(f.clientId, [...(byClient.get(f.clientId) ?? []), f]);
      const rank = (list: RiskFinding[]) =>
        Math.min(...list.map((f) => REASON_ORDER.indexOf(f.reason)));
      const ordered = [...byClient.entries()]
        .sort((a, b) => rank(a[1]) - rank(b[1]))
        .slice(0, limit ?? 25);
      const profiles = await mapLimit(ordered, ([id]) =>
        getClient(id).catch(() => null),
      );
      const now = new Date();
      const lastVisits = await mapLimit(ordered, ([id]) =>
        getClientReservations(id).then(
          ({ records }) =>
            records
              .filter(
                (r) =>
                  r.starts_at &&
                  new Date(r.starts_at) < now &&
                  ['checkedIn', 'booked'].includes(rosterStatus(r)),
              )
              .map((r) => r.starts_at!)
              .sort()
              .pop() ?? null,
          () => null,
        ),
      );
      const totals = Object.fromEntries(
        [...wanted].map((reason) => [
          reason,
          SUPPORTED_RULES[reason]
            ? relevant.filter((f) => f.reason === reason).length
            : null,
        ]),
      );
      return {
        totalPeople: byClient.size,
        totals,
        people: ordered.map(([clientId, list], i) => {
          const client = profiles[i];
          return {
            clientId,
            name: client ? clientName(client) : null,
            reasons: list.map((f) => f.reason),
            details: list.map((f) => f.detail),
            membership: list.find((f) => f.membership)?.membership ?? null,
            lastVisit: lastVisits[i]
              ? localDateTime(new Date(lastVisits[i]!), ctx.timezone)
              : null,
            ...(client
              ? reachability(client)
              : { canEmail: false, canText: false }),
          };
        }),
        rules: Object.fromEntries(
          [...wanted]
            .filter((r) => SUPPORTED_RULES[r])
            .map((r) => [r, SUPPORTED_RULES[r]]),
        ),
        unsupportedReasons: Object.fromEntries(
          [...wanted]
            .filter((r) => UNSUPPORTED_RULES[r])
            .map((r) => [r, UNSUPPORTED_RULES[r]]),
        ),
        truncated,
        coverageNotes: [
          'Lapsed regulars are read from the reservations export (filtered by booking time), so bookings made long in advance can be missed.',
        ],
      };
    },
  }),

  defineRunTool({
    name: 'studio_brief',
    title: 'Studio Brief',
    description:
      "One-call weekly brief of what needs the owner's attention, ranked by estimated dollars at stake: past-due memberships, memberships cancelling or ending, lapsed regulars, packs expiring unused, and the next 3 days of under-filled classes. Returns counts and the rule behind each finding, never names: call clients_at_risk with a finding's reason for the people. Dollar figures overlap, so never add them together.",
    inputSchema: z.object({}),
    run: async () => {
      const ctx = await getStudioContext();
      const { findings, truncated } = await computeRisks(ctx);
      const byReason = REASON_ORDER.map((reason) => {
        const list = findings.filter((f) => f.reason === reason);
        const priced = list.filter((f) => f.dollars !== null);
        return {
          reason,
          count: list.length,
          people: new Set(list.map((f) => f.clientId)).size,
          estimatedDollars: priced.length
            ? roundMoney(priced.reduce((s, f) => s + f.dollars!, 0))
            : null,
          rule: SUPPORTED_RULES[reason]!,
        };
      }).filter((f) => f.count > 0);
      byReason.sort(
        (a, b) =>
          (b.estimatedDollars ?? -1) - (a.estimatedDollars ?? -1) ||
          b.count - a.count,
      );
      const now = new Date();
      const { records } = await classesBetween(
        new Date(Math.floor(now.getTime() / 1000) * 1000),
        new Date(now.getTime() + 3 * DAY_MS),
      );
      const upcoming = records.filter((c) => !c.canceled);
      const availability = await getAvailabilities(upcoming.map((c) => c.id));
      const underFilled = upcoming.filter((c) => {
        const f = fill(availability.get(c.id) ?? null);
        return (
          f.capacity &&
          f.booked !== null &&
          f.booked / f.capacity < 0.5 &&
          (c.experience_type ?? '').toLowerCase() !== 'appointment'
        );
      }).length;
      return {
        asOf: localDateTime(now, ctx.timezone),
        currency: ctx.currency,
        findings: byReason,
        schedule: {
          next3Days: {
            classes: upcoming.length,
            underFilled,
            noTeacher: upcoming.filter((c) => c.instructor_ids.length === 0)
              .length,
          },
        },
        omitted: Object.keys(UNSUPPORTED_RULES),
        truncated,
        coverageNotes: [
          'estimatedDollars is one billing cycle at the public list price where the plan has one; null otherwise. Findings overlap: never add them.',
          'Intro offers are recognized by name (a heuristic). Stalled or cold intro clients, failed-payment recovery, contract end dates and studio churn rules are not in the Partner API.',
        ],
      };
    },
  }),
];

export type { Row };
