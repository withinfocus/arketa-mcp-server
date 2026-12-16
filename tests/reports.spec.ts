import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { clearCache } from '../src/data.js';
import {
  describeReport,
  findReport,
  listReports,
  matchesFilter,
  reports,
  runReport,
  unavailableReportError,
  unavailableReports,
} from '../src/reports.js';
import { addDays, localDate } from '../src/time.js';
import {
  type Fixtures,
  TEST_TIMEZONE,
  buildFixtures,
  installMockApi,
} from './mock-arketa.js';

type Row = Record<string, unknown>;

const DAY = 86_400_000;
const today = () => localDate(new Date(), TEST_TIMEZONE);
/** Studio-local start date `days` before today, through today. */
const lastDays = (days: number) => ({
  startDate: addDays(today(), -days),
  endDate: today(),
});
const rowsOf = (result: { rows: unknown[] }) => result.rows as Row[];
const by = (rows: Row[], key: string) =>
  new Map(rows.map((r) => [String(r[key]), r]));

describe('Report catalog', () => {
  it('should have unique ids, with unavailable reports kept apart', () => {
    const ids = reports.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    unavailableReports.forEach((r) => expect(ids).not.toContain(r.id));
  });

  it('should give every report the fields describe_report needs', () => {
    reports.forEach((r) => {
      expect(r.title.length).toBeGreaterThan(0);
      expect(r.sources.length).toBeGreaterThan(0);
      if (r.dateField) {
        const def = r.filters.find((f) => f.field === r.dateField);
        // The date field is filterable, except computed range fields.
        if (def) expect(def.type).toBe('timestamp');
      }
    });
  });

  it('should list reports grouped by domain with unavailable ones marked', () => {
    const catalog = listReports();
    expect(catalog.totalReports).toBe(reports.length);
    expect(catalog.unavailableReports).toBe(unavailableReports.length);
    const all = catalog.domains.flatMap((d) => d.reports);
    expect(all).toHaveLength(reports.length + unavailableReports.length);
    const gift = all.find((r) => r['id'] === 'redemptionsGiftCards');
    expect(gift).toMatchObject({ available: false });
    const mrr = all.find((r) => r['id'] === 'subscriptionMrrByMonth');
    expect(mrr?.['alternative']).toContain('subscriptionsActive');
    expect(catalog.domains.map((d) => d.domain)).toContain('Sales & Payments');
  });

  it('should describe a report', () => {
    const description = describeReport('salesAll')!;
    expect(description).toMatchObject({
      report: 'salesAll',
      dateField: 'creation_date',
      defaultRangeDays: 30,
      maxRangeDays: 366,
      parameters: [],
    });
    expect(description.filters.map((f) => f.field)).toContain('status');
    expect(description.sources).toEqual(['Arketa Partner API GET /payments']);
    expect(describeReport('attendanceAnalysis')!.parameters[0]?.name).toBe(
      'pivotField',
    );
    expect(describeReport('nope')).toBeUndefined();
    expect(describeReport('salesAll')!.fieldAliases).toEqual({
      email: 'client_email',
    });
    expect(describeReport('reservationsAll')!).not.toHaveProperty(
      'fieldAliases',
    );
    expect(describeReport('clientsFirstVisit')!.fieldAliases).toEqual({
      name: 'client_name',
      email: 'client_email',
      creation_date: 'first_visit_date',
    });
    const status = describeReport('reservationsAll')!.filters.find(
      (f) => f.field === 'status',
    );
    expect(status?.allowedValues).toContain('No Show');
    expect(findReport('salesTips')?.id).toBe('salesTips');
  });

  it('should explain unavailable and unknown reports', () => {
    expect(unavailableReportError('salesByClass')).toBe(
      "Report 'salesByClass' (Sales by class) is not available from the Arketa Partner API: Payments are not linked to classes in the Partner API. Closest alternative: reservationsAttendance for bookings per class.",
    );
    expect(unavailableReportError('classCheckIns')).not.toContain(
      'alternative',
    );
    expect(unavailableReportError('madeUp')).toMatch(
      /^Unknown report 'madeUp'\. Available reports: salesAll, /,
    );
  });
});

describe('matchesFilter', () => {
  const tz = TEST_TIMEZONE;
  const ts = { field: 't', type: 'timestamp' as const, operators: [] };
  const num = { field: 'n', type: 'number' as const, operators: [] };
  const bool = { field: 'b', type: 'boolean' as const, operators: [] };
  const row = {
    t: '2026-01-15T20:00:00Z', // 15:00 on the 15th in New York
    n: 10,
    b: false,
    s: 'Power Flow',
    a: ['tip', 'retail'],
    empty: null,
  };

  it('should match a bare date against the whole local day', () => {
    expect(
      matchesFilter(
        row,
        { field: 't', operator: '=', value: '2026-01-15' },
        ts,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 't', operator: '=', value: '2026-01-16' },
        ts,
        tz,
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        row,
        { field: 't', operator: '<', value: '2026-01-16' },
        ts,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 't', operator: '>=', value: '2026-01-15T20:00:00Z' },
        ts,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 't', operator: '>', value: 'garbage' },
        ts,
        tz,
      ),
    ).toBe(false);
  });

  it('should compare numbers', () => {
    const f = (operator: '=' | '>' | '<' | '>=' | '<=', value: number) =>
      matchesFilter(row, { field: 'n', operator, value }, num, tz);
    expect(f('=', 10)).toBe(true);
    expect(f('>', 9)).toBe(true);
    expect(f('<', 10)).toBe(false);
    expect(f('>=', 10)).toBe(true);
    expect(f('<=', 9)).toBe(false);
    expect(
      matchesFilter(row, { field: 'empty', operator: '>', value: 0 }, num, tz),
    ).toBe(false);
  });

  it('should compare booleans, strings and arrays', () => {
    expect(
      matchesFilter(
        row,
        { field: 'b', operator: '=', value: 'false' },
        bool,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 's', operator: '=', value: 'power flow' },
        undefined,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 's', operator: 'in', value: ['Yin', 'Power Flow'] },
        undefined,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 'a', operator: '=', value: 'tip' },
        undefined,
        tz,
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        row,
        { field: 'a', operator: 'in', value: ['gift'] },
        undefined,
        tz,
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        row,
        { field: 'empty', operator: 'in', value: ['x'] },
        undefined,
        tz,
      ),
    ).toBe(false);
  });
});

