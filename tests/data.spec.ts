import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import {
  allClients,
  allForms,
  allPurchases,
  classesBetween,
  clearCache,
  clientsUpdatedBetween,
  currencyDigits,
  getAvailabilities,
  getClient,
  getClientPayments,
  getForm,
  getPayment,
  getRosters,
  getStudioContext,
  historyStart,
  listRooms,
  mapLimit,
  paymentsBetween,
  referralsBetween,
  reservationsCreatedBetween,
  roundMoney,
  submissionsFor,
  toMajor,
} from '../src/data.js';
import { type Fixtures, buildFixtures, installMockApi } from './mock-arketa.js';

const DAY = 86_400_000;

describe('Money helpers', () => {
  it('should know each currency precision', () => {
    expect(currencyDigits('usd')).toBe(2);
    expect(currencyDigits('JPY')).toBe(0);
    expect(currencyDigits('KWD')).toBe(3);
    expect(currencyDigits('NOT-A-CODE')).toBe(2);
  });

  it('should convert minor units to main units', () => {
    expect(toMajor(15000, 'USD')).toBe(150);
    expect(toMajor(1999, 'usd')).toBe(19.99);
    expect(toMajor(500, 'JPY')).toBe(500);
    expect(toMajor(null, 'USD')).toBe(0);
    expect(toMajor(undefined, 'USD')).toBe(0);
  });

  it('should round money to the given digits', () => {
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1.005 * 100) / 100).toBeCloseTo(1.005, 3);
    expect(roundMoney(12.3456, 1)).toBe(12.3);
  });
});

