/**
 * A local report engine with the same report ids, filters and run_report
 * semantics as Arketa's Reporting MCP, computed from the public Partner API.
 * Reports the Partner API has no data for stay in the catalog, marked
 * unavailable with the reason, so a model asking for them gets a clear answer.
 */
import {
  type StudioContext,
  getAvailabilities,
  getStudioContext,
  historyStart,
  allClients,
  paymentsBetween,
  toMajor,
  referralsBetween,
  roundMoney,
} from './data.js';
import {
  type Row,
  type RowSet,
  bookingHistory,
  clientIndex,
  clientName,
  clientRows,
  CLASS_SALE_CATEGORIES,
  isFailedPayment,
  isGuestPass,
  isIntroOffer,
  isSuccessfulPayment,
  paymentRows,
  purchaseRows,
  reservationRows,
  rosterStatus,
  subscriptionRows,
  visitHistory,
  withBillingIntervals,
  withClientTags,
  clientTagFields,
  isCollectedRow,
  bookingPricingOption,
  classFields,
  pricingOptionsByPurchase,
  isSubscriptionType,
  sourceLabel,
  type HistoryVisit,
} from './datasets.js';
import {
  type DateRange,
  addDays,
  addMonths,
  isoLocal,
  localDate,
  localDateTime,
  localDayStart,
  localMidnightUtc,
  periodKey,
  resolveRange,
} from './time.js';

const DAY_MS = 86_400_000;

export type Operator = '=' | '>' | '<' | '>=' | '<=' | 'in';
export type FilterValue = string | number | boolean | Array<string | number>;

export interface ReportFilter {
  field: string;
  operator: Operator;
  value: FilterValue;
}

interface FieldDef {
  field: string;
  type: 'timestamp' | 'number' | 'string' | 'boolean' | 'array';
  operators: Operator[];
  /** Applied after a pivot (aggregate columns). */
  isAggregate?: boolean;
  /** Values a filter may take; others are rejected (case-insensitive). */
  allowedValues?: string[];
  /** Added to the error for a value outside allowedValues. */
  valueHint?: string;
  /**
   * Another row field the filter also matches on, so a filter written with
   * either form (a category key or its label) finds the row.
   */
  matchAlso?: string;
}

interface ParameterDef {
  name: string;
  description: string;
  allowedValues?: Array<string | number>;
  default: string | number;
}

interface LoadArgs {
  ctx: StudioContext;
  range: DateRange;
  rangeGiven: boolean;
  params: Record<string, string | number | boolean>;
}

export interface ReportDefinition {
  id: string;
  title: string;
  domain: string;
  description: string;
  whenToUse: string;
  grain: string;
  exampleQuestions: string[];
  synonyms: string[];
  /** What differs from Arketa's report of the same id. */
  coverageNotes: string[];
  /**
   * Hosted Reporting MCP field names that differ here, mapped to this
   * report's field. Accepted in fields, filters and dateField; projected
   * rows use the name asked for.
   */
  fieldAliases?: Record<string, string>;
  /** Row field a startDate/endDate range applies to; none for snapshots. */
  dateField?: string;
  /** Range used when none is given, in days ending today. */
  defaultDays?: number;
  /** Longest range accepted. */
  maxDays?: number;
  filters: FieldDef[];
  aggregateFields: Array<{ name: string; label: string; isCurrency?: boolean }>;
  segmentFields: Array<{ name: string; label: string }>;
  parameters?: ParameterDef[];
  /** Partner API calls behind the report, for `sources`. */
  sources: string[];
  load(args: LoadArgs): Promise<RowSet>;
  /** Totals computed from the other totals (ratios), added after summing. */
  derivedTotals?(totals: Record<string, number>): Record<string, number>;
  /** Reshapes filtered rows (pivots); aggregate filters apply afterwards. */
  transform?(rows: Row[], args: LoadArgs): Row[];
}

export interface UnavailableReport {
  id: string;
  title: string;
  domain: string;
  description: string;
  reason: string;
  alternative?: string;
}

const ts = (field: string): FieldDef => ({
  field,
  type: 'timestamp',
  operators: ['=', '>', '<', '>=', '<='],
});
const num = (field: string, isAggregate = false): FieldDef => ({
  field,
  type: 'number',
  operators: ['=', '>', '<', '>=', '<='],
  ...(isAggregate ? { isAggregate } : {}),
});
const str = (field: string): FieldDef => ({
  field,
  type: 'string',
  operators: ['in', '='],
});
const bool = (field: string): FieldDef => ({
  field,
  type: 'boolean',
  operators: ['='],
});
const oneOf = (field: string, values: string[], hint?: string): FieldDef => ({
  field,
  type: 'string',
  operators: ['in', '='],
  allowedValues: values,
  ...(hint ? { valueHint: hint } : {}),
});
const arr = (field: string): FieldDef => ({
  field,
  type: 'array',
  operators: ['in', '='],
});

const INSTRUCTOR_NOTE =
  "instructor_name is the class's scheduled instructor: the Partner API does not record substitutes, so a sub-taught class stays with the original teacher (Arketa credits the sub). Instructors removed from the studio are named from the reservations export, else shown as 'Unknown instructor (<id>)'.";

const VISIT_RULE =
  "Arketa's visit rule: at a studio that checks clients in, a visit is a check-in; at one that does not, a past booking that was not canceled also counts. The studio's kind is detected from the data (ARKETA_COUNTS_CHECK_INS overrides it).";

const ROSTER_NOTE =
  'Built from class rosters (one Partner API request per class), so long ranges are slower; classes beyond ARKETA_MAX_ROSTER_CLASSES are skipped and flagged as truncated.';

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

const paymentFilters = [
  ts('creation_date'),
  str('status'),
  str('raw_status'),
  str('client_id'),
  str('payment_id'),
  str('invoice_id'),
  { ...str('normalized_category'), matchAlso: 'category' },
  { ...arr('category'), matchAlso: 'normalized_category' },
  str('pricing_option'),
  str('source'),
  { ...str('payment_type'), matchAlso: 'raw_payment_type' },
  str('raw_payment_type'),
  str('location_id'),
  str('location_name'),
  str('seller_name'),
  str('promo_code'),
  num('total_amount'),
  num('total_refunded'),
  num('total_credited'),
  bool('is_credited'),
  num('net_sales'),
  num('tax'),
];
const paymentAggregates = [
  { name: 'total_amount', label: 'Amount', isCurrency: true },
  { name: 'total_refunded', label: 'Total Refunded', isCurrency: true },
  { name: 'total_credited', label: 'Total Credited', isCurrency: true },
  { name: 'net_sales', label: 'Net Sales', isCurrency: true },
];
const paymentSegments = [
  { name: 'status', label: 'Status' },
  { name: 'normalized_category', label: 'Category' },
  { name: 'pricing_option', label: 'Pricing Option' },
  { name: 'source', label: 'Sales Channel' },
  { name: 'payment_type', label: 'Payment Type' },
];
const PAYMENT_GAPS =
  'Category, pricing option, channel, payment type, location, seller, tax and invoice id come from Partner API payment fields that Arketa does not document; they are null when Arketa omits them. Processing fees, discounts and gift-card splits are not available.';
const PAYMENT_FIELDS_NOTE =
  "As in Arketa, category is the array of category keys (subscription, classPack, dropin, ...) and normalized_category is its label (Subscription, Class Pack, Drop In); a filter on either accepts keys or labels. payment_type is Arketa's name ('card' for the Partner API's 'stripe', kept in raw_payment_type). tag_ids and tags are the client's tags.";
/** Hosted's name for the payer's email. */
const PAYMENT_ALIASES = { email: 'client_email' };
const REFUND_NOTE =
  "On card payments the Partner API's amount_refunded is the amount refunded to account credit, so it is reported as total_credited (status 'credited') and does not reduce net_sales, as in Arketa. Card refunds made in Stripe are not in the Partner API: total_refunded only covers cash and other non-card refunds. raw_status is the Partner API's own status.";

/** Successful payments, keeping partial refunds with net_sales reduced. */
function successfulRows(rows: Row[]): Row[] {
  return rows.filter(isCollectedRow);
}

function salesShare(
  group: Row[],
  totals: { amount: number; count: number },
): Row {
  const amount = roundMoney(
    group.reduce((sum, r) => sum + (r['total_amount'] as number), 0),
  );
  const refunded = roundMoney(
    group.reduce((sum, r) => sum + (r['total_refunded'] as number), 0),
  );
  const tax = roundMoney(
    group.reduce((sum, r) => sum + Number(r['tax'] ?? 0), 0),
  );
  const count = unitCount(group);
  return {
    amount,
    refunded,
    net_sales: roundMoney(amount - refunded),
    tax_amount: tax,
    count,
    payments: group.length,
    average_amount: roundMoney(amount / count),
    percent_of_total_sales: totals.amount
      ? roundMoney((amount / totals.amount) * 100, 2)
      : 0,
    percent_of_total_number_of_sales: totals.count
      ? roundMoney((count / totals.count) * 100, 2)
      : 0,
  };
}

const unitCount = (rows: Row[]) =>
  rows.reduce((sum, r) => sum + Number(r['units'] ?? 1), 0);

function salesTotals(rows: Row[]) {
  return {
    amount: rows.reduce((sum, r) => sum + (r['total_amount'] as number), 0),
    count: unitCount(rows),
  };
}

/** Product sales as Arketa's category reports count them: no class sales. */
const productSales = (rows: Row[]) =>
  successfulRows(rows).filter(
    (r) => !CLASS_SALE_CATEGORIES.has(String(r['category_key'])),
  );

/** Pricing-option sales: packs, memberships and other non-retail products. */
const pricingOptionSales = (rows: Row[]) =>
  productSales(rows).filter((r) => r['category_key'] !== 'retailProduct');

const groupedSalesAggregates = [
  { name: 'amount', label: 'Total Sales', isCurrency: true },
  { name: 'net_sales', label: 'Net Sales', isCurrency: true },
  { name: 'count', label: 'Number of Sales' },
];
const groupedSalesFilters = [
  ...paymentFilters,
  num('amount', true),
  num('count', true),
  num('percent_of_total_sales', true),
];

