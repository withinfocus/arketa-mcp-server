/**
 * Row builders shared by the report engine and the answer tools. Each one
 * turns Partner API records into flat, Reporting-MCP-style rows: money in the
 * currency's main unit, timestamps as ISO plus the studio-local date, and IDs
 * joined to names.
 *
 * Several fields used here (payment categories, membership prices and cancel
 * dates, client sources, reservation types) are returned by the live Partner
 * API but missing from its OpenAPI document. They are read when present and
 * left null otherwise.
 */
import {
  type ArketaClass,
  type Client,
  type Purchase,
  type ReservationReport,
  type RosterEntry,
  type StudioContext,
  allClients,
  allPurchases,
  allSubscriptions,
  classesBetween,
  getRosters,
  historyStart,
  paymentsBetween,
  reservationsCreatedBetween,
  roundMoney,
  toMajor,
} from './data.js';
import {
  type DateRange,
  isoLocal,
  localDate,
  localDateTime,
  localHour,
  localWeekday,
} from './time.js';

export type Row = Record<string, unknown>;

export interface RowSet {
  rows: Row[];
  truncated: boolean;
  notes: string[];
}

const DAY_MS = 86_400_000;

/** Most classes whose rosters one call will read (one request each). */
export function maxRosterClasses(): number {
  const value = Number(process.env['ARKETA_MAX_ROSTER_CLASSES']);
  return Number.isInteger(value) && value > 0 ? value : 800;
}

/**
 * How far before a class the reservations export is searched for its booking
 * (the export filters by booking time, not class time).
 */
export function bookingLookbackDays(): number {
  const value = Number(process.env['ARKETA_BOOKING_LOOKBACK_DAYS']);
  return Number.isInteger(value) && value > 0 ? value : 90;
}

export const clientName = (c: {
  first_name?: string | null | undefined;
  last_name?: string | null | undefined;
}) => [c.first_name, c.last_name].filter(Boolean).join(' ') || null;

// ---------------------------------------------------------------------------
// Status helpers. Observed values: rosters use ATTENDED / BOOKED, the
// reservations export uses checkedIn / confirmed / null / "standard cancel" /
// "penalty cancel", memberships use ACTIVE / EXPIRED / CANCELLED, and
// payments use succeeded / canceled / requires_payment_method.
// ---------------------------------------------------------------------------

/**
 * Whether a payment was collected. 'credited' (refunded to account credit)
 * still counts: the studio kept the money, as in Arketa's sales reports.
 */
export function isSuccessfulPayment(
  status: string | null | undefined,
): boolean {
  const s = (status ?? '').toLowerCase();
  return (
    /succeed|success|paid|complete|captured|credited/.test(s) &&
    !/refund/.test(s)
  );
}

export function isFailedPayment(status: string | null | undefined): boolean {
  return /fail|declin|error|requires_payment_method/.test(
    (status ?? '').toLowerCase(),
  );
}

export type RosterStatus = 'checkedIn' | 'booked' | 'waitlisted' | 'canceled';

export function rosterStatus(entry: {
  status?: string | null | undefined;
  checked_in?: boolean | null | undefined;
  checked_in_at?: string | null | undefined;
}): RosterStatus {
  const s = (entry.status ?? '').toLowerCase();
  if (/cancel/.test(s)) return 'canceled';
  if (/wait/.test(s)) return 'waitlisted';
  if (/attend|checked/.test(s)) return 'checkedIn';
  // An explicit booked status wins over a stray checked_in flag: Arketa
  // reports those bookings as no-shows.
  // cspell:ignore reserv
  if (/book|confirm|reserv/.test(s)) return 'booked';
  if (entry.checked_in || entry.checked_in_at) return 'checkedIn';
  return 'booked';
}

export function isLateCancel(entry: {
  status?: string | null | undefined;
  late_cancel?: boolean | null | undefined;
}): boolean {
  return (
    entry.late_cancel === true ||
    /late|penalty/.test((entry.status ?? '').toLowerCase())
  );
}

/**
 * Arketa's visit rule: at a studio that checks clients in, a visit is a
 * check-in; at one that does not, it is also a past booking that was not
 * canceled or waitlisted. `checksIn` says which kind of studio this is.
 */
