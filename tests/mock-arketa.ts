/**
 * A synthetic Arketa Partner API, shared by the unit tests (as a mocked
 * `fetch`) and the integration tests (behind a `node:http` server).
 *
 * Every name, email, phone number and ID here is made up. Dates are relative
 * to the moment the fixtures are built, so the risk rules, schedule windows
 * and "last N days" reports always see the same shape of data.
 */

export const TEST_API_KEY = 'test-key';
export const TEST_PARTNER_ID = 'test-partner';
export const TEST_TIMEZONE = 'America/New_York';

const DAY = 86_400_000;
const HOUR = 3_600_000;

type Rec = Record<string, unknown>;

export interface MockResponse {
  status: number;
  body: unknown;
}

export interface MockRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

export interface Fixtures {
  /** When the fixtures were built; every date is relative to it. */
  now: number;
  /** Largest page the mock returns, so paging (next_cursor) is exercised. */
  pageSize: number;
  studio: Rec;
  locations: Rec[];
  rooms: Rec[];
  instructors: Rec[];
  services: Rec[];
  offerings: Rec[];
  tags: Rec[];
  clients: Rec[];
  clientTags: Record<string, Rec[]>;
  subscriptions: Rec[];
  packs: Rec[];
  payments: Rec[];
  /** The reservations export (`GET /reservations`). */
  bookings: Rec[];
  classes: Rec[];
  availability: Record<string, Rec>;
  rosters: Record<string, Rec[]>;
  referrals: Rec[];
  forms: Rec[];
  formDetails: Record<string, Rec>;
  submissions: Rec[];
  /** Every request the mock answered, for assertions. */
  requests: MockRequest[];
  /** Lets a test answer a request itself (errors, odd shapes). */
  override?: (request: MockRequest) => MockResponse | undefined;
}