const salesReports: ReportDefinition[] = [
  {
    id: 'salesAll',
    title: 'All payments',
    domain: 'Sales & Payments',
    description: 'Every payment transaction with status and amounts.',
    whenToUse:
      "Every transaction regardless of status (succeeded, failed, refunded, ...). For 'what the business actually collected', prefer salesSuccessful.",
    grain: 'One row per payment transaction.',
    exampleQuestions: [
      'Show every payment in March, including refunds and failures',
      'How many payments failed this month?',
    ],
    synonyms: ['transactions', 'payments', 'gross', 'all sales'],
    coverageNotes: [PAYMENT_GAPS, PAYMENT_FIELDS_NOTE, REFUND_NOTE],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: paymentFilters,
    fieldAliases: PAYMENT_ALIASES,
    aggregateFields: paymentAggregates,
    segmentFields: paymentSegments,
    sources: ['GET /payments'],
    load: async ({ range, ctx }) =>
      withClientTags(await paymentRows(range, ctx), ctx),
  },
  {
    id: 'salesSuccessful',
    title: 'Total sales (successful payments)',
    domain: 'Sales & Payments',
    description: 'Successful payments: what the business actually collected.',
    whenToUse:
      'Revenue and net sales questions without failure noise. For the full ledger including failures, use salesAll.',
    grain: 'One row per succeeded payment.',
    exampleQuestions: [
      'How much revenue did we collect last month?',
      'Net sales over the last 90 days',
    ],
    synonyms: ['revenue', 'collected', 'net sales', 'total sales', 'income'],
    coverageNotes: [
      PAYMENT_GAPS,
      PAYMENT_FIELDS_NOTE,
      REFUND_NOTE,
      'Successful means a status like succeeded/paid/complete, or credited, that is not a full refund; partially refunded payments are kept with net_sales reduced by the refund.',
    ],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: paymentFilters,
    fieldAliases: PAYMENT_ALIASES,
    aggregateFields: paymentAggregates,
    segmentFields: paymentSegments,
    sources: ['GET /payments'],
    load: async ({ range, ctx }) => {
      const set = await withClientTags(await paymentRows(range, ctx), ctx);
      return { ...set, rows: successfulRows(set.rows) };
    },
  },
  {
    id: 'salesRefunds',
    title: 'Refunds',
    domain: 'Sales & Payments',
    description:
      'Payments with money refunded or credited to the client, with original, refunded and credited amounts.',
    whenToUse:
      'Refund and account-credit volume and value over a period. total_refunded is money returned; total_credited is money turned into account credit (is_credited).',
    grain: 'One row per refunded or credited payment.',
    exampleQuestions: [
      'How much did we refund in Q1?',
      'List all refunds this month',
    ],
    synonyms: ['refunds', 'money back', 'returns'],
    coverageNotes: [
      'The Partner API has no refund date or reason, so refunds are dated by the original payment date.',
      REFUND_NOTE,
    ],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: paymentFilters,
    fieldAliases: PAYMENT_ALIASES,
    aggregateFields: paymentAggregates,
    segmentFields: paymentSegments,
    sources: ['GET /payments'],
    load: async ({ range, ctx }) => {
      const set = await withClientTags(await paymentRows(range, ctx), ctx);
      return {
        ...set,
        rows: set.rows.filter(
          (r) =>
            (r['total_refunded'] as number) > 0 ||
            (r['total_credited'] as number) > 0,
        ),
      };
    },
  },
  {
    id: 'salesFailedInvoicePayments',
    title: 'Failed payments',
    domain: 'Sales & Payments',
    description: 'Payments whose status is failed or declined.',
    whenToUse:
      'Which payments failed, for whom and for how much. For members now past due, use subscriptionsPastDue.',
    grain: 'One row per failed payment.',
    exampleQuestions: [
      'Which payments failed this month?',
      'How much revenue is stuck in failed payments?',
    ],
    synonyms: [
      'failed payments',
      'declined cards',
      'payment failures',
      'dunning',
    ],
    coverageNotes: [
      'Decline codes, failure dates and invoice ids are not in the Partner API; rows are payments with a failed or declined status, dated by creation.',
    ],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: paymentFilters,
    fieldAliases: PAYMENT_ALIASES,
    aggregateFields: paymentAggregates,
    segmentFields: paymentSegments,
    sources: ['GET /payments'],
    load: async ({ range, ctx }) => {
      const set = await withClientTags(await paymentRows(range, ctx), ctx);
      return {
        ...set,
        rows: set.rows.filter((r) => isFailedPayment(r['status'] as string)),
      };
    },
  },
  {
    id: 'salesByCategory',
    title: 'Sales by category',
    domain: 'Sales & Payments',
    description:
      'Revenue grouped by sales category (class packs, subscriptions, bundles, drop-ins, retail, ...).',
    whenToUse:
      'The revenue mix across product types, e.g. memberships vs class packs vs drop-ins vs retail.',
    grain: 'One row per sales category.',
    exampleQuestions: [
      "What's my revenue split between memberships and drop-ins?",
      'Which product category drives the most revenue?',
    ],
    synonyms: ['revenue mix', 'by product type', 'category breakdown'],
    coverageNotes: [
      PAYMENT_GAPS,
      "Successful product sales only: drop-ins and bundles are class sales, which Arketa's category report leaves out (salesAll has them). count is units sold, parsed from order descriptions. A payment with several categories counts under its first one.",
      'Arketa counts some membership changes (a mid-cycle subscription update) as two sales; the Partner API shows one payment, so membership counts can be one lower.',
    ],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: groupedSalesFilters,
    aggregateFields: groupedSalesAggregates,
    segmentFields: [],
    sources: ['GET /payments'],
    load: async ({ range, ctx }) => {
      const set = await paymentRows(range, ctx);
      return { ...set, rows: productSales(set.rows) };
    },
    transform: (rows) => {
      const totals = salesTotals(rows);
      return groupRows(
        rows.map((r) => ({ ...r, category: r['normalized_category'] })),
        ['category', 'category_key'],
        (group) => salesShare(group, totals),
      ).sort((a, b) => (b['amount'] as number) - (a['amount'] as number));
    },
  },
  {
    id: 'salesBySource',
    title: 'Sales by source',
    domain: 'Sales & Payments',
    description:
      'Revenue from clients created in the range, grouped by how each client signed up.',
    whenToUse:
      'Which acquisition channels bring clients who spend. The range picks clients by creation date; their payments are counted from then until today.',
    grain: 'One row per client source.',
    exampleQuestions: [
      'Which sales channels drive the most revenue?',
      'Revenue by source this quarter',
    ],
    synonyms: ['channel', 'attribution'],
    coverageNotes: [
      "Source is the client record's created_source (widget_signup, app_signup, classpass, guest_reservation, waiver_signed, dashboard_add, ...), an undocumented Partner API field; clients without one are grouped as null.",
      'Revenue is successful payments from the start of the range until today. For the sales channel of each payment (online widget vs POS), use salesAll segmented by source.',
      'total_subscriptions_bought counts the memberships these clients hold (free ones included) and subscription_revenue their membership payments; total_packages_bought and package_revenue count class pack payments, as in Arketa.',
    ],
    dateField: 'client_creation_date',
    defaultDays: 90,
    maxDays: 366,
    filters: [
      ts('client_creation_date'),
      str('source'),
      num('total_revenue', true),
      num('clients', true),
      num('total_subscriptions_bought', true),
      num('subscription_revenue', true),
      num('total_packages_bought', true),
      num('package_revenue', true),
    ],
    aggregateFields: [
      { name: 'total_revenue', label: 'Total Revenue', isCurrency: true },
      { name: 'clients', label: 'Clients' },
      { name: 'total_subscriptions_bought', label: 'Subscriptions Bought' },
      {
        name: 'subscription_revenue',
        label: 'Subscription Revenue',
        isCurrency: true,
      },
      { name: 'total_packages_bought', label: 'Packages Bought' },
      { name: 'package_revenue', label: 'Package Revenue', isCurrency: true },
    ],
    segmentFields: [],
    sources: ['GET /clients', 'GET /payments', 'GET /purchases'],
    load: async ({ range, ctx }) => {
      const now = new Date();
      const [clients, payments, purchases] = await Promise.all([
        clientRows(ctx),
        paymentRows({ ...range, to: now > range.from ? now : range.to }, ctx),
        purchaseRows(ctx, false),
      ]);
      const add = (map: Map<string, number>, id: string, n: number) =>
        map.set(id, (map.get(id) ?? 0) + n);
      const revenue = new Map<string, number>();
      const transactions = new Map<string, number>();
      const subscriptionRevenue = new Map<string, number>();
      const packages = new Map<string, number>();
      const packageRevenue = new Map<string, number>();
      for (const p of successfulRows(payments.rows)) {
        const id = p['client_id'] as string | null;
        if (!id) continue;
        const net = p['net_sales'] as number;
        add(revenue, id, net);
        add(transactions, id, 1);
        if (p['category_key'] === 'subscription') {
          add(subscriptionRevenue, id, net);
        } else if (p['category_key'] === 'classPack') {
          add(packages, id, 1);
          add(packageRevenue, id, net);
        }
      }
      const subscriptions = new Map<string, number>();
      for (const p of purchases.rows) {
        const id = p['client_id'] as string | null;
        if (id && isSubscriptionType(p['offering_type'] as string | null)) {
          add(subscriptions, id, 1);
        }
      }
      return {
        rows: clients.rows
          .filter((c) => !c['removed'])
          .map((c) => ({
            client_id: c['client_id'],
            client_creation_date: c['created_at'],
            source: c['source'],
            revenue: roundMoney(revenue.get(c['client_id'] as string) ?? 0),
            transactions: transactions.get(c['client_id'] as string) ?? 0,
            subscriptions: subscriptions.get(c['client_id'] as string) ?? 0,
            subscription_revenue:
              subscriptionRevenue.get(c['client_id'] as string) ?? 0,
            packages: packages.get(c['client_id'] as string) ?? 0,
            package_revenue: packageRevenue.get(c['client_id'] as string) ?? 0,
          })),
        truncated: clients.truncated || payments.truncated,
        notes: [],
      };
    },
    transform: (rows, { ctx }) =>
      groupRows(rows, ['source'], (group) => ({
        currency: ctx.currency,
        clients: group.length,
        paying_clients: group.filter((r) => (r['revenue'] as number) > 0)
          .length,
        total_transactions: group.reduce(
          (sum, r) => sum + (r['transactions'] as number),
          0,
        ),
        total_revenue: roundMoney(
          group.reduce((sum, r) => sum + (r['revenue'] as number), 0),
        ),
        total_subscriptions_bought: group.reduce(
          (sum, r) => sum + (r['subscriptions'] as number),
          0,
        ),
        subscription_revenue: roundMoney(
          group.reduce(
            (sum, r) => sum + (r['subscription_revenue'] as number),
            0,
          ),
        ),
        total_packages_bought: group.reduce(
          (sum, r) => sum + (r['packages'] as number),
          0,
        ),
        package_revenue: roundMoney(
          group.reduce((sum, r) => sum + (r['package_revenue'] as number), 0),
        ),
      })).sort(
        (a, b) =>
          (b['total_revenue'] as number) - (a['total_revenue'] as number) ||
          (b['clients'] as number) - (a['clients'] as number),
      ),
  },
  {
    id: 'salesByPricingOption',
    title: 'Sales by pricing option',
    domain: 'Pricing, Packages & Credits',
    description:
      'Revenue per package, membership or product name, with sale counts.',
    whenToUse:
      'Which specific products clients buy and how often. For what is on sale now, use list_offerings.',
    grain: 'One row per pricing option.',
    exampleQuestions: [
      'Which membership or package sells best?',
      'Revenue and units per pricing option',
    ],
    synonyms: ['best selling', 'products', 'packages', 'pricing options'],
    coverageNotes: [
      PAYMENT_GAPS,
      'Successful membership, pack and other pricing-option sales (no drop-ins, bundles or retail, as in Arketa), grouped by the first offering name on each payment; payments without one are grouped under their description.',
      'Arketa counts some membership changes (a mid-cycle subscription update) as two sales; the Partner API shows one payment, so counts can be one lower.',
      "Booking counts, application fees and prior-year comparisons are not included; run the report again over last year's dates to compare.",
    ],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: groupedSalesFilters,
    aggregateFields: groupedSalesAggregates,
    segmentFields: [],
    sources: ['GET /payments'],
    load: async ({ range, ctx }) => {
      const set = await paymentRows(range, ctx);
      return {
        ...set,
        rows: pricingOptionSales(set.rows).map((r) => ({
          ...r,
          offering_name: r['pricing_option'] ?? r['description'] ?? null,
          type:
            r['category_key'] === 'classPack'
              ? 'Pack'
              : r['normalized_category'],
        })),
      };
    },
    transform: (rows) => {
      const totals = salesTotals(rows);
      return groupRows(rows, ['offering_name', 'type'], (group) =>
        salesShare(group, totals),
      ).sort((a, b) => (b['amount'] as number) - (a['amount'] as number));
    },
  },
  {
    id: 'salesTips',
    title: 'Tips',
    domain: 'Sales & Payments',
    description: 'Tip payments, with who sold them.',
    whenToUse:
      'Tip totals over a date range, or per seller (segment by seller_name).',
    grain: 'One row per tip payment.',
    exampleQuestions: [
      'Total tips this week',
      'Tips per instructor last month',
    ],
    synonyms: ['gratuity', 'tips per instructor'],
    coverageNotes: [
      'Tips are payments whose category or offering name mentions a tip; tips added on top of another purchase are not split out by the Partner API, so this can undercount.',
      'seller_name is who rang up the sale, which may not be the instructor who received the tip.',
    ],
    dateField: 'creation_date',
    defaultDays: 30,
    maxDays: 366,
    filters: paymentFilters,
    fieldAliases: PAYMENT_ALIASES,
    aggregateFields: paymentAggregates,
    segmentFields: [
      { name: 'seller_name', label: 'Seller' },
      { name: 'payment_type', label: 'Payment Type' },
    ],
    sources: ['GET /payments'],
    load: async ({ range, ctx }) => {
      const set = await withClientTags(await paymentRows(range, ctx), ctx);
      const isTip = (r: Row) =>
        [
          ...((r['category'] as string[]) ?? []),
          ...((r['offering_name'] as string[]) ?? []),
        ].some((v) => /\btips?\b|gratuity/i.test(String(v)));
      return {
        ...set,
        rows: successfulRows(set.rows)
          .filter(isTip)
          .map((r) => ({ ...r, tip_amount: r['net_sales'] })),
      };
    },
  },
];

// ---------------------------------------------------------------------------
// Reservations and attendance
// ---------------------------------------------------------------------------

const STATUS_LABELS = [
  'Checked In',
  'No Show',
  'Late Canceled',
  'Canceled',
  'Booked',
  'Waitlisted',
];
const STATUS_CODES = ['checkedIn', 'booked', 'waitlisted', 'canceled'];
const STATUS_LABEL_HINT =
  "status is Arketa's label. For the short codes (checkedIn, booked, waitlisted, canceled) filter on status_code.";
const STATUS_CODE_HINT =
  "status_code is the short code. For Arketa's labels (No Show, Late Canceled, ...) filter on status.";

const reservationFilters = [
  ts('class_time'),
  ts('booked_at'),
  str('client_id'),
  str('class_id'),
  str('class_name'),
  str('instructor_id'),
  arr('instructor_ids_array'),
  str('location_id'),
  str('service_id'),
  str('experience_type'),
  oneOf('status', STATUS_LABELS, STATUS_LABEL_HINT),
  oneOf('status_code', STATUS_CODES, STATUS_CODE_HINT),
  oneOf('status_label', STATUS_LABELS, STATUS_LABEL_HINT),
  bool('checked_in'),
  bool('late_cancel'),
  bool('is_visit'),
  str('day_of_week'),
  num('hour'),
  str('reservation_type'),
  str('package_name'),
  str('payment_method'),
];

const BOOKING_OPTIONS_NOTE =
  "pricing_option_ids and pricing_option_names are the offering of the pack or membership the booking drew on (from GET /purchases; empty for drop-ins and staff adds), and guest_pass is true when its name marks a guest pass. booking_date and checked_in_date are studio-local days at midnight. service_type is the service's name.";

/** Filters for the fields withBookingOptions adds. */
const bookingOptionFilters = [
  ts('booking_date'),
  ts('checked_in_date'),
  str('service_type'),
  str('purchase_type'),
  bool('guest_pass'),
  arr('pricing_option_ids'),
  arr('pricing_option_names'),
];

const PIVOTS: Record<string, string[]> = {
  'client_id, client_name, client_email': [
    'client_id',
    'client_name',
    'client_email',
  ],
  'instructor_id, instructor_name': ['instructor_id', 'instructor_name'],
  class_name: ['class_name'],
  'location_id, location_name': ['location_id', 'location_name'],
  experience_type: ['experience_type'],
  service_id: ['service_id'],
  day_of_week: ['day_of_week'],
  hour: ['hour'],
  reservation_type: ['reservation_type'],
  package_name: ['package_name'],
};