export function isVisit(
  status: RosterStatus,
  classTime: Date,
  now: Date,
  checksIn = true,
): boolean {
  return (
    status === 'checkedIn' ||
    (!checksIn && status === 'booked' && classTime < now)
  );
}

/**
 * Whether the studio checks clients in: ARKETA_COUNTS_CHECK_INS (true/false),
 * else true when any of the given statuses is a check-in.
 */
export function studioChecksIn(statuses: Iterable<RosterStatus>): boolean {
  const configured = process.env['ARKETA_COUNTS_CHECK_INS']
    ?.trim()
    .toLowerCase();
  if (configured === 'true' || configured === '1') return true;
  if (configured === 'false' || configured === '0') return false;
  for (const s of statuses) if (s === 'checkedIn') return true;
  return false;
}

/** Arketa's booking status labels. */
export function statusLabel(
  status: RosterStatus,
  lateCancel: boolean,
  classTime: Date,
  now: Date,
): string {
  if (status === 'canceled') return lateCancel ? 'Late Canceled' : 'Canceled';
  if (status === 'checkedIn') return 'Checked In';
  if (status === 'waitlisted') return 'Waitlisted';
  return classTime < now ? 'No Show' : 'Booked';
}

export const lower = (value: unknown) => String(value ?? '').toLowerCase();

/**
 * Arketa stores unlimited packs as about a million credits (999,9xx after
 * use). Credits at or above this are reported as unlimited.
 */
const UNLIMITED_CREDITS = 900_000;

/** Credits left, or null when unknown or unlimited. */
export function creditsLeft(n: number | null | undefined): number | null {
  return typeof n === 'number' && n < UNLIMITED_CREDITS ? n : null;
}

export const isUnlimitedCredits = (n: number | null | undefined) =>
  typeof n === 'number' && n >= UNLIMITED_CREDITS;

/**
 * Name-based guess at whether a pricing option is an intro offer (intro,
 * first-timer, new student, trial, "21 Days for $49"). The Partner API does
 * not flag intro offers.
 */
export const isIntroOffer = (name: string | null | undefined) =>
  /\bintro\b|introductory|first[- ]?tim|new (student|client)|\btrial\b|\d+\s*days?\s*for\s*\$/i.test(
    name ?? '',
  );

/** Guest passes ride along with memberships; Arketa's pack reports skip them. */
export const isGuestPass = (name: string | null | undefined) =>
  /guest pass/i.test(name ?? '');

const isSubscriptionType = (type: string | null | undefined) =>
  /sub|member/.test(lower(type));

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

/** Arketa's display names for payment categories. */
const CATEGORY_LABELS: Record<string, string> = {
  subscription: 'Subscription',
  classPack: 'Class Pack',
  retailProduct: 'Retail Product',
  dropin: 'Drop In',
  bundle: 'Bundle',
  giftCard: 'Gift Card',
  appointment: 'Appointment',
  event: 'Event',
  tip: 'Tip',
};

export const categoryLabel = (key: string | null | undefined) =>
  key ? (CATEGORY_LABELS[key] ?? key) : null;

/**
 * Categories Arketa reports as class sales rather than product sales: its
 * sales-by-category and pricing-option reports leave them out.
 */
export const CLASS_SALE_CATEGORIES = new Set(['dropin', 'bundle']);

/**
 * Units sold, from an order description like "Order #12 - 3x Mat Rental,
 * 1x Water". Falls back to the number of offerings on the payment.
 */
export function unitsSold(
  description: string | null | undefined,
  offerings: string[],
): number {
  const match = /^Order #\S+ - (.*)$/.exec(description ?? '');
  if (match) {
    const counts = [...match[1]!.matchAll(/(?:^|,\s*)(\d+)x /g)].map((m) =>
      Number(m[1]),
    );
    if (counts.length) return counts.reduce((a, b) => a + b, 0);
  }
  return Math.max(offerings.length, 1);
}

