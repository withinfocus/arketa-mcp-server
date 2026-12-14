import { z } from 'zod';
import {
  AvailabilitySchema,
  ClassSchema,
  ClientPurchaseSchema,
  ClientSchema,
  DataOf,
  FormSchema,
  InstructorSchema,
  IntakeFormSchema,
  LocationSchema,
  OfferingSchema,
  PaymentSchema,
  PurchaseSchema,
  ReferralSchema,
  ReservationReportSchema,
  RoomSchema,
  RosterEntrySchema,
  ServiceSchema,
  StudioSchema,
  SubmissionSchema,
  TagSchema,
  VisitSchema,
} from './schemas.js';
import {
  type ApiRequest,
  fetchAllPages,
  formatApiTimestamp,
  makeApiRequest,
  mapWithConcurrency,
  seg,
  splitWindows,
} from './utils.js';

export type Studio = z.output<typeof StudioSchema>;
export type Location = z.output<typeof LocationSchema>;
export type Room = z.output<typeof RoomSchema>;
export type Instructor = z.output<typeof InstructorSchema>;
export type Service = z.output<typeof ServiceSchema>;
export type Offering = z.output<typeof OfferingSchema>;
export type Tag = z.output<typeof TagSchema>;
export type ArketaClass = z.output<typeof ClassSchema>;
export type Availability = z.output<typeof AvailabilitySchema>;
export type RosterEntry = z.output<typeof RosterEntrySchema>;
export type Client = z.output<typeof ClientSchema>;
export type ClientPurchase = z.output<typeof ClientPurchaseSchema>;
export type Purchase = z.output<typeof PurchaseSchema>;
export type Payment = z.output<typeof PaymentSchema>;
export type Visit = z.output<typeof VisitSchema>;
export type ReservationReport = z.output<typeof ReservationReportSchema>;
export type Referral = z.output<typeof ReferralSchema>;
export type Form = z.output<typeof FormSchema>;
export type IntakeForm = z.output<typeof IntakeFormSchema>;
export type Submission = z.output<typeof SubmissionSchema>;

/** Most records any one dataset load reads before stopping. */
export const MAX_DATASET_RECORDS = 50_000;

/** Parallel requests for fan-out loads (rosters, availability, profiles). */
export const FAN_OUT_CONCURRENCY = 6;

/** `mapWithConcurrency` at the fan-out concurrency. */
export function mapLimit<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  return mapWithConcurrency(items, FAN_OUT_CONCURRENCY, fn);
}

// ---------------------------------------------------------------------------
// A short-lived cache. One conversation often asks several questions about
// the same period; reusing loads keeps request counts and latency down.
// ---------------------------------------------------------------------------

const CACHE_TTL_MS = 2 * 60 * 1000;
const cache = new Map<string, { expires: number; value: Promise<unknown> }>();

function cached<T>(
  key: string,
  load: () => Promise<T>,
  ttlMs: number = CACHE_TTL_MS,
): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { expires: now + ttlMs, value });
  // A failed load is not cached.
  value.catch(() => cache.delete(key));
  return value;
}

/** Empties the cache (used by tests, and safe to call any time). */
export function clearCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------------------
// Generic loaders
// ---------------------------------------------------------------------------

export interface Loaded<T> {
  records: T[];
  /** Stopped at the record cap before the last page. */
  truncated: boolean;
}

async function getOne<T extends z.ZodType>(
  request: ApiRequest,
  schema: T,
): Promise<z.output<T>> {
  const response = DataOf(schema).parse(await makeApiRequest(request));
  return response['data'] as z.output<T>;
}

async function listAll<T extends z.ZodType>(
  request: ApiRequest,
  schema: T,
  max: number = MAX_DATASET_RECORDS,
): Promise<Loaded<z.output<T>>> {
  const { records, truncated } = await fetchAllPages<unknown>(request, max);
  return { records: z.array(schema).parse(records), truncated };
}

/** Reads every page of a `from`/`to` list, one 31-day window at a time. */
async function listWindowed<T extends z.ZodType>(
  path: string,
  schema: T,
  from: Date,
  to: Date,
  max: number = MAX_DATASET_RECORDS,
): Promise<Loaded<z.output<T>>> {
  const records: z.output<T>[] = [];
  for (const window of splitWindows(from, to)) {
    const page = await listAll(
      { path, query: window },
      schema,
      max - records.length,
    );
    records.push(...page.records);
    if (page.truncated || records.length >= max) {
      return { records, truncated: true };
    }
  }
  return { records, truncated: false };
}

