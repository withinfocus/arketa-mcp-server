import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import type { Client } from '@modelcontextprotocol/client';
import { clearCache } from '../src/data.js';
import { addDays, localDate } from '../src/time.js';
import { connectInMemoryClient } from './in-memory-client.js';
import {
  type Fixtures,
  TEST_TIMEZONE,
  buildFixtures,
  installMockApi,
} from './mock-arketa.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type TextResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

const DAY = 86_400_000;
const today = () => localDate(new Date(), TEST_TIMEZONE);
const lastDays = (days: number) => ({
  startDate: addDays(today(), -days),
  endDate: today(),
});

describe('Answer tools', () => {
  let client: Client;
  let fixtures: Fixtures;
  let restore: () => void;

  async function raw(name: string, args: Json = {}): Promise<TextResult> {
    return (await client.callTool({ name, arguments: args })) as TextResult;
  }

  /** Calls a tool and parses its JSON result, failing on an error result. */
  async function call(name: string, args: Json = {}): Promise<Json> {
    const result = await raw(name, args);
    if (result.isError) throw new Error(result.content[0]!.text);
    return JSON.parse(result.content[0]!.text);
  }

  /** Calls a tool that should fail and returns its error text. */
  async function fail(name: string, args: Json = {}): Promise<string> {
    const result = await raw(name, args);
    expect(result.isError).toBe(true);
    return result.content[0]!.text;
  }

  beforeAll(async () => {
    client = await connectInMemoryClient();
  });

  afterAll(async () => {
    await client.close();
  });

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

  describe('operating configuration', () => {
    it('get_studio_context should give identity, rooms, instructors and tags', async () => {
      const ctx = await call('get_studio_context');
      expect(ctx['studio']).toEqual({
        id: 'studio_test',
        name: null,
        timezone: TEST_TIMEZONE,
        currency: 'USD',
      });
      expect(ctx['locations']).toEqual([
        {
          id: 'loc_main',
          name: 'Main Street Studio',
          rooms: [
            { id: 'room_a', name: 'Studio A', capacity: 20 },
            { id: 'room_b', name: 'Studio B', capacity: 10 },
          ],
        },
      ]);
      expect(ctx['experienceTypes']).toEqual([
        'Class',
        'Appointment',
        'Workshop',
      ]);
      expect(ctx['instructors']).toHaveLength(2);
      expect(ctx['coverageNotes']).toHaveLength(1);
    });

    it('get_studio_context should name lists the key cannot read', async () => {
      fixtures.override = (r) =>
        r.path === '/tags' ? { status: 403, body: {} } : undefined;
      const ctx = await call('get_studio_context');
      expect(ctx['tags']).toEqual([]);
      expect(ctx['coverageNotes'][1]).toBe(
        "Could not load: tags (check the key's scopes).",
      );
    });

    it('get_schedule should list live classes with fill', async () => {
      const result = await call('get_schedule', {
        startDate: today(),
        endDate: addDays(today(), 3),
      });
      const classes = new Map<string, Json>(
        result['classes'].map((c: Json) => [c['id'], c]),
      );
      expect([...classes.keys()].sort()).toEqual([
        'cls_appt',
        'cls_up1',
        'cls_up2',
      ]);
      expect(classes.get('cls_up2')).toMatchObject({
        name: 'Power Flow',
        capacity: 10,
        booked: 10,
        spotsRemaining: 0,
        waitlistCount: 3,
        instructors: [
          { id: 'ins_1', name: 'Jordan Placeholder' },
          { id: 'ins_2', name: 'Riley Fixture' },
        ],
        location: { id: 'loc_main', name: 'Main Street Studio' },
      });
      expect(result['range']).toMatchObject({ timezone: TEST_TIMEZONE });
      expect(result['totalClasses']).toBe(3);
      expect(result['truncated']).toBe(false);
    });

    it('get_schedule should filter by canceled, instructor, location and room', async () => {
      const range = { startDate: today(), endDate: addDays(today(), 3) };
      const withCanceled = await call('get_schedule', {
        ...range,
        includeCanceled: true,
      });
      const canceled = withCanceled['classes'].find(
        (c: Json) => c['id'] === 'cls_up_canceled',
      );
      expect(canceled).toMatchObject({ canceled: true, capacity: null });
      const riley = await call('get_schedule', {
        ...range,
        instructorIds: ['ins_2'],
      });
      expect(riley['classes'].map((c: Json) => c['id'])).toEqual(['cls_up2']);
      const elsewhere = await call('get_schedule', {
        ...range,
        locationId: 'loc_other',
      });
      expect(elsewhere['totalClasses']).toBe(0);
      const noRoom = await call('get_schedule', {
        ...range,
        roomIds: ['none'],
      });
      expect(noRoom['classes'].map((c: Json) => c['id'])).toEqual(['cls_appt']);
      const limited = await call('get_schedule', { ...range, limit: 1 });
      expect(limited).toMatchObject({
        totalClasses: 3,
        returned: 1,
        truncated: true,
      });
    });

    it('get_schedule should reject ranges over 35 days and bad dates', async () => {
      expect(
        await fail('get_schedule', {
          startDate: today(),
          endDate: addDays(today(), 40),
        }),
      ).toContain('at most 35 days');
      expect(
        await fail('get_schedule', { startDate: 'tomorrow', endDate: today() }),
      ).toContain('YYYY-MM-DD');
    });

    it('get_class should combine the class, availability and booking link', async () => {
      const result = await call('get_class', { classId: 'cls_up2' });
      expect(result).toMatchObject({
        id: 'cls_up2',
        waitlistCount: 3,
        waitlistLimit: 5,
        availableSpotIds: null,
        bookingUrl: 'https://book.example.com/classes/cls_up2',
      });
      expect(await fail('get_class', { classId: 'cls_missing' })).toContain(
        '404',
      );
    });

    it('get_class_roster should count and filter by status', async () => {
      const roster = await call('get_class_roster', { classId: 'cls_past1' });
      expect(roster['counts']).toEqual({
        checkedIn: 1,
        booked: 1,
        waitlisted: 0,
        canceled: 1,
      });
      const canceled = roster['reservations'].find(
        (r: Json) => r['reservationId'] === 'res_p1c',
      );
      expect(canceled).toMatchObject({
        name: 'Emery Sample',
        status: 'canceled',
        lateCancel: true,
      });
      const checkedIn = await call('get_class_roster', {
        classId: 'cls_past1',
        status: 'checkedIn',
      });
      expect(checkedIn['reservations']).toEqual([
        expect.objectContaining({
          clientId: 'cli_regular',
          name: 'Avery Sample',
          spot: 'Mat 4',
        }),
      ]);
      expect(checkedIn['counts']['booked']).toBe(1);
    });

    it('list_services should filter by experience type', async () => {
      const result = await call('list_services', {
        experienceType: 'appointment',
        category: 'Yoga',
      });
      expect(result['services']).toEqual([
        {
          id: 'svc_private',
          name: 'Private Session',
          experienceType: 'Appointment',
          durationMinutes: 60,
        },
      ]);
      expect(result['coverageNotes'][1]).toContain("category filter 'Yoga'");
    });

    it('list_offerings should return the catalog, filtered by type', async () => {
      const result = await call('list_offerings', { type: 'pack' });
      expect(result['source']).toBe('catalog');
      expect(result['offerings'].map((o: Json) => o['id'])).toEqual([
        'off_10pack',
        'off_dropin',
      ]);
    });

    it('list_offerings should rebuild an empty catalog from purchases', async () => {
      fixtures.offerings = [];
      const result = await call('list_offerings');
      expect(result['source']).toBe('purchase history');
      const byName = new Map<string, Json>(
        result['offerings'].map((o: Json) => [o['name'], o]),
      );
      const unlimited = result['offerings'].find(
        (o: Json) => o['offeringId'] === 'off_unlimited',
      );
      // /purchases repeats memberships from /subscriptions: each counts once.
      expect(unlimited).toMatchObject({
        name: 'Unlimited Monthly',
        type: 'subscription',
        price: 150,
        timesSold: 5,
        activeNow: 4,
      });
      expect(byName.get('Guest Pass')).toMatchObject({
        guestPass: true,
        offeringId: null,
      });
      expect(byName.get('Intro Week Unlimited')!['introOffer']).toBe(true);
      const lastSold = result['offerings'].map((o: Json) => o['lastSold']);
      expect(lastSold).toEqual([...lastSold].sort().reverse());
      const subs = await call('list_offerings', { type: 'subscription' });
      // sub_old has no offering id, so it is listed under its name.
      expect(subs['offerings']).toHaveLength(2);
      expect(
        subs['offerings'].every((o: Json) => o['type'] === 'subscription'),
      ).toBe(true);
    });
  });

  describe('forms', () => {
    it('list_forms should include question schemas where Arketa has them', async () => {
      const result = await call('list_forms');
      expect(result['forms']).toEqual([
        expect.objectContaining({
          formId: 'form_intake',
          name: 'New Client Intake',
          acceptsSubmissions: true,
          revision: 'a'.repeat(64),
        }),
        expect.objectContaining({
          formId: 'form_waiver',
          questions: null,
          revision: null,
        }),
      ]);
    });

    it('list_form_responses should list newest first with respondents', async () => {
      const result = await call('list_form_responses');
      expect(result['total']).toBe(2);
      expect(result['responses'][0]).toMatchObject({
        submissionId: 'fs_1',
        formName: 'New Client Intake',
        name: 'Gray Sample',
        email: 'gray@example.com',
        answers: { q1: 'None' },
      });
      const one = await call('list_form_responses', {
        formId: 'form_intake',
        limit: 1,
      });
      expect(one).toMatchObject({ total: 2, returned: 1 });
    });

    it("get_client_forms should list one client's submissions and waiver", async () => {
      const result = await call('get_client_forms', {
        clientId: 'cli_converted',
      });
      expect(result['submissions']).toEqual([
        expect.objectContaining({
          submissionId: 'fs_2',
          answers: { q1: 'Sore wrist' },
        }),
      ]);
      expect(result['waiver']).toMatchObject({ filed: true });
    });
  });

  describe('clients', () => {
    it('search_clients should find by exact email', async () => {
      const result = await call('search_clients', {
        email: 'Blake@Example.com',
      });
      expect(result['total']).toBe(1);
      expect(result['clients'][0]).toMatchObject({
        id: 'cli_pastdue',
        name: 'Blake Sample',
        tags: [{ id: 'tag_vip', name: 'VIP' }],
        emailReachable: true,
        smsReachable: false,
      });
      expect(fixtures.requests).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/clients/search',
          body: { email: 'Blake@Example.com', limit: 20 },
        }),
      );
    });

    it('search_clients should match names, emails and phones, skipping removed clients', async () => {
      const byName = await call('search_clients', { query: 'avery sample' });
      expect(byName['clients'].map((c: Json) => c['id'])).toEqual([
        'cli_regular',
      ]);
      expect(byName['clients'][0]['tags']).toEqual([
        { id: 'tag_vip', name: 'VIP' },
      ]);
      const kai = await call('search_clients', { query: 'kai' });
      expect(kai['total']).toBe(0);
      const everyone = await call('search_clients', {
        query: 'sample',
        limit: 3,
      });
      expect(everyone['total']).toBe(10);
      expect(everyone['clients']).toHaveLength(3);
      const phone = await call('search_clients', { query: '555-010-0001' });
      expect(phone['clients'].map((c: Json) => c['id'])).toContain(
        'cli_regular',
      );
      expect(await fail('search_clients', {})).toContain(
        'Give email or query.',
      );
    });

    it('get_client should return the profile with live tags', async () => {
      const result = await call('get_client', { clientId: 'cli_regular' });
      expect(result).toMatchObject({
        id: 'cli_regular',
        name: 'Avery Sample',
        firstName: 'Avery',
        email: 'avery@example.com',
        tags: [{ id: 'tag_vip', name: 'VIP' }],
        canEmail: true,
        canText: true,
        marketingOptIn: { email: true, sms: true },
      });
      expect(await fail('get_client', { clientId: 'cli_missing' })).toContain(
        'Client not found',
      );
    });

    it('get_clients should dedupe ids and report missing ones', async () => {
      const result = await call('get_clients', {
        clientIds: ['cli_pastdue2', 'cli_missing', 'cli_pastdue2'],
      });
      expect(result['clients']).toEqual([
        expect.objectContaining({ id: 'cli_pastdue2', emailReachable: false }),
      ]);
      expect(result['missingIds']).toEqual(['cli_missing']);
    });

    it('get_clients should fail on errors other than not found', async () => {
      fixtures.override = (r) =>
        r.path.startsWith('/clients/') ? { status: 401, body: {} } : undefined;
      expect(
        await fail('get_clients', { clientIds: ['cli_regular'] }),
      ).toContain('401');
    });

    it('get_client_purchases should merge packs and memberships, newest first', async () => {
      const all = await call('get_client_purchases', {
        clientId: 'cli_regular',
      });
      expect(all['purchases'].map((p: Json) => p['id'])).toEqual([
        'pk_guest',
        'pk_used',
        'sub_regular',
      ]);
      expect(all['purchases'][2]).toMatchObject({
        price: 150,
        type: 'subscription',
        neverExpires: false,
      });
      const active = await call('get_client_purchases', {
        clientId: 'cli_regular',
        activeOnly: true,
      });
      expect(active['purchases'].map((p: Json) => p['id'])).toEqual([
        'pk_guest',
        'sub_regular',
      ]);
      const limited = await call('get_client_purchases', {
        clientId: 'cli_regular',
        limit: 1,
      });
      expect(limited).toMatchObject({ total: 3 });
      expect(limited['purchases']).toHaveLength(1);
    });

    it('get_client_reservations should list bookings with class names, newest first', async () => {
      const all = await call('get_client_reservations', {
        clientId: 'cli_regular',
      });
      expect(all['total']).toBe(14);
      expect(all['reservations'][0]).toMatchObject({
        reservationId: 'res_u2a',
        className: 'Power Flow',
        instructors: ['Jordan Placeholder', 'Riley Fixture'],
        location: 'Main Street Studio',
        status: 'booked',
      });
      const recent = await call('get_client_reservations', {
        clientId: 'cli_regular',
        ...lastDays(10),
      });
      expect(
        recent['reservations'].map((r: Json) => r['reservationId']),
      ).toEqual(['res_p1a', 'bk_reg_11']);
      expect(recent['reservations'][1]['className']).toBeNull();
    });

    it("client_overview should sum up one client's standing", async () => {
      const result = await call('client_overview', {
        clientId: 'cli_regular',
      });
      expect(result['client']).toMatchObject({
        id: 'cli_regular',
        tags: [{ id: 'tag_vip', name: 'VIP' }],
      });
      expect(result).toMatchObject({
        canEmail: true,
        canText: true,
        creditsRemaining: 1,
        hasUnlimitedCredits: false,
        classesAttended: 13,
        pastPurchases: { count: 1, mostRecent: '5 Class Pack' },
        nextBooking: { classId: 'cls_up2', className: 'Power Flow' },
        currency: 'USD',
      });
      expect(result['memberships'].map((p: Json) => p['id'])).toEqual([
        'sub_regular',
      ]);
      expect(result['packs'].map((p: Json) => p['id'])).toEqual(['pk_guest']);
      expect(result['lastVisit']['at']).toBe(
        fixtures.bookings.find((b) => b['reservation_id'] === 'res_p1a')![
          'class_time'
        ],
      );
      // Successful payments only: 150 + 150 + 16 + 5. The failed 150 charge
      // is not spend.
      expect(result['spendLast365Days']).toBe(321);
    });

    it('client_overview should keep account credits in spend and note unreadable payments', async () => {
      const converted = await call('client_overview', {
        clientId: 'cli_converted',
      });
      // pay_08's $50 refund went to account credit, so the $150 still counts.
      expect(converted['spendLast365Days']).toBe(150);
      expect(converted['hasUnlimitedCredits']).toBe(false);
      fixtures.override = (r) =>
        r.path.endsWith('/payments') ? { status: 403, body: {} } : undefined;
      clearCache();
      const noPayments = await call('client_overview', {
        clientId: 'cli_pack',
      });
      expect(noPayments['spendLast365Days']).toBeNull();
      expect(noPayments['coverageNotes'].at(-1)).toContain(
        'Payments could not be read',
      );
      expect(noPayments['packs'][0]).toMatchObject({
        id: 'pk_pack',
        creditsRemaining: 4,
      });
      expect(noPayments['lastVisit']).toBeNull();
    });

    it('find_clients_by_tag_or_segment should match tags by name or id', async () => {
      const byName = await call('find_clients_by_tag_or_segment', {
        tag: 'vip',
      });
      expect(byName['clients'].map((c: Json) => c['id']).sort()).toEqual([
        'cli_pastdue',
        'cli_regular',
      ]);
      const byId = await call('find_clients_by_tag_or_segment', {
        tag: 'tag_new',
        limit: 1,
      });
      expect(byId['total']).toBe(1);
      expect(
        await fail('find_clients_by_tag_or_segment', { segment: 'whales' }),
      ).toContain("Segments (such as 'whales') are not available");
      expect(await fail('find_clients_by_tag_or_segment')).toContain(
        'Give tag',
      );
    });
  });

  describe('payments', () => {
    it('find_payment should look up a payment by id', async () => {
      const result = await call('find_payment', { paymentId: 'pay_09' });
      expect(result).toMatchObject({
        paymentId: 'pay_09',
        amount: 16,
        amountRefunded: 0,
        tax: 1.2,
        currency: 'USD',
        category: ['retailProduct'],
        pricingOption: ['Mat Rental', 'Water'],
        channel: 'widget',
      });
    });

    it('find_payment should tell account credits from refunds', async () => {
      const credited = await call('find_payment', { paymentId: 'pay_08' });
      expect(credited).toMatchObject({
        status: 'credited',
        rawStatus: 'succeeded',
        amount: 150,
        amountRefunded: 0,
        amountCredited: 50,
      });
      const refunded = await call('find_payment', { paymentId: 'pay_12' });
      expect(refunded).toMatchObject({
        status: 'refunded',
        amountRefunded: 200,
        amountCredited: 0,
      });
    });

    it('find_payment should find a payment by Stripe invoice id', async () => {
      const result = await call('find_payment', { invoiceId: 'in_test_0005' });
      expect(result).toMatchObject({
        paymentId: 'pay_05',
        status: 'requires_payment_method',
        invoiceId: 'in_test_0005',
      });
      expect(
        await fail('find_payment', { invoiceId: 'in_missing', searchDays: 10 }),
      ).toContain('No payment with invoice id in_missing in the last 10 days');
      expect(await fail('find_payment', { orderNumber: 12 })).toContain(
        'Pass paymentId or invoiceId',
      );
    });
  });

  describe('reports through the tools', () => {
    it('list_reports and describe_report should expose the catalog', async () => {
      const catalog = await call('list_reports');
      expect(catalog['totalReports']).toBeGreaterThan(20);
      const description = await call('describe_report', { report: 'salesAll' });
      expect(description['dateField']).toBe('creation_date');
      expect(await fail('describe_report', { report: 'retention' })).toContain(
        'Closest alternative: clientRetentionByVisit',
      );
    });

    it('run_report should run with filters and return aggregates', async () => {
      const result = await call('run_report', {
        report: 'salesSuccessful',
        ...lastDays(27),
        filters: [{ field: 'category', operator: '=', value: 'Class Pack' }],
        fields: ['payment_id', 'total_amount'],
      });
      expect(result['totalRows']).toBe(2);
      expect(result['aggregates']['totals']['total_amount']).toBe(239);
    });

    it('run_report should reject an invalid operator before running', async () => {
      expect(
        await fail('run_report', {
          report: 'salesAll',
          filters: [{ field: 'status', operator: 'like', value: 'x' }],
        }),
      ).toMatch(/operator/i);
      expect(fixtures.requests).toHaveLength(0);
    });
  });

  describe('studio_kpis', () => {
    it('should score a period without comparison', async () => {
      const result = await call('studio_kpis', {
        ...lastDays(27),
        compareTo: 'none',
      });
      expect(result['comparison']).toBeNull();
      const values = Object.fromEntries(
        Object.entries(result['metrics'] as Record<string, Json>).map(
          ([k, v]) => [k, v['value']],
        ),
      );
      // Gross is salesSuccessful's total: pay_12, fully refunded in cash, is
      // left out but counted in refunds; pay_08's account credit is a sale.
      expect(values).toEqual({
        grossRevenue: 585,
        refunds: 200,
        revenueAfterRefunds: 585,
        payments: 7,
        bookings: 4,
        attendance: 2,
        lateCancels: 1,
        newLeads: 3,
        newClients: 3,
        newSubscriptions: 1,
        introConversionRate: 33.3,
      });
      expect(result['current']).toEqual({
        activeMemberships: 4,
        recurringRevenueAtListPrice: 600,
        membershipsWithKnownPrice: 4,
      });
      expect(result['truncated']).toBe(false);
    });

    it('should compare with the previous period', async () => {
      const result = await call('studio_kpis', lastDays(27));
      expect(result['comparison']).toMatchObject({
        compareTo: 'previousPeriod',
        endDate: addDays(today(), -28),
      });
      const gross = result['metrics']['grossRevenue'];
      // pay_01 (35 days ago) and pay_04 (33 days ago) fall in the prior 28 days.
      expect(gross).toEqual({
        value: 585,
        previous: 300,
        change: 285,
        changePercent: 95,
      });
      expect(
        result['metrics']['attendance']['changePercent'],
      ).not.toBeUndefined();
    });

    it('should report a zero previous value without a percent change', async () => {
      const result = await call('studio_kpis', {
        ...lastDays(6),
        compareTo: 'sameLastYear',
      });
      expect(result['metrics']['grossRevenue']).toMatchObject({
        previous: 0,
        changePercent: null,
      });
    });

    it('should default to last month and check the dates', async () => {
      const result = await call('studio_kpis', { compareTo: 'none' });
      expect(result['period']['startDate']).toMatch(/-01$/);
      expect(await fail('studio_kpis', { startDate: today() })).toContain(
        'Give both startDate and endDate, or a period.',
      );
      expect(
        await fail('studio_kpis', {
          startDate: addDays(today(), -400),
          endDate: today(),
        }),
      ).toContain('at most 366 days');
    });
  });

  describe('sales_summary', () => {
    it('should break sales down by category, pricing option, source, refunds and tips', async () => {
      const result = await call('sales_summary', {
        ...lastDays(27),
        compareTo: 'none',
      });
      expect(result['totals']).toEqual({
        gross: { value: 585 },
        refunds: { value: 200 },
        payments: { value: 7 },
        tips: { value: 5 },
      });
      const { category, pricingOption, source, refunds, tips } =
        result['breakdowns'];
      expect(category['rows'][0]).toEqual({
        key: 'Subscription',
        amount: 300,
        count: 2,
        netSales: 300,
      });
      expect(category['total']).toBe(560);
      expect(pricingOption['rows'].map((r: Json) => r['key'])).toEqual([
        'Unlimited Monthly',
        '10 Class Pack',
        'Intro Week Unlimited',
        'Tip',
      ]);
      expect(source['rows']).toEqual([
        { key: 'App signup', amount: 150, count: 1 },
        { key: 'Website signup', amount: 39, count: 1 },
        { key: 'unknown', amount: 25, count: 1 },
      ]);
      // pay_08's $50 went to account credit: counted apart from refunds.
      expect(refunds).toEqual({
        total: 200,
        count: 1,
        topOfferings: [{ key: '10 Class Pack', amount: 200 }],
        credited: { total: 50, count: 1 },
      });
      expect(tips).toEqual({ total: 5, count: 1 });
    });

    it('should add previous amounts when comparing', async () => {
      const result = await call('sales_summary', {
        ...lastDays(27),
        breakdowns: ['category', 'refunds', 'tips'],
      });
      expect(Object.keys(result['breakdowns']).sort()).toEqual([
        'category',
        'refunds',
        'tips',
      ]);
      expect(result['totals']['gross']).toMatchObject({
        value: 585,
        previous: 300,
      });
      const subscription = result['breakdowns']['category']['rows'][0];
      expect(subscription).toMatchObject({
        key: 'Subscription',
        previousAmount: 300,
      });
      expect(result['breakdowns']['refunds']).toMatchObject({
        previousTotal: 0,
        previousCount: 0,
      });
      expect(result['breakdowns']['tips']).toMatchObject({
        previousTotal: 0,
        previousCount: 0,
      });
    });
  });

  describe('schedule_attention', () => {
    it('should flag under-filled, waitlisted and unassigned classes', async () => {
      const result = await call('schedule_attention');
      expect(result['classesChecked']).toBe(3);
      expect(result['counts']).toEqual({
        underFilled: 1,
        waitlisted: 1,
        noTeacher: 1,
      });
      expect(result['underFilled'][0]).toMatchObject({
        id: 'cls_up1',
        fillPercent: 10,
      });
      expect(result['waitlisted'][0]['id']).toBe('cls_up2');
      expect(result['noTeacher'][0]['id']).toBe('cls_up1');
      expect(result['omitted']).toEqual(['openSubRequests']);
    });

    it('should honor the threshold, location and window', async () => {
      const strict = await call('schedule_attention', { minFillPercent: 5 });
      expect(strict['counts']['underFilled']).toBe(0);
      const elsewhere = await call('schedule_attention', {
        locationId: 'loc_other',
      });
      expect(elsewhere['classesChecked']).toBe(0);
      const twoWeeks = await call('schedule_attention', { days: 14 });
      // The uncapped workshop is never under-filled.
      expect(twoWeeks['classesChecked']).toBe(4);
      expect(twoWeeks['counts']['underFilled']).toBe(1);
    });
  });

  describe('clients_at_risk', () => {
    it('should find every supported risk in the synthetic studio', async () => {
      const result = await call('clients_at_risk');
      expect(result['totals']).toEqual({
        past_due: 2,
        past_due_lost: null,
        cancel_pending: 1,
        contract_ending: null,
        churn_risk: null,
        lapsed_regular: 1,
        pack_expiring_unused: 1,
        intro_expiring: 1,
        intro_stalled: 1,
        intro_cold: 1,
      });
      expect(result['totalPeople']).toBe(8);
      const people = new Map<string, Json>(
        result['people'].map((p: Json) => [p['clientId'], p]),
      );
      expect(
        Object.fromEntries([...people].map(([id, p]) => [id, p['reasons']])),
      ).toEqual({
        cli_pastdue: ['past_due'],
        cli_pastdue2: ['past_due'],
        cli_cancel: ['cancel_pending'],
        cli_intro_exp: ['intro_expiring'],
        cli_pack: ['pack_expiring_unused'],
        cli_lapsed: ['lapsed_regular'],
        cli_intro_stalled: ['intro_stalled'],
        cli_intro_cold: ['intro_cold'],
      });
      // Ordered by the most urgent reason.
      expect(result['people'].map((p: Json) => p['reasons'][0])).toEqual([
        'past_due',
        'past_due',
        'cancel_pending',
        'intro_expiring',
        'pack_expiring_unused',
        'lapsed_regular',
        'intro_stalled',
        'intro_cold',
      ]);
      expect(result['unsupportedReasons']).toHaveProperty('churn_risk');
      expect(result['rules']).toHaveProperty('lapsed_regular');
      expect(result['rules']).not.toHaveProperty('churn_risk');
    });

    it('should explain each finding and say how to reach the client', async () => {
      const result = await call('clients_at_risk');
      const people = new Map<string, Json>(
        result['people'].map((p: Json) => [p['clientId'], p]),
      );
      expect(people.get('cli_pastdue')).toMatchObject({
        name: 'Blake Sample',
        membership: 'Unlimited Monthly',
        canEmail: true,
        canText: false,
        lastVisit: null,
      });
      expect(people.get('cli_pastdue')!['details'][0]).toMatch(
        /^Unlimited Monthly payment of 150 failed on \d{4}-\d{2}-\d{2}$/,
      );
      expect(people.get('cli_pastdue2')).toMatchObject({
        details: ['Unlimited Monthly is past due'],
        canEmail: false,
      });
      expect(people.get('cli_lapsed')!['details']).toEqual([
        '18 visits in the 9 weeks before the last 3, 0 since',
      ]);
      expect(people.get('cli_lapsed')!['lastVisit']).toMatch(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
      );
      expect(people.get('cli_pack')!['details'][0]).toMatch(
        /^4 credit\(s\) on 10 Class Pack expire /,
      );
      expect(people.get('cli_intro_exp')!['details'][0]).toMatch(
        /^Intro Week Unlimited ends .*, not converted$/,
      );
    });

    it('should filter by reason and limit the people listed', async () => {
      const result = await call('clients_at_risk', {
        reasons: ['intro_stalled', 'intro_cold', 'churn_risk'],
        limit: 1,
      });
      expect(result['totalPeople']).toBe(2);
      expect(result['people']).toHaveLength(1);
      expect(result['people'][0]['clientId']).toBe('cli_intro_stalled');
      expect(result['totals']).toEqual({
        intro_stalled: 1,
        intro_cold: 1,
        churn_risk: null,
      });
      expect(Object.keys(result['rules']).sort()).toEqual([
        'intro_cold',
        'intro_stalled',
      ]);
    });

    it('should reject unknown reasons and limits over 25', async () => {
      await fail('clients_at_risk', { reasons: ['bored'] });
      await fail('clients_at_risk', { limit: 26 });
    });

    describe('rule edges', () => {
      const reasonsFor = async (clientId: string) => {
        const result = await call('clients_at_risk');
        return (
          result['people'].find((p: Json) => p['clientId'] === clientId)?.[
            'reasons'
          ] ?? []
        );
      };
      const set = (list: Json[], id: string, key: string, value: unknown) => {
        clearCache();
        const idKey = 'reservation_id' in list[0]! ? 'reservation_id' : 'id';
        list.find((x) => x[idKey] === id)![key] = value;
      };

      it('past_due: a later successful charge clears an earlier failure', async () => {
        // cli_regular failed 35 days ago, then paid 5 days ago.
        expect(await reasonsFor('cli_regular')).toEqual([]);
        // Make the latest charge fail instead.
        set(fixtures.payments, 'pay_03', 'status', 'card_declined');
        expect(await reasonsFor('cli_regular')).toEqual(['past_due']);
      });

      it('past_due: charges older than 45 days do not count', async () => {
        set(
          fixtures.payments,
          'pay_05',
          'created_at',
          new Date(Date.now() - 50 * DAY).toISOString(),
        );
        set(
          fixtures.payments,
          'pay_04',
          'created_at',
          new Date(Date.now() - 60 * DAY).toISOString(),
        );
        expect(await reasonsFor('cli_pastdue')).toEqual([]);
      });

      it('cancel_pending: a past cancel date or an intro offer does not count', async () => {
        set(
          fixtures.subscriptions,
          'sub_cancel',
          'cancel_at_date',
          new Date(Date.now() - DAY).toISOString(),
        );
        expect(await reasonsFor('cli_cancel')).toEqual([]);
      });

      it('pack_expiring_unused: needs credits left and an expiry within 30 days', async () => {
        set(fixtures.packs, 'pk_pack', 'remaining_uses', 0);
        expect(await reasonsFor('cli_pack')).toEqual([]);
        set(fixtures.packs, 'pk_pack', 'remaining_uses', 2);
        set(
          fixtures.packs,
          'pk_pack',
          'end_date',
          new Date(Date.now() + 31 * DAY).toISOString(),
        );
        clearCache();
        expect(await reasonsFor('cli_pack')).toEqual([]);
      });

      it('pack_expiring_unused: guest passes and unlimited packs are skipped', async () => {
        set(
          fixtures.packs,
          'pk_guest',
          'end_date',
          new Date(Date.now() + 3 * DAY).toISOString(),
        );
        expect(await reasonsFor('cli_regular')).toEqual([]);
        set(fixtures.packs, 'pk_pack', 'remaining_uses', 999_999);
        clearCache();
        expect(await reasonsFor('cli_pack')).toEqual([]);
      });

      it('lapsed_regular: a recent visit means not lapsed', async () => {
        fixtures.bookings.push({
          ...fixtures.bookings.find(
            (b) => b['reservation_id'] === 'bk_lapsed_17',
          )!,
          reservation_id: 'bk_lapsed_back',
          class_time: new Date(Date.now() - 3 * DAY).toISOString(),
          date_purchased: new Date(Date.now() - 4 * DAY).toISOString(),
        });
        expect(await reasonsFor('cli_lapsed')).toEqual([]);
      });

      it('lapsed_regular: fewer than one visit a week is not a regular', async () => {
        fixtures.bookings = fixtures.bookings.filter(
          (b) =>
            b['client_id'] !== 'cli_lapsed' ||
            Number(String(b['reservation_id']).split('_').pop()) % 3 === 0,
        );
        expect(await reasonsFor('cli_lapsed')).toEqual([]);
      });

      it('lapsed_regular: needs two weeks of history', async () => {
        fixtures.bookings = fixtures.bookings.filter(
          (b) => b['client_id'] !== 'cli_lapsed',
        );
        // Five visits, all in the last 5 weeks, the last 22 days ago.
        for (let k = 0; k < 5; k++) {
          fixtures.bookings.push({
            reservation_id: `bk_new_${k}`,
            client_id: 'cli_lapsed',
            class_time: new Date(Date.now() - (34 - 3 * k) * DAY).toISOString(),
            date_purchased: new Date(Date.now() - 40 * DAY).toISOString(),
            status: 'checkedIn',
          });
        }
        expect(await reasonsFor('cli_lapsed')).toEqual([]);
      });

      it('intro rules: an unused intro offer is skipped', async () => {
        fixtures.bookings = fixtures.bookings.filter(
          (b) => b['purchase_id'] !== 'pk_intro_exp',
        );
        expect(await reasonsFor('cli_intro_exp')).toEqual([]);
      });

      it('intro rules: a canceled booking does not count as use', async () => {
        set(fixtures.bookings, 'bk_stalled', 'status', 'standard cancel');
        expect(await reasonsFor('cli_intro_stalled')).toEqual([]);
      });

      it('intro rules: a booking after the offer ended does not count', async () => {
        set(
          fixtures.packs,
          'pk_intro_cold',
          'end_date',
          new Date(Date.now() - 59 * DAY).toISOString(),
        );
        expect(await reasonsFor('cli_intro_cold')).toEqual([]);
      });

      it('intro rules: a cancellation within an hour of purchase does not end the offer', async () => {
        const start = Date.parse(
          String(
            fixtures.packs.find((p) => p['id'] === 'pk_intro_cold')![
              'start_date'
            ],
          ),
        );
        set(
          fixtures.packs,
          'pk_intro_cold',
          'cancellation_date',
          new Date(start + 30 * 60_000).toISOString(),
        );
        expect(await reasonsFor('cli_intro_cold')).toEqual(['intro_cold']);
        clearCache();
        set(
          fixtures.packs,
          'pk_intro_cold',
          'cancellation_date',
          new Date(start + 2 * 3_600_000).toISOString(),
        );
        expect(await reasonsFor('cli_intro_cold')).toEqual([]);
      });

      it('intro rules: a later paid purchase means converted', async () => {
        fixtures.packs.push({
          id: 'pk_bought',
          client_id: 'cli_intro_stalled',
          name: '10 Class Pack',
          type: 'pack',
          status: 'ACTIVE',
          start_date: new Date(Date.now() - DAY).toISOString(),
          end_date: new Date(Date.now() + 90 * DAY).toISOString(),
          remaining_uses: 10,
          price: 200,
        });
        expect(await reasonsFor('cli_intro_stalled')).toEqual([]);
      });

      it('intro rules: a guest pass or free item is not a conversion', async () => {
        fixtures.packs.push(
          {
            id: 'pk_free',
            client_id: 'cli_intro_cold',
            name: 'Community Class',
            type: 'pack',
            status: 'EXPIRED',
            start_date: new Date(Date.now() - 50 * DAY).toISOString(),
            end_date: new Date(Date.now() - 40 * DAY).toISOString(),
            price: 0,
          },
          {
            id: 'pk_guest2',
            client_id: 'cli_intro_cold',
            name: 'Guest Pass',
            type: 'pack',
            status: 'EXPIRED',
            start_date: new Date(Date.now() - 50 * DAY).toISOString(),
            end_date: new Date(Date.now() - 40 * DAY).toISOString(),
            price: 20,
          },
        );
        expect(await reasonsFor('cli_intro_cold')).toEqual(['intro_cold']);
      });

      it('intro rules: an upcoming booking keeps an intro client off the stalled list', async () => {
        fixtures.bookings.push({
          reservation_id: 'bk_stalled_next',
          client_id: 'cli_intro_stalled',
          class_time: new Date(Date.now() + 2 * DAY).toISOString(),
          date_purchased: new Date(Date.now() - DAY).toISOString(),
          status: 'confirmed',
        });
        expect(await reasonsFor('cli_intro_stalled')).toEqual([]);
      });

      it('intro rules: offers older than 120 days are not flagged', async () => {
        set(
          fixtures.packs,
          'pk_intro_cold',
          'start_date',
          new Date(Date.now() - 121 * DAY).toISOString(),
        );
        set(
          fixtures.bookings,
          'bk_cold',
          'class_time',
          new Date(Date.now() - 119 * DAY).toISOString(),
        );
        set(
          fixtures.bookings,
          'bk_cold',
          'date_purchased',
          new Date(Date.now() - 120 * DAY).toISOString(),
        );
        expect(await reasonsFor('cli_intro_cold')).toEqual([]);
      });
    });
  });

  describe('studio_brief', () => {
    it('should rank findings by dollars at stake, with counts only', async () => {
      const result = await call('studio_brief');
      expect(
        result['findings'].map((f: Json) => [
          f['reason'],
          f['count'],
          f['people'],
          f['estimatedDollars'],
        ]),
      ).toEqual([
        ['past_due', 2, 2, 300],
        ['cancel_pending', 1, 1, 150],
        ['intro_cold', 1, 1, 59],
        ['intro_stalled', 1, 1, 49],
        ['intro_expiring', 1, 1, 39],
        ['pack_expiring_unused', 1, 1, null],
        ['lapsed_regular', 1, 1, null],
      ]);
      result['findings'].forEach((f: Json) => expect(f['rule']).toBeTruthy());
      expect(JSON.stringify(result)).not.toContain('Sample');
      expect(result['schedule']).toEqual({
        next3Days: { classes: 3, underFilled: 1, noTeacher: 1 },
      });
      expect(result['omitted'].sort()).toEqual([
        'churn_risk',
        'contract_ending',
        'past_due_lost',
      ]);
    });

    it('should leave out reasons with no findings', async () => {
      fixtures.subscriptions = fixtures.subscriptions.filter(
        (s) => s['id'] !== 'sub_cancel',
      );
      const result = await call('studio_brief');
      expect(result['findings'].map((f: Json) => f['reason'])).not.toContain(
        'cancel_pending',
      );
    });
  });
});