/**
 * Splits a payment's `amount_refunded` into money returned and money turned
 * into account credit. On Stripe (card) payments the Partner API's
 * `amount_refunded` is the amount refunded to account credit: in testing it
 * matched Arketa's `total_credited` on all 15 credited payments, and the two
 * card refunds made in Stripe left it at 0. On cash and other payments, or
 * when the status itself says refunded, it is a real refund.
 */
export function splitRefund(
  paymentType: string | null | undefined,
  status: string | null | undefined,
  amountRefunded: number,
): { refunded: number; credited: number } {
  return /stripe/i.test(paymentType ?? '') && !/refund/i.test(status ?? '')
    ? { refunded: 0, credited: amountRefunded }
    : { refunded: amountRefunded, credited: 0 };
}

/**
 * A payment row Arketa counts as a sale (salesSuccessful): collected or
 * credited, or partly refunded with money left. Fully refunded payments are
 * left out.
 */
export function isCollectedRow(row: Row): boolean {
  return (
    isSuccessfulPayment(row['status'] as string) ||
    (/partial/.test(String(row['status']).toLowerCase()) &&
      (row['net_sales'] as number) > 0)
  );
}

/** Arketa's payment status: credited and refunded payments get their own. */
export function paymentStatus(
  raw: string | null | undefined,
  amount: number,
  refunded: number,
  credited: number,
): string | null {
  if (credited > 0 && isSuccessfulPayment(raw)) return 'credited';
  if (refunded > 0 && refunded >= amount) return 'refunded';
  if (refunded > 0) return 'partially_refunded';
  return raw ?? null;
}

/** Arketa calls Stripe payments 'card'; other payment types are unchanged. */
export const paymentTypeLabel = (type: string | null | undefined) =>
  type ? (/^stripe$/i.test(type) ? 'card' : type) : null;

const locationIdByName = (ctx: StudioContext) =>
  new Map([...ctx.locationNames].map(([id, name]) => [name, id]));

export async function paymentRows(
  range: DateRange,
  ctx: StudioContext,
): Promise<RowSet> {
  const { records, truncated } = await paymentsBetween(range.from, range.to);
  const rows = records.map((p) => {
    const currency = p.currency?.toUpperCase() || ctx.currency;
    const amount = p.amount_dollars ?? toMajor(p.amount, currency);
    const { refunded, credited } = splitRefund(
      p.payment_type,
      p.status,
      p.amount_refunded_dollars ?? toMajor(p.amount_refunded, currency),
    );
    const created = p.created_at ? new Date(p.created_at) : null;
    const categories = p.normalized_category ?? [];
    return {
      payment_id: p.id,
      creation_date: p.created_at ?? null,
      creation_date_local: created
        ? localDateTime(created, ctx.timezone)
        : null,
      status: paymentStatus(p.status, amount, refunded, credited),
      raw_status: p.status ?? null,
      total_amount: amount,
      total_refunded: refunded,
      total_credited: credited,
      is_credited: credited > 0,
      net_sales: roundMoney(amount - refunded),
      tax: p.tax ?? null,
      currency,
      // As in Arketa: category is the key array, normalized_category its label.
      category: categories,
      normalized_category: categoryLabel(categories[0]),
      category_key: categories[0] ?? null,
      units: unitsSold(p.description, p.offering_name ?? []),
      offering_name: p.offering_name ?? [],
      pricing_option: p.offering_name?.[0] ?? null,
      description: p.description ?? null,
      source: p.source ?? null,
      payment_type: paymentTypeLabel(p.payment_type),
      raw_payment_type: p.payment_type ?? null,
      location_id: p.location_name
        ? (locationIdByName(ctx).get(p.location_name) ?? null)
        : null,
      location_name: p.location_name ?? null,
      seller_name: p.seller_name ?? null,
      promo_code: p.promo_code ?? null,
      invoice_id: p.invoice_id ?? null,
      client_id: p.client?.id ?? null,
      client_name: p.client ? clientName(p.client) : null,
      client_email: p.client?.email ?? null,
    };
  });
  return { rows, truncated, notes: [] };
}

// ---------------------------------------------------------------------------
// Reservations by class time: class rosters (exact, one request per class),
// enriched with booking details from the reservations export.
// ---------------------------------------------------------------------------