function groupRows(
  rows: Row[],
  keys: string[],
  build: (group: Row[], first: Row) => Row,
): Row[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify(keys.map((k) => row[k] ?? null));
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const out: Row = {};
    for (const k of keys) out[k] = first[k] ?? null;
    return { ...out, ...build(group, first) };
  });
}

/**
 * Adds Arketa's booking_date and checked_in_date (studio-local days) and the
 * pricing option each booking drew on, with guest_pass from its name.
 */
async function withBookingOptions(
  set: RowSet,
  ctx: StudioContext,
): Promise<RowSet> {
  const options = await pricingOptionsByPurchase();
  const day = (value: unknown) =>
    typeof value === 'string'
      ? localDayStart(new Date(value), ctx.timezone)
      : null;
  return {
    ...set,
    rows: set.rows.map((r) => {
      const option = bookingPricingOption(
        {
          purchase_id: r['purchase_id'] as string | null,
          offering_id: r['offering_id'] as string | null,
          package_name: r['package_name'] as string | null,
        },
        options,
      );
      return {
        ...r,
        booking_date: day(r['booked_at']),
        checked_in_date: day(r['checked_in_at']),
        guest_pass: isGuestPass(option?.name),
        pricing_option_ids: option ? [option.offering_id] : [],
        pricing_option_names: option?.name ? [option.name] : [],
      };
    }),
  };
}

const reservationReports: ReportDefinition[] = [
  {
    id: 'reservationsAll',
    title: 'Bookings (all reservations)',
    domain: 'Reservations & Attendance',
    description:
      'Every reservation for classes in the range, with status, check-in, class, instructor and location.',
    whenToUse:
      'Booking history filtered by status, instructor, location or class. For per-client visit counts use attendanceAnalysis with the client pivot; for upcoming classes use get_schedule.',
    grain: 'One row per reservation.',
    exampleQuestions: [
      'How many bookings did we have last week?',
      'How many late cancels this month?',
    ],
    synonyms: ['bookings', 'reservations', 'sign-ups'],
    coverageNotes: [
      ROSTER_NOTE,
      'reservation_type, package_name, payment_method, booking_id, date_purchased, milestone, canceled_at, canceled_by, coupon_code, payment_id and location_address come from the reservations export, joined on booking id. Estimated revenue per booking is in the export but empty for every booking in testing; booking channel (booking_location) is not in the Partner API.',
      BOOKING_OPTIONS_NOTE,
      `status is Arketa's status label (Checked In, No Show, Late Canceled, Canceled, Booked, Waitlisted), as in Arketa; status_label is the same, and status_code is the short form (checkedIn, booked, waitlisted, canceled), where a no-show is booked and a late cancel is canceled. ${VISIT_RULE}`,
      'class_time is in the studio timezone with its UTC offset (2026-11-01T09:00:00-05:00), as in Arketa; class_time_local is the same time without the offset.',
      INSTRUCTOR_NOTE,
    ],
    dateField: 'class_time',
    defaultDays: 7,
    maxDays: 93,
    filters: [...reservationFilters, ...bookingOptionFilters],
    aggregateFields: [],
    segmentFields: [
      { name: 'status_label', label: 'Status' },
      { name: 'reservation_type', label: 'Reservation Type' },
      { name: 'class_name', label: 'Class Name' },
      { name: 'instructor_name', label: 'Instructor' },
      { name: 'location_name', label: 'Location' },
      { name: 'experience_type', label: 'Experience Type' },
      { name: 'checked_in', label: 'Checked In' },
    ],
    sources: ['GET /classes', 'GET /classes/{classId}/reservations'],
    load: async ({ range, ctx }) =>
      withClientTags(
        await withBookingOptions(await reservationRows(range, ctx), ctx),
        ctx,
      ),
  },
  {
    id: 'reservationsAttendance',
    title: 'Attendance totals (by class, date, instructor)',
    domain: 'Reservations & Attendance',
    description:
      'Reservation and visit counts per class date, class, instructor and location.',
    whenToUse:
      'Attendance volume over time or by class / instructor / location. It has no client rows: for per-client counts use attendanceAnalysis with the client pivot.',
    grain:
      'One row per class date, class, instructor, location, experience type, reservation type and payment method, counting visits only.',
    exampleQuestions: [
      'Attendance by instructor last month',
      'Which classes were busiest this week?',
    ],
    synonyms: ['attendance totals', 'attendance trend', 'visits by class'],
    coverageNotes: [
      ROSTER_NOTE,
      INSTRUCTOR_NOTE,
      VISIT_RULE,
      'Counts visits only, as Arketa does; canceled bookings and no-shows are in reservationsAll. Estimated revenue per visit is not reported: the Partner API leaves it empty.',
      BOOKING_OPTIONS_NOTE,
      'booking_location (Website, Dashboard, app) is not in the Partner API, so rows Arketa splits by it are merged here.',
    ],
    dateField: 'class_time',
    defaultDays: 30,
    maxDays: 93,
    filters: [
      ...reservationFilters,
      ...bookingOptionFilters,
      num('reservation_count', true),
      num('visit_count', true),
    ],
    aggregateFields: [
      { name: 'reservation_count', label: 'Total Reservations' },
      { name: 'unique_clients', label: 'Unique Clients' },
    ],
    segmentFields: [
      { name: 'class_name', label: 'Class Name' },
      { name: 'instructor_name', label: 'Instructor' },
      { name: 'location_name', label: 'Location' },
      { name: 'experience_type', label: 'Experience Type' },
    ],
    sources: [
      'GET /classes',
      'GET /classes/{classId}/reservations',
      'GET /reservations',
      'GET /purchases',
    ],
    load: async ({ range, ctx }) =>
      withBookingOptions(await reservationRows(range, ctx), ctx),
    transform: (rows) =>
      groupRows(
        rows.filter((r) => r['is_visit']),
        [
          'class_date',
          'booking_date',
          'checked_in_date',
          'class_name',
          'instructor_id',
          'instructor_name',
          'location_id',
          'location_name',
          'purchase_type',
          'experience_type',
          'service_id',
          'service_type',
          'reservation_type',
          'payment_method',
          'guest_pass',
          'pricing_option_ids',
          'pricing_option_names',
          'status',
        ],
        (group) => ({
          reservation_count: group.length,
          unique_clients: new Set(group.map((r) => r['client_id'])).size,
        }),
      ),
  },
  {
    id: 'classAttendance',
    title: 'Class attendance totals by type',
    domain: 'Reservations & Attendance',
    description:
      'Per class: Checked-in, No-shows and Capacity (spots left open), for an attendance-vs-capacity chart.',
    whenToUse:
      'Attendance against capacity over time. For class, instructor or location splits use reservationsAttendance.',
    grain: 'One row per class and attendance_type, with total.',
    exampleQuestions: [
      'How full were classes last month?',
      'How many no-shows did we have this week?',
    ],
    synonyms: [
      'attendance chart',
      'check-ins vs no-shows',
      'daily attendance',
      'no-shows',
      'capacity',
    ],
    coverageNotes: [
      ROSTER_NOTE,
      "Capacity is the spots left open (capacity minus bookings), read from each class's live availability; classes whose availability cannot be read have no Capacity row.",
      'No-shows are past bookings that were never checked in. Classes nobody booked are left out, as in Arketa.',
    ],
    dateField: 'class_time',
    defaultDays: 30,
    maxDays: 93,
    filters: [
      ts('class_time'),
      str('class_id'),
      str('experience_type'),
      str('location_id'),
      str('attendance_type'),
      num('total'),
    ],
    aggregateFields: [{ name: 'total', label: 'Total' }],
    segmentFields: [{ name: 'attendance_type', label: 'Attendance Type' }],
    sources: [
      'GET /classes',
      'GET /classes/{classId}/reservations',
      'GET /classes/{classId}/availability',
    ],
    load: async ({ range, ctx }) => {
      const set = await reservationRows(range, ctx, { enrich: false });
      const availability = await getAvailabilities(
        set.classes.map((c) => c.id),
      );
      const byClass = new Map<string, Row[]>();
      for (const r of set.rows) {
        const id = r['class_id'] as string;
        byClass.set(id, [...(byClass.get(id) ?? []), r]);
      }
      const now = Date.now();
      const rows = set.classes.flatMap((c): Row[] => {
        const entries = byClass.get(c.id) ?? [];
        // Arketa's report only has classes someone booked.
        if (!entries.length) return [];
        const base = {
          class_id: c.id,
          class_name: c.name,
          class_time: isoLocal(new Date(c.starts_at), ctx.timezone),
          class_date: localDate(new Date(c.starts_at), ctx.timezone),
          experience_type: c.experience_type ?? null,
          location_id: c.location_id ?? null,
        };
        const out: Row[] = [
          {
            ...base,
            attendance_type: 'Checked-in',
            total: entries.filter((r) => r['checked_in']).length,
          },
          {
            ...base,
            attendance_type: 'No-shows',
            total:
              new Date(c.starts_at).getTime() < now
                ? entries.filter((r) => r['status_code'] === 'booked').length
                : 0,
          },
        ];
        const a = availability.get(c.id);
        if (a?.remaining !== null && a?.remaining !== undefined) {
          out.push({
            ...base,
            attendance_type: 'Capacity',
            total: a.remaining,
          });
        }
        return out;
      });
      return { rows, truncated: set.truncated, notes: set.notes };
    },
  },
  {
    id: 'attendanceAnalysis',
    title: 'Attendance analysis',
    domain: 'Reservations & Attendance',
    description:
      'Pivotable visit counts by experience type (the default, as in Arketa), client, instructor, class, location, service, weekday or hour.',
    whenToUse:
      'Visits per client in a window: parameters [{"name": "pivotField", "value": "client_id, client_name, client_email"}] with startDate/endDate (class time). Other pivots slice attendance the same way.',
    grain: 'One row per pivot value, with total_visits for the range.',
    exampleQuestions: [
      'Who came the most since October 1?',
      'Visits per client last month',
      'Break down attendance by instructor',
    ],
    synonyms: [
      'attendance breakdown',
      'pivot attendance',
      'visits per client',
      'visits',
    ],
    coverageNotes: [
      ROSTER_NOTE,
      INSTRUCTOR_NOTE,
      VISIT_RULE,
      'reservation_type (subscription, pack, drop in, ...) and package_name come from the reservations export, joined on booking id; bookings made more than ARKETA_BOOKING_LOOKBACK_DAYS (default 90) before the class are left null.',
      "total_available_spots is the summed capacity of the classes in each row (from each class's availability), utilization_rate is total_bookings over it and attended_utilization_rate is total_visits over it, as ratios. total_classes and total_available_spots include classes nobody booked; on the client pivot they cover only that client's classes. location_id and location_name are lists. Estimated revenue and first_timer_retention are not in the Partner API.",
    ],
    dateField: 'class_time',
    defaultDays: 30,
    maxDays: 93,
    filters: [
      ...reservationFilters,
      num('total_visits', true),
      num('total_clients', true),
      num('percent_of_total_visits', true),
    ],
    aggregateFields: [
      { name: 'total_visits', label: 'Total Visits' },
      { name: 'total_clients', label: 'Clients' },
      { name: 'total_classes', label: 'Classes' },
      { name: 'total_bookings', label: 'Bookings' },
      { name: 'total_available_spots', label: 'Available Spots' },
    ],
    segmentFields: [],
    parameters: [
      {
        name: 'pivotField',
        description: 'What to count visits by.',
        allowedValues: Object.keys(PIVOTS),
        default: 'experience_type',
      },
    ],
    sources: [
      'GET /classes',
      'GET /classes/{classId}/reservations',
      'GET /classes/{classId}/availability',
      'GET /clients (emails for the client pivot)',
    ],
    load: async ({ range, ctx, params }) => {
      const set = await reservationRows(range, ctx);
      const availability = await getAvailabilities(
        set.classes.map((c) => c.id),
      );
      for (const row of set.rows) {
        row['class_capacity'] =
          availability.get(row['class_id'] as string)?.capacity ?? null;
      }
      // Classes nobody booked still count toward classes and spots, as in
      // Arketa: each gets one row that is not a booking.
      const booked = new Set(set.rows.map((r) => r['class_id']));
      for (const c of set.classes) {
        if (booked.has(c.id)) continue;
        set.rows.push({
          ...classFields(c, ctx),
          class_capacity: availability.get(c.id)?.capacity ?? null,
          client_id: null,
          status_label: null,
          is_visit: false,
          unbooked_class: true,
        });
      }
      if (String(params['pivotField'] ?? '').startsWith('client_id')) {
        const { clients } = await clientIndex();
        for (const row of set.rows) {
          const client = clients.get(row['client_id'] as string);
          row['client_email'] = client?.email ?? null;
          row['client_name'] ??= client ? clientName(client) : null;
        }
      }
      return set;
    },
    transform: (rows, { params, ctx }) => {
      const pivot =
        PIVOTS[String(params['pivotField'])] ?? PIVOTS['class_name']!;
      const visits = rows.filter((r) => r['is_visit']);
      const total = visits.length || 1;
      // Bookings that held a spot: everything but cancellations and waitlists.
      const booked = new Map<string, number>();
      for (const r of rows) {
        if (
          !['Checked In', 'No Show', 'Booked'].includes(
            String(r['status_label']),
          )
        )
          continue;
        const key = JSON.stringify(pivot.map((k) => r[k] ?? null));
        booked.set(key, (booked.get(key) ?? 0) + 1);
      }
      // Every class (booked or not) and its capacity, per pivot value.
      const classCapacity = new Map<string, Map<unknown, unknown>>();
      for (const r of rows) {
        const key = JSON.stringify(pivot.map((k) => r[k] ?? null));
        const map = classCapacity.get(key) ?? new Map<unknown, unknown>();
        map.set(r['class_id'], r['class_capacity']);
        classCapacity.set(key, map);
      }
      return groupRows(visits, pivot, (group, first) => {
        const key = JSON.stringify(pivot.map((k) => first[k] ?? null));
        const classes = classCapacity.get(key) ?? new Map<unknown, unknown>();
        const capacities = [...classes.values()].filter(
          (c): c is number => typeof c === 'number',
        );
        const spots = capacities.length
          ? capacities.reduce((sum, c) => sum + c, 0)
          : null;
        const bookings = booked.get(key) ?? 0;
        const distinct = (field: string) => [
          ...new Set(
            group
              .map((r) => r[field])
              .filter((v) => v !== null && v !== undefined),
          ),
        ];
        return {
          currency: ctx.currency,
          location_id: distinct('location_id'),
          location_name: distinct('location_name'),
          total_visits: group.length,
          total_bookings: bookings,
          total_available_spots: spots,
          utilization_rate: spots ? roundMoney(bookings / spots, 4) : null,
          attended_utilization_rate: spots
            ? roundMoney(group.length / spots, 4)
            : null,
          total_clients: new Set(group.map((r) => r['client_id'])).size,
          total_classes: classes.size,
          avg_attendance_per_class: roundMoney(
            group.length / Math.max(classes.size, 1),
            1,
          ),
          percent_of_total_visits: roundMoney((group.length / total) * 100, 1),
        };
      }).sort(
        (a, b) => (b['total_visits'] as number) - (a['total_visits'] as number),
      );
    },
  },
];