/** Builds the synthetic studio. */
export function buildFixtures(now: number = Date.now()): Fixtures {
  const at = (days: number, hours = 0) =>
    new Date(now + days * DAY + hours * HOUR).toISOString();

  const client = (
    id: string,
    first: string,
    createdDays: number,
    extra: Rec = {},
  ): Rec => ({
    id,
    first_name: first,
    last_name: 'Sample',
    email: `${first.toLowerCase()}@example.com`,
    phone: `555010000${id.length % 10}`,
    date_of_birth: null,
    gender: null,
    removed: false,
    created_at: at(createdDays),
    updated_at: at(createdDays + 1),
    tags: [],
    email_marketing_opt_in: true,
    sms_marketing_opt_in: false,
    created_source: 'widget_signup',
    ...extra,
  });

  const clients: Rec[] = [
    client('cli_regular', 'Avery', -200, {
      tags: ['VIP'],
      sms_marketing_opt_in: true,
      lifecycle_stage: { id: 'stage_member', name: 'Member' },
      updated_at: at(-2),
    }),
    client('cli_pastdue', 'Blake', -180, {
      tags: ['tag_vip'],
      created_source: 'app_signup',
    }),
    client('cli_pastdue2', 'Casey', -170, { email_marketing_opt_in: false }),
    client('cli_cancel', 'Devon', -160, { created_source: 'dashboard_add' }),
    client('cli_pack', 'Emery', -150, { created_source: 'classpass' }),
    client('cli_lapsed', 'Finley', -140),
    client('cli_intro_exp', 'Gray', -6, {
      lifecycle_stage_id: 'stage_member',
      tags: ['New Member'],
    }),
    client('cli_intro_stalled', 'Harper', -21, { created_source: null }),
    client('cli_intro_cold', 'Indigo', -61),
    client('cli_converted', 'Jules', -25, { created_source: 'app_signup' }),
    client('cli_removed', 'Kai', -100, { removed: true, tags: ['VIP'] }),
  ];

  const purchase = (
    id: string,
    clientId: string,
    name: string,
    type: string,
    status: string,
    startDays: number,
    endDays: number | null,
    extra: Rec = {},
  ): Rec => ({
    id,
    client_id: clientId,
    name,
    offering_id: null,
    type,
    status,
    active_substatus: null,
    start_date: at(startDays),
    end_date: endDays === null ? null : at(endDays),
    remaining_uses: null,
    updated_at: at(startDays),
    next_renewal_date: null,
    price: null,
    ...extra,
  });

  const subscriptions: Rec[] = [
    purchase(
      'sub_regular',
      'cli_regular',
      'Unlimited Monthly',
      'subscription',
      'ACTIVE',
      -190,
      10,
      { offering_id: 'off_unlimited', price: 150 },
    ),
    // No price of its own: purchasePrice falls back to the offering.
    purchase(
      'sub_pastdue',
      'cli_pastdue',
      'Unlimited Monthly',
      'subscription',
      'ACTIVE',
      -170,
      5,
      { offering_id: 'off_unlimited' },
    ),
    purchase(
      'sub_pastdue2',
      'cli_pastdue2',
      'Unlimited Monthly',
      'subscription',
      'PAST_DUE',
      -160,
      -2,
      { offering_id: 'off_unlimited', price: 150 },
    ),
    purchase(
      'sub_cancel',
      'cli_cancel',
      'Unlimited Monthly',
      'subscription',
      'ACTIVE',
      -150,
      10,
      { offering_id: 'off_unlimited', price: 150, cancel_at_date: at(10) },
    ),
    purchase(
      'sub_converted',
      'cli_converted',
      'Unlimited Monthly',
      'subscription',
      'ACTIVE',
      -5,
      25,
      { offering_id: 'off_unlimited', price: 150 },
    ),
    purchase(
      'sub_old',
      'cli_lapsed',
      'Unlimited Monthly',
      'subscription',
      'CANCELLED',
      -140,
      -30,
      { price: 150, cancellation_date: at(-30) },
    ),
  ];

  const packs: Rec[] = [
    purchase(
      'pk_pack',
      'cli_pack',
      '10 Class Pack',
      'pack',
      'ACTIVE',
      -60,
      10,
      {
        offering_id: 'off_10pack',
        remaining_uses: 4,
        price: 200,
      },
    ),
    purchase(
      'pk_guest',
      'cli_regular',
      'Guest Pass',
      'pack',
      'ACTIVE',
      -20,
      5,
      {
        remaining_uses: 1,
      },
    ),
    purchase(
      'pk_intro_exp',
      'cli_intro_exp',
      'Intro Week Unlimited',
      'pack',
      'ACTIVE',
      -5,
      2,
      { remaining_uses: 999_990, price: 39 },
    ),
    purchase(
      'pk_intro_stalled',
      'cli_intro_stalled',
      'New Student Special',
      'pack',
      'ACTIVE',
      -20,
      40,
      { remaining_uses: 2, price: 49 },
    ),
    purchase(
      'pk_intro_cold',
      'cli_intro_cold',
      'Trial Month',
      'pack',
      'EXPIRED',
      -60,
      -30,
      { remaining_uses: 3, price: 59 },
    ),
    purchase(
      'pk_intro_conv',
      'cli_converted',
      'Intro Week Unlimited',
      'pack',
      'EXPIRED',
      -20,
      -13,
      { remaining_uses: 999_995, price: 39 },
    ),
    purchase(
      'pk_expired',
      'cli_lapsed',
      '10 Class Pack',
      'pack',
      'EXPIRED',
      -120,
      -20,
      { offering_id: 'off_10pack', remaining_uses: 3, price: 200 },
    ),
    purchase(
      'pk_used',
      'cli_regular',
      '5 Class Pack',
      'pack',
      'ACTIVE',
      -90,
      100,
      {
        remaining_uses: 0,
        price: 110,
      },
    ),
  ];

  const payer = (id: string) => {
    const c = clients.find((x) => x['id'] === id)!;
    return {
      id,
      email: c['email'],
      first_name: c['first_name'],
      last_name: c['last_name'],
      phone: c['phone'],
    };
  };
  const payment = (
    id: string,
    clientId: string,
    days: number,
    cents: number,
    status: string,
    category: string,
    offering: string[],
    extra: Rec = {},
  ): Rec => ({
    id,
    amount: cents,
    amount_refunded: 0,
    currency: 'usd',
    created_at: at(days),
    status,
    client: payer(clientId),
    description: `Payment for ${offering.join(', ')}`,
    invoice_id: null,
    normalized_category: [category],
    tax: 0,
    location_name: 'Main Street Studio',
    source: 'widget',
    payment_type: 'stripe',
    promo_code: null,
    offering_name: offering,
    seller_name: null,
    ...extra,
  });
  const unlimited = ['Unlimited Monthly'];
  const payments: Rec[] = [
    payment(
      'pay_01',
      'cli_regular',
      -35,
      15000,
      'succeeded',
      'subscription',
      unlimited,
    ),
    payment(
      'pay_02',
      'cli_regular',
      -35,
      15000,
      'requires_payment_method',
      'subscription',
      unlimited,
    ),
    payment(
      'pay_03',
      'cli_regular',
      -5,
      15000,
      'succeeded',
      'subscription',
      unlimited,
    ),
    payment(
      'pay_04',
      'cli_pastdue',
      -33,
      15000,
      'succeeded',
      'subscription',
      unlimited,
    ),
    payment(
      'pay_05',
      'cli_pastdue',
      -3,
      15000,
      'requires_payment_method',
      'subscription',
      unlimited,
      {
        invoice_id: 'in_test_0005',
      },
    ),
    payment(
      'pay_06',
      'cli_pack',
      -10,
      20000,
      'succeeded',
      'classPack',
      ['10 Class Pack'],
      {
        source: 'pos',
        payment_type: 'cash',
      },
    ),
    payment('pay_07', 'cli_intro_exp', -5, 3900, 'succeeded', 'classPack', [
      'Intro Week Unlimited',
    ]),
    payment(
      'pay_08',
      'cli_converted',
      -5,
      15000,
      'succeeded',
      'subscription',
      unlimited,
      {
        amount_refunded: 5000,
      },
    ),
    payment(
      'pay_09',
      'cli_regular',
      -2,
      1600,
      'succeeded',
      'retailProduct',
      ['Mat Rental', 'Water'],
      {
        description: 'Order #12 - 3x Mat Rental, 1x Water',
        tax: 1.2,
      },
    ),
    payment('pay_10', 'cli_regular', -2, 500, 'succeeded', 'tip', ['Tip'], {
      seller_name: 'Jordan Placeholder',
    }),
    payment('pay_11', 'cli_intro_stalled', -18, 2500, 'succeeded', 'dropin', [
      'Drop In',
    ]),
    payment(
      'pay_12',
      'cli_lapsed',
      -20,
      20000,
      'succeeded',
      'classPack',
      ['10 Class Pack'],
      {
        amount_refunded: 20000,
        source: 'pos',
        payment_type: 'cash',
      },
    ),
    payment(
      'pay_13',
      'cli_intro_cold',
      -60,
      5900,
      'succeeded',
      'classPack',
      ['Trial Month'],
      {
        amount_dollars: 59,
      },
    ),
  ];

  // Classes: a few past ones with rosters, and the next few days.
  const klass = (
    id: string,
    name: string,
    days: number,
    extra: Rec = {},
  ): Rec => ({
    id,
    name,
    starts_at: at(days),
    duration_minutes: 60,
    location_id: 'loc_main',
    canceled: false,
    service_id: name === 'Power Flow' ? 'svc_flow' : 'svc_stretch',
    experience_type: 'Class',
    room_id: 'room_a',
    instructor_ids: ['ins_1'],
    ...extra,
  });
  const classes: Rec[] = [
    klass('cls_past1', 'Power Flow', -2),
    klass('cls_past2', 'Gentle Stretch', -3, {
      instructor_ids: ['ins_2'],
      room_id: 'room_b',
    }),
    klass('cls_past_canceled', 'Power Flow', -4, { canceled: true }),
    klass('cls_up1', 'Gentle Stretch', 1, { instructor_ids: [] }),
    klass('cls_up2', 'Power Flow', 2, { instructor_ids: ['ins_1', 'ins_2'] }),
    klass('cls_appt', 'Private Session', 1.5, {
      experience_type: 'Appointment',
      service_id: 'svc_private',
      room_id: null,
    }),
    klass('cls_up_canceled', 'Power Flow', 1, { canceled: true }),
    klass('cls_workshop', 'Arm Balance Workshop', 10, {
      experience_type: 'Workshop',
      service_id: 'svc_workshop',
      duration_minutes: 120,
    }),
  ];
  const avail = (
    classId: string,
    capacity: number | null,
    remaining: number | null,
    waitlist = 0,
  ): Rec => ({
    class_id: classId,
    canceled: false,
    capacity,
    remaining,
    waitlist_count: waitlist,
    waitlist_limit: 5,
    available_spot_ids: null,
  });
  const availability: Record<string, Rec> = {
    cls_past1: avail('cls_past1', 20, 17),
    cls_past2: avail('cls_past2', 10, 8),
    cls_up1: avail('cls_up1', 20, 18),
    cls_up2: avail('cls_up2', 10, 0, 3),
    cls_appt: avail('cls_appt', 1, 1),
    cls_workshop: avail('cls_workshop', null, null),
  };
  const person = (clientId: string) => {
    const c = clients.find((x) => x['id'] === clientId)!;
    return { first_name: c['first_name'], last_name: c['last_name'] };
  };
  const entry = (
    id: string,
    classId: string,
    clientId: string,
    status: string,
    extra: Rec = {},
  ): Rec => ({
    id,
    client_id: clientId,
    class_id: classId,
    status,
    client: person(clientId),
    checked_in: status === 'ATTENDED',
    checked_in_at:
      status === 'ATTENDED'
        ? (classes.find((c) => c['id'] === classId)!['starts_at'] as string)
        : null,
    created_at: at(-10),
    spot_id: null,
    spot_name: null,
    ...extra,
  });
  const rosters: Record<string, Rec[]> = {
    cls_past1: [
      entry('res_p1a', 'cls_past1', 'cli_regular', 'ATTENDED', {
        spot_name: 'Mat 4',
      }),
      entry('res_p1b', 'cls_past1', 'cli_intro_exp', 'BOOKED'),
      entry('res_p1c', 'cls_past1', 'cli_pack', 'penalty cancel'),
    ],
    cls_past2: [
      entry('res_p2a', 'cls_past2', 'cli_intro_exp', 'ATTENDED'),
      entry('res_p2b', 'cls_past2', 'cli_converted', 'WAITLISTED'),
    ],
    cls_up1: [
      entry('res_u1a', 'cls_up1', 'cli_converted', 'BOOKED'),
      entry('res_u1b', 'cls_up1', 'cli_cancel', 'BOOKED'),
    ],
    cls_up2: [entry('res_u2a', 'cls_up2', 'cli_regular', 'BOOKED')],
  };

  // The reservations export: filtered by when the booking was made.
  const booking = (
    id: string,
    clientId: string,
    classDays: number,
    status: string,
    extra: Rec = {},
  ): Rec => ({
    reservation_id: id,
    client_id: clientId,
    class_id: null,
    class_time: at(classDays),
    status,
    checked_in: status === 'checkedIn',
    service_id: 'svc_flow',
    experience_type: 'Class',
    payment_id: null,
    purchase_id: null,
    date_purchased: at(classDays - 1),
    reservation_type: 'subscription',
    class_name: 'Power Flow',
    package_name: 'Unlimited Monthly',
    milestone: null,
    ...extra,
  });
  const bookings: Rec[] = [];
  // A weekly regular, still coming in.
  for (let k = 0; k < 12; k++) {
    bookings.push(
      booking(`bk_reg_${k}`, 'cli_regular', -84 + 7 * k - 2 / 24, 'checkedIn', {
        milestone: k + 1,
      }),
    );
  }
  bookings.push(
    booking('res_p1a', 'cli_regular', -2, 'checkedIn', {
      class_id: 'cls_past1',
      milestone: 13,
      payment_method: 'membership',
      instructor_name: 'Jordan Placeholder',
    }),
    booking('res_u2a', 'cli_regular', 2, 'confirmed', {
      class_id: 'cls_up2',
      date_purchased: at(-1),
    }),
  );
  // A twice-weekly regular who stopped coming three weeks ago.
  for (let k = 0; k < 18; k++) {
    bookings.push(
      booking(`bk_lapsed_${k}`, 'cli_lapsed', -83.5 + 3.5 * k, 'checkedIn', {
        milestone: k + 1,
      }),
    );
  }
  bookings.push(
    booking('res_p2a', 'cli_intro_exp', -3, 'checkedIn', {
      class_id: 'cls_past2',
      class_name: 'Gentle Stretch',
      purchase_id: 'pk_intro_exp',
      reservation_type: 'pack',
      package_name: 'Intro Week Unlimited',
      milestone: 1,
    }),
    booking('bk_stalled', 'cli_intro_stalled', -18, 'checkedIn', {
      purchase_id: 'pk_intro_stalled',
      reservation_type: 'pack',
      package_name: 'New Student Special',
      milestone: 1,
    }),
    booking('bk_cold', 'cli_intro_cold', -58, 'checkedIn', {
      purchase_id: 'pk_intro_cold',
      reservation_type: 'pack',
      package_name: 'Trial Month',
      milestone: 1,
    }),
    booking('bk_conv_1', 'cli_converted', -19, 'checkedIn', {
      purchase_id: 'pk_intro_conv',
      reservation_type: 'pack',
      package_name: 'Intro Week Unlimited',
      milestone: 1,
    }),
    booking('bk_conv_2', 'cli_converted', -4, 'checkedIn', {
      purchase_id: 'sub_converted',
      milestone: 2,
    }),
    booking('res_p1c', 'cli_pack', -2, 'penalty cancel', {
      class_id: 'cls_past1',
      reservation_type: 'pack',
      package_name: '10 Class Pack',
      late_cancel: true,
    }),
  );

  return {
    now,
    pageSize: 4,
    studio: {
      id: 'studio_test',
      name: null,
      timezone: TEST_TIMEZONE,
      currency: 'USD',
    },
    locations: [{ id: 'loc_main', name: 'Main Street Studio' }],
    rooms: [
      { id: 'room_a', name: 'Studio A', location_id: 'loc_main', capacity: 20 },
      { id: 'room_b', name: 'Studio B', location_id: 'loc_main', capacity: 10 },
    ],
    instructors: [
      { id: 'ins_1', name: 'Jordan Placeholder', bio: null, image_url: null },
      {
        id: 'ins_2',
        name: 'Riley Fixture',
        bio: 'Teaches stretch.',
        image_url: null,
      },
    ],
    services: [
      {
        id: 'svc_flow',
        name: 'Power Flow',
        experience_type: 'Class',
        duration_minutes: 60,
      },
      {
        id: 'svc_stretch',
        name: 'Gentle Stretch',
        experience_type: 'Class',
        duration_minutes: 45,
      },
      {
        id: 'svc_private',
        name: 'Private Session',
        experience_type: 'Appointment',
        duration_minutes: 60,
      },
      {
        id: 'svc_workshop',
        name: 'Arm Balance Workshop',
        experience_type: 'Workshop',
        duration_minutes: 120,
      },
    ],
    offerings: [
      {
        id: 'off_unlimited',
        name: 'Unlimited Monthly',
        type: 'subscription',
        price: 150,
        currency: 'USD',
      },
      {
        id: 'off_10pack',
        name: '10 Class Pack',
        type: 'pack',
        price: 200,
        currency: 'USD',
      },
      {
        id: 'off_dropin',
        name: 'Drop In',
        type: 'pack',
        price: 25,
        currency: 'USD',
      },
    ],
    tags: [
      { id: 'tag_vip', name: 'VIP' },
      { id: 'tag_new', name: 'New Member' },
    ],
    clients,
    clientTags: {
      cli_regular: [{ id: 'tag_vip', name: 'VIP' }],
    },
    subscriptions,
    packs,
    payments,
    bookings,
    classes,
    availability,
    rosters,
    referrals: [
      {
        id: 'ref_1',
        referring_user_id: 'cli_regular',
        referred_user_id: 'cli_converted',
        referral_date: at(-25),
      },
    ],
    forms: [
      {
        form_id: 'form_intake',
        form_name: 'New Client Intake',
        is_enabled: true,
        created_at: at(-300),
      },
      {
        form_id: 'form_waiver',
        form_name: 'Liability Waiver',
        is_enabled: true,
        created_at: at(-300),
      },
    ],
    formDetails: {
      form_intake: {
        id: 'form_intake',
        title: 'New Client Intake',
        revision: 'a'.repeat(64),
        accepts_submissions: true,
        fields: [
          {
            id: 'q1',
            question: 'Any injuries?',
            type: 'text',
            required: false,
            options: null,
          },
        ],
      },
    },
    submissions: [
      {
        submission_id: 'fs_1',
        form_id: 'form_intake',
        client_id: 'cli_intro_exp',
        created_at: at(-6),
        answers: { q1: 'None' },
      },
      {
        submission_id: 'fs_2',
        form_id: 'form_intake',
        client_id: 'cli_converted',
        created_at: at(-20),
        answers: { q1: 'Sore wrist' },
      },
    ],
    requests: [],
  };
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

const ok = (body: unknown, status = 200): MockResponse => ({ status, body });

function fail(status: number, code: string, message: string): MockResponse {
  return {
    status,
    body: { error: { code, message, request_id: `req_${status}` } },
  };
}

function page(items: Rec[], query: Record<string, string>, size: number) {
  const limit = Math.min(Number(query['limit'] ?? 25), size);
  const offset = Number(query['cursor'] ?? 0);
  const next = offset + limit;
  return ok({
    data: items.slice(offset, next),
    next_cursor: next < items.length ? String(next) : null,
  });
}

/**
 * Applies the Partner API's `from`/`to` window to `field`, rejecting windows
 * longer than 31 days as Arketa does.
 */
function windowed(
  items: Rec[],
  query: Record<string, string>,
  field: string,
): Rec[] | MockResponse {
  const from = query['from'];
  const to = query['to'];
  if (!from || !to) return items;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!(end > start) || end - start > 31 * DAY) {
    return fail(400, 'invalid_range', 'from/to must span at most 31 days');
  }
  return items.filter((item) => {
    const t = Date.parse(String(item[field] ?? ''));
    return t >= start && t < end;
  });
}