export interface ReservationRowOptions {
  includeCanceledClasses?: boolean;
  /** Only read rosters for classes this keeps. */
  classFilter?: (c: ArketaClass) => boolean;
  /** Join booking details (reservation type, package, payment method). */
  enrich?: boolean;
}

export async function reservationRows(
  range: DateRange,
  ctx: StudioContext,
  options: ReservationRowOptions = {},
): Promise<RowSet & { classes: ArketaClass[] }> {
  const notes: string[] = [];
  const loaded = await classesBetween(range.from, range.to);
  let classes = loaded.records.filter(
    (c) => options.includeCanceledClasses || !c.canceled,
  );
  if (options.classFilter) classes = classes.filter(options.classFilter);
  let truncated = loaded.truncated;
  const cap = maxRosterClasses();
  if (classes.length > cap) {
    notes.push(
      `Read rosters for the first ${cap} of ${classes.length} classes (one request each); narrow the dates or filters for complete figures. ARKETA_MAX_ROSTER_CLASSES raises the cap.`,
    );
    classes = classes.slice(0, cap);
    truncated = true;
  }
  const [rosters, bookings] = await Promise.all([
    getRosters(classes.map((c) => c.id)),
    options.enrich === false
      ? Promise.resolve(new Map<string, ReservationReport>())
      : bookingDetails(range).catch(() => {
          notes.push(
            'Booking details (reservation type, package, payment method) could not be read from the reservations export.',
          );
          return new Map<string, ReservationReport>();
        }),
  ]);
  const now = new Date();
  const learned = learnInstructorNames(classes, bookings.values(), ctx);
  const rows: Row[] = [];
  for (const c of classes) {
    for (const entry of rosters.get(c.id) ?? []) {
      rows.push(
        reservationRow(c, entry, bookings.get(entry.id), ctx, now, learned),
      );
    }
  }
  const checksIn = studioChecksIn(
    rows.map((r) => r['status_code'] as RosterStatus),
  );
  for (const row of rows) {
    row['is_visit'] = isVisit(
      row['status_code'] as RosterStatus,
      new Date(row['class_time'] as string),
      now,
      checksIn,
    );
  }
  return { rows, truncated, notes, classes };
}

/** Export rows for classes in the range, keyed by reservation and booking id. */
async function bookingDetails(
  range: DateRange,
): Promise<Map<string, ReservationReport>> {
  const bookedFrom = new Date(
    range.from.getTime() - bookingLookbackDays() * DAY_MS,
  );
  const now = new Date();
  const { records } = await reservationsCreatedBetween(
    bookedFrom,
    range.to < now ? range.to : now,
  );
  const map = new Map<string, ReservationReport>();
  for (const r of records) {
    map.set(r.reservation_id, r);
    if (r.booking_id) map.set(r.booking_id, r);
  }
  return map;
}

/**
 * An instructor's display name: the instructor list's, else one learned from
 * the reservations export (instructors removed from the studio drop out of
 * the list but keep their name on past bookings), else a labelled id.
 */
export function instructorName(
  id: string,
  ctx: StudioContext,
  learned?: Map<string, string>,
): string {
  return (
    ctx.instructorNames.get(id) ??
    learned?.get(id) ??
    `Unknown instructor (${id})`
  );
}

/**
 * Names for instructors missing from the instructor list, read from the
 * export's instructor_name on bookings for their single-instructor classes.
 */
export function learnInstructorNames(
  classes: ArketaClass[],
  bookings: Iterable<ReservationReport>,
  ctx: StudioContext,
): Map<string, string> {
  const byClass = new Map(classes.map((c) => [c.id, c]));
  const learned = new Map<string, string>();
  for (const r of bookings) {
    const c = r.class_id ? byClass.get(r.class_id) : undefined;
    if (!c || c.instructor_ids.length !== 1 || !r.instructor_name) continue;
    const id = c.instructor_ids[0]!;
    if (!ctx.instructorNames.has(id)) learned.set(id, r.instructor_name);
  }
  return learned;
}