// ---------------------------------------------------------------------------
// Memberships
// ---------------------------------------------------------------------------

/**
 * Each client's current pack or membership: the active one that started most
 * recently, else their most recent purchase of any status.
 */
function currentPurchaseByClient(rows: Row[]): Map<string, Row> {
  const best = new Map<string, Row>();
  const score = (r: Row) =>
    `${String(r['subscription_status']).toLowerCase() === 'active' ? 1 : 0}${String(r['purchase_date'] ?? '')}`;
  for (const row of rows) {
    const id = row['client_id'] as string | null;
    if (!id) continue;
    const current = best.get(id);
    if (!current || score(row) > score(current)) best.set(id, row);
  }
  return best;
}

/** Each client's active membership (the oldest, when they hold several). */
function activeSubscriptionByClient(rows: Row[]): Map<string, Row> {
  const best = new Map<string, Row>();
  for (const row of rows) {
    const id = row['client_id'] as string | null;
    if (!id || !isSubscriptionType(row['offering_type'] as string | null))
      continue;
    if (String(row['subscription_status']).toLowerCase() !== 'active') continue;
    const current = best.get(id);
    if (
      !current ||
      String(row['purchase_date'] ?? '') <
        String(current['purchase_date'] ?? '')
    )
      best.set(id, row);
  }
  return best;
}

const subscriptionFilters = [
  ts('purchase_date'),
  ts('renewal_date'),
  ts('end_date'),
  ts('updated_at'),
  ts('cancellation_date'),
  ts('subscription_cancel_at'),
  ts('subscription_pause_start'),
  ts('subscription_pause_end'),
  str('client_id'),
  str('offering_id'),
  str('product_name'),
  str('subscription_status'),
  str('active_substatus'),
  str('interval'),
  bool('has_payment_method'),
  num('price'),
  num('credits_remaining'),
];
const subscriptionSegments = [
  { name: 'subscription_status', label: 'Status' },
  { name: 'active_substatus', label: 'Active Substatus' },
  { name: 'product_name', label: 'Name' },
  { name: 'interval', label: 'Interval' },
];
const SUB_NOTE =
  'price, cancellation_date, subscription_cancel_at, pause dates and has_payment_method are undocumented Partner API fields, null when Arketa omits them. Contract terms are not available, and price is per billing period, not necessarily monthly. The hosted names id and subscription_id (purchase_id), subscription_created_date (purchase_date) and next_renewal_date (renewal_date) are accepted as aliases. is_intro_offer is recognized by name. phone_number is from the client record; purchases carry no location, so location_id and location_name are not reported.';

const INTERVAL_NOTE =
  "interval (e.g. '1 month', '3 week', '1 year') is derived: the Partner API has no billing cadence, so it is the typical gap between the client's charges for the plan over the last 400 days, snapped to Arketa's labels. It matched Arketa on every membership with two or more charges in testing, and is null for free plans, memberships in their first period and charges billed to a family member's account.";

function subscriptionReport(
  id: string,
  title: string,
  description: string,
  whenToUse: string,
  statuses: string[] | undefined,
  dateField: string,
  extraNotes: string[] = [],
  keep: (row: Row) => boolean = () => true,
  adjust: (row: Row) => Row = (row) => row,
): ReportDefinition {
  return {
    id,
    title,
    domain: 'Memberships & Subscriptions',
    description,
    whenToUse,
    grain: 'One row per membership.',
    exampleQuestions: [],
    synonyms: ['memberships', 'subscriptions'],
    coverageNotes: [SUB_NOTE, INTERVAL_NOTE, ...extraNotes],
    fieldAliases: {
      id: 'purchase_id',
      subscription_id: 'purchase_id',
      subscription_created_date: 'purchase_date',
      next_renewal_date: 'renewal_date',
    },
    dateField,
    maxDays: 3660,
    filters: subscriptionFilters,
    aggregateFields: [{ name: 'price', label: 'List Price', isCurrency: true }],
    segmentFields: subscriptionSegments,
    sources: ['GET /subscriptions', 'GET /offerings', 'GET /clients'],
    load: async ({ ctx }) => {
      const set = await subscriptionRows(ctx);
      const rows = set.rows
        .filter(
          (r) =>
            (!statuses ||
              statuses.includes(
                String(r['subscription_status']).toLowerCase(),
              )) &&
            keep(r),
        )
        .map(adjust);
      return withClientTags(
        { ...set, rows: await withBillingIntervals(rows) },
        ctx,
      );
    },
  };
}

const subscriptionReports: ReportDefinition[] = [
  subscriptionReport(
    'subscriptionsAll',
    'All subscriptions',
    'Every membership across all statuses.',
    'A full membership list or one status. For current members, use subscriptionsActive.',
    undefined,
    'purchase_date',
  ),
  subscriptionReport(
    'subscriptionsActive',
    'Active subscriptions',
    'Currently active memberships.',
    'Active member counts and the list of active memberships.',
    ['active'],
    'purchase_date',
    [
      'MRR is not reported: the sum of price over active rows is recurring revenue per billing period at listed prices, and assumes monthly billing to read as MRR.',
    ],
  ),
  subscriptionReport(
    'subscriptionsCancelled',
    'Cancelled subscriptions',
    'Canceled memberships.',
    'Churn. A range applies to purchase_date by default, as in Arketa; pass dateField cancellation_date to count cancellations by when they happened.',
    undefined,
    'purchase_date',
    [
      'Arketa marks a canceled membership EXPIRED once its last period ends, so this report keeps every membership with a cancellation_date or a canceled status; subscription_status shows which.',
      'The Partner API only gives cancellation_date once a canceled membership has ended: memberships canceled but still running are missing (Arketa listed 88 canceled against 76 here in testing). Rows without a cancellation_date use updated_at.',
    ],
    (r) =>
      Boolean(r['cancellation_date']) ||
      /cancel/.test(String(r['subscription_status'])),
    (r) => ({
      ...r,
      cancellation_date: r['cancellation_date'] ?? r['updated_at'],
    }),
  ),
  subscriptionReport(
    'subscriptionsToCancel',
    'Subscriptions set to cancel',
    'Active memberships set to end: a scheduled cancellation date when the Partner API gives one, plus fixed-term intro offers, which always end.',
    'Upcoming churn: who is scheduled to cancel, and when. A startDate/endDate range applies to subscription_cancel_at.',
    undefined,
    'subscription_cancel_at',
    [
      'The Partner API leaves cancel dates empty on active memberships, so member-requested cancellations are not visible until they end. Only intro offers (recognized by name) and any membership the API does give a cancel date are listed; Arketa showed 20 in testing where this found the intro offers among them.',
    ],
    (r) => {
      if (!/active/.test(String(r['subscription_status']))) return false;
      const at = (r['subscription_cancel_at'] as string | null) ?? null;
      if (at) return new Date(at) > new Date();
      return (
        isIntroOffer(r['product_name'] as string) && Boolean(r['end_date'])
      );
    },
    (r) => ({
      ...r,
      subscription_cancel_at: r['subscription_cancel_at'] ?? r['end_date'],
      cancel_inferred: !r['subscription_cancel_at'],
    }),
  ),
  subscriptionReport(
    'subscriptionsPastDue',
    'Past-due subscriptions',
    'Memberships past due after a failed payment.',
    'Members at risk of involuntary churn.',
    ['past_due', 'pastdue'],
    'renewal_date',
  ),
  subscriptionReport(
    'subscriptionsPaused',
    'Paused subscriptions',
    'Paused memberships.',
    'Who is on hold, and until when.',
    undefined,
    'subscription_pause_start',
    [
      'Paused means a paused status, or a pause that has started and not yet ended.',
      'Pause dates in the Partner API lag Arketa: in testing it showed an older pause with no end date and missed a current one. Confirm in the dashboard before acting.',
    ],
    (r) => {
      if (/paus/.test(String(r['subscription_status']))) return true;
      const start = r['subscription_pause_start'] as string | null;
      const end = r['subscription_pause_end'] as string | null;
      const now = new Date();
      return (
        Boolean(start) &&
        new Date(start!) <= now &&
        (!end || new Date(end) > now)
      );
    },
  ),
  {
    id: 'subscriptionsRenewals',
    title: 'Subscription renewals',
    domain: 'Memberships & Subscriptions',
    description:
      'Membership invoices: past and current ones from membership payments (paid, or open when the charge failed), and upcoming ones from active memberships.',
    whenToUse:
      'Renewal revenue for a period, or what renews soon: pass a past range for invoices billed, a future range for upcoming renewals.',
    grain: 'One row per membership invoice.',
    exampleQuestions: [
      'How much membership revenue renewed last month?',
      'Which memberships renew next week?',
    ],
    synonyms: ['renewals', 'membership billing', 'recurring charges'],
    coverageNotes: [
      'Past invoices are membership payments from the Partner API (succeeded = paid, failed = open). Draft and $0 invoices have no payment, so they are missing.',
      "Upcoming rows are active memberships whose renewal_date (the current period's end when Arketa omits next_renewal_date) is still ahead, at list price; intro offers and memberships set to cancel are included.",
    ],
    dateField: 'date',
    defaultDays: 30,
    maxDays: 366,
    filters: [
      ts('date'),
      str('client_id'),
      str('invoice_status'),
      str('subscription_name'),
      num('amount'),
    ],
    aggregateFields: [{ name: 'amount', label: 'Amount', isCurrency: true }],
    segmentFields: [
      { name: 'invoice_status', label: 'Invoice Status' },
      { name: 'subscription_name', label: 'Subscription' },
    ],
    sources: ['GET /payments', 'GET /subscriptions', 'GET /clients'],
    load: async ({ range, ctx }) => {
      const now = new Date();
      const [payments, subs] = await Promise.all([
        range.from < now
          ? paymentRows({ ...range, to: range.to < now ? range.to : now }, ctx)
          : Promise.resolve({ rows: [] as Row[], truncated: false, notes: [] }),
        range.to > now
          ? subscriptionRows(ctx)
          : Promise.resolve({ rows: [] as Row[], truncated: false, notes: [] }),
      ]);
      const billed = payments.rows.flatMap((p): Row[] => {
        if (p['category_key'] !== 'subscription') return [];
        const status = p['status'] as string;
        const paid = isSuccessfulPayment(status);
        if (!paid && !isFailedPayment(status)) return [];
        return [
          {
            date: p['creation_date'],
            client_id: p['client_id'],
            client_name: p['client_name'],
            client_email: p['client_email'],
            subscription_name: p['pricing_option'] ?? p['description'],
            amount: p['total_amount'],
            invoice_status: paid ? 'paid' : 'open',
            payment_id: p['payment_id'],
            invoice_id: p['invoice_id'],
          },
        ];
      });
      const upcoming = subs.rows.flatMap((r): Row[] => {
        const renews = r['renewal_date'] as string | null;
        if (
          String(r['subscription_status']).toLowerCase() !== 'active' ||
          !renews ||
          new Date(renews) <= now
        ) {
          return [];
        }
        return [
          {
            date: renews,
            client_id: r['client_id'],
            client_name: r['client_name'],
            client_email: r['client_email'],
            subscription_name: r['product_name'],
            amount: r['price'],
            invoice_status: 'upcoming',
            payment_id: null,
            invoice_id: null,
          },
        ];
      });
      return {
        rows: [...billed, ...upcoming],
        truncated: payments.truncated || subs.truncated,
        notes: [],
      };
    },
  },
];

// ---------------------------------------------------------------------------
// Clients and retention
// ---------------------------------------------------------------------------