const clientPurchase = (p: Rec): Rec => ({
  id: p['id'],
  client_id: p['client_id'],
  name: p['name'],
  offering_id: p['offering_id'],
  type: p['type'],
  status: p['status'],
  starts_at: p['start_date'],
  expires_at: p['end_date'],
  remaining_uses: p['remaining_uses'],
  price: p['price'],
});

const visit = (b: Rec): Rec => ({
  id: b['reservation_id'],
  client_id: b['client_id'],
  class_id: b['class_id'],
  status: b['status'],
  checked_in_at: b['status'] === 'checkedIn' ? b['class_time'] : null,
  starts_at: b['class_time'],
  created_at: b['date_purchased'],
  experience_type: b['experience_type'],
  service_id: b['service_id'],
});

/**
 * Answers one Partner API request. `pathname` is the full URL path, e.g.
 * `/v1/test-partner/classes`.
 */
export function handleRequest(
  fixtures: Fixtures,
  method: string,
  url: URL,
  authorization: string | null | undefined,
  body: unknown,
): MockResponse {
  const prefix = `/v1/${TEST_PARTNER_ID}`;
  const query = Object.fromEntries(url.searchParams.entries());
  const path = url.pathname.startsWith(prefix)
    ? url.pathname.slice(prefix.length)
    : url.pathname;
  const request: MockRequest = { method, path, query, body };
  fixtures.requests.push(request);

  if (authorization !== `Bearer ${TEST_API_KEY}`) {
    return fail(401, 'unauthorized', 'Invalid API key');
  }
  if (!url.pathname.startsWith(prefix)) {
    return fail(403, 'forbidden', 'Unknown partner');
  }
  const overridden = fixtures.override?.(request);
  if (overridden) return overridden;

  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const size = fixtures.pageSize;
  const list = (items: Rec[], field?: string) => {
    const filtered = field ? windowed(items, query, field) : items;
    return Array.isArray(filtered) ? page(filtered, query, size) : filtered;
  };
  const one = (item: Rec | undefined, what: string) =>
    item ? ok({ data: item }) : fail(404, 'not_found', `${what} not found`);
  const [a, id, sub, subId, extra] = parts;

  if (method !== 'GET') return write(fixtures, method, parts, body);

  switch (a) {
    case 'studio':
      return ok({ data: fixtures.studio });
    case 'locations':
      if (id && sub === 'rooms') {
        return list(fixtures.rooms.filter((r) => r['location_id'] === id));
      }
      return list(fixtures.locations);
    case 'instructors':
      return list(fixtures.instructors);
    case 'services':
      if (id && sub === 'availability') {
        return ok({
          data: [
            {
              starts_at: `${query['date']}T14:00:00Z`,
              ends_at: `${query['date']}T15:00:00Z`,
              instructor_ids: [query['instructor_id'] ?? 'ins_1'],
              room_id: null,
              location_id: 'loc_main',
            },
          ],
        });
      }
      if (id && sub === 'booking-link') {
        return ok({ data: { url: `https://book.example.com/services/${id}` } });
      }
      return list(fixtures.services);
    case 'offerings':
      return list(fixtures.offerings);
    case 'tags':
      return list(fixtures.tags);
    case 'waiver':
      return ok({ data: { url: 'https://book.example.com/waiver' } });
    case 'classes': {
      if (!id) return list(fixtures.classes, 'starts_at');
      const c = fixtures.classes.find((x) => x['id'] === id);
      if (!sub) return one(c, 'Class');
      if (!c) return fail(404, 'not_found', 'Class not found');
      if (sub === 'availability') {
        return one(fixtures.availability[id], 'Availability');
      }
      if (sub === 'reservations') return list(fixtures.rosters[id] ?? []);
      if (sub === 'booking-link') {
        return ok({ data: { url: `https://book.example.com/classes/${id}` } });
      }
      break;
    }
    case 'payments':
      if (id)
        return one(
          fixtures.payments.find((p) => p['id'] === id),
          'Payment',
        );
      return list(fixtures.payments, 'created_at');
    case 'reservations':
      if (id) {
        const b = fixtures.bookings.find((x) => x['reservation_id'] === id);
        return one(b ? visit(b) : undefined, 'Reservation');
      }
      return list(fixtures.bookings, 'date_purchased');
    case 'referrals':
      return list(fixtures.referrals, 'referral_date');
    case 'subscriptions':
      return list(fixtures.subscriptions);
    case 'purchases':
      return list([...fixtures.subscriptions, ...fixtures.packs]);
    case 'clients': {
      if (!id) return list(fixtures.clients, 'updated_at');
      const c = fixtures.clients.find((x) => x['id'] === id);
      if (!c) return fail(404, 'not_found', 'Client not found');
      const mine = (items: Rec[]) => items.filter((p) => p['client_id'] === id);
      switch (sub) {
        case undefined:
          return ok({ data: c });
        case 'tags':
          return list(fixtures.clientTags[id] ?? []);
        case 'purchases':
          return list(mine(fixtures.packs).map(clientPurchase));
        case 'subscriptions':
          return list(mine(fixtures.subscriptions).map(clientPurchase));
        case 'reservations':
          return list(mine(fixtures.bookings).map(visit));
        case 'payments':
          return list(
            fixtures.payments.filter(
              (p) => (p['client'] as Rec | null)?.['id'] === id,
            ),
            'created_at',
          );
        case 'waiver':
          return ok({ data: { filed: true, filed_at: c['created_at'] } });
        case 'classes':
          if (subId && extra === 'eligibility') {
            return ok({
              data: {
                status: 'eligible',
                blockers: [],
                remaining_uses: 4,
                purchase_status: 'active',
              },
            });
          }
          break;
      }
      break;
    }
    case 'forms':
      if (!id) return list(fixtures.forms);
      if (sub === 'submissions') {
        return list(fixtures.submissions.filter((s) => s['form_id'] === id));
      }
      return one(fixtures.formDetails[id], 'Form');
  }
  return fail(404, 'not_found', `No route for GET ${path}`);
}

