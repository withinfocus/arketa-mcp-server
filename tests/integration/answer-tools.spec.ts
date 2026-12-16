import { test, expect } from './setup.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const TZ = 'America/New_York';
const localDay = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));

test.describe('Answer tools against the mock Partner API', () => {
  test('get_studio_context should describe the synthetic studio', async ({
    mcpClient,
  }) => {
    const ctx = await mcpClient.callToolJson<Json>('get_studio_context');
    expect(ctx['studio']).toMatchObject({
      timezone: TZ,
      currency: 'USD',
    });
    expect(ctx['locations'][0]['rooms']).toHaveLength(2);
    expect(ctx['instructors'].map((i: Json) => i['name'])).toEqual([
      'Jordan Placeholder',
      'Riley Fixture',
    ]);
  });

  test('studio_brief should rank what needs attention', async ({
    mcpClient,
  }) => {
    const brief = await mcpClient.callToolJson<Json>('studio_brief');
    const reasons = brief['findings'].map((f: Json) => f['reason']);
    expect(reasons).toEqual([
      'past_due',
      'cancel_pending',
      'intro_cold',
      'intro_stalled',
      'intro_expiring',
      'pack_expiring_unused',
      'lapsed_regular',
    ]);
    expect(brief['findings'][0]).toMatchObject({
      count: 2,
      estimatedDollars: 300,
    });
    expect(brief['schedule']['next3Days']).toEqual({
      classes: 3,
      underFilled: 1,
      noTeacher: 1,
    });
    expect(JSON.stringify(brief)).not.toContain('@example.com');
  });

  test('clients_at_risk should name the people behind each reason', async ({
    mcpClient,
  }) => {
    const risk = await mcpClient.callToolJson<Json>('clients_at_risk');
    expect(risk['totalPeople']).toBe(8);
    const byClient = Object.fromEntries(
      risk['people'].map((p: Json) => [p['clientId'], p['reasons']]),
    );
    expect(byClient).toEqual({
      cli_pastdue: ['past_due'],
      cli_pastdue2: ['past_due'],
      cli_cancel: ['cancel_pending'],
      cli_intro_exp: ['intro_expiring'],
      cli_pack: ['pack_expiring_unused'],
      cli_lapsed: ['lapsed_regular'],
      cli_intro_stalled: ['intro_stalled'],
      cli_intro_cold: ['intro_cold'],
    });

    const lapsed = await mcpClient.callToolJson<Json>('clients_at_risk', {
      reasons: ['lapsed_regular'],
    });
    expect(lapsed['people']).toEqual([
      expect.objectContaining({
        clientId: 'cli_lapsed',
        name: 'Finley Sample',
        canEmail: true,
      }),
    ]);
  });

  test('schedule_attention should flag the next few days', async ({
    mcpClient,
  }) => {
    const result = await mcpClient.callToolJson<Json>('schedule_attention', {
      days: 3,
    });
    expect(result['counts']).toEqual({
      underFilled: 1,
      waitlisted: 1,
      noTeacher: 1,
    });
    expect(result['waitlisted'][0]).toMatchObject({
      name: 'Power Flow',
      waitlistCount: 3,
    });
  });

  test('get_schedule and get_class_roster should read the live calendar', async ({
    mcpClient,
  }) => {
    const schedule = await mcpClient.callToolJson<Json>('get_schedule', {
      startDate: localDay(-6),
      endDate: localDay(0),
    });
    expect(schedule['classes'].map((c: Json) => c['id']).sort()).toEqual([
      'cls_past1',
      'cls_past2',
    ]);
    const roster = await mcpClient.callToolJson<Json>('get_class_roster', {
      classId: 'cls_past1',
    });
    expect(roster['counts']).toEqual({
      checkedIn: 1,
      booked: 1,
      waitlisted: 0,
      canceled: 1,
    });
  });

  test('search_clients then client_overview should describe one client', async ({
    mcpClient,
  }) => {
    const found = await mcpClient.callToolJson<Json>('search_clients', {
      email: 'avery@example.com',
    });
    const id = found['clients'][0]['id'];
    expect(id).toBe('cli_regular');

    const overview = await mcpClient.callToolJson<Json>('client_overview', {
      clientId: id,
    });
    expect(overview).toMatchObject({
      classesAttended: 13,
      creditsRemaining: 1,
      spendLast365Days: 321,
      nextBooking: { className: 'Power Flow' },
    });
    expect(overview['memberships'][0]['name']).toBe('Unlimited Monthly');
  });

  test('studio_kpis should score a period and compare it', async ({
    mcpClient,
  }) => {
    const kpis = await mcpClient.callToolJson<Json>('studio_kpis', {
      startDate: localDay(-27),
      endDate: localDay(0),
    });
    expect(kpis['metrics']['grossRevenue']).toEqual({
      value: 585,
      previous: 300,
      change: 285,
      changePercent: 95,
    });
    // A cash refund; the card payment's account credit is not a refund.
    expect(kpis['metrics']['refunds']['value']).toBe(200);
    expect(kpis['metrics']['attendance']['value']).toBe(2);
    expect(kpis['current']['activeMemberships']).toBe(4);
  });

  test('sales_summary should break sales down', async ({ mcpClient }) => {
    const sales = await mcpClient.callToolJson<Json>('sales_summary', {
      startDate: localDay(-27),
      endDate: localDay(0),
      compareTo: 'none',
      breakdowns: ['category', 'refunds'],
    });
    expect(sales['totals']['gross']).toEqual({ value: 585 });
    expect(sales['breakdowns']['category']['total']).toBe(560);
    expect(sales['breakdowns']['refunds']).toMatchObject({
      total: 200,
      count: 1,
      credited: { total: 50, count: 1 },
    });
  });

  test('find_payment should find a charge by invoice id', async ({
    mcpClient,
  }) => {
    const payment = await mcpClient.callToolJson<Json>('find_payment', {
      invoiceId: 'in_test_0005',
    });
    expect(payment).toMatchObject({
      paymentId: 'pay_05',
      amount: 150,
      status: 'requires_payment_method',
    });
  });

  test('forms tools should read the form catalog and answers', async ({
    mcpClient,
  }) => {
    const forms = await mcpClient.callToolJson<Json>('list_forms');
    expect(forms['forms']).toHaveLength(2);
    const responses = await mcpClient.callToolJson<Json>('list_form_responses');
    expect(responses['responses'][0]['name']).toBe('Gray Sample');
  });
});