describe('Data layer over the mock Partner API', () => {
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

  describe('getStudioContext', () => {
    it('should load the studio and its directory lists across pages', async () => {
      const ctx = await getStudioContext();
      expect(ctx.timezone).toBe('America/New_York');
      expect(ctx.currency).toBe('USD');
      expect(ctx.studio.name).toBeNull();
      expect(ctx.services).toHaveLength(4);
      expect(ctx.instructorNames.get('ins_2')).toBe('Riley Fixture');
      expect(ctx.offeringById.get('off_10pack')?.price).toBe(200);
      expect(ctx.tagNames.get('tag_vip')).toBe('VIP');
      expect(ctx.unavailable).toEqual({});
      // Four services at a page size of four: a second, empty page is read.
      expect(
        fixtures.requests.filter((r) => r.path === '/services'),
      ).toHaveLength(1);
    });

    it('should apply the timezone and name overrides', async () => {
      process.env['ARKETA_TIMEZONE'] = 'Europe/London';
      process.env['ARKETA_STUDIO_NAME'] = 'Test Studio';
      const ctx = await getStudioContext();
      expect(ctx.timezone).toBe('Europe/London');
      expect(ctx.studio.name).toBe('Test Studio');
    });

    it('should fall back to UTC and USD when the studio leaves them out', async () => {
      fixtures.studio = { id: 's', name: 'X', timezone: null, currency: null };
      const ctx = await getStudioContext();
      expect(ctx.timezone).toBe('UTC');
      expect(ctx.currency).toBe('USD');
    });

    it('should name lists it cannot load instead of failing', async () => {
      fixtures.override = (r) =>
        r.path === '/tags' || r.path === '/offerings'
          ? {
              status: 403,
              body: { error: { code: 'forbidden', message: 'Missing scope' } },
            }
          : undefined;
      const ctx = await getStudioContext();
      expect(Object.keys(ctx.unavailable).sort()).toEqual([
        'offerings',
        'tags',
      ]);
      expect(ctx.unavailable['tags']).toContain('403');
      expect(ctx.tags).toEqual([]);
    });

    it('should fail when the studio itself cannot be read', async () => {
      fixtures.override = (r) =>
        r.path === '/studio'
          ? { status: 404, body: { error: { message: 'gone' } } }
          : undefined;
      await expect(getStudioContext()).rejects.toThrow('404');
    });
  });

  describe('cache', () => {
    it('should reuse loads until cleared', async () => {
      await allClients();
      const count = fixtures.requests.length;
      await allClients();
      expect(fixtures.requests).toHaveLength(count);
      clearCache();
      await allClients();
      expect(fixtures.requests.length).toBeGreaterThan(count);
    });

    it('should not cache a failed load', async () => {
      fixtures.override = () => ({ status: 404, body: {} });
      await expect(getClient('cli_regular')).rejects.toThrow();
      delete fixtures.override;
      await expect(getClient('cli_regular')).resolves.toMatchObject({
        first_name: 'Avery',
      });
    });
  });

  describe('paged and windowed lists', () => {
    it('should follow next_cursor through every page', async () => {
      const { records, truncated } = await allClients();
      expect(records).toHaveLength(fixtures.clients.length);
      expect(truncated).toBe(false);
      const pages = fixtures.requests.filter((r) => r.path === '/clients');
      expect(pages.length).toBe(Math.ceil(fixtures.clients.length / 4));
      expect(pages.slice(1).every((r) => r.query['cursor'])).toBe(true);
    });

    it('should read payments in calendar-month chunks of at most 31 days', async () => {
      const now = Date.now();
      const { records } = await paymentsBetween(
        new Date(now - 65 * DAY),
        new Date(now),
      );
      expect(records.map((p) => p.id)).toContain('pay_13');
      const windows = fixtures.requests.filter((r) => r.path === '/payments');
      for (const w of windows) {
        const from = Date.parse(w.query['from']!);
        const to = Date.parse(w.query['to']!);
        expect(to - from).toBeLessThanOrEqual(31 * DAY);
        expect(new Date(from).getUTCDate()).toBe(1);
      }
    });

    it('should filter month chunks to the exact range and reuse them', async () => {
      const now = Date.now();
      const { records } = await paymentsBetween(
        new Date(now - 4 * DAY),
        new Date(now),
      );
      expect(records.map((p) => p.id).sort()).toEqual([
        'pay_05',
        'pay_09',
        'pay_10',
      ]);
      const before = fixtures.requests.length;
      await paymentsBetween(new Date(now - 3.5 * DAY), new Date(now));
      // Same months: no new requests.
      expect(fixtures.requests.length).toBe(before);
    });

    it('should read the reservations export by booking date', async () => {
      const now = Date.now();
      const { records } = await reservationsCreatedBetween(
        new Date(now - 5.5 * DAY),
        new Date(now),
      );
      expect(records.map((r) => r.reservation_id).sort()).toEqual([
        'bk_conv_2',
        'res_p1a',
        'res_p1c',
        'res_p2a',
        'res_u2a',
      ]);
    });

    it('should split class reads into 31-day windows', async () => {
      const now = Date.now();
      const { records } = await classesBetween(
        new Date(now - 40 * DAY),
        new Date(now + 40 * DAY),
      );
      expect(records).toHaveLength(fixtures.classes.length);
      const windows = fixtures.requests.filter(
        (r) => r.path === '/classes' && !r.query['cursor'],
      );
      expect(windows).toHaveLength(3);
      expect(windows[1]!.query['from']).toBe(windows[0]!.query['to']);
    });

    it('should stop at the record cap and flag truncation', async () => {
      const now = Date.now();
      const { records, truncated } = await classesBetween(
        new Date(now - 40 * DAY),
        new Date(now + 40 * DAY),
        2,
      );
      expect(records).toHaveLength(2);
      expect(truncated).toBe(true);
    });

    it('should read clients updated in a window and referrals', async () => {
      const now = Date.now();
      const updated = await clientsUpdatedBetween(
        new Date(now - 7 * DAY),
        new Date(now),
      );
      expect(updated.records.map((c) => c.id).sort()).toEqual([
        'cli_intro_exp',
        'cli_regular',
      ]);
      const referrals = await referralsBetween(
        new Date(now - 30 * DAY),
        new Date(now),
      );
      expect(referrals.records[0]?.referred_user_id).toBe('cli_converted');
    });

    it('should list every purchase', async () => {
      const { records } = await allPurchases();
      expect(records).toHaveLength(
        fixtures.subscriptions.length + fixtures.packs.length,
      );
    });
  });

  describe('history start', () => {
    afterEach(() => {
      delete process.env['ARKETA_HISTORY_START'];
    });

    it('should use ARKETA_HISTORY_START when set', async () => {
      process.env['ARKETA_HISTORY_START'] = '2026-01-01';
      expect((await historyStart()).toISOString()).toBe(
        '2026-01-01T00:00:00.000Z',
      );
    });

    it('should start at the oldest client record', async () => {
      const oldest = Math.min(
        ...fixtures.clients.map((c) => Date.parse(String(c['created_at']))),
      );
      expect((await historyStart()).getTime()).toBe(oldest);
    });

    it('should not go back more than five years', async () => {
      process.env['ARKETA_HISTORY_START'] = 'not a date';
      fixtures.clients[0]!['created_at'] = '2001-01-01T00:00:00Z';
      const start = await historyStart();
      expect(Date.now() - start.getTime()).toBeLessThanOrEqual(
        5 * 365 * DAY + 1000,
      );
    });
  });

  describe('per-class and per-client reads', () => {
    it('should read rooms, rosters and availability', async () => {
      expect((await listRooms('loc_main')).map((r) => r.id)).toEqual([
        'room_a',
        'room_b',
      ]);
      const rosters = await getRosters(['cls_past1', 'cls_up2']);
      expect(rosters.get('cls_past1')).toHaveLength(3);
      expect(rosters.get('cls_up2')).toHaveLength(1);
      const availability = await getAvailabilities(['cls_up2', 'missing']);
      expect(availability.get('cls_up2')?.waitlist_count).toBe(3);
      expect(availability.get('missing')).toBeNull();
    });

    it('should read one client, payment and their payments', async () => {
      expect((await getPayment('pay_09')).amount).toBe(1600);
      const now = Date.now();
      const { records } = await getClientPayments(
        'cli_regular',
        new Date(now - 45 * DAY),
        new Date(now),
      );
      expect(records.map((p) => p.id).sort()).toEqual([
        'pay_01',
        'pay_02',
        'pay_03',
        'pay_09',
        'pay_10',
      ]);
    });

    it('should read forms, form details and submissions', async () => {
      expect((await allForms()).map((f) => f.form_id)).toEqual([
        'form_intake',
        'form_waiver',
      ]);
      expect((await getForm('form_intake')).fields[0]?.id).toBe('q1');
      await expect(getForm('form_waiver')).rejects.toThrow('404');
      expect((await submissionsFor('form_intake')).records).toHaveLength(2);
    });

    it('should map with the fan-out limit', async () => {
      await expect(mapLimit([1, 2, 3], async (n) => n * 2)).resolves.toEqual([
        2, 4, 6,
      ]);
    });
  });
});