function write(
  fixtures: Fixtures,
  method: string,
  parts: string[],
  body: unknown,
): MockResponse {
  const [a, id, sub] = parts;
  if (method === 'POST' && a === 'clients' && id === 'search') {
    const email = String((body as Rec | null)?.['email'] ?? '').toLowerCase();
    return ok({
      data: fixtures.clients
        .filter((c) => String(c['email']).toLowerCase() === email)
        .map((c) => ({ id: c['id'] })),
    });
  }
  if (method === 'POST' && a === 'reservations' && sub) {
    return ok({
      data: { success: true, updated_at: new Date().toISOString() },
    });
  }
  if (method === 'POST' && a === 'classes' && sub === 'reservations') {
    return ok(
      {
        data: {
          id: 'res_new',
          client_id: (body as Rec)['client_id'],
          class_id: id,
          status: 'BOOKED',
          created_at: new Date().toISOString(),
        },
      },
      201,
    );
  }
  return ok({ data: { id: `${a}_new` } }, method === 'POST' ? 201 : 200);
}

/**
 * A `fetch` replacement backed by the mock, for unit tests. Returns real
 * `Response` objects, so status handling in `makeApiRequest` runs unchanged.
 */
export function mockFetch(fixtures: Fixtures): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body =
      typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const response = handleRequest(
      fixtures,
      init?.method ?? 'GET',
      url,
      headers.get('authorization'),
      body,
    );
    return new Response(JSON.stringify(response.body), {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

const ENV_KEYS = [
  'ARKETA_API_KEY',
  'ARKETA_PARTNER_ID',
  'ARKETA_API_BASE_URL',
  'ARKETA_TIMEZONE',
  'ARKETA_STUDIO_NAME',
  'ARKETA_HISTORY_START',
  'ARKETA_COUNTS_CHECK_INS',
  'ARKETA_MAX_ROSTER_CLASSES',
  'ARKETA_BOOKING_LOOKBACK_DAYS',
] as const;

/**
 * Points the server code at the mock for a unit test: sets the credentials,
 * clears every other ARKETA_* setting and swaps in `mockFetch`. Returns a
 * function that restores the previous `fetch` and environment.
 */
export function installMockApi(fixtures: Fixtures): () => void {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  for (const key of ENV_KEYS) delete process.env[key];
  process.env['ARKETA_API_KEY'] = TEST_API_KEY;
  process.env['ARKETA_PARTNER_ID'] = TEST_PARTNER_ID;
  globalThis.fetch = mockFetch(fixtures);
  return () => {
    globalThis.fetch = savedFetch;
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