export function classFields(
  c: ArketaClass,
  ctx: StudioContext,
  learned?: Map<string, string>,
): Row {
  const start = new Date(c.starts_at);
  return {
    class_id: c.id,
    class_name: c.name,
    class_time: isoLocal(start, ctx.timezone),
    class_date: localDate(start, ctx.timezone),
    class_time_local: localDateTime(start, ctx.timezone),
    day_of_week: localWeekday(start, ctx.timezone),
    hour: localHour(start, ctx.timezone),
    duration_minutes: c.duration_minutes,
    instructor_id: c.instructor_ids[0] ?? null,
    instructor_ids_array: c.instructor_ids,
    instructor_name:
      c.instructor_ids
        .map((id) => instructorName(id, ctx, learned))
        .join(', ') || null,
    location_id: c.location_id ?? null,
    location_name: c.location_id
      ? (ctx.locationNames.get(c.location_id) ?? null)
      : null,
    room_id: c.room_id ?? null,
    service_id: c.service_id ?? null,
    // Arketa's service_type is the service's name.
    service_type: c.service_id
      ? (ctx.serviceById.get(c.service_id)?.name ?? null)
      : null,
    experience_type: c.experience_type ?? null,
    class_canceled: c.canceled,
  };
}

function reservationRow(
  c: ArketaClass,
  entry: RosterEntry,
  booking: ReservationReport | undefined,
  ctx: StudioContext,
  now: Date,
  learned?: Map<string, string>,
): Row {
  const status = rosterStatus(entry);
  const lateCancel = isLateCancel(entry) || isLateCancel(booking ?? {});
  const classTime = new Date(c.starts_at);
  const label = statusLabel(status, lateCancel, classTime, now);
  return {
    reservation_id: entry.id,
    ...classFields(c, ctx, learned),
    currency: ctx.currency,
    client_id: entry.client_id ?? null,
    client_name: entry.client ? clientName(entry.client) : null,
    client_email: entry.client?.email ?? null,
    // Arketa's status is the label; the short code is kept as status_code.
    status: label,
    status_code: status,
    status_label: label,
    raw_status: entry.status ?? null,
    checked_in: status === 'checkedIn',
    late_cancel: lateCancel,
    // Set for the whole result once the studio's visit rule is known.
    is_visit: false,
    booked_at: entry.created_at ?? booking?.date_purchased ?? null,
    booking_id: booking?.booking_id ?? null,
    date_purchased: booking?.date_purchased ?? null,
    milestone: booking?.milestone ?? null,
    canceled_at: booking?.canceled_at ?? null,
    canceled_by: booking?.canceled_by ?? null,
    coupon_code: booking?.coupon_code ?? null,
    payment_id: booking?.payment_id ?? null,
    location_address: booking?.location_address ?? null,
    checked_in_at: entry.checked_in_at ?? null,
    spot_name: entry.spot_name ?? null,
    reservation_type: booking?.reservation_type ?? null,
    package_name: booking?.package_name ?? null,
    offering_id: booking?.offering_id ?? null,
    payment_method: booking?.payment_method ?? null,
    purchase_type: booking?.purchase_type ?? null,
    purchase_id: booking?.purchase_id ?? null,
    estimated_gross_revenue: booking?.estimated_gross_revenue ?? null,
    estimated_net_revenue: booking?.estimated_net_revenue ?? null,
  };
}

// ---------------------------------------------------------------------------
// Visit history (the reservations export: cheap, but filtered by booking time)
// ---------------------------------------------------------------------------

export interface HistoryVisit {
  client_id: string;
  class_id: string | null;
  class_name: string | null;
  class_time: Date;
  service_id: string | null;
  experience_type: string | null;
  purchase_id: string | null;
  reservation_type: string | null;
  package_name: string | null;
  location_name: string | null;
  /** The client's lifetime visit number at this booking, when Arketa sends it. */
  milestone: number | null;
}

/**
 * Export rows for classes in `[from, to)`. The export filters by booking
 * time, so it is read from `lookbackDays` before `from` ('lifetime' reads
 * from the start of the studio's history); bookings made earlier are missed.
 */
