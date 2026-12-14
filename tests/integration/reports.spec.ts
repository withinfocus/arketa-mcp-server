import { test, expect } from './setup.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const localDay = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));

test.describe('Reports end to end', () => {
  test('list_reports and describe_report should expose the catalog', async ({
    mcpClient,
  }) => {
    const catalog = await mcpClient.callToolJson<Json>('list_reports');
    const ids = catalog['domains'].flatMap((d: Json) =>
      d['reports'].map((r: Json) => r['id']),
    );
    expect(ids).toEqual(
      expect.arrayContaining([
        'salesAll',
        'reservationsAll',
        'subscriptionsActive',
        'clientsLastVisit',
        'introOffersAll',
      ]),
    );
    const description = await mcpClient.callToolJson<Json>('describe_report', {
      report: 'attendanceAnalysis',
    });
    expect(description['dateField']).toBe('class_time');
    expect(description['parameters'][0]['name']).toBe('pivotField');
  });

  test('run_report salesAll should total, segment and page through payments', async ({
    mcpClient,
    mockApi,
  }) => {
    const result = await mcpClient.callToolJson<Json>('run_report', {
      report: 'salesAll',
      startDate: localDay(-27),
      endDate: localDay(0),
    });
    expect(result['totalRows']).toBe(9);
    expect(result['aggregates']['totals']).toEqual({
      total_amount: 935,
      total_refunded: 250,
      net_sales: 685,
    });
    expect(result['range']).toMatchObject({
      dateField: 'creation_date',
      timezone: 'America/New_York',
    });
    // The mock serves four records a page: the server followed next_cursor.
    const paged = mockApi.fixtures.requests.filter(
      (r) => r.path === '/payments' && r.query['cursor'],
    );
    expect(paged.length).toBeGreaterThan(0);
    // ...and never asked for more than 31 days at once.
    for (const r of mockApi.fixtures.requests.filter(
      (x) => x.path === '/payments',
    )) {
      const span = Date.parse(r.query['to']!) - Date.parse(r.query['from']!);
      expect(span).toBeLessThanOrEqual(31 * 86_400_000);
    }
  });

  test('run_report should filter, project and limit rows', async ({
    mcpClient,
  }) => {
    const result = await mcpClient.callToolJson<Json>('run_report', {
      report: 'salesSuccessful',
      startDate: localDay(-27),
      endDate: localDay(0),
      filters: [{ field: 'total_amount', operator: '>=', value: 100 }],
      fields: ['payment_id', 'total_amount'],
      limit: 1,
    });
    // 150, 200 and 150: the 39 intro offer and smaller sales are left out.
    expect(result['totalRows']).toBe(3);
    expect(result['returnedRows']).toBe(1);
    expect(Object.keys(result['rows'][0])).toEqual([
      'payment_id',
      'total_amount',
    ]);
  });

  test('run_report attendanceAnalysis should pivot visits', async ({
    mcpClient,
  }) => {
    const result = await mcpClient.callToolJson<Json>('run_report', {
      report: 'attendanceAnalysis',
      startDate: localDay(-6),
      endDate: localDay(0),
      parameters: [
        { name: 'pivotField', value: 'instructor_id, instructor_name' },
      ],
    });
    expect(
      result['rows'].map((r: Json) => r['instructor_name']).sort(),
    ).toEqual(['Jordan Placeholder', 'Riley Fixture']);
    expect(result['aggregates']['totals']['total_visits']).toBe(2);
  });

  test('run_report snapshot reports should work without a range', async ({
    mcpClient,
  }) => {
    const active = await mcpClient.callToolJson<Json>('run_report', {
      report: 'subscriptionsActive',
    });
    expect(active['totalRows']).toBe(4);
    expect(active['aggregates']['totals']['price']).toBe(600);
    expect(active['range']).toBeNull();

    const lastVisit = await mcpClient.callToolJson<Json>('run_report', {
      report: 'clientsLastVisit',
      filters: [{ field: 'days_since_last_visit', operator: '>=', value: 20 }],
    });
    expect(lastVisit['rows'].map((r: Json) => r['client_id']).sort()).toEqual([
      'cli_intro_cold',
      'cli_lapsed',
    ]);
  });

  test('run_report should explain unavailable reports and bad filters', async ({
    mcpClient,
  }) => {
    const unavailable = await mcpClient.callToolRaw('run_report', {
      report: 'subscriptionMrrByMonth',
    });
    expect(unavailable.isError).toBe(true);
    expect(unavailable.content[0]!.text).toContain(
      'is not available from the Arketa Partner API',
    );

    const badField = await mcpClient.callToolRaw('run_report', {
      report: 'salesAll',
      filters: [{ field: 'shoe_size', operator: '=', value: 9 }],
    });
    expect(badField.isError).toBe(true);
    expect(badField.content[0]!.text).toContain(
      "'shoe_size' is not a filter of 'salesAll'",
    );
  });
});