const clientReports: ReportDefinition[] = [
  {
    id: 'clientsFirstVisit',
    title: 'New clients (first visit)',
    domain: 'Clients & Retention',
    description:
      'Clients whose first-ever visit was in the range, with how they came in and what they did since.',
    whenToUse:
      'New client acquisition: who came for the first time, on what (drop in, intro offer, pack) and whether they came back. For new sign-ups that have not visited, use clientSources.',
    grain: 'One row per client whose first visit falls in the range.',
    exampleQuestions: [
      'How many new clients in March?',
      'How did new clients first come in?',
    ],
    synonyms: ['new clients', 'acquisition', 'first-timers', 'first visit'],
    coverageNotes: [
      "A first visit is the client's checked-in booking with Arketa's visit milestone 1 (an undocumented export field), which matched Arketa's own list exactly in testing.",
      'Read from the reservations export over the studio history (ARKETA_HISTORY_START, else the oldest client record).',
      "total_spend, total_payments, first_payment and last_payment are each client's successful payments over their whole history, to today. last_visit is the client's latest visit since the first, by Arketa's visit rule.",
      'first_visit_offering_id and first_visit_offering_name are the pack or membership the first visit drew on (from GET /purchases); null for drop-ins and staff adds.',
      "Arketa's field names name, email and creation_date are accepted as aliases of client_name, client_email and first_visit_date. first_visit_date is in the studio timezone with its UTC offset, as in Arketa.",
    ],
    fieldAliases: {
      name: 'client_name',
      email: 'client_email',
      creation_date: 'first_visit_date',
    },
    dateField: 'first_visit_date',
    defaultDays: 30,
    maxDays: 366,
    filters: [
      ts('first_visit_date'),
      ts('client_creation_date'),
      str('client_id'),
      str('first_visit_type'),
      str('first_visit_class'),
      str('first_visit_offering_id'),
      str('first_visit_offering_name'),
      num('number_of_visits_since_first_visit'),
    ],
    aggregateFields: [
      { name: 'number_of_visits_since_first_visit', label: 'Return Visits' },
      { name: 'total_spend', label: 'Total Spend', isCurrency: true },
      { name: 'total_payments', label: 'Payments' },
    ],
    segmentFields: [
      { name: 'first_visit_type', label: 'First Visit Type' },
      { name: 'first_visit_class', label: 'First Class' },
    ],
    sources: ['GET /reservations', 'GET /clients'],
    load: async ({ range, ctx }) => {
      const now = new Date();
      const [first, later, index, payments, options] = await Promise.all([
        bookingHistory(range.from, range.to < now ? range.to : now, 'lifetime'),
        visitHistory(range.from, now, 'lifetime'),
        clientIndex(),
        historyStart().then((from) => paymentsBetween(from, now)),
        pricingOptionsByPurchase(),
      ]);
      const spend = new Map<
        string,
        { total: number; count: number; first: string; last: string }
      >();
      for (const p of payments.records) {
        const id = p.client?.id;
        if (!id || !p.created_at || !isSuccessfulPayment(p.status)) continue;
        const s = spend.get(id) ?? {
          total: 0,
          count: 0,
          first: p.created_at,
          last: p.created_at,
        };
        s.total += p.amount_dollars ?? toMajor(p.amount, ctx.currency);
        s.count++;
        if (p.created_at < s.first) s.first = p.created_at;
        if (p.created_at > s.last) s.last = p.created_at;
        spend.set(id, s);
      }
      const visitsAfter = new Map<string, number>();
      const lastVisit = new Map<string, Date>();
      for (const v of later.visits) {
        visitsAfter.set(v.client_id, (visitsAfter.get(v.client_id) ?? 0) + 1);
        const seenAt = lastVisit.get(v.client_id);
        if (!seenAt || v.class_time > seenAt) {
          lastVisit.set(v.client_id, v.class_time);
        }
      }
      const locationIds = new Map(
        [...ctx.locationNames].map(([id, name]) => [name, id]),
      );
      const seen = new Set<string>();
      const rows: Row[] = [];
      const ordered = [...first.bookings].sort((a, b) =>
        String(a.class_time).localeCompare(String(b.class_time)),
      );
      for (const r of ordered) {
        if (!r.client_id || seen.has(r.client_id)) continue;
        if (r.milestone !== 1 || rosterStatus(r) !== 'checkedIn') continue;
        seen.add(r.client_id);
        const client = index.clients.get(r.client_id);
        const option = bookingPricingOption(r, options);
        rows.push({
          client_id: r.client_id,
          client_name: client ? clientName(client) : null,
          client_email: client?.email ?? null,
          client_creation_date: client?.created_at ?? null,
          first_visit_date: isoLocal(new Date(r.class_time!), ctx.timezone),
          first_visit_local: localDateTime(
            new Date(r.class_time!),
            ctx.timezone,
          ),
          first_visit_type: r.reservation_type ?? null,
          first_visit_class: r.class_name ?? null,
          first_visit_package: r.package_name ?? null,
          first_visit_offering_id: option?.offering_id ?? null,
          first_visit_offering_name: option?.name ?? null,
          first_visit_pricing_option_ids: option ? [option.offering_id] : [],
          first_visit_pricing_option_names: option?.name ? [option.name] : [],
          number_of_visits_since_first_visit: Math.max(
            (visitsAfter.get(r.client_id) ?? 1) - 1,
            0,
          ),
          last_visit: lastVisit.has(r.client_id)
            ? isoLocal(lastVisit.get(r.client_id)!, ctx.timezone)
            : null,
          location_id: r.location_name
            ? (locationIds.get(r.location_name) ?? null)
            : null,
          location_name: r.location_name ?? null,
          total_spend: roundMoney(spend.get(r.client_id)?.total ?? 0),
          total_payments: spend.get(r.client_id)?.count ?? 0,
          first_payment: spend.get(r.client_id)?.first ?? null,
          last_payment: spend.get(r.client_id)?.last ?? null,
          currency: ctx.currency,
          ...clientTagFields(client, ctx),
        });
      }
      return {
        rows,
        truncated: first.truncated || later.truncated || index.truncated,
        notes: [],
      };
    },
  },
  {
    id: 'clientsLastVisit',
    title: 'Clients: last visit, total visits, milestones, membership status',
    domain: 'Clients & Retention',
    description:
      'One row per client who has ever checked in: lifetime visits, last visit, visits in the last 30 days, current membership or pack and credits left.',
    whenToUse:
      'Top or loyal clients, lapsed clients, members who have not visited, unused credits. Filter on days_since_last_visit or total_reservations. A startDate/endDate range applies to last_visit_date.',
    grain: 'One row per client with at least one visit.',
    exampleQuestions: [
      'Who are our top returning clients?',
      "Which members haven't visited in 30 days?",
      'Who has credits left but has not been in for 3 months?',
    ],
    synonyms: [
      'top clients',
      'lapsed',
      'at-risk',
      'inactive',
      'win-back',
      'credits unused',
    ],
    coverageNotes: [
      'Lifetime visits from the reservations export over the studio history (ARKETA_HISTORY_START, else the oldest client record).',
      "visits_last_30_days counts from the studio's midnight 30 days ago. monthly_avg_6mo is the visits in the 6 calendar months before that, divided by 6. fall_off_rate_percent is (visits_last_30_days - monthly_avg_6mo) / monthly_avg_6mo as a ratio (-0.5 means half the usual), as in Arketa; null with no visits in those 6 months.",
      "last_visit_type and location_name are the last visit's reservation type and location. offering_id is the client's active membership offering (null without one); current_offering is their latest pack or membership. email is accepted as an alias of client_email. original_milestone and last_visit_location_type are not in the Partner API.",
      VISIT_RULE,
    ],
    fieldAliases: { email: 'client_email' },
    dateField: 'last_visit_date',
    filters: [
      ts('last_visit_date'),
      str('client_id'),
      num('days_since_last_visit'),
      num('total_reservations'),
      num('milestone'),
      num('visits_last_30_days'),
      num('monthly_avg_6mo'),
      num('fall_off_rate_percent'),
      str('last_visit_type'),
      str('location_id'),
      str('offering_id'),
      num('credits_remaining'),
      str('subscription_status'),
      str('offering_type'),
      str('current_offering'),
    ],
    aggregateFields: [
      { name: 'total_reservations', label: 'Total Visits' },
      { name: 'credits_remaining', label: 'Credits Remaining' },
    ],
    segmentFields: [
      { name: 'current_offering', label: 'Current Pricing Option' },
      { name: 'subscription_status', label: 'Subscription Status' },
    ],
    sources: ['GET /reservations', 'GET /purchases', 'GET /clients'],
    load: async ({ ctx }) => {
      const now = new Date();
      const tz = ctx.timezone;
      const start = await historyStart();
      const [history, purchases, index] = await Promise.all([
        visitHistory(start, now, 'lifetime'),
        purchaseRows(ctx, false),
        clientIndex(),
      ]);
      const current = currentPurchaseByClient(purchases.rows);
      const membership = activeSubscriptionByClient(purchases.rows);
      const byClient = new Map<string, HistoryVisit[]>();
      for (const v of history.visits) {
        const list = byClient.get(v.client_id);
        if (list) list.push(v);
        else byClient.set(v.client_id, [v]);
      }
      const locationIds = new Map(
        [...ctx.locationNames].map(([id, name]) => [name, id]),
      );
      // As in Arketa: the last 30 days start at the studio's midnight 30 days
      // ago, and the monthly average covers the 6 calendar months before that.
      const monthStartDay = localDate(
        new Date(now.getTime() - 30 * DAY_MS),
        tz,
      );
      const monthStart = localMidnightUtc(monthStartDay, tz).getTime();
      const sixMonthsStart = localMidnightUtc(
        addMonths(monthStartDay, -6),
        tz,
      ).getTime();
      const rows = [...byClient.entries()].map(([clientId, visits]) => {
        const lastVisit = visits.reduce((a, b) =>
          b.class_time > a.class_time ? b : a,
        );
        const last = lastVisit.class_time;
        const times = visits.map((v) => v.class_time.getTime());
        const recent = times.filter((t) => t >= monthStart).length;
        const monthlyAvg = roundMoney(
          times.filter((t) => t >= sixMonthsStart && t < monthStart).length / 6,
          2,
        );
        const client = index.clients.get(clientId);
        const purchase = current.get(clientId);
        return {
          client_id: clientId,
          client_name: client ? clientName(client) : null,
          client_email: client?.email ?? null,
          total_reservations: visits.length,
          // Arketa's milestone: the lifetime visit count as of the last visit.
          milestone: lastVisit.milestone ?? visits.length,
          visits_last_30_days: recent,
          monthly_avg_6mo: monthlyAvg,
          // A ratio despite the name, as in Arketa: -0.5 is half the usual.
          fall_off_rate_percent: monthlyAvg
            ? roundMoney((recent - monthlyAvg) / monthlyAvg, 2)
            : null,
          last_visit_date: last.toISOString(),
          last_visit_local: localDate(last, tz),
          last_visit_type: lastVisit.reservation_type,
          location_id: lastVisit.location_name
            ? (locationIds.get(lastVisit.location_name) ?? null)
            : null,
          location_name: lastVisit.location_name,
          days_since_last_visit: Math.floor(
            (now.getTime() - last.getTime()) / DAY_MS,
          ),
          offering_id: membership.get(clientId)?.['offering_id'] ?? null,
          current_offering: purchase?.['product_name'] ?? null,
          offering_type: purchase?.['offering_type'] ?? null,
          subscription_status: purchase?.['subscription_status'] ?? null,
          credits_remaining: purchase?.['credits_remaining'] ?? null,
          expiration_date: purchase?.['end_date'] ?? null,
        };
      });
      rows.sort((a, b) => b.last_visit_date.localeCompare(a.last_visit_date));
      return {
        rows,
        truncated: history.truncated || purchases.truncated || index.truncated,
        notes: [],
      };
    },
  },
  {
    id: 'clientVisitAverages',
    title: 'Client visit averages',
    domain: 'Clients & Retention',
    description:
      'Per client: visits in the range and the average per week or month, split into group classes and appointments.',
    whenToUse:
      'How often each client visits, or the studio-wide average (read aggregates).',
    grain:
      'One row per client with a booking in the range (clients who only canceled or no-showed have 0 visits).',
    exampleQuestions: [
      'Average visits per client per week',
      'Who comes most often?',
    ],
    synonyms: ['visit frequency', 'engagement', 'average attendance'],
    coverageNotes: [
      'periods_count is the number of calendar weeks (Monday start) or months the range touches, as in Arketa. min_start_time and max_start_time are the studio-local days of the first and last visit in the range. Gym check-ins and on-demand views (total_gym_check_ins, total_on_demand and their averages) are not in the Partner API.',
      VISIT_RULE,
    ],
    dateField: 'last_visit_in_range',
    defaultDays: 90,
    maxDays: 366,
    filters: [
      str('client_id'),
      num('total_group_classes'),
      num('avg_group_classes_per_period'),
      num('total_visits'),
      num('avg_visits_per_period'),
    ],
    aggregateFields: [
      { name: 'total_visits', label: 'Visits' },
      { name: 'avg_visits_per_period', label: 'Average per Period' },
    ],
    segmentFields: [],
    parameters: [
      {
        name: 'interval',
        description: 'Period to average over.',
        allowedValues: ['week', 'month'],
        default: 'week',
      },
    ],
    sources: ['GET /reservations', 'GET /clients'],
    load: async ({ range, ctx, params }) => {
      const interval = params['interval'] === 'month' ? 'month' : 'week';
      const [history, booked, index] = await Promise.all([
        visitHistory(range.from, range.to),
        bookingHistory(range.from, range.to),
        clientIndex(),
      ]);
      const periods = new Set<string>();
      for (
        let d = localDate(range.from, ctx.timezone);
        d < localDate(range.to, ctx.timezone);
        d = addDays(d, 1)
      ) {
        periods.add(periodKey(d, interval));
      }
      const count = Math.max(periods.size, 1);
      // Everyone with a booking in the range gets a row, as in Arketa; only
      // visits are counted.
      const byClient = new Map<string, typeof history.visits>();
      for (const b of booked.bookings) {
        if (b.client_id && !byClient.has(b.client_id))
          byClient.set(b.client_id, []);
      }
      for (const v of history.visits) {
        byClient.set(v.client_id, [...(byClient.get(v.client_id) ?? []), v]);
      }
      const bookedTimes = new Map<string, number[]>();
      for (const b of booked.bookings) {
        if (!b.client_id || !b.class_time) continue;
        bookedTimes.set(b.client_id, [
          ...(bookedTimes.get(b.client_id) ?? []),
          Date.parse(b.class_time),
        ]);
      }
      const rows = [...byClient.entries()].map(([clientId, visits]) => {
        const client = index.clients.get(clientId);
        const appointments = visits.filter((v) =>
          /appoint/i.test(v.experience_type ?? ''),
        ).length;
        const classes = visits.length - appointments;
        const times = visits.length
          ? visits.map((v) => v.class_time.getTime())
          : (bookedTimes.get(clientId) ?? [range.from.getTime()]);
        return {
          client_id: clientId,
          client_name: client ? clientName(client) : null,
          client_email: client?.email ?? null,
          average_unit: interval,
          periods_count: count,
          first_visit_in_range: new Date(Math.min(...times)).toISOString(),
          last_visit_in_range: new Date(Math.max(...times)).toISOString(),
          // Arketa's min/max_start_time: the studio-local days of the first
          // and last visit, at midnight.
          min_start_time: visits.length
            ? localDayStart(new Date(Math.min(...times)), ctx.timezone)
            : null,
          max_start_time: visits.length
            ? localDayStart(new Date(Math.max(...times)), ctx.timezone)
            : null,
          total_visits: visits.length,
          avg_visits_per_period: roundMoney(visits.length / count, 2),
          total_group_classes: classes,
          avg_group_classes_per_period: roundMoney(classes / count, 2),
          total_appointments: appointments,
          avg_appointments_per_period: roundMoney(appointments / count, 2),
        };
      });
      rows.sort((a, b) => b.total_visits - a.total_visits);
      return {
        rows,
        truncated: history.truncated || booked.truncated || index.truncated,
        notes: [],
      };
    },
  },
  {
    id: 'clientRetentionByVisit',
    title: 'Retention by visit number',
    domain: 'Clients & Retention',
    description:
      'For each month, clients whose first visit fell in it, and how many came back for a second and third visit.',
    whenToUse:
      'Where new clients drop off in their first visits, month by month.',
    grain: 'One row per first-visit month.',
    exampleQuestions: ['What % of clients return for a 2nd visit?'],
    synonyms: ['return rate', 'visit drop-off', 'early retention'],
    coverageNotes: [
      "First, second and third visits are checked-in bookings with Arketa's visit milestone 1, 2 and 3, counted up to today. second_visit_retention is second/first; third_visit_retention is third/second, as in Arketa.",
    ],
    dateField: 'first_visit_date',
    defaultDays: 90,
    maxDays: 731,
    filters: [num('first_visits', true), num('second_visits', true)],
    aggregateFields: [
      { name: 'first_visits', label: 'First Visits' },
      { name: 'second_visits', label: 'Second Visits' },
      { name: 'third_visits', label: 'Third Visits' },
    ],
    derivedTotals: (t) => ({
      second_visit_retention: t['first_visits']
        ? roundMoney(t['second_visits']! / t['first_visits'], 4)
        : 0,
      third_visit_retention: t['second_visits']
        ? roundMoney(t['third_visits']! / t['second_visits'], 4)
        : 0,
    }),
    segmentFields: [],
    sources: ['GET /reservations'],
    load: async ({ range, ctx }) => {
      const now = new Date();
      const { bookings, truncated } = await bookingHistory(
        range.from,
        now,
        'lifetime',
      );
      const milestones = new Map<
        string,
        { first?: Date; reached: Set<number> }
      >();
      for (const r of bookings) {
        if (!r.client_id || rosterStatus(r) !== 'checkedIn') continue;
        const m = r.milestone;
        if (m !== 1 && m !== 2 && m !== 3) continue;
        const entry = milestones.get(r.client_id) ?? {
          reached: new Set<number>(),
        };
        entry.reached.add(m);
        if (m === 1) entry.first = new Date(r.class_time!);
        milestones.set(r.client_id, entry);
      }
      const rows: Row[] = [];
      for (const [clientId, entry] of milestones) {
        if (!entry.first) continue;
        rows.push({
          client_id: clientId,
          first_visit_date: entry.first.toISOString(),
          first_visit_month: periodKey(
            localDate(entry.first, ctx.timezone),
            'month',
          ),
          second: entry.reached.has(2),
          third: entry.reached.has(3),
        });
      }
      return { rows, truncated, notes: [] };
    },
    transform: (rows) =>
      groupRows(rows, ['first_visit_month'], (group) => {
        const first = group.length;
        const second = group.filter((r) => r['second']).length;
        const third = group.filter((r) => r['third']).length;
        return {
          first_visits: first,
          second_visits: second,
          third_visits: third,
          second_visit_retention: first ? roundMoney(second / first, 4) : 0,
          third_visit_retention: second ? roundMoney(third / second, 4) : 0,
        };
      }).sort((a, b) =>
        String(b['first_visit_month']).localeCompare(
          String(a['first_visit_month']),
        ),
      ),
  },
  {
    id: 'clientLifecycleStages',
    title: 'Client lifecycle stages',
    domain: 'Clients & Retention',
    description: 'Clients grouped by lifecycle stage.',
    whenToUse: 'The spread of clients across lifecycle stages.',
    grain: 'One row per lifecycle stage.',
    exampleQuestions: ['Lifecycle stage breakdown'],
    synonyms: ['lifecycle', 'funnel stage', 'client stage'],
    coverageNotes: [
      'Stage names come from an undocumented Partner API field; a stage without a name shows its id only.',
    ],
    filters: [
      str('lifecycle_stage_id'),
      str('lifecycle_stage'),
      num('clients', true),
    ],
    aggregateFields: [{ name: 'clients', label: 'Clients' }],
    segmentFields: [],
    sources: ['GET /clients'],
    load: async ({ ctx }) => {
      const set = await clientRows(ctx);
      return { ...set, rows: set.rows.filter((r) => !r['removed']) };
    },
    transform: (rows) =>
      groupRows(rows, ['lifecycle_stage_id', 'lifecycle_stage'], (group) => ({
        clients: group.length,
      })).sort((a, b) => (b['clients'] as number) - (a['clients'] as number)),
  },
  {
    id: 'clientSources',
    title: 'Client sources',
    domain: 'Clients & Retention',
    description:
      'Clients created in the range and how each signed up (online widget, app, ClassPass, guest booking, waiver, added by staff, ...), with their first payment and first membership.',
    whenToUse:
      'Where new clients come from: read aggregates.bySegment.source for counts per source. A startDate/endDate range applies to client creation date.',
    grain: 'One row per client, as in Arketa.',
    exampleQuestions: [
      'Where are my clients coming from?',
      'Which source brings the most clients?',
    ],
    synonyms: ['acquisition source', 'lead source', 'signup channel'],
    coverageNotes: [
      "source is the label for the client record's created_source (an undocumented Partner API field, kept as created_source); clients without one have null. The Partner API has no referrer, so clients added by staff are 'Added by staff' where Arketa can show a traffic source. For referral rewards, use referrals.",
      "first_payment_date is the client's first successful payment ($0 ones included) and first_subscription_date the start of their first membership, as in Arketa. location_id is the location of that first payment, since client records carry none. email is accepted as an alias of client_email.",
    ],
    fieldAliases: { email: 'client_email' },
    dateField: 'client_creation_date',
    maxDays: 3660,
    filters: [
      ts('client_creation_date'),
      ts('first_payment_date'),
      ts('first_subscription_date'),
      str('client_id'),
      str('source'),
      str('created_source'),
      str('location_id'),
    ],
    aggregateFields: [],
    segmentFields: [{ name: 'source', label: 'Source' }],
    sources: ['GET /clients', 'GET /payments', 'GET /purchases'],
    load: async ({ ctx }) => {
      const now = new Date();
      const [clients, payments, purchases] = await Promise.all([
        allClients(),
        historyStart().then((from) => paymentsBetween(from, now)),
        purchaseRows(ctx, false),
      ]);
      const firstPayment = new Map<
        string,
        { at: string; location: string | null }
      >();
      for (const p of payments.records) {
        const id = p.client?.id;
        if (!id || !p.created_at || !isSuccessfulPayment(p.status)) continue;
        const seen = firstPayment.get(id);
        if (!seen || p.created_at < seen.at) {
          firstPayment.set(id, {
            at: p.created_at,
            location: p.location_name ?? null,
          });
        }
      }
      const firstSubscription = new Map<string, string>();
      for (const p of purchases.rows) {
        const id = p['client_id'] as string | null;
        const started = p['purchase_date'] as string | null;
        if (!id || !started) continue;
        if (!isSubscriptionType(p['offering_type'] as string | null)) continue;
        const seen = firstSubscription.get(id);
        if (!seen || started < seen) firstSubscription.set(id, started);
      }
      const locationIds = new Map(
        [...ctx.locationNames].map(([id, name]) => [name, id]),
      );
      return {
        rows: clients.records
          .filter((c) => !c.removed)
          .map((c) => {
            const payment = firstPayment.get(c.id);
            return {
              client_id: c.id,
              client_name: clientName(c),
              first_name: c.first_name ?? null,
              last_name: c.last_name ?? null,
              client_email: c.email ?? null,
              phone_number: c.phone ?? c.phone_number ?? null,
              source: sourceLabel(c.created_source),
              created_source: c.created_source ?? null,
              client_creation_date: c.created_at ?? null,
              location_id: payment?.location
                ? (locationIds.get(payment.location) ?? null)
                : null,
              first_payment_date: payment?.at ?? null,
              first_subscription_date: firstSubscription.get(c.id) ?? null,
              ...clientTagFields(c, ctx),
            };
          })
          .sort((a, b) =>
            String(a.client_creation_date).localeCompare(
              String(b.client_creation_date),
            ),
          ),
        truncated:
          clients.truncated || payments.truncated || purchases.truncated,
        notes: [],
      };
    },
  },
  {
    id: 'referrals',
    title: 'Referrals',
    domain: 'Clients & Retention',
    description: 'Referral rewards: who referred whom, and when.',
    whenToUse: 'Referral activity in a period, and top referrers.',
    grain: 'One row per referral.',
    exampleQuestions: ['Who referred the most clients this year?'],
    synonyms: ['referrals', 'word of mouth'],
    coverageNotes: [
      "Not in Arketa's catalog; comes from the Partner API referrals list.",
    ],
    dateField: 'referral_date',
    defaultDays: 90,
    maxDays: 366,
    filters: [
      ts('referral_date'),
      str('referring_user_id'),
      str('referred_user_id'),
    ],
    aggregateFields: [],
    segmentFields: [{ name: 'referring_name', label: 'Referrer' }],
    sources: ['GET /referrals', 'GET /clients'],
    load: async ({ range }) => {
      const [{ records, truncated }, index] = await Promise.all([
        referralsBetween(range.from, range.to),
        clientIndex(),
      ]);
      const name = (id: string | null | undefined) => {
        const c = id ? index.clients.get(id) : undefined;
        return c ? clientName(c) : null;
      };
      return {
        rows: records.map((r) => ({
          referral_id: r.id,
          referral_date: r.referral_date ?? null,
          referring_user_id: r.referring_user_id ?? null,
          referring_name: name(r.referring_user_id),
          referred_user_id: r.referred_user_id ?? null,
          referred_name: name(r.referred_user_id),
        })),
        truncated,
        notes: [],
      };
    },
  },
];