export async function bookingHistory(
  from: Date,
  to: Date,
  lookbackDays: number | 'lifetime' = bookingLookbackDays(),
): Promise<{ bookings: ReservationReport[]; truncated: boolean }> {
  const now = new Date();
  const bookedFrom =
    lookbackDays === 'lifetime'
      ? await historyStart()
      : new Date(from.getTime() - lookbackDays * DAY_MS);
  const { records, truncated } = await reservationsCreatedBetween(
    bookedFrom < from ? bookedFrom : from,
    to < now ? to : now,
  );
  return {
    bookings: records.filter((r) => {
      if (!r.class_time) return false;
      const t = new Date(r.class_time);
      return t >= from && t < to;
    }),
    truncated,
  };
}

/** Visits for classes in `[from, to)`, by the studio's visit rule. */
export async function visitHistory(
  from: Date,
  to: Date,
  lookbackDays: number | 'lifetime' = bookingLookbackDays(),
): Promise<{ visits: HistoryVisit[]; truncated: boolean }> {
  const now = new Date();
  const { bookings, truncated } = await bookingHistory(from, to, lookbackDays);
  const checksIn = studioChecksIn(bookings.map((r) => rosterStatus(r)));
  const visits: HistoryVisit[] = [];
  for (const r of bookings) {
    if (!r.client_id || !r.class_time) continue;
    const classTime = new Date(r.class_time);
    if (!isVisit(rosterStatus(r), classTime, now, checksIn)) continue;
    visits.push({
      client_id: r.client_id,
      class_id: r.class_id ?? null,
      class_name: r.class_name ?? null,
      class_time: classTime,
      service_id: r.service_id ?? null,
      experience_type: r.experience_type ?? null,
      purchase_id: r.purchase_id ?? null,
      reservation_type: r.reservation_type ?? null,
      package_name: r.package_name ?? null,
      location_name: r.location_name ?? null,
      milestone: r.milestone ?? null,
    });
  }
  return { visits, truncated };
}

// ---------------------------------------------------------------------------
// Memberships and purchases
// ---------------------------------------------------------------------------

/** List price of a purchase: its own price, else its public offering's. */
export function purchasePrice(
  p: Pick<Purchase, 'price' | 'offering_id'>,
  ctx: StudioContext,
): number | null {
  if (typeof p.price === 'number') return p.price;
  const offering = p.offering_id
    ? ctx.offeringById.get(p.offering_id)
    : undefined;
  return offering?.price ?? null;
}

function purchaseFields(
  p: Purchase,
  ctx: StudioContext,
  clients: Map<string, Client> | undefined,
): Row {
  const client = p.client_id ? clients?.get(p.client_id) : undefined;
  return {
    purchase_id: p.id,
    client_id: p.client_id ?? null,
    client_name: client ? clientName(client) : null,
    client_email: client?.email ?? p.client_email ?? null,
    phone_number: client?.phone ?? client?.phone_number ?? null,
    product_name: p.name ?? null,
    offering_id: p.offering_id ?? null,
    offering_type: p.type ?? null,
    price: purchasePrice(p, ctx),
    currency: ctx.currency,
    subscription_status: p.status ? p.status.toLowerCase() : null,
    active_substatus: p.active_substatus ?? null,
    purchase_date: p.start_date ?? null,
    end_date: p.end_date ?? null,
    expiration_date: p.end_date ?? null,
    // Arketa often omits next_renewal_date; an active membership's end_date
    // is then its current period end, which is when it next renews.
    renewal_date:
      p.next_renewal_date ??
      (isSubscriptionType(p.type) && /active/i.test(p.status ?? '')
        ? (p.end_date ?? null)
        : null),
    cancellation_date: p.cancellation_date ?? null,
    subscription_cancel_at: p.cancel_at_date ?? null,
    subscription_pause_start: p.pause_start_date ?? null,
    subscription_pause_end: p.pause_end_date ?? null,
    has_payment_method: p.has_payment_method ?? null,
    updated_at: p.updated_at ?? null,
    credits_remaining: creditsLeft(p.remaining_uses),
    unlimited_credits: isUnlimitedCredits(p.remaining_uses),
    is_intro_offer: isIntroOffer(p.name),
  };
}

/**
 * Arketa's billing interval labels and the gaps between charges, in days,
 * each covers. Monthly charges land 28 to 31 days apart.
 */