describe('runReport over the mock Partner API', () => {
  let fixtures: Fixtures;
  let restore: () => void;

  beforeEach(() => {
    clearCache();
    fixtures = buildFixtures();
    restore = installMockApi(fixtures);
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    restore();
    jest.restoreAllMocks();
  });

  describe('argument checks', () => {
    it('should reject unknown and unavailable reports', async () => {
      await expect(runReport({ report: 'nope' })).rejects.toThrow(
        "Unknown report 'nope'",
      );
      await expect(runReport({ report: 'projections' })).rejects.toThrow(
        'is not available from the Arketa Partner API',
      );
    });

    it('should reject bad parameters', async () => {
      await expect(
        runReport({
          report: 'salesAll',
          parameters: [{ name: 'pivotField', value: 'x' }],
        }),
      ).rejects.toThrow(
        "Report 'salesAll' has no parameter 'pivotField'. It takes no parameters.",
      );
      await expect(
        runReport({
          report: 'attendanceAnalysis',
          parameters: [{ name: 'pivotField', value: 'shoe_size' }],
        }),
      ).rejects.toThrow("Invalid pivotField 'shoe_size'. Allowed: ");
      await expect(
        runReport({
          report: 'clientVisitAverages',
          parameters: [{ name: 'colour', value: 'x' }],
        }),
      ).rejects.toThrow('Parameters: interval.');
    });

    it('should reject a range longer than the report allows', async () => {
      await expect(
        runReport({
          report: 'reservationsAll',
          startDate: '2026-01-01',
          endDate: '2026-06-30',
        }),
      ).rejects.toThrow("Report 'reservationsAll' accepts at most 93 days");
    });

    it('should reject a dateField that is not a date of the report', async () => {
      await expect(
        runReport({ report: 'salesAll', dateField: 'status' }),
      ).rejects.toThrow(
        "dateField 'status' is not a date field of 'salesAll'. Date fields: creation_date.",
      );
      await expect(
        runReport({ report: 'clientLifecycleStages', dateField: 'x' }),
      ).rejects.toThrow('Date fields: none.');
    });

    it('should reject unknown filter fields, operators and projections', async () => {
      await expect(
        runReport({
          report: 'salesAll',
          filters: [{ field: 'colour', operator: '=', value: 'red' }],
        }),
      ).rejects.toThrow("'colour' is not a filter of 'salesAll'");
      await expect(
        runReport({
          report: 'salesAll',
          filters: [{ field: 'status', operator: '>', value: 'a' }],
        }),
      ).rejects.toThrow("Operator '>' is not valid for 'status'. Use in =.");
      await expect(
        runReport({ report: 'salesAll', fields: ['payment_id', 'shoe'] }),
      ).rejects.toThrow("Unknown field(s) shoe for 'salesAll'");
    });

    it('should reject a backwards range', async () => {
      await expect(
        runReport({
          report: 'salesAll',
          startDate: today(),
          endDate: addDays(today(), -3),
        }),
      ).rejects.toThrow('endDate must be on or after startDate');
    });
  });

  describe('sales reports', () => {
    it('should total every payment in the range with segments', async () => {
      const result = await runReport({ report: 'salesAll', ...lastDays(27) });
      expect(result).toMatchObject({
        report: 'salesAll',
        totalRows: 9,
        returnedRows: 9,
        truncated: false,
        currency: 'USD',
        range: {
          startDate: lastDays(27).startDate,
          endDate: today(),
          dateField: 'creation_date',
          timezone: TEST_TIMEZONE,
        },
      });
      expect(result.aggregates.rowCount).toBe(9);
      // pay_12 is a cash refund; pay_08's $50 went to account credit.
      expect(result.aggregates.totals).toEqual({
        total_amount: 935,
        total_refunded: 200,
        total_credited: 50,
        net_sales: 735,
      });
      expect(result.aggregates.averages['total_amount']).toBeCloseTo(103.89, 2);
      const categories = by(
        result.aggregates.bySegment['normalized_category'] as Row[],
        'value',
      );
      expect(categories.get('Subscription')).toEqual({
        value: 'Subscription',
        count: 3,
        total_amount: 450,
      });
      expect(categories.get('Class Pack')).toMatchObject({
        count: 3,
        total_amount: 439,
      });
      expect(result.sources).toEqual(['Arketa Partner API GET /payments']);
    });

    it('should use the default range and say so', async () => {
      const result = await runReport({ report: 'salesAll' });
      expect(result.range?.startDate).toBe(addDays(today(), -29));
      expect(result.coverageNotes.at(-1)).toBe(
        `No range given: used the last 30 days (${addDays(today(), -29)} to ${today()}).`,
      );
      // pay_02 (35 days ago) and older are out of range.
      expect(rowsOf(result).map((r) => r['payment_id'])).not.toContain(
        'pay_02',
      );
    });

    it('should count back from endDate when only endDate is given', async () => {
      const end = addDays(today(), -30);
      const result = await runReport({ report: 'salesAll', endDate: end });
      expect(result.range?.startDate).toBe(addDays(end, -29));
      expect(
        rowsOf(result)
          .map((r) => r['payment_id'])
          .sort(),
      ).toEqual(['pay_01', 'pay_02', 'pay_04']);
    });

    it('should apply row filters, projection and limit', async () => {
      const result = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [
          { field: 'status', operator: 'in', value: ['succeeded', 'credited'] },
          { field: 'total_amount', operator: '>=', value: 100 },
          {
            field: 'category',
            operator: 'in',
            value: ['Subscription', 'Class Pack'],
          },
        ],
        fields: ['payment_id', 'total_amount'],
        limit: 2,
      });
      expect(result.totalRows).toBe(3);
      expect(result.returnedRows).toBe(2);
      expect(result.aggregates.totals['total_amount']).toBe(500);
      rowsOf(result).forEach((r) =>
        expect(Object.keys(r)).toEqual(['payment_id', 'total_amount']),
      );
    });

    it('should match category and payment type filters by key or label', async () => {
      const byKey = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [
          {
            field: 'normalized_category',
            operator: 'in',
            value: ['classPack'],
          },
        ],
      });
      const byLabel = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [{ field: 'category', operator: '=', value: 'Class Pack' }],
      });
      expect(byKey.totalRows).toBe(3);
      expect(byLabel.totalRows).toBe(3);
      const card = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [{ field: 'payment_type', operator: '=', value: 'card' }],
      });
      const stripe = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [{ field: 'payment_type', operator: '=', value: 'stripe' }],
      });
      expect(card.totalRows).toBe(7);
      expect(stripe.totalRows).toBe(7);
    });

    it("should write timestamps with the studio's offset and add client tags", async () => {
      const result = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [{ field: 'payment_id', operator: '=', value: 'pay_08' }],
        fields: ['creation_date', 'tag_ids', 'tags'],
      });
      const row = rowsOf(result)[0]!;
      expect(row['creation_date']).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-0[45]:00$/,
      );
      expect(row['tag_ids']).toEqual(expect.any(Array));
      expect(row['tags']).toEqual(expect.any(Array));
    });

    it('should filter on an array field and a client', async () => {
      const result = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        filters: [
          { field: 'normalized_category', operator: '=', value: 'tip' },
          { field: 'client_id', operator: '=', value: 'cli_regular' },
        ],
      });
      expect(rowsOf(result).map((r) => r['payment_id'])).toEqual(['pay_10']);
    });

    it('should keep credited payments in successful sales at full value, and drop refunded ones', async () => {
      const result = await runReport({
        report: 'salesSuccessful',
        ...lastDays(27),
      });
      expect(result.totalRows).toBe(7);
      expect(result.aggregates.totals['total_amount']).toBe(585);
      expect(result.aggregates.totals['total_refunded']).toBe(0);
      expect(result.aggregates.totals['total_credited']).toBe(50);
      expect(result.aggregates.totals['net_sales']).toBe(585);
      const ids = rowsOf(result).map((r) => r['payment_id']);
      expect(ids).toContain('pay_08');
      expect(ids).not.toContain('pay_12');
    });

    it('should split credits from refunds and filter on them', async () => {
      const credited = await runReport({
        report: 'salesRefunds',
        ...lastDays(27),
        filters: [{ field: 'is_credited', operator: '=', value: true }],
        fields: ['payment_id', 'status', 'raw_status', 'total_credited'],
      });
      expect(rowsOf(credited)).toEqual([
        {
          payment_id: 'pay_08',
          status: 'credited',
          raw_status: 'succeeded',
          total_credited: 50,
        },
      ]);
      expect(credited.coverageNotes.join(' ')).toContain('account credit');
    });

    it('should list refunds and failed payments', async () => {
      const refunds = await runReport({
        report: 'salesRefunds',
        ...lastDays(27),
      });
      expect(
        rowsOf(refunds)
          .map((r) => r['payment_id'])
          .sort(),
      ).toEqual(['pay_08', 'pay_12']);
      expect(refunds.aggregates.totals['total_refunded']).toBe(200);
      expect(refunds.aggregates.totals['total_credited']).toBe(50);
      const failed = await runReport({
        report: 'salesFailedInvoicePayments',
        ...lastDays(45),
      });
      expect(
        rowsOf(failed)
          .map((r) => r['payment_id'])
          .sort(),
      ).toEqual(['pay_02', 'pay_05']);
    });

    it('should group product sales by category, leaving out class sales', async () => {
      const result = await runReport({
        report: 'salesByCategory',
        ...lastDays(27),
      });
      const rows = rowsOf(result);
      expect(rows.map((r) => r['category'])).toEqual([
        'Subscription',
        'Class Pack',
        'Retail Product',
        'Tip',
      ]);
      expect(rows[0]).toMatchObject({
        category_key: 'subscription',
        amount: 300,
        // pay_08's $50 went to account credit, not back to the client.
        refunded: 0,
        net_sales: 300,
        count: 2,
        payments: 2,
        average_amount: 150,
        percent_of_total_sales: 53.57,
      });
      // Units come from the order description: 3x Mat Rental, 1x Water.
      expect(rows[2]).toMatchObject({ count: 4, tax_amount: 1.2 });
      expect(result.aggregates.totals).toEqual({
        amount: 560,
        net_sales: 560,
        count: 9,
      });
    });

    it('should apply aggregate filters after grouping', async () => {
      const result = await runReport({
        report: 'salesByCategory',
        ...lastDays(27),
        filters: [{ field: 'amount', operator: '>', value: 100 }],
      });
      expect(rowsOf(result).map((r) => r['category'])).toEqual([
        'Subscription',
        'Class Pack',
      ]);
    });

    it('should group by pricing option without retail', async () => {
      const result = await runReport({
        report: 'salesByPricingOption',
        ...lastDays(27),
      });
      const rows = by(rowsOf(result), 'offering_name');
      expect([...rows.keys()]).toEqual([
        'Unlimited Monthly',
        '10 Class Pack',
        'Intro Week Unlimited',
        'Tip',
      ]);
      expect(rows.get('10 Class Pack')).toMatchObject({
        type: 'Pack',
        amount: 200,
        count: 1,
      });
      expect(rows.get('Unlimited Monthly')!['type']).toBe('Subscription');
    });

    it('should list tips with the seller', async () => {
      const result = await runReport({ report: 'salesTips', ...lastDays(27) });
      expect(rowsOf(result)).toHaveLength(1);
      expect(rowsOf(result)[0]).toMatchObject({
        payment_id: 'pay_10',
        tip_amount: 5,
        seller_name: 'Jordan Placeholder',
      });
      expect(result.aggregates.bySegment['seller_name']).toEqual([
        { value: 'Jordan Placeholder', count: 1, total_amount: 5 },
      ]);
    });

    it("should total revenue by the client's acquisition source", async () => {
      const result = await runReport({ report: 'salesBySource' });
      expect(rowsOf(result)).toEqual([
        {
          source: 'App signup',
          currency: 'USD',
          clients: 1,
          paying_clients: 1,
          total_transactions: 1,
          total_revenue: 150,
          total_subscriptions_bought: 1,
          subscription_revenue: 150,
          total_packages_bought: 0,
          package_revenue: 0,
        },
        {
          source: 'Website signup',
          currency: 'USD',
          clients: 2,
          paying_clients: 2,
          total_transactions: 2,
          total_revenue: 98,
          total_subscriptions_bought: 0,
          subscription_revenue: 0,
          total_packages_bought: 2,
          package_revenue: 98,
        },
        {
          source: null,
          currency: 'USD',
          clients: 1,
          paying_clients: 1,
          total_transactions: 1,
          total_revenue: 25,
          total_subscriptions_bought: 0,
          subscription_revenue: 0,
          total_packages_bought: 0,
          package_revenue: 0,
        },
      ]);
      expect(result.aggregates.totals).toEqual({
        total_revenue: 273,
        clients: 4,
        total_subscriptions_bought: 1,
        subscription_revenue: 150,
        total_packages_bought: 2,
        package_revenue: 98,
      });
    });
  });

  describe('reservation reports', () => {
    it('should list every reservation with status labels', async () => {
      const result = await runReport({
        report: 'reservationsAll',
        ...lastDays(6),
      });
      expect(result.totalRows).toBe(5);
      const labels = by(
        result.aggregates.bySegment['status_label'] as Row[],
        'value',
      );
      expect(labels.get('Checked In')?.['count']).toBe(2);
      expect(labels.get('No Show')?.['count']).toBe(1);
      expect(labels.get('Late Canceled')?.['count']).toBe(1);
      expect(labels.get('Waitlisted')?.['count']).toBe(1);
      expect(result.coverageNotes[0]).toContain('class rosters');
      expect(result.coverageNotes.join(' ')).toContain('substitutes');
    });

    it("should use Arketa's status labels in status, with the short code in status_code", async () => {
      const noShows = await runReport({
        report: 'reservationsAll',
        ...lastDays(6),
        filters: [{ field: 'status', operator: '=', value: 'no show' }],
        fields: ['reservation_id', 'status', 'status_code', 'class_time'],
      });
      expect(rowsOf(noShows)).toEqual([
        expect.objectContaining({
          reservation_id: 'res_p1b',
          status: 'No Show',
          status_code: 'booked',
        }),
      ]);
      // class_time carries the studio's UTC offset, as in Arketa.
      expect(rowsOf(noShows)[0]!['class_time']).toMatch(/[+-]\d{2}:\d{2}$/);
      const booked = await runReport({
        report: 'reservationsAll',
        ...lastDays(6),
        filters: [
          {
            field: 'status_code',
            operator: 'in',
            value: ['booked', 'canceled'],
          },
        ],
      });
      expect(booked.totalRows).toBe(2);
    });

    it('should reject a status value that belongs to the other field, naming it', async () => {
      await expect(
        runReport({
          report: 'reservationsAll',
          ...lastDays(6),
          filters: [{ field: 'status', operator: '=', value: 'checkedIn' }],
        }),
      ).rejects.toThrow(/Invalid value 'checkedIn' for 'status'.*status_code/);
      await expect(
        runReport({
          report: 'reservationsAll',
          ...lastDays(6),
          filters: [
            { field: 'status_code', operator: 'in', value: ['No Show'] },
          ],
        }),
      ).rejects.toThrow(
        /Invalid value 'No Show' for 'status_code'.*filter on status\./,
      );
    });

    it('should filter reservations by visit, instructor and class day', async () => {
      const visits = await runReport({
        report: 'reservationsAll',
        ...lastDays(6),
        filters: [{ field: 'is_visit', operator: '=', value: true }],
      });
      expect(
        rowsOf(visits)
          .map((r) => r['reservation_id'])
          .sort(),
      ).toEqual(['res_p1a', 'res_p2a']);
      const riley = await runReport({
        report: 'reservationsAll',
        ...lastDays(6),
        filters: [
          { field: 'instructor_ids_array', operator: 'in', value: ['ins_2'] },
        ],
      });
      expect(riley.totalRows).toBe(2);
      const classDay = fixtures.classes.find((c) => c['id'] === 'cls_past1')!;
      const day = localDate(
        new Date(String(classDay['starts_at'])),
        TEST_TIMEZONE,
      );
      const onDay = await runReport({
        report: 'reservationsAll',
        ...lastDays(6),
        filters: [{ field: 'class_time', operator: '=', value: day }],
      });
      expect(rowsOf(onDay).every((r) => r['class_id'] === 'cls_past1')).toBe(
        true,
      );
    });

    it('should total visits per class date and class', async () => {
      const result = await runReport({
        report: 'reservationsAttendance',
        ...lastDays(6),
      });
      expect(rowsOf(result)).toHaveLength(2);
      expect(result.aggregates.totals).toEqual({
        reservation_count: 2,
        unique_clients: 2,
      });
    });

    it("should group attendance by Arketa's booking, service and pricing option keys", async () => {
      const intro = fixtures.packs.find((p) => p['id'] === 'pk_intro_exp')!;
      intro['offering_id'] = 'off_intro';
      const result = await runReport({
        report: 'reservationsAttendance',
        ...lastDays(6),
      });
      const rows = by(rowsOf(result), 'class_name');
      expect(rows.get('Gentle Stretch')).toMatchObject({
        booking_date: expect.stringMatching(/T00:00:00[+-]\d{2}:\d{2}$/),
        checked_in_date: expect.stringMatching(/T00:00:00[+-]\d{2}:\d{2}$/),
        location_id: 'loc_main',
        service_id: 'svc_stretch',
        service_type: 'Gentle Stretch',
        status: 'Checked In',
        guest_pass: false,
        pricing_option_ids: ['off_intro'],
        pricing_option_names: ['Intro Week Unlimited'],
      });
      expect(rows.get('Power Flow')).toMatchObject({
        pricing_option_ids: [],
        pricing_option_names: [],
      });
      const filtered = await runReport({
        report: 'reservationsAttendance',
        ...lastDays(6),
        filters: [
          { field: 'pricing_option_ids', operator: 'in', value: ['off_intro'] },
        ],
      });
      expect(filtered.totalRows).toBe(1);
    });

    it('should count check-ins, no-shows and open spots per class', async () => {
      const result = await runReport({
        report: 'classAttendance',
        ...lastDays(6),
      });
      const rows = rowsOf(result);
      const past1 = by(
        rows.filter((r) => r['class_id'] === 'cls_past1'),
        'attendance_type',
      );
      expect(past1.get('Checked-in')?.['total']).toBe(1);
      expect(past1.get('No-shows')?.['total']).toBe(1);
      expect(past1.get('Capacity')?.['total']).toBe(17);
      expect(result.aggregates.totals['total']).toBe(28);
      expect(result.aggregates.bySegment['attendance_type']).toHaveLength(3);
    });

    it('should pivot attendance by experience type by default', async () => {
      const result = await runReport({
        report: 'attendanceAnalysis',
        ...lastDays(6),
      });
      // Two visits; bookings that held a spot add the no-show.
      expect(rowsOf(result)).toEqual([
        expect.objectContaining({
          experience_type: 'Class',
          total_visits: 2,
          total_bookings: 3,
          total_clients: 2,
          total_classes: 2,
          avg_attendance_per_class: 1,
          percent_of_total_visits: 100,
        }),
      ]);
      expect(result.aggregates.totals['total_bookings']).toBe(3);
    });

    it('should report spots and utilization, counting classes nobody booked', async () => {
      const result = await runReport({
        report: 'attendanceAnalysis',
        ...lastDays(6),
      });
      expect(rowsOf(result)[0]).toMatchObject({
        currency: 'USD',
        location_id: ['loc_main'],
        location_name: ['Main Street Studio'],
        total_available_spots: 30,
        utilization_rate: 0.1,
        attended_utilization_rate: 0.0667,
      });
      // A class with no bookings adds its capacity and counts as a class.
      const base = fixtures.classes.find((c) => c['id'] === 'cls_past1')!;
      fixtures.classes.push({ ...base, id: 'cls_empty' });
      fixtures.availability['cls_empty'] = {
        ...fixtures.availability['cls_past1'],
        class_id: 'cls_empty',
        capacity: 10,
      };
      clearCache();
      const withEmpty = await runReport({
        report: 'attendanceAnalysis',
        ...lastDays(6),
      });
      expect(rowsOf(withEmpty)[0]).toMatchObject({
        total_visits: 2,
        total_classes: 3,
        total_available_spots: 40,
        utilization_rate: 0.075,
      });
    });

    it('should pivot attendance by client with emails', async () => {
      const result = await runReport({
        report: 'attendanceAnalysis',
        ...lastDays(6),
        parameters: [
          {
            name: 'pivotField',
            value: 'client_id, client_name, client_email',
          },
        ],
      });
      const rows = by(rowsOf(result), 'client_id');
      expect(rows.get('cli_regular')).toMatchObject({
        client_name: 'Avery Sample',
        client_email: 'avery@example.com',
        total_visits: 1,
        percent_of_total_visits: 50,
      });
      expect(result.aggregates.totals['total_visits']).toBe(2);
    });

    it('should pivot attendance by instructor', async () => {
      const result = await runReport({
        report: 'attendanceAnalysis',
        ...lastDays(6),
        parameters: [
          { name: 'pivotField', value: 'instructor_id, instructor_name' },
        ],
      });
      expect(
        rowsOf(result)
          .map((r) => r['instructor_name'])
          .sort(),
      ).toEqual(['Jordan Placeholder', 'Riley Fixture']);
      expect(rowsOf(result)[0]).not.toHaveProperty('client_email');
    });
  });

  describe('membership reports', () => {
    it('should list all memberships with status segments and list prices', async () => {
      const result = await runReport({ report: 'subscriptionsAll' });
      expect(result.totalRows).toBe(6);
      expect(result.range).toBeNull();
      const statuses = by(
        result.aggregates.bySegment['subscription_status'] as Row[],
        'value',
      );
      expect(statuses.get('active')?.['count']).toBe(4);
      expect(statuses.get('past_due')?.['count']).toBe(1);
      expect(statuses.get('cancelled')?.['count']).toBe(1);
    });

    it('should sum list prices over active memberships', async () => {
      const result = await runReport({ report: 'subscriptionsActive' });
      expect(result.totalRows).toBe(4);
      expect(result.aggregates.totals['price']).toBe(600);
      expect(
        by(rowsOf(result), 'purchase_id').get('sub_regular')?.['phone_number'],
      ).toEqual(expect.any(String));
    });

    it('should derive the billing interval from repeat charges', async () => {
      const result = await runReport({
        report: 'subscriptionsActive',
        fields: [
          'purchase_id',
          'interval',
          'subscription_id',
          'is_intro_offer',
        ],
      });
      const rows = by(rowsOf(result), 'purchase_id');
      // pay_01 and pay_03 are 30 days apart; pay_02 failed.
      expect(rows.get('sub_regular')).toEqual({
        purchase_id: 'sub_regular',
        interval: '1 month',
        subscription_id: 'sub_regular',
        is_intro_offer: false,
      });
      // One charge in the lookback: unknown.
      expect(rows.get('sub_pastdue')?.['interval']).toBeNull();
      expect(result.coverageNotes.join(' ')).toContain('interval');
      const monthly = await runReport({
        report: 'subscriptionsActive',
        filters: [{ field: 'interval', operator: '=', value: '1 month' }],
      });
      expect(monthly.totalRows).toBe(1);
    });

    it('should find cancelled, cancelling, past-due and paused memberships', async () => {
      const cancelled = await runReport({ report: 'subscriptionsCancelled' });
      expect(rowsOf(cancelled).map((r) => r['purchase_id'])).toEqual([
        'sub_old',
      ]);
      const toCancel = await runReport({ report: 'subscriptionsToCancel' });
      expect(rowsOf(toCancel)).toHaveLength(1);
      expect(rowsOf(toCancel)[0]).toMatchObject({
        purchase_id: 'sub_cancel',
        cancel_inferred: false,
      });
      const pastDue = await runReport({ report: 'subscriptionsPastDue' });
      expect(rowsOf(pastDue).map((r) => r['client_id'])).toEqual([
        'cli_pastdue2',
      ]);
      const paused = await runReport({ report: 'subscriptionsPaused' });
      expect(paused.totalRows).toBe(0);
    });

    it('should list upcoming renewals at list price in a future range', async () => {
      const result = await runReport({
        report: 'subscriptionsRenewals',
        startDate: today(),
        endDate: addDays(today(), 30),
      });
      expect(
        rowsOf(result)
          .map((r) => r['client_id'])
          .sort(),
      ).toEqual(['cli_cancel', 'cli_converted', 'cli_pastdue', 'cli_regular']);
      rowsOf(result).forEach((r) =>
        expect(r).toMatchObject({
          invoice_status: 'upcoming',
          subscription_name: 'Unlimited Monthly',
          amount: 150,
          payment_id: null,
        }),
      );
      expect(result.aggregates.totals['amount']).toBe(600);
      expect(result.range?.dateField).toBe('date');
    });

    it('should list past membership invoices from payments', async () => {
      const result = await runReport({
        report: 'subscriptionsRenewals',
        ...lastDays(27),
      });
      const rows = by(rowsOf(result), 'payment_id');
      expect([...rows.keys()].sort()).toEqual(['pay_03', 'pay_05', 'pay_08']);
      expect(rows.get('pay_03')!['invoice_status']).toBe('paid');
      expect(rows.get('pay_05')).toMatchObject({
        invoice_status: 'open',
        invoice_id: 'in_test_0005',
        client_name: 'Blake Sample',
        amount: 150,
      });
      const statuses = by(
        result.aggregates.bySegment['invoice_status'] as Row[],
        'value',
      );
      expect(statuses.get('paid')).toMatchObject({ count: 2, amount: 300 });
      expect(statuses.get('open')).toMatchObject({ count: 1, amount: 150 });
      expect(statuses.has('upcoming')).toBe(false);
    });

    it('should not read memberships for a past-only range', async () => {
      await runReport({
        report: 'subscriptionsRenewals',
        startDate: addDays(today(), -60),
        endDate: addDays(today(), -31),
      });
      expect(fixtures.requests.some((r) => r.path === '/subscriptions')).toBe(
        false,
      );
    });

    it('should count cancellations by when they happened with dateField', async () => {
      const result = await runReport({
        report: 'subscriptionsCancelled',
        ...lastDays(45),
        dateField: 'cancellation_date',
      });
      expect(result.totalRows).toBe(1);
      const none = await runReport({
        report: 'subscriptionsCancelled',
        ...lastDays(45),
      });
      // By default the range applies to purchase_date, 140 days ago.
      expect(none.totalRows).toBe(0);
    });
  });

  describe('client reports', () => {
    it('should find clients whose first visit was in the range', async () => {
      const result = await runReport({ report: 'clientsFirstVisit' });
      const rows = by(rowsOf(result), 'client_id');
      expect([...rows.keys()].sort()).toEqual([
        'cli_converted',
        'cli_intro_exp',
        'cli_intro_stalled',
      ]);
      expect(rows.get('cli_converted')).toMatchObject({
        client_name: 'Jules Sample',
        first_visit_type: 'pack',
        first_visit_package: 'Intro Week Unlimited',
        number_of_visits_since_first_visit: 1,
        total_spend: 150,
        total_payments: 1,
      });
      expect(rows.get('cli_intro_exp')).toMatchObject({
        total_spend: 39,
        total_payments: 1,
      });
      expect(rows.get('cli_converted')).toMatchObject({
        currency: 'USD',
        first_payment: expect.stringMatching(/[+-]\d{2}:\d{2}$/),
        last_payment: expect.stringMatching(/[+-]\d{2}:\d{2}$/),
        last_visit: expect.stringMatching(/[+-]\d{2}:\d{2}$/),
        tag_ids: expect.any(Array),
      });
      expect(result.aggregates.totals['total_spend']).toBe(214);
    });

    it("should name the pricing option behind each client's first visit", async () => {
      const intro = fixtures.packs.find((p) => p['id'] === 'pk_intro_conv')!;
      intro['offering_id'] = 'off_intro';
      const result = await runReport({
        report: 'clientsFirstVisit',
        fields: [
          'client_id',
          'first_visit_offering_id',
          'first_visit_offering_name',
          'first_visit_pricing_option_ids',
          'first_visit_pricing_option_names',
        ],
      });
      const rows = by(rowsOf(result), 'client_id');
      expect(rows.get('cli_converted')).toEqual({
        client_id: 'cli_converted',
        first_visit_offering_id: 'off_intro',
        first_visit_offering_name: 'Intro Week Unlimited',
        first_visit_pricing_option_ids: ['off_intro'],
        first_visit_pricing_option_names: ['Intro Week Unlimited'],
      });
      // Purchases without an offering leave it empty.
      expect(rows.get('cli_intro_stalled')).toMatchObject({
        first_visit_offering_id: null,
        first_visit_pricing_option_ids: [],
      });
    });

    it("should accept Arketa's field names as aliases", async () => {
      const result = await runReport({
        report: 'clientsFirstVisit',
        dateField: 'creation_date',
        filters: [
          {
            field: 'creation_date',
            operator: '>=',
            value: addDays(today(), -60),
          },
        ],
        fields: ['client_id', 'name', 'email', 'creation_date'],
      });
      const row = by(rowsOf(result), 'client_id').get('cli_converted');
      expect(row).toEqual({
        client_id: 'cli_converted',
        name: 'Jules Sample',
        email: expect.any(String),
        creation_date: expect.stringMatching(/[+-]\d{2}:\d{2}$/),
      });
      expect(result.range?.dateField).toBe('first_visit_date');
      await expect(
        runReport({ report: 'clientsFirstVisit', fields: ['nickname'] }),
      ).rejects.toThrow(/Unknown field\(s\) nickname/);
    });

    it('should show each client their last visit and current pack', async () => {
      const result = await runReport({
        report: 'clientsLastVisit',
        filters: [
          { field: 'days_since_last_visit', operator: '>=', value: 20 },
        ],
      });
      const rows = by(rowsOf(result), 'client_id');
      expect([...rows.keys()].sort()).toEqual(['cli_intro_cold', 'cli_lapsed']);
      expect(rows.get('cli_lapsed')).toMatchObject({
        total_reservations: 18,
        visits_last_30_days: 2,
        days_since_last_visit: 24,
        current_offering: '10 Class Pack',
        credits_remaining: 3,
        subscription_status: 'expired',
      });
      const all = await runReport({ report: 'clientsLastVisit' });
      expect(all.totalRows).toBe(6);
      // Most recent visit first: the regular was in two days ago.
      expect(rowsOf(all)[0]!['client_id']).toBe('cli_regular');
    });

    it('should compare the last 30 days with the 6 months before, as Arketa does', async () => {
      const result = await runReport({
        report: 'clientsLastVisit',
        fields: [
          'client_id',
          'email',
          'milestone',
          'visits_last_30_days',
          'monthly_avg_6mo',
          'fall_off_rate_percent',
          'last_visit_type',
          'offering_id',
        ],
      });
      const rows = by(rowsOf(result), 'client_id');
      // The weekly regular: 8 visits in the 6 months before the last 30 days.
      expect(rows.get('cli_regular')).toEqual({
        client_id: 'cli_regular',
        email: 'avery@example.com',
        milestone: 13,
        visits_last_30_days: 5,
        monthly_avg_6mo: 1.33,
        fall_off_rate_percent: 2.76,
        last_visit_type: 'subscription',
        offering_id: 'off_unlimited',
      });
      expect(rows.get('cli_lapsed')).toMatchObject({
        monthly_avg_6mo: 2.67,
        fall_off_rate_percent: -0.25,
        offering_id: null,
      });
      // No visits in the 6 months before: no fall-off rate.
      expect(rows.get('cli_intro_exp')).toMatchObject({
        monthly_avg_6mo: 0,
        fall_off_rate_percent: null,
        last_visit_type: 'pack',
      });
      const fallingOff = await runReport({
        report: 'clientsLastVisit',
        filters: [{ field: 'fall_off_rate_percent', operator: '<', value: 0 }],
      });
      expect(
        rowsOf(fallingOff)
          .map((r) => r['client_id'])
          .sort(),
      ).toEqual(['cli_intro_cold', 'cli_lapsed']);
    });

    it('should average visits per week', async () => {
      const result = await runReport({ report: 'clientVisitAverages' });
      const rows = rowsOf(result);
      expect(rows[0]).toMatchObject({
        client_id: 'cli_lapsed',
        total_visits: 18,
        average_unit: 'week',
      });
      const regular = by(rows, 'client_id').get('cli_regular')!;
      expect(regular['total_visits']).toBe(13);
      expect(regular['min_start_time']).toMatch(/T00:00:00[+-]\d{2}:\d{2}$/);
      expect(String(regular['max_start_time']).slice(0, 10)).toBe(
        addDays(today(), -2),
      );
      expect(by(rows, 'client_id').get('cli_pack')).toMatchObject({
        total_visits: 0,
        min_start_time: null,
        max_start_time: null,
      });
      expect(regular['avg_visits_per_period']).toBeCloseTo(
        13 / Number(regular['periods_count']),
        2,
      );
      const monthly = await runReport({
        report: 'clientVisitAverages',
        parameters: [{ name: 'interval', value: 'month' }],
      });
      expect(rowsOf(monthly)[0]!['average_unit']).toBe('month');
      expect(Number(rowsOf(monthly)[0]!['periods_count'])).toBeLessThanOrEqual(
        4,
      );
    });

    it('should count second and third visits by first-visit month', async () => {
      const result = await runReport({ report: 'clientRetentionByVisit' });
      expect(result.aggregates.totals).toEqual({
        first_visits: 6,
        second_visits: 3,
        third_visits: 2,
        second_visit_retention: 0.5,
        third_visit_retention: 0.6667,
      });
    });

    it('should group clients by lifecycle stage and source', async () => {
      const stages = await runReport({ report: 'clientLifecycleStages' });
      expect(rowsOf(stages)).toEqual([
        { lifecycle_stage_id: null, lifecycle_stage: null, clients: 8 },
        {
          lifecycle_stage_id: 'stage_member',
          lifecycle_stage: 'Member',
          clients: 2,
        },
      ]);
    });

    it('should list each client with their source, first payment and first membership', async () => {
      const sources = await runReport({ report: 'clientSources' });
      expect(sources.totalRows).toBe(10);
      expect(
        by(sources.aggregates.bySegment['source'] as Row[], 'value').get(
          'Website signup',
        )?.['count'],
      ).toBe(5);
      const rows = by(rowsOf(sources), 'client_id');
      expect(rows.get('cli_converted')).toMatchObject({
        source: 'App signup',
        created_source: 'app_signup',
        first_name: 'Jules',
        client_creation_date: expect.stringMatching(/[+-]\d{2}:\d{2}$/),
        first_subscription_date: expect.stringMatching(/[+-]\d{2}:\d{2}$/),
      });
      expect(rows.get('cli_intro_stalled')).toMatchObject({
        source: null,
        created_source: null,
        first_subscription_date: null,
      });
      // The first successful payment, with its location.
      const paid = rowsOf(sources).find((r) => r['first_payment_date']);
      expect(paid?.['location_id']).toBe('loc_main');
      const byEmail = await runReport({
        report: 'clientSources',
        filters: [{ field: 'source', operator: '=', value: 'App signup' }],
        fields: ['client_id', 'email'],
      });
      expect(byEmail.rows).toHaveLength(2);
      expect(rowsOf(byEmail)[0]!['email']).toEqual(expect.any(String));
    });

    it('should list referrals with names', async () => {
      const result = await runReport({ report: 'referrals' });
      expect(rowsOf(result)).toEqual([
        expect.objectContaining({
          referring_name: 'Avery Sample',
          referred_name: 'Jules Sample',
        }),
      ]);
    });
  });

  describe('package and intro offer reports', () => {
    it('should list packs that expired or were used up', async () => {
      const result = await runReport({ report: 'expiredPackages' });
      const rows = by(rowsOf(result), 'purchase_id');
      expect([...rows.keys()].sort()).toEqual([
        'pk_expired',
        'pk_intro_cold',
        'pk_used',
      ]);
      expect(rows.get('pk_expired')).toMatchObject({
        expiration_reason: 'expired',
        remaining: 3,
      });
      expect(rows.get('pk_used')!['expiration_reason']).toBe('used');
      expect(result.aggregates.totals).toEqual({ remaining: 6, price: 369 });
    });

    it('should leave out packs sold as bundles', async () => {
      (fixtures.payments[0] as Record<string, unknown>)['normalized_category'] =
        ['bundle'];
      (fixtures.payments[0] as Record<string, unknown>)['offering_name'] = [
        '5 Class Pack',
      ];
      const result = await runReport({ report: 'expiredPackages' });
      expect(rowsOf(result).map((r) => r['purchase_id'])).not.toContain(
        'pk_used',
      );
    });

    it('should list intro offers and who converted', async () => {
      const result = await runReport({ report: 'introOffersAll' });
      const rows = by(rowsOf(result), 'purchase_id');
      expect([...rows.keys()].sort()).toEqual([
        'pk_intro_conv',
        'pk_intro_exp',
        'pk_intro_stalled',
      ]);
      expect(rows.get('pk_intro_conv')).toMatchObject({
        intro_offer_converted: true,
        intro_offer_converted_to: 'Unlimited Monthly',
        is_in_intro_offer: false,
      });
      expect(rows.get('pk_intro_exp')).toMatchObject({
        intro_offer_converted: false,
        is_in_intro_offer: true,
        total_booking_count: 1,
      });
      const converted = await runReport({
        report: 'introOffersAll',
        filters: [
          { field: 'intro_offer_converted', operator: '=', value: true },
        ],
      });
      expect(converted.totalRows).toBe(1);
      // Converted intro offers count as 1 in the aggregates.
      expect(result.aggregates.totals).toEqual({
        amount: 127,
        total_booking_count: 3,
        intro_offer_converted: 1,
      });
    });

    it('should match intro charges for payment status and location', async () => {
      const result = await runReport({
        report: 'introOffersAll',
        fields: [
          'purchase_id',
          'currency',
          'created_at',
          'activation_date',
          'payment_status',
          'location_id',
        ],
      });
      const rows = by(rowsOf(result), 'purchase_id');
      const exp = rows.get('pk_intro_exp')!;
      expect(exp).toMatchObject({
        currency: 'USD',
        payment_status: 'succeeded',
        location_id: 'loc_main',
      });
      expect(exp['activation_date']).toBe(exp['created_at']);
      // No charge near the purchase: unknown, not invented.
      expect(rows.get('pk_intro_stalled')).toMatchObject({
        payment_status: null,
        location_id: null,
      });
    });

    it('should give intro conversion per offer', async () => {
      const result = await runReport({ report: 'introOfferConversion' });
      expect(result.aggregates.totals).toEqual({
        total_sales: 186,
        units_sold: 4,
        converted: 1,
      });
      expect(
        by(rowsOf(result), 'offering_name').get('Intro Week Unlimited'),
      ).toEqual({
        offering_id: null,
        offering_name: 'Intro Week Unlimited',
        currency: 'USD',
        total_sales: 78,
        units_sold: 2,
        converted: 1,
        percent_converted: 50,
      });
      const byDate = await runReport({
        report: 'introOfferConversion',
        dateField: 'intro_offer_purchase_date',
        startDate: addDays(today(), -10),
        endDate: today(),
      });
      expect(byDate.aggregates.totals['units_sold']).toBe(1);
    });
  });

  describe('result shaping', () => {
    it('should cap rows to fit the context window', async () => {
      fixtures.pageSize = 100;
      const base = fixtures.payments[2]!;
      fixtures.payments = Array.from({ length: 400 }, (_, i) => ({
        ...base,
        id: `pay_bulk_${i}`,
        description: 'x'.repeat(400),
      }));
      const result = await runReport({
        report: 'salesAll',
        ...lastDays(27),
        limit: 2000,
      });
      expect(result.totalRows).toBe(400);
      expect(result.returnedRows).toBeLessThan(400);
      expect(result.coverageNotes.join(' ')).toContain(
        'to fit the context window',
      );
    });

    it('should note directory lists the key cannot read', async () => {
      fixtures.override = (r) =>
        r.path === '/instructors' ? { status: 403, body: {} } : undefined;
      const result = await runReport({ report: 'salesAll', ...lastDays(3) });
      expect(result.coverageNotes.at(-1)).toContain(
        'Names for instructors could not be loaded',
      );
    });

    it('should return no rows and zero totals for an empty range', async () => {
      const start = new Date(Date.now() - 400 * DAY);
      const day = localDate(start, TEST_TIMEZONE);
      const result = await runReport({
        report: 'salesAll',
        startDate: day,
        endDate: addDays(day, 5),
        fields: ['nothing_checked_when_empty'],
      });
      expect(result.totalRows).toBe(0);
      expect(result.aggregates.totals['total_amount']).toBe(0);
      expect(result.aggregates.averages).toEqual({});
    });
  });
});