// ---------------------------------------------------------------------------
// Packages
// ---------------------------------------------------------------------------

const packageReports: ReportDefinition[] = [
  {
    id: 'expiredPackages',
    title: 'Expired packages',
    domain: 'Pricing, Packages & Credits',
    description:
      'Packs that expired or were used up, with credits left and why they ended.',
    whenToUse:
      'Clients who let credits expire (win-back opportunity): filter expiration_reason = expired and remaining > 0.',
    grain: 'One row per ended pack.',
    exampleQuestions: ['Which clients let packages expire?'],
    synonyms: ['expired credits', 'unused packs', 'used up packs'],
    coverageNotes: [
      'Packs that expired (expiration_reason expired) or have no credits left (used), as in Arketa. Guest passes, unlimited passes and offerings sold as bundles are left out. price is the pack price where the Partner API gives one.',
    ],
    dateField: 'expiration_date',
    filters: [
      ts('expiration_date'),
      str('client_id'),
      str('offering_name'),
      str('expiration_reason'),
      num('remaining'),
    ],
    aggregateFields: [
      { name: 'remaining', label: 'Credits Left' },
      { name: 'price', label: 'Price', isCurrency: true },
    ],
    segmentFields: [
      { name: 'offering_name', label: 'Package' },
      { name: 'expiration_reason', label: 'Reason' },
    ],
    sources: ['GET /purchases', 'GET /clients', 'GET /payments'],
    load: async ({ ctx }) => {
      const [set, payments] = await Promise.all([
        purchaseRows(ctx),
        historyStart().then((from) => paymentsBetween(from, new Date())),
      ]);
      // Offerings sold as bundles (a drop-in plus a rental, say) are not packages in Arketa's report.
      const bundles = new Set<string>();
      for (const p of payments.records) {
        if (
          !p.normalized_category?.includes('bundle') ||
          p.normalized_category.includes('classPack')
        )
          continue;
        for (const n of p.offering_name ?? []) bundles.add(n);
      }
      const rows = set.rows.flatMap((r): Row[] => {
        if (/sub|member/i.test(String(r['offering_type']))) return [];
        if (bundles.has(String(r['product_name']))) return [];
        if (isGuestPass(r['product_name'] as string) || r['unlimited_credits'])
          return [];
        const expired = String(r['subscription_status']) === 'expired';
        // Unknown credits count as used once the pack has expired, or right away
        // on a pack that never expires (as Arketa does); an active dated pack
        // with unknown credits is left out.
        const neverExpires = !r['end_date'] || String(r['end_date']) > '2100';
        if (r['credits_remaining'] === null && !expired && !neverExpires)
          return [];
        const remaining = Number(r['credits_remaining'] ?? 0);
        if (!expired && remaining > 0) return [];
        return [
          {
            purchase_id: r['purchase_id'],
            client_id: r['client_id'],
            client_name: r['client_name'],
            client_email: r['client_email'],
            offering_id: r['offering_id'],
            offering_name: r['product_name'],
            offering_type: r['offering_type'],
            price: r['price'],
            purchase_date: r['purchase_date'],
            expiration_date: r['end_date'],
            remaining,
            expiration_reason: remaining > 0 ? 'expired' : 'used',
          },
        ];
      });
      return { ...set, rows };
    },
  },
];

