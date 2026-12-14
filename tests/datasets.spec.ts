import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { clearCache, getStudioContext } from '../src/data.js';
import {
  CLASS_SALE_CATEGORIES,
  bookingHistory,
  bookingLookbackDays,
  categoryLabel,
  classFields,
  clientName,
  clientRows,
  creditsLeft,
  isFailedPayment,
  isGuestPass,
  isIntroOffer,
  isLateCancel,
  isSubscriptionType,
  isSuccessfulPayment,
  isUnlimitedCredits,
  isVisit,
  lower,
  maxRosterClasses,
  paymentRows,
  purchasePrice,
  purchaseRows,
  reservationRows,
  rosterStatus,
  sourceLabel,
  statusLabel,
  studioChecksIn,
  subscriptionRows,
  unitsSold,
  visitHistory,
} from '../src/datasets.js';
import { localDate, resolveRange } from '../src/time.js';
import {
  type Fixtures,
  TEST_TIMEZONE,
  buildFixtures,
  installMockApi,
} from './mock-arketa.js';

const DAY = 86_400_000;

describe('Dataset helpers', () => {
  describe('payment status', () => {
    it.each([
      ['succeeded', true],
      ['Paid', true],
      ['complete', true],
      ['captured', true],
      ['refunded', false],
      ['succeeded_refunded', false],
      ['requires_payment_method', false],
      [null, false],
    ])('isSuccessfulPayment(%p) is %p', (status, expected) => {
      expect(isSuccessfulPayment(status)).toBe(expected);
    });

    it.each([
      ['failed', true],
      ['Declined', true],
      ['error', true],
      ['requires_payment_method', true],
      ['succeeded', false],
      [undefined, false],
    ])('isFailedPayment(%p) is %p', (status, expected) => {
      expect(isFailedPayment(status)).toBe(expected);
    });
  });

  describe('rosterStatus', () => {
    it.each([
      [{ status: 'ATTENDED' }, 'checkedIn'],
      [{ status: 'checkedIn' }, 'checkedIn'],
      [{ status: 'BOOKED' }, 'booked'],
      [{ status: 'confirmed' }, 'booked'],
      [{ status: 'reserved' }, 'booked'],
      [{ status: 'WAITLISTED' }, 'waitlisted'],
      [{ status: 'standard cancel' }, 'canceled'],
      [{ status: 'penalty cancel' }, 'canceled'],
      [{ status: 'CANCELLED' }, 'canceled'],
      [{ status: null }, 'booked'],
      [{ status: null, checked_in: true }, 'checkedIn'],
      [{ checked_in_at: '2026-01-01T10:00:00Z' }, 'checkedIn'],
      // An explicit booked status wins over a stray check-in flag.
      [{ status: 'BOOKED', checked_in: true }, 'booked'],
    ])('should map %p to %s', (entry, expected) => {
      expect(rosterStatus(entry)).toBe(expected);
    });
  });

  describe('isLateCancel', () => {
    it('should read the flag or the status', () => {
      expect(isLateCancel({ late_cancel: true })).toBe(true);
      expect(isLateCancel({ status: 'penalty cancel' })).toBe(true);
      expect(isLateCancel({ status: 'LATE_CANCELLED' })).toBe(true);
      expect(isLateCancel({ status: 'standard cancel' })).toBe(false);
      expect(isLateCancel({ late_cancel: false, status: null })).toBe(false);
    });
  });

  describe('isVisit', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const past = new Date('2026-05-31T12:00:00Z');
    const future = new Date('2026-06-02T12:00:00Z');

    it('should count only check-ins at a studio that checks in', () => {
      expect(isVisit('checkedIn', past, now, true)).toBe(true);
      expect(isVisit('booked', past, now, true)).toBe(false);
      expect(isVisit('booked', past, now)).toBe(false);
    });

    it('should count past bookings at a studio that does not check in', () => {
      expect(isVisit('booked', past, now, false)).toBe(true);
      expect(isVisit('booked', future, now, false)).toBe(false);
      expect(isVisit('canceled', past, now, false)).toBe(false);
      expect(isVisit('waitlisted', past, now, false)).toBe(false);
    });
  });

  describe('studioChecksIn', () => {
    afterEach(() => {
      delete process.env['ARKETA_COUNTS_CHECK_INS'];
    });

    it('should detect check-ins from the data', () => {
      expect(studioChecksIn(['booked', 'checkedIn'])).toBe(true);
      expect(studioChecksIn(['booked', 'canceled'])).toBe(false);
      expect(studioChecksIn([])).toBe(false);
    });

    it('should honor ARKETA_COUNTS_CHECK_INS', () => {
      process.env['ARKETA_COUNTS_CHECK_INS'] = 'false';
      expect(studioChecksIn(['checkedIn'])).toBe(false);
      process.env['ARKETA_COUNTS_CHECK_INS'] = '1';
      expect(studioChecksIn(['booked'])).toBe(true);
      process.env['ARKETA_COUNTS_CHECK_INS'] = 'maybe';
      expect(studioChecksIn(['booked'])).toBe(false);
    });
  });

  describe('statusLabel', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const past = new Date('2026-05-01T12:00:00Z');
    const future = new Date('2026-07-01T12:00:00Z');

    it("should use Arketa's labels", () => {
      expect(statusLabel('canceled', true, past, now)).toBe('Late Canceled');
      expect(statusLabel('canceled', false, past, now)).toBe('Canceled');
      expect(statusLabel('checkedIn', false, past, now)).toBe('Checked In');
      expect(statusLabel('waitlisted', false, future, now)).toBe('Waitlisted');
      expect(statusLabel('booked', false, past, now)).toBe('No Show');
      expect(statusLabel('booked', false, future, now)).toBe('Booked');
    });
  });

  describe('credits', () => {
    it('should report unlimited packs as unlimited, not as credits', () => {
      expect(creditsLeft(4)).toBe(4);
      expect(creditsLeft(0)).toBe(0);
      expect(creditsLeft(999_990)).toBeNull();
      expect(creditsLeft(null)).toBeNull();
      expect(creditsLeft(undefined)).toBeNull();
      expect(isUnlimitedCredits(999_990)).toBe(true);
      expect(isUnlimitedCredits(900_000)).toBe(true);
      expect(isUnlimitedCredits(899_999)).toBe(false);
      expect(isUnlimitedCredits(null)).toBe(false);
    });
  });

  describe('offering names', () => {
    it.each([
      ['Intro Week Unlimited', true],
      ['Introductory Month', true],
      ['First-Timer Special', true],
      ['First Time Pass', true],
      ['New Student Special', true],
      ['New Client Offer', true],
      ['14 Day Trial', true],
      ['21 Days for $49', true],
      ['Unlimited Monthly', false],
      ['Introspection Workshop', false],
      ['10 Class Pack', false],
      [null, false],
    ])('isIntroOffer(%p) is %p', (name, expected) => {
      expect(isIntroOffer(name)).toBe(expected);
    });

    it('should recognize guest passes', () => {
      expect(isGuestPass('Member Guest Pass')).toBe(true);
      expect(isGuestPass('GUEST PASS')).toBe(true);
      expect(isGuestPass('Guest Speaker Event')).toBe(false);
      expect(isGuestPass(undefined)).toBe(false);
    });

    it('should recognize subscription types', () => {
      expect(isSubscriptionType('subscription')).toBe(true);
      expect(isSubscriptionType('Membership')).toBe(true);
      expect(isSubscriptionType('pack')).toBe(false);
      expect(isSubscriptionType(null)).toBe(false);
    });
  });

  describe('labels', () => {
    it("should use Arketa's category names, passing unknown keys through", () => {
      expect(categoryLabel('classPack')).toBe('Class Pack');
      expect(categoryLabel('dropin')).toBe('Drop In');
      expect(categoryLabel('retailProduct')).toBe('Retail Product');
      expect(categoryLabel('somethingNew')).toBe('somethingNew');
      expect(categoryLabel(null)).toBeNull();
      expect(CLASS_SALE_CATEGORIES.has('dropin')).toBe(true);
      expect(CLASS_SALE_CATEGORIES.has('bundle')).toBe(true);
      expect(CLASS_SALE_CATEGORIES.has('classPack')).toBe(false);
    });

    it('should name client sources', () => {
      expect(sourceLabel('widget_signup')).toBe('Website signup');
      expect(sourceLabel('classpass')).toBe('ClassPass');
      expect(sourceLabel('dashboard_add')).toBe('Added by staff');
      expect(sourceLabel('guest_reservation')).toBe('guest_reservation');
      expect(sourceLabel(undefined)).toBeNull();
    });

    it('should join client names and lower-case anything', () => {
      expect(clientName({ first_name: 'Pat', last_name: 'Sample' })).toBe(
        'Pat Sample',
      );
      expect(clientName({ first_name: 'Pat', last_name: null })).toBe('Pat');
      expect(clientName({})).toBeNull();
      expect(lower('ABC')).toBe('abc');
      expect(lower(null)).toBe('');
    });
  });

  describe('unitsSold', () => {
    it('should add up quantities in an order description', () => {
      expect(unitsSold('Order #12 - 3x Mat Rental, 1x Water', [])).toBe(4);
      expect(unitsSold('Order #A7 - 2x Towel', ['Towel'])).toBe(2);
    });

    it('should fall back to the number of offerings, at least one', () => {
      expect(unitsSold('Order #12 - Mat Rental', ['Mat Rental'])).toBe(1);
      expect(unitsSold('Membership renewal', ['A', 'B'])).toBe(2);
      expect(unitsSold(null, [])).toBe(1);
    });
  });

  describe('settings', () => {
    afterEach(() => {
      delete process.env['ARKETA_MAX_ROSTER_CLASSES'];
      delete process.env['ARKETA_BOOKING_LOOKBACK_DAYS'];
    });

    it('should default and override the roster cap and booking lookback', () => {
      expect(maxRosterClasses()).toBe(800);
      expect(bookingLookbackDays()).toBe(90);
      process.env['ARKETA_MAX_ROSTER_CLASSES'] = '5';
      process.env['ARKETA_BOOKING_LOOKBACK_DAYS'] = '30';
      expect(maxRosterClasses()).toBe(5);
      expect(bookingLookbackDays()).toBe(30);
      process.env['ARKETA_MAX_ROSTER_CLASSES'] = '-1';
      process.env['ARKETA_BOOKING_LOOKBACK_DAYS'] = '2.5';
      expect(maxRosterClasses()).toBe(800);
      expect(bookingLookbackDays()).toBe(90);
    });
  });
});