const rangeKey = (from: Date, to: Date) =>
  `${formatApiTimestamp(from)}/${formatApiTimestamp(to)}`;

/** Past months change rarely, so their chunks are kept longer. */
const PAST_CHUNK_TTL_MS = 15 * 60 * 1000;

/**
 * Reads a `from`/`to` list in whole UTC calendar months, caching each month,
 * so overlapping ranges (a period and its comparison, or lifetime history)
 * reuse the same requests. Returns every record in the covering months; the
 * caller filters to its exact range.
 */
async function monthChunks<T extends z.ZodType>(
  path: string,
  schema: T,
  from: Date,
  to: Date,
): Promise<Loaded<z.output<T>>> {
  const chunks: Array<{ start: Date; end: Date }> = [];
  let cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  while (cursor < to) {
    const next = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1),
    );
    chunks.push({ start: cursor, end: next });
    cursor = next;
  }
  const now = Date.now();
  const loaded = await mapLimit(chunks, ({ start, end }) =>
    cached(
      `${path}:month:${start.toISOString().slice(0, 7)}`,
      () => listWindowed(path, schema, start, end),
      end.getTime() < now ? PAST_CHUNK_TTL_MS : CACHE_TTL_MS,
    ),
  );
  return {
    records: loaded.flatMap((l) => l.records),
    truncated: loaded.some((l) => l.truncated),
  };
}

const within = (iso: string | null | undefined, from: Date, to: Date) => {
  if (!iso) return true;
  const t = new Date(iso);
  return t >= from && t < to;
};

/**
 * Where history starts: ARKETA_HISTORY_START (YYYY-MM-DD), else the oldest
 * client record, else five years back.
 */
export async function historyStart(): Promise<Date> {
  const configured = process.env['ARKETA_HISTORY_START']?.trim();
  if (configured && !Number.isNaN(Date.parse(configured))) {
    return new Date(configured);
  }
  const { records } = await allClients();
  const times = records
    .map((c) => (c.created_at ? Date.parse(c.created_at) : NaN))
    .filter((t) => !Number.isNaN(t));
  const fallback = Date.now() - 5 * 365 * 86_400_000;
  return new Date(
    times.length ? Math.max(Math.min(...times), fallback) : fallback,
  );
}

// ---------------------------------------------------------------------------
// Studio context
// ---------------------------------------------------------------------------

export interface StudioContext {
  studio: Studio;
  timezone: string;
  currency: string;
  locations: Location[];
  instructors: Instructor[];
  services: Service[];
  offerings: Offering[];
  tags: Tag[];
  locationNames: Map<string, string>;
  instructorNames: Map<string, string>;
  serviceById: Map<string, Service>;
  offeringById: Map<string, Offering>;
  tagNames: Map<string, string>;
  /** Lists that failed to load (usually a missing scope), with the error. */
  unavailable: Record<string, string>;
}

async function optionalList<T>(
  name: string,
  load: () => Promise<Loaded<T>>,
  unavailable: Record<string, string>,
): Promise<T[]> {
  try {
    return (await load()).records;
  } catch (error) {
    unavailable[name] = error instanceof Error ? error.message : String(error);
    return [];
  }
}

/**
 * Studio identity plus the directory lists every report joins against.
 * Lists the key's scopes do not cover come back empty, named in
 * `unavailable`, instead of failing every tool.
 */