// ---------------------------------------------------------------------------
// Intro offers (recognized by name: the Partner API does not flag them)
// ---------------------------------------------------------------------------

const INTRO_NOTE =
  'Intro offers are purchases whose name looks like one (intro, first-timer, new student, trial, "21 Days for $49"); the Partner API does not flag them. Converted means the client later bought a membership or pack that is not an intro offer or guest pass.';

/** How far from an intro purchase its charge may be. */
const INTRO_CHARGE_WINDOW_MS = 10 * 60_000;

async function introRows(ctx: StudioContext): Promise<RowSet> {
  const now = new Date();
  const [purchases, start] = await Promise.all([
    purchaseRows(ctx),
    historyStart(),
  ]);
  const intros = purchases.rows.filter((r) =>
    isIntroOffer(r['product_name'] as string),
  );
  // The charge for each intro offer: the client's payment closest to the
  // purchase, within a few minutes of it. Payments carry the offering's
  // current name, not the purchase's, so they are matched by time.
  const payments = await paymentsBetween(start, now);
  const chargesByClient = new Map<string, typeof payments.records>();
  for (const p of payments.records) {
    const id = p.client?.id;
    if (!id || !p.created_at) continue;
    chargesByClient.set(id, [...(chargesByClient.get(id) ?? []), p]);
  }
  const chargeFor = (clientId: unknown, at: string) => {
    const target = Date.parse(at);
    if (Number.isNaN(target)) return undefined;
    const gap = (p: { created_at?: string | null | undefined }) =>
      Math.abs(Date.parse(p.created_at!) - target);
    return (chargesByClient.get(clientId as string) ?? [])
      .filter((p) => gap(p) <= INTRO_CHARGE_WINDOW_MS)
      .sort((a, b) => gap(a) - gap(b))[0];
  };
  const locationIds = new Map(
    [...ctx.locationNames].map(([id, name]) => [name, id]),
  );
  const { bookings, truncated } = await bookingHistory(start, now, 'lifetime');
  const bookingsByPurchase = new Map<string, number>();
  for (const b of bookings) {
    if (b.purchase_id && rosterStatus(b) === 'checkedIn') {
      bookingsByPurchase.set(
        b.purchase_id,
        (bookingsByPurchase.get(b.purchase_id) ?? 0) + 1,
      );
    }
  }
  const laterPaid = (clientId: unknown, after: string) =>
    purchases.rows
      .filter(
        (p) =>
          p['client_id'] === clientId &&
          String(p['purchase_date'] ?? '') > after &&
          !isIntroOffer(p['product_name'] as string) &&
          !isGuestPass(p['product_name'] as string) &&
          Number(p['price'] ?? 1) > 0,
      )
      .sort((a, b) =>
        String(a['purchase_date']).localeCompare(String(b['purchase_date'])),
      )[0];
  const rows = intros.map((r) => {
    const started = String(r['purchase_date'] ?? '');
    const next = laterPaid(r['client_id'], started);
    const charge = chargeFor(r['client_id'], started);
    const end = r['end_date'] as string | null;
    return {
      purchase_id: r['purchase_id'],
      client_id: r['client_id'],
      client_name: r['client_name'],
      client_email: r['client_email'],
      offering_id: r['offering_id'],
      offering_name: r['product_name'],
      amount: r['price'],
      currency: ctx.currency,
      created_at: r['purchase_date'],
      activation_date: r['purchase_date'],
      payment_status: charge?.status ?? null,
      location_id: charge?.location_name
        ? (locationIds.get(charge.location_name) ?? null)
        : null,
      created_month: started
        ? periodKey(localDate(new Date(started), ctx.timezone), 'month')
        : null,
      expires_at: end,
      is_in_intro_offer: Boolean(
        end &&
        new Date(end) > now &&
        /active/.test(String(r['subscription_status'])),
      ),
      total_booking_count:
        bookingsByPurchase.get(r['purchase_id'] as string) ?? 0,
      intro_offer_converted: Boolean(next),
      intro_offer_converted_to: next?.['product_name'] ?? null,
    };
  });
  return { rows, truncated: purchases.truncated || truncated, notes: [] };
}

const introFilters = [
  ts('created_at'),
  str('client_id'),
  str('offering_name'),
  bool('intro_offer_converted'),
  bool('is_in_intro_offer'),
  num('total_booking_count'),
  str('payment_status'),
  str('location_id'),
];

const introReports: ReportDefinition[] = [
  {
    id: 'introOffersAll',
    title: 'Intro offer sales',
    domain: 'Intro Offers',
    description:
      'Intro-offer purchases with bookings made on them and whether the client converted.',
    whenToUse:
      'Intro offer volume, who is still in an intro offer, and who converted.',
    grain: 'One row per intro-offer purchase.',
    exampleQuestions: [
      'How many intro offers did we sell last month?',
      'Who is in an intro offer now?',
    ],
    synonyms: ['intro offers', 'new student special', 'trial'],
    coverageNotes: [
      INTRO_NOTE,
      "total_booking_count counts bookings over the offer's real length (21 days for a 21-day offer); Arketa counts a 7-day window, so it is higher here, and Arketa's expires_at is 7 days after purchase where this is the purchase's own end date.",
      "activation_date is the purchase date (Arketa's matched it in testing). payment_status and location_id come from the client's charge within 10 minutes of the purchase; null for free offers. other_purchases, is_conversion_eligible and total_percent_converted are not in the Partner API: use introOfferConversion's percent_converted.",
    ],
    dateField: 'created_at',
    defaultDays: 30,
    maxDays: 731,
    filters: introFilters,
    aggregateFields: [
      { name: 'amount', label: 'Amount', isCurrency: true },
      { name: 'total_booking_count', label: 'Bookings' },
      { name: 'intro_offer_converted', label: 'Converted' },
    ],
    segmentFields: [
      { name: 'offering_name', label: 'Intro Offer' },
      { name: 'intro_offer_converted', label: 'Converted' },
    ],
    sources: ['GET /purchases', 'GET /reservations', 'GET /clients'],
    load: ({ ctx }) => introRows(ctx),
  },
  {
    id: 'introOfferConversion',
    title: 'Intro offer conversion',
    domain: 'Intro Offers',
    description:
      'Per intro offer: units sold, sales and how many clients converted to a membership or pack.',
    whenToUse:
      'Intro conversion rate by offer. For the clients behind it, use introOffersAll.',
    grain: 'One row per intro offer (pricing option) sold in the range.',
    exampleQuestions: ['What is our intro offer conversion rate?'],
    synonyms: ['conversion', 'intro conversion', 'trial conversion'],
    coverageNotes: [
      INTRO_NOTE,
      'Recent sales convert further as clients finish their intro offer. percent_converted is a percentage (0 to 100). intro_offer_purchase_date is accepted as an alias of created_at.',
    ],
    fieldAliases: { intro_offer_purchase_date: 'created_at' },
    dateField: 'created_at',
    defaultDays: 365,
    maxDays: 1095,
    filters: [
      ...introFilters,
      str('offering_id'),
      num('total_sales', true),
      num('units_sold', true),
      num('converted', true),
      num('percent_converted', true),
    ],
    aggregateFields: [
      { name: 'total_sales', label: 'Total Sales', isCurrency: true },
      { name: 'units_sold', label: 'Units Sold' },
      { name: 'converted', label: 'Converted' },
    ],
    segmentFields: [{ name: 'offering_name', label: 'Pricing Option' }],
    sources: ['GET /purchases', 'GET /reservations', 'GET /payments'],
    load: ({ ctx }) => introRows(ctx),
    transform: (rows, { ctx }) =>
      groupRows(rows, ['offering_id', 'offering_name'], (group) => {
        const converted = group.filter(
          (r) => r['intro_offer_converted'],
        ).length;
        return {
          currency: ctx.currency,
          total_sales: roundMoney(
            group.reduce((sum, r) => sum + Number(r['amount'] ?? 0), 0),
          ),
          units_sold: group.length,
          converted,
          percent_converted: roundMoney((converted / group.length) * 100, 1),
        };
      }).sort(
        (a, b) => (b['units_sold'] as number) - (a['units_sold'] as number),
      ),
  },
];

export const reports: ReportDefinition[] = [
  ...salesReports,
  ...reservationReports,
  ...subscriptionReports,
  ...clientReports,
  ...packageReports,
  ...introReports,
];

/** Arketa reports the Partner API has no data for. */
export const unavailableReports: UnavailableReport[] = [
  {
    id: 'salesByClass',
    title: 'Sales by class',
    domain: 'Sales & Payments',
    description: 'Revenue per class.',
    reason: 'Payments are not linked to classes in the Partner API.',
    alternative: 'reservationsAttendance for bookings per class',
  },
  {
    id: 'projections',
    title: 'Revenue projections',
    domain: 'Sales & Payments',
    description: 'Projected future revenue.',
    reason: 'Billing schedules and plan prices are not in the Partner API.',
    alternative: 'subscriptionsRenewals with a future range, times list price',
  },
  {
    id: 'classCheckIns',
    title: 'Gym check-ins',
    domain: 'Reservations & Attendance',
    description: 'Gym / open-floor check-ins.',
    reason: 'Facility check-ins are not in the Partner API.',
  },
  {
    id: 'subscriptionsPayments',
    title: 'Subscription payments',
    domain: 'Memberships & Subscriptions',
    description: 'Recurring payments tied to memberships.',
    reason: 'Payments are not linked to memberships in the Partner API.',
  },
  {
    id: 'subscriptionMrrByMonth',
    title: 'MRR by month',
    domain: 'Memberships & Subscriptions',
    description: 'Monthly recurring revenue and its movement.',
    reason: 'Billing cadence and history are not in the Partner API.',
    alternative:
      'subscriptionsActive: the sum of price is recurring revenue per billing period at listed prices',
  },
  {
    id: 'subscriptionMrrByOfferingByMonth',
    title: 'MRR by plan',
    domain: 'Memberships & Subscriptions',
    description: 'MRR per membership plan.',
    reason: 'Billing amounts are not in the Partner API.',
    alternative: 'subscriptionsActive grouped by product_name',
  },
  {
    id: 'retention',
    title: 'Retention',
    domain: 'Clients & Retention',
    description: 'Cohort retention dataset.',
    reason: 'Arketa computes this internally.',
    alternative: 'clientRetentionByVisit or clientsLastVisit',
  },
  {
    id: 'creditBalances',
    title: 'Credit balances',
    domain: 'Pricing, Packages & Credits',
    description: 'Account credit liability.',
    reason: 'Account credit is not in the Partner API.',
  },
  {
    id: 'salesGiftCardsPromos',
    title: 'Gift card balances',
    domain: 'Gift Cards',
    description: 'Gift card liability.',
    reason: 'Gift cards are not in the Partner API.',
  },
  {
    id: 'redemptionsGiftCards',
    title: 'Gift card redemptions',
    domain: 'Gift Cards',
    description: 'Gift card redemptions.',
    reason: 'Gift cards are not in the Partner API.',
  },
];

export function findReport(id: string): ReportDefinition | undefined {
  return reports.find((r) => r.id === id);
}

// ---------------------------------------------------------------------------
// Catalog views
// ---------------------------------------------------------------------------

export function listReports() {
  const domains = new Map<string, Array<Record<string, unknown>>>();
  const add = (domain: string, entry: Record<string, unknown>) => {
    const list = domains.get(domain);
    if (list) list.push(entry);
    else domains.set(domain, [entry]);
  };
  for (const r of reports) {
    add(r.domain, {
      id: r.id,
      title: r.title,
      description: r.description,
      whenToUse: r.whenToUse,
      grain: r.grain,
      exampleQuestions: r.exampleQuestions,
      synonyms: r.synonyms,
    });
  }
  for (const r of unavailableReports) {
    add(r.domain, {
      id: r.id,
      title: r.title,
      description: r.description,
      available: false,
      reason: r.reason,
      ...(r.alternative ? { alternative: r.alternative } : {}),
    });
  }
  return {
    domains: [...domains.entries()].map(([domain, list]) => ({
      domain,
      reports: list,
    })),
    totalReports: reports.length,
    unavailableReports: unavailableReports.length,
  };
}