const INTERVALS: Array<[label: string, min: number, max: number]> = [
  ['1 week', 6, 8],
  ['2 week', 13, 15],
  ['3 week', 20, 22],
  ['1 month', 27, 32],
  ['2 month', 58, 63],
  ['3 month', 88, 94],
  ['6 month', 178, 186],
  ['1 year', 360, 370],
];

/** Gaps shorter than this are retries or duplicate charges, not renewals. */
const MIN_RENEWAL_GAP_DAYS = 5;

/** How far back charges are read to find a membership's billing interval. */
const INTERVAL_LOOKBACK_DAYS = 400;

/**
 * The billing interval implied by the times of a membership's charges: the
 * median gap between them, snapped to Arketa's labels. Null with fewer than
 * two charges or when the median fits no label.
 */
export function intervalFromCharges(times: Date[]): string | null {
  const sorted = [...times].sort((a, b) => a.getTime() - b.getTime());
  const gaps = sorted
    .slice(1)
    .map((t, i) => (t.getTime() - sorted[i]!.getTime()) / DAY_MS)
    .filter((g) => g >= MIN_RENEWAL_GAP_DAYS)
    .sort((a, b) => a - b);
  if (!gaps.length) return null;
  const median = gaps[Math.floor(gaps.length / 2)]!;
  return (
    INTERVALS.find(([, min, max]) => median >= min && median <= max)?.[0] ??
    null
  );
}

const chargeKey = (clientId: string, name: string) =>
  `${clientId}|${name.trim().toLowerCase()}`;

/**
 * Adds `interval` to membership rows, derived from the spacing of the
 * client's successful charges for the same plan over the last
 * INTERVAL_LOOKBACK_DAYS. The Partner API has no billing cadence; rows with
 * fewer than two charges (free plans, first period) get null.
 */
export async function withBillingIntervals(rows: Row[]): Promise<Row[]> {
  const now = new Date();
  const { records } = await paymentsBetween(
    new Date(now.getTime() - INTERVAL_LOOKBACK_DAYS * DAY_MS),
    now,
  );
  const charges = new Map<string, Date[]>();
  for (const p of records) {
    const clientId = p.client?.id;
    if (!clientId || !p.created_at || !isSuccessfulPayment(p.status)) continue;
    if (!(p.normalized_category ?? []).includes('subscription')) continue;
    for (const name of new Set(p.offering_name ?? [])) {
      const key = chargeKey(clientId, name);
      const list = charges.get(key) ?? [];
      list.push(new Date(p.created_at));
      charges.set(key, list);
    }
  }
  return rows.map((r) => {
    const clientId = r['client_id'] as string | null;
    const name = r['product_name'] as string | null;
    const times =
      clientId && name ? charges.get(chargeKey(clientId, name)) : undefined;
    return { ...r, interval: times ? intervalFromCharges(times) : null };
  });
}

/**
 * A client's tags as Arketa's report rows carry them: tag ids and names. The
 * Partner API gives tag names or ids on the client; each is resolved against
 * the studio's tag list.
 */
export function clientTagFields(
  client: Pick<Client, 'tags'> | undefined,
  ctx: StudioContext,
): { tag_ids: string[]; tags: string[] } {
  const byName = new Map(ctx.tags.map((t) => [t.name.toLowerCase(), t.id]));
  const tag_ids: string[] = [];
  const tags: string[] = [];
  for (const tag of client?.tags ?? []) {
    const name = ctx.tagNames.get(tag);
    if (name) {
      tag_ids.push(tag);
      tags.push(name);
    } else {
      const id = byName.get(tag.toLowerCase());
      if (id) tag_ids.push(id);
      tags.push(tag);
    }
  }
  return { tag_ids, tags };
}

/** Adds the client's tag_ids and tags to rows that have a client_id. */
export async function withClientTags(
  set: RowSet,
  ctx: StudioContext,
): Promise<RowSet> {
  const { clients } = await clientIndex();
  return {
    ...set,
    rows: set.rows.map((r) => ({
      ...r,
      ...clientTagFields(
        r['client_id'] ? clients.get(r['client_id'] as string) : undefined,
        ctx,
      ),
    })),
  };
}