describe('Row builders over the mock Partner API', () => {
  let fixtures: Fixtures;
  let restore: () => void;
  const tz = TEST_TIMEZONE;
  const lastDays = (days: number) => {
    const today = localDate(new Date(), tz);
    return resolveRange(
      localDate(new Date(Date.now() - days * DAY), tz),
      today,
      tz,
    );
  };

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

  it('should turn payments into rows in main currency units', async () => {
    const ctx = await getStudioContext();
    const { rows, truncated } = await paymentRows(lastDays(27), ctx);
    expect(truncated).toBe(false);
    const ids = rows.map((r) => r['payment_id']).sort();
    expect(ids).toEqual([
      'pay_03',
      'pay_05',
      'pay_06',
      'pay_07',
      'pay_08',
      'pay_09',
      'pay_10',
      'pay_11',
      'pay_12',
    ]);
    const refund = rows.find((r) => r['payment_id'] === 'pay_08')!;
    expect(refund).toMatchObject({
      total_amount: 150,
      total_refunded: 50,
      net_sales: 100,
      currency: 'USD',
      category_key: 'subscription',
      category: 'Subscription',
      pricing_option: 'Unlimited Monthly',
      client_id: 'cli_converted',
      client_name: 'Jules Sample',
      client_email: 'jules@example.com',
      units: 1,
    });
    expect(refund['creation_date_local']).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    );
    const retail = rows.find((r) => r['payment_id'] === 'pay_09')!;
    expect(retail['units']).toBe(4);
    expect(retail['tax']).toBe(1.2);
  });

  it('should prefer amount_dollars when Arketa sends it', async () => {
    const ctx = await getStudioContext();
    const { rows } = await paymentRows(lastDays(65), ctx);
    expect(
      rows.find((r) => r['payment_id'] === 'pay_13')!['total_amount'],
    ).toBe(59);
  });

  it('should build reservation rows from rosters, joined to the export', async () => {
    const ctx = await getStudioContext();
    const set = await reservationRows(lastDays(6), ctx);
    expect(set.classes.map((c) => c.id).sort()).toEqual([
      'cls_past1',
      'cls_past2',
    ]);
    const byId = new Map(set.rows.map((r) => [r['reservation_id'], r]));
    expect(byId.get('res_p1a')).toMatchObject({
      class_name: 'Power Flow',
      instructor_name: 'Jordan Placeholder',
      location_name: 'Main Street Studio',
      client_name: 'Avery Sample',
      status: 'checkedIn',
      status_label: 'Checked In',
      checked_in: true,
      is_visit: true,
      spot_name: 'Mat 4',
      payment_method: 'membership',
      reservation_type: 'subscription',
    });
    expect(byId.get('res_p1b')).toMatchObject({
      status: 'booked',
      status_label: 'No Show',
      is_visit: false,
    });
    expect(byId.get('res_p1c')).toMatchObject({
      status: 'canceled',
      status_label: 'Late Canceled',
      late_cancel: true,
      package_name: '10 Class Pack',
    });
    expect(byId.get('res_p2b')).toMatchObject({
      status: 'waitlisted',
      instructor_name: 'Riley Fixture',
    });
  });

  it('should include canceled classes only when asked, and filter classes', async () => {
    const ctx = await getStudioContext();
    const all = await reservationRows(lastDays(6), ctx, {
      includeCanceledClasses: true,
      enrich: false,
    });
    expect(all.classes.map((c) => c.id)).toContain('cls_past_canceled');
    expect(all.rows.every((r) => r['reservation_type'] === null)).toBe(true);
    const flow = await reservationRows(lastDays(6), ctx, {
      classFilter: (c) => c.name === 'Gentle Stretch',
    });
    expect(flow.rows.map((r) => r['class_id'])).toEqual([
      'cls_past2',
      'cls_past2',
    ]);
  });

  it('should cap roster reads and say so', async () => {
    process.env['ARKETA_MAX_ROSTER_CLASSES'] = '1';
    const ctx = await getStudioContext();
    const set = await reservationRows(lastDays(6), ctx);
    expect(set.classes).toHaveLength(1);
    expect(set.truncated).toBe(true);
    expect(set.notes[0]).toContain('Read rosters for the first 1 of 2 classes');
  });

  it('should note when booking details cannot be read', async () => {
    fixtures.override = (r) =>
      r.path === '/reservations'
        ? { status: 403, body: { error: { code: 'forbidden' } } }
        : undefined;
    const ctx = await getStudioContext();
    const set = await reservationRows(lastDays(6), ctx);
    expect(set.rows.length).toBeGreaterThan(0);
    expect(set.notes.join(' ')).toContain('Booking details');
  });

  it('should describe a class with local time and names', async () => {
    const ctx = await getStudioContext();
    const c = {
      id: 'x',
      name: 'Night Flow',
      starts_at: '2026-01-16T03:30:00Z',
      duration_minutes: 60,
      canceled: false,
      instructor_ids: ['ins_1', 'ins_unknown'],
      location_id: 'loc_other',
    };
    expect(classFields(c, ctx)).toMatchObject({
      class_date: '2026-01-15',
      class_time_local: '2026-01-15 22:30',
      day_of_week: 'Thursday',
      hour: 22,
      instructor_id: 'ins_1',
      instructor_name: 'Jordan Placeholder, ins_unknown',
      location_name: null,
      room_id: null,
    });
  });

  it('should read visit history from the export by class time', async () => {
    const now = new Date();
    const { visits } = await visitHistory(
      new Date(now.getTime() - 30 * DAY),
      now,
    );
    const byClient = new Map<string, number>();
    for (const v of visits) {
      byClient.set(v.client_id, (byClient.get(v.client_id) ?? 0) + 1);
    }
    // The lapsed regular's last two visits, 27.5 and 24 days ago.
    expect(byClient.get('cli_lapsed')).toBe(2);
    expect(byClient.get('cli_converted')).toBe(2);
    expect(byClient.has('cli_pack')).toBe(false);
    const { bookings } = await bookingHistory(
      new Date(now.getTime() - 30 * DAY),
      new Date(now.getTime() + 30 * DAY),
    );
    expect(bookings.map((b) => b.reservation_id)).toContain('res_p1c');
  });

  it('should list purchases with list prices and credits', async () => {
    const ctx = await getStudioContext();
    const { rows } = await purchaseRows(ctx);
    const byId = new Map(rows.map((r) => [r['purchase_id'], r]));
    expect(byId.get('pk_pack')).toMatchObject({
      client_name: 'Emery Sample',
      product_name: '10 Class Pack',
      price: 200,
      credits_remaining: 4,
      unlimited_credits: false,
      subscription_status: 'active',
      renewal_date: null,
    });
    expect(byId.get('pk_intro_exp')).toMatchObject({
      credits_remaining: null,
      unlimited_credits: true,
    });
    // An active membership without a renewal date renews at its end date.
    const sub = byId.get('sub_regular')!;
    expect(sub['renewal_date']).toBe(sub['end_date']);
    // No price of its own: the offering's list price.
    expect(byId.get('sub_pastdue')!['price']).toBe(150);
  });

  it('should read purchase prices from the purchase, then the offering', async () => {
    const ctx = await getStudioContext();
    expect(purchasePrice({ price: 12, offering_id: 'off_10pack' }, ctx)).toBe(
      12,
    );
    expect(purchasePrice({ price: null, offering_id: 'off_10pack' }, ctx)).toBe(
      200,
    );
    expect(purchasePrice({ price: null, offering_id: 'gone' }, ctx)).toBeNull();
    expect(purchasePrice({ offering_id: null }, ctx)).toBeNull();
  });

  it('should list subscriptions without client joins when asked', async () => {
    const ctx = await getStudioContext();
    const { rows } = await subscriptionRows(ctx, false);
    expect(rows).toHaveLength(fixtures.subscriptions.length);
    expect(rows.every((r) => r['client_name'] === null)).toBe(true);
    expect(fixtures.requests.some((r) => r.path === '/clients')).toBe(false);
  });

  it('should build client rows with sources and filled-in stage names', async () => {
    const ctx = await getStudioContext();
    const { rows } = await clientRows(ctx);
    const byId = new Map(rows.map((r) => [r['client_id'], r]));
    expect(byId.get('cli_regular')).toMatchObject({
      client_name: 'Avery Sample',
      source: 'Website signup',
      source_key: 'widget_signup',
      lifecycle_stage: 'Member',
    });
    expect(byId.get('cli_intro_exp')).toMatchObject({
      lifecycle_stage_id: 'stage_member',
      lifecycle_stage: 'Member',
    });
    expect(byId.get('cli_pack')!['source']).toBe('ClassPass');
    expect(byId.get('cli_removed')!['removed']).toBe(true);
  });
});