export function getStudioContext(): Promise<StudioContext> {
  return cached('studio-context', async () => {
    const unavailable: Record<string, string> = {};
    const studio = await getOne({ path: '/studio' }, StudioSchema);
    const [locations, instructors, services, offerings, tags] =
      await Promise.all([
        optionalList(
          'locations',
          () => listAll({ path: '/locations' }, LocationSchema),
          unavailable,
        ),
        optionalList(
          'instructors',
          () => listAll({ path: '/instructors' }, InstructorSchema),
          unavailable,
        ),
        optionalList(
          'services',
          () => listAll({ path: '/services' }, ServiceSchema),
          unavailable,
        ),
        optionalList(
          'offerings',
          () => listAll({ path: '/offerings' }, OfferingSchema),
          unavailable,
        ),
        optionalList(
          'tags',
          () => listAll({ path: '/tags' }, TagSchema),
          unavailable,
        ),
      ]);
    const timezone =
      process.env['ARKETA_TIMEZONE']?.trim() || studio.timezone || 'UTC';
    // The Partner API often returns a null studio name.
    const name = process.env['ARKETA_STUDIO_NAME']?.trim() || studio.name;
    return {
      studio: { ...studio, name: name ?? null },
      timezone,
      currency: studio.currency || 'USD',
      locations,
      instructors,
      services,
      offerings,
      tags,
      locationNames: new Map(locations.map((l) => [l.id, l.name])),
      instructorNames: new Map(instructors.map((i) => [i.id, i.name])),
      serviceById: new Map(services.map((s) => [s.id, s])),
      offeringById: new Map(offerings.map((o) => [o.id, o])),
      tagNames: new Map(tags.map((t) => [t.id, t.name])),
      unavailable,
    };
  });
}