export async function clientIndex(): Promise<{
  clients: Map<string, Client>;
  truncated: boolean;
}> {
  const { records, truncated } = await allClients();
  return { clients: new Map(records.map((c) => [c.id, c])), truncated };
}

export async function subscriptionRows(
  ctx: StudioContext,
  withClients = true,
): Promise<RowSet> {
  const [subs, index] = await Promise.all([
    allSubscriptions(),
    withClients ? clientIndex() : Promise.resolve(undefined),
  ]);
  return {
    rows: subs.records.map((p) => purchaseFields(p, ctx, index?.clients)),
    truncated: subs.truncated,
    notes: [],
  };
}

export async function purchaseRows(
  ctx: StudioContext,
  withClients = true,
): Promise<RowSet> {
  const [purchases, index] = await Promise.all([
    allPurchases(),
    withClients ? clientIndex() : Promise.resolve(undefined),
  ]);
  return {
    rows: purchases.records.map((p) => purchaseFields(p, ctx, index?.clients)),
    truncated: purchases.truncated,
    notes: [],
  };
}

export { isSubscriptionType };

export interface PricingOption {
  offering_id: string;
  name: string | null;
}

/** Every purchase's pricing option (offering id and name), by purchase id. */
export async function pricingOptionsByPurchase(): Promise<
  Map<string, PricingOption>
> {
  const { records } = await allPurchases();
  return new Map(
    records
      .filter((p) => p.offering_id)
      .map((p) => [
        p.id,
        { offering_id: p.offering_id!, name: p.name ?? null },
      ]),
  );
}

/**
 * The pricing option a booking was paid with: the export's own offering, else
 * the offering of the purchase it drew on. Null for drop-ins and staff adds.
 */
export function bookingPricingOption(
  booking: {
    purchase_id?: string | null | undefined;
    offering_id?: string | null | undefined;
    package_name?: string | null | undefined;
  },
  options: Map<string, PricingOption>,
): PricingOption | null {
  if (booking.offering_id) {
    return {
      offering_id: booking.offering_id,
      name:
        booking.package_name ??
        (booking.purchase_id ? options.get(booking.purchase_id)?.name : null) ??
        null,
    };
  }
  return booking.purchase_id
    ? (options.get(booking.purchase_id) ?? null)
    : null;
}

/** Arketa's display names for how a client was created. */
const SOURCE_LABELS: Record<string, string> = {
  widget_signup: 'Website signup',
  waiver_signed: 'Waiver',
  app_signup: 'App signup',
  classpass: 'ClassPass',
  dashboard_add: 'Added by staff',
};

export const sourceLabel = (key: string | null | undefined) =>
  key ? (SOURCE_LABELS[key] ?? key) : null;

export async function clientRows(ctx: StudioContext): Promise<RowSet> {
  const { records, truncated } = await allClients();
  // The Partner API sometimes sends a lifecycle stage id without the stage
  // object; names are filled in from other clients in the same stage.
  const stageNames = new Map<string, string>();
  for (const c of records) {
    if (c.lifecycle_stage?.id && c.lifecycle_stage.name) {
      stageNames.set(c.lifecycle_stage.id, c.lifecycle_stage.name);
    }
  }
  return {
    rows: records.map((c) => ({
      client_id: c.id,
      client_name: clientName(c),
      client_email: c.email ?? null,
      phone: c.phone ?? c.phone_number ?? null,
      created_at: c.created_at ?? null,
      created_date: c.created_at
        ? localDate(new Date(c.created_at), ctx.timezone)
        : null,
      updated_at: c.updated_at ?? null,
      removed: c.removed ?? false,
      tags: c.tags ?? [],
      source: sourceLabel(c.created_source),
      source_key: c.created_source ?? null,
      lifecycle_stage_id: c.lifecycle_stage?.id || c.lifecycle_stage_id || null,
      lifecycle_stage:
        c.lifecycle_stage?.name ??
        stageNames.get(c.lifecycle_stage?.id || c.lifecycle_stage_id || '') ??
        null,
      email_marketing_opt_in: c.email_marketing_opt_in ?? null,
      sms_marketing_opt_in: c.sms_marketing_opt_in ?? null,
    })),
    truncated,
    notes: [],
  };
}