export function describeReport(id: string) {
  const report = findReport(id);
  if (!report) return undefined;
  return {
    report: report.id,
    title: report.title,
    description: report.description,
    domain: report.domain,
    grain: report.grain,
    whenToUse: report.whenToUse,
    exampleQuestions: report.exampleQuestions,
    synonyms: report.synonyms,
    dateField: report.dateField ?? null,
    defaultRangeDays: report.defaultDays ?? null,
    maxRangeDays: report.maxDays ?? null,
    filters: report.filters,
    ...(report.fieldAliases ? { fieldAliases: report.fieldAliases } : {}),
    aggregateFields: report.aggregateFields,
    segmentFields: report.segmentFields,
    parameters: report.parameters ?? [],
    coverageNotes: report.coverageNotes,
    sources: report.sources.map((s) => `Arketa Partner API ${s}`),
  };
}

export function unavailableReportError(id: string): string {
  const missing = unavailableReports.find((r) => r.id === id);
  if (missing) {
    return `Report '${id}' (${missing.title}) is not available from the Arketa Partner API: ${missing.reason}${missing.alternative ? ` Closest alternative: ${missing.alternative}.` : ''}`;
  }
  return `Unknown report '${id}'. Available reports: ${reports.map((r) => r.id).join(', ')}.`;
}

// ---------------------------------------------------------------------------
// run_report
// ---------------------------------------------------------------------------

export interface RunReportArgs {
  report: string;
  startDate?: string | undefined;
  endDate?: string | undefined;
  dateField?: string | undefined;
  filters?: ReportFilter[] | undefined;
  fields?: string[] | undefined;
  limit?: number | undefined;
  parameters?:
    Array<{ name: string; value: string | number | boolean }> | undefined;
}

const DEFAULT_ROW_LIMIT = 50;
/** Rough cap on returned row JSON, so a result fits a model's context. */
const MAX_ROWS_CHARS = 120_000;

/** A UTC ISO timestamp, as the Partner API writes them. */
const UTC_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]00:?00)$/;

/**
 * Writes a row's UTC timestamps in the studio timezone with its offset, as
 * Arketa's reports do (2026-11-01T09:00:00-05:00). Filters and ranges have
 * already been applied; the instants are unchanged.
 */
export function localizeTimes(row: Row, tz: string): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] =
      typeof value === 'string' && UTC_ISO.test(value)
        ? isoLocal(new Date(value), tz)
        : value;
  }
  return out;
}

function toTime(value: unknown, tz: string): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return localMidnightUtc(s, tz).getTime();
  const t = new Date(s).getTime();
  return Number.isNaN(t) ? undefined : t;
}

function compare(a: number, op: Operator, b: number): boolean {
  switch (op) {
    case '=':
      return a === b;
    case '>':
      return a > b;
    case '<':
      return a < b;
    case '>=':
      return a >= b;
    case '<=':
      return a <= b;
    default:
      return false;
  }
}

export function matchesFilter(
  row: Row,
  filter: ReportFilter,
  def: FieldDef | undefined,
  tz: string,
): boolean {
  if (def?.matchAlso && matchesValue(row[def.matchAlso], filter, def, tz)) {
    return true;
  }
  return matchesValue(row[filter.field], filter, def, tz);
}

function matchesValue(
  actual: unknown,
  filter: ReportFilter,
  def: FieldDef | undefined,
  tz: string,
): boolean {
  const wanted = filter.value;
  if (filter.operator === 'in' || Array.isArray(wanted)) {
    const set = (Array.isArray(wanted) ? wanted : [wanted]).map(String);
    if (Array.isArray(actual))
      return actual.some((v) => set.includes(String(v)));
    return (
      actual !== null && actual !== undefined && set.includes(String(actual))
    );
  }
  if (def?.type === 'timestamp') {
    const a = toTime(actual, tz);
    const b = toTime(wanted, tz);
    if (a === undefined || b === undefined) return false;
    if (filter.operator === '=' && /^\d{4}-\d{2}-\d{2}$/.test(String(wanted))) {
      // A bare date matches the whole local day.
      return a >= b && a < toTime(addDays(String(wanted), 1), tz)!;
    }
    return compare(a, filter.operator, b);
  }
  if (typeof wanted === 'number' || def?.type === 'number') {
    const a = Number(actual);
    if (actual === null || actual === undefined || Number.isNaN(a))
      return false;
    return compare(a, filter.operator, Number(wanted));
  }
  if (typeof wanted === 'boolean' || def?.type === 'boolean') {
    return Boolean(actual) === (wanted === true || wanted === 'true');
  }
  if (Array.isArray(actual)) return actual.map(String).includes(String(wanted));
  return String(actual ?? '').toLowerCase() === String(wanted).toLowerCase();
}

function aggregate(rows: Row[], report: ReportDefinition) {
  const totals: Record<string, number> = {};
  const averages: Record<string, number> = {};
  for (const { name } of report.aggregateFields) {
    // Booleans count their true values (e.g. converted intro offers).
    const values = rows
      .map((r) => (typeof r[name] === 'boolean' ? Number(r[name]) : r[name]))
      .filter((v): v is number => typeof v === 'number');
    const sum = values.reduce((s, v) => s + v, 0);
    totals[name] = roundMoney(sum);
    if (values.length) averages[name] = roundMoney(sum / values.length);
  }
  Object.assign(totals, report.derivedTotals?.(totals));
  const firstNumeric = report.aggregateFields[0]?.name;
  const bySegment: Record<string, Array<Record<string, unknown>>> = {};
  for (const { name } of report.segmentFields) {
    const groups = new Map<string, { count: number; total: number }>();
    for (const row of rows) {
      const key = String(row[name] ?? '(none)');
      const g = groups.get(key) ?? { count: 0, total: 0 };
      g.count++;
      if (firstNumeric && typeof row[firstNumeric] === 'number') {
        g.total += row[firstNumeric] as number;
      }
      groups.set(key, g);
    }
    bySegment[name] = [...groups.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 25)
      .map(([value, g]) => ({
        value,
        count: g.count,
        ...(firstNumeric ? { [firstNumeric]: roundMoney(g.total) } : {}),
      }));
  }
  return { rowCount: rows.length, totals, averages, bySegment };
}

function capRows(rows: Row[]): { rows: Row[]; cappedForSize: boolean } {
  let size = 2;
  const kept: Row[] = [];
  for (const row of rows) {
    size += JSON.stringify(row).length + 1;
    if (size > MAX_ROWS_CHARS) return { rows: kept, cappedForSize: true };
    kept.push(row);
  }
  return { rows: kept, cappedForSize: false };
}

export async function runReport(args: RunReportArgs) {
  const report = findReport(args.report);
  if (!report) throw new Error(unavailableReportError(args.report));
  const ctx = await getStudioContext();
  const tz = ctx.timezone;

  const params: Record<string, string | number | boolean> = {};
  for (const p of report.parameters ?? []) params[p.name] = p.default;
  for (const p of args.parameters ?? []) {
    const def = report.parameters?.find((d) => d.name === p.name);
    if (!def) {
      throw new Error(
        `Report '${report.id}' has no parameter '${p.name}'. ${report.parameters?.length ? `Parameters: ${report.parameters.map((d) => d.name).join(', ')}.` : 'It takes no parameters.'}`,
      );
    }
    if (def.allowedValues && !def.allowedValues.includes(p.value as string)) {
      throw new Error(
        `Invalid ${p.name} '${p.value}'. Allowed: ${def.allowedValues.join(' | ')}.`,
      );
    }
    params[p.name] = p.value;
  }

  // Resolve the range. Snapshot reports load everything and only filter by
  // the range when one is given; event reports need a range to load.
  const today = localDate(new Date(), tz);
  const rangeGiven = Boolean(args.startDate || args.endDate);
  const defaultDays = report.defaultDays ?? 30;
  const startDate =
    args.startDate ??
    addDays(args.endDate?.slice(0, 10) ?? today, -(defaultDays - 1));
  const endDate = args.endDate ?? today;
  const range = resolveRange(startDate, endDate, tz);
  if (
    report.maxDays &&
    (range.to.getTime() - range.from.getTime()) / 86_400_000 >
      report.maxDays + 1
  ) {
    throw new Error(
      `Report '${report.id}' accepts at most ${report.maxDays} days; narrow startDate/endDate.`,
    );
  }

  const resolve = (field: string) =>
    report.filters.some((f) => f.field === field)
      ? field
      : (report.fieldAliases?.[field] ?? field);
  const askedDateField = args.dateField && resolve(args.dateField);
  const dateField = askedDateField ?? report.dateField;
  if (args.dateField) {
    const def = report.filters.find((f) => f.field === askedDateField);
    if (!def || def.type !== 'timestamp') {
      throw new Error(
        `dateField '${args.dateField}' is not a date field of '${report.id}'. Date fields: ${
          report.filters
            .filter((f) => f.type === 'timestamp')
            .map((f) => f.field)
            .join(', ') || 'none'
        }.`,
      );
    }
  }

  const loadArgs: LoadArgs = { ctx, range, rangeGiven, params };
  const loaded = await report.load(loadArgs);
  let rows = loaded.rows;

  // Event reports always apply a range (the default when none is given);
  // snapshot reports only when the caller gives one.
  const appliesRange =
    Boolean(dateField) && (rangeGiven || report.defaultDays !== undefined);
  if (appliesRange && dateField) {
    rows = rows.filter((r) => {
      const t = toTime(r[dateField], tz);
      return (
        t !== undefined && t >= range.from.getTime() && t < range.to.getTime()
      );
    });
  }

  const filterDefs = new Map(report.filters.map((f) => [f.field, f]));
  const filters = (args.filters ?? []).map((f) => ({
    ...f,
    field: resolve(f.field),
  }));
  for (const filter of filters) {
    if (!filterDefs.has(filter.field)) {
      throw new Error(
        `'${filter.field}' is not a filter of '${report.id}'. Filters: ${report.filters.map((f) => f.field).join(', ')}.`,
      );
    }
    const def = filterDefs.get(filter.field)!;
    if (!def.operators.includes(filter.operator)) {
      throw new Error(
        `Operator '${filter.operator}' is not valid for '${filter.field}'. Use ${def.operators.join(' ')}.`,
      );
    }
    if (def.allowedValues) {
      const allowed = def.allowedValues.map((v) => v.toLowerCase());
      const bad = (
        Array.isArray(filter.value) ? filter.value : [filter.value]
      ).filter((v) => !allowed.includes(String(v).toLowerCase()));
      if (bad.length) {
        throw new Error(
          `Invalid value ${bad.map((v) => `'${v}'`).join(', ')} for '${filter.field}' in '${report.id}'. Allowed: ${def.allowedValues.join(', ')}.${def.valueHint ? ` ${def.valueHint}` : ''}`,
        );
      }
    }
  }
  const rowFilters = filters.filter(
    (f) => !filterDefs.get(f.field)?.isAggregate,
  );
  const aggregateFilters = filters.filter(
    (f) => filterDefs.get(f.field)?.isAggregate,
  );
  rows = rows.filter((r) =>
    rowFilters.every((f) => matchesFilter(r, f, filterDefs.get(f.field), tz)),
  );
  if (report.transform) rows = report.transform(rows, loadArgs);
  rows = rows.filter((r) =>
    aggregateFilters.every((f) =>
      matchesFilter(r, f, filterDefs.get(f.field), tz),
    ),
  );

  const aggregates = aggregate(rows, report);

  let projected = rows;
  if (args.fields?.length) {
    const known = new Set(rows.flatMap((r) => Object.keys(r)));
    const source = (f: string) =>
      known.has(f) ? f : (report.fieldAliases?.[f] ?? f);
    const unknown = rows.length
      ? args.fields.filter((f) => !known.has(source(f)))
      : [];
    if (unknown.length) {
      throw new Error(
        `Unknown field(s) ${unknown.join(', ')} for '${report.id}'. Row fields: ${[...known].join(', ')}.`,
      );
    }
    projected = rows.map((r) =>
      Object.fromEntries(args.fields!.map((f) => [f, r[source(f)] ?? null])),
    );
  }
  const limit = Math.min(args.limit ?? DEFAULT_ROW_LIMIT, 2000);
  const { rows: returned, cappedForSize } = capRows(
    projected.slice(0, limit).map((r) => localizeTimes(r, tz)),
  );

  const notes = [...report.coverageNotes, ...loaded.notes];
  if (!rangeGiven && report.defaultDays !== undefined && report.dateField) {
    notes.push(
      `No range given: used the last ${defaultDays} days (${range.startDate} to ${range.endDate}).`,
    );
  }
  if (cappedForSize) {
    notes.push(
      `Returned ${returned.length} rows to fit the context window; pass fields and a smaller limit to see more of each row.`,
    );
  }
  const unavailableLists = Object.keys(ctx.unavailable);
  if (unavailableLists.length) {
    notes.push(
      `Names for ${unavailableLists.join(', ')} could not be loaded (check the key's scopes), so some name columns may be empty.`,
    );
  }

  return {
    report: report.id,
    title: report.title,
    range: appliesRange
      ? {
          startDate: range.startDate,
          endDate: range.endDate,
          dateField,
          timezone: tz,
        }
      : null,
    aggregates,
    rows: returned,
    returnedRows: returned.length,
    totalRows: rows.length,
    truncated: loaded.truncated,
    currency: ctx.currency,
    coverageNotes: notes,
    sources: report.sources.map((s) => `Arketa Partner API ${s}`),
  };
}