export function listRooms(locationId: string): Promise<Room[]> {
  return cached(`rooms:${locationId}`, async () => {
    return (
      await listAll({ path: `/locations/${seg(locationId)}/rooms` }, RoomSchema)
    ).records;
  });
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export function classesBetween(
  from: Date,
  to: Date,
  max: number = MAX_DATASET_RECORDS,
): Promise<Loaded<ArketaClass>> {
  return cached(`classes:${rangeKey(from, to)}:${max}`, () =>
    listWindowed('/classes', ClassSchema, from, to, max),
  );
}

export function getClass(classId: string): Promise<ArketaClass> {
  return cached(`class:${classId}`, () =>
    getOne({ path: `/classes/${seg(classId)}` }, ClassSchema),
  );
}

export function getAvailability(classId: string): Promise<Availability> {
  return cached(`availability:${classId}`, () =>
    getOne(
      { path: `/classes/${seg(classId)}/availability` },
      AvailabilitySchema,
    ),
  );
}

export function getRoster(classId: string): Promise<RosterEntry[]> {
  return cached(`roster:${classId}`, async () => {
    return (
      await listAll(
        { path: `/classes/${seg(classId)}/reservations` },
        RosterEntrySchema,
      )
    ).records;
  });
}

/** Rosters for many classes, fetched a few at a time. */
export async function getRosters(
  classIds: readonly string[],
): Promise<Map<string, RosterEntry[]>> {
  const rosters = await mapWithConcurrency(
    classIds,
    FAN_OUT_CONCURRENCY,
    (id) => getRoster(id),
  );
  return new Map(classIds.map((id, i) => [id, rosters[i]!]));
}

/** Availability for many classes; a class whose read fails maps to null. */
export async function getAvailabilities(
  classIds: readonly string[],
): Promise<Map<string, Availability | null>> {
  const results = await mapWithConcurrency(
    classIds,
    FAN_OUT_CONCURRENCY,
    (id) => getAvailability(id).catch(() => null),
  );
  return new Map(classIds.map((id, i) => [id, results[i]!]));
}

// ---------------------------------------------------------------------------
// Studio-wide exports
// ---------------------------------------------------------------------------

export function paymentsBetween(
  from: Date,
  to: Date,
): Promise<Loaded<Payment>> {
  return cached(`payments:${rangeKey(from, to)}`, async () => {
    const { records, truncated } = await monthChunks(
      '/payments',
      PaymentSchema,
      from,
      to,
    );
    return {
      records: records.filter((p) => within(p.created_at, from, to)),
      truncated,
    };
  });
}

/** Reservations by when they were made (the export's only filter). */
export function reservationsCreatedBetween(
  from: Date,
  to: Date,
): Promise<Loaded<ReservationReport>> {
  return cached(`reservations:${rangeKey(from, to)}`, async () => {
    const { records, truncated } = await monthChunks(
      '/reservations',
      ReservationReportSchema,
      from,
      to,
    );
    return {
      records: records.filter((r) => within(r.date_purchased, from, to)),
      truncated,
    };
  });
}

export function referralsBetween(
  from: Date,
  to: Date,
): Promise<Loaded<Referral>> {
  return cached(`referrals:${rangeKey(from, to)}`, () =>
    listWindowed('/referrals', ReferralSchema, from, to),
  );
}

/** Every membership, all statuses. */
export function allSubscriptions(): Promise<Loaded<Purchase>> {
  return cached('subscriptions', () =>
    listAll({ path: '/subscriptions' }, PurchaseSchema),
  );
}

/** Every pack and membership sold. */
export function allPurchases(): Promise<Loaded<Purchase>> {
  return cached('purchases', () =>
    listAll({ path: '/purchases' }, PurchaseSchema),
  );
}

/** Every client, including removed ones. */
export function allClients(): Promise<Loaded<Client>> {
  return cached('clients', () => listAll({ path: '/clients' }, ClientSchema));
}

/** Clients updated in `[from, to)` (the client list's only filter). */
export function clientsUpdatedBetween(
  from: Date,
  to: Date,
): Promise<Loaded<Client>> {
  return cached(`clients:${rangeKey(from, to)}`, () =>
    listWindowed('/clients', ClientSchema, from, to),
  );
}

// ---------------------------------------------------------------------------
// One client
// ---------------------------------------------------------------------------

export function getClient(clientId: string): Promise<Client> {
  return cached(`client:${clientId}`, () =>
    getOne({ path: `/clients/${seg(clientId)}` }, ClientSchema),
  );
}

export function getClientTags(clientId: string): Promise<Tag[]> {
  return cached(`client-tags:${clientId}`, async () => {
    return (
      await listAll({ path: `/clients/${seg(clientId)}/tags` }, TagSchema)
    ).records;
  });
}

export function getClientPurchases(
  clientId: string,
): Promise<Loaded<ClientPurchase>> {
  return cached(`client-purchases:${clientId}`, () =>
    listAll(
      { path: `/clients/${seg(clientId)}/purchases` },
      ClientPurchaseSchema,
    ),
  );
}

export function getClientSubscriptions(
  clientId: string,
): Promise<Loaded<ClientPurchase>> {
  return cached(`client-subscriptions:${clientId}`, () =>
    listAll(
      { path: `/clients/${seg(clientId)}/subscriptions` },
      ClientPurchaseSchema,
    ),
  );
}

export function getClientReservations(
  clientId: string,
): Promise<Loaded<Visit>> {
  return cached(`client-reservations:${clientId}`, () =>
    listAll({ path: `/clients/${seg(clientId)}/reservations` }, VisitSchema),
  );
}

export function getClientPayments(
  clientId: string,
  from: Date,
  to: Date,
): Promise<Loaded<Payment>> {
  return cached(`client-payments:${clientId}:${rangeKey(from, to)}`, () =>
    listWindowed(`/clients/${seg(clientId)}/payments`, PaymentSchema, from, to),
  );
}

export function getPayment(paymentId: string): Promise<Payment> {
  return getOne({ path: `/payments/${seg(paymentId)}` }, PaymentSchema);
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

export function allForms(): Promise<Form[]> {
  return cached('forms', async () => {
    return (await listAll({ path: '/forms' }, FormSchema)).records;
  });
}

export function getForm(formId: string): Promise<IntakeForm> {
  return cached(`form:${formId}`, () =>
    getOne({ path: `/forms/${seg(formId)}` }, IntakeFormSchema),
  );
}

export function submissionsFor(
  formId: string,
  max: number = MAX_DATASET_RECORDS,
): Promise<Loaded<Submission>> {
  return cached(`submissions:${formId}:${max}`, () =>
    listAll(
      { path: `/forms/${seg(formId)}/submissions` },
      SubmissionSchema,
      max,
    ),
  );
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

const fractionDigits = new Map<string, number>();

/** Decimal places of a currency's minor unit (2 for USD, 0 for JPY). */
export function currencyDigits(currency: string): number {
  const code = currency.toUpperCase();
  let digits = fractionDigits.get(code);
  if (digits === undefined) {
    try {
      digits =
        new Intl.NumberFormat('en', {
          style: 'currency',
          currency: code,
        }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      digits = 2;
    }
    fractionDigits.set(code, digits);
  }
  return digits;
}

/**
 * Partner API payments are in minor units (cents); the Reporting MCP reports
 * main units (dollars). Converts and rounds to the currency's precision.
 */
export function toMajor(
  minor: number | null | undefined,
  currency: string,
): number {
  if (minor === null || minor === undefined) return 0;
  const digits = currencyDigits(currency);
  return roundMoney(minor / 10 ** digits, digits);
}

export function roundMoney(amount: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(amount * factor) / factor;
}
