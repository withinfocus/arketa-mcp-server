import { z } from 'zod';

// ---------------------------------------------------------------------------
// Parameter schemas
// ---------------------------------------------------------------------------

const id = (what: string) =>
  z.string().trim().min(1).max(512).describe(`Arketa ${what} ID`);

export const ClassIdSchema = id('class');
export const ClientIdSchema = id('client');
export const LocationIdSchema = id('location');
export const RoomIdSchema = id('room');
export const ServiceIdSchema = id('service');
export const InstructorIdSchema = id('instructor');
export const ReservationIdSchema = id('reservation');
export const PaymentIdSchema = id('payment');
export const PurchaseIdSchema = id(
  'purchase (a pack or membership the client owns, from get_client_purchases)',
);
export const FormIdSchema = id('form');
export const TagIdSchema = id('tag');

export const LimitSchema = z
  .number()
  .int()
  .min(1)
  .max(100)
  .optional()
  .describe('Page size, 1 to 100 (Arketa default 25)');

export const CursorSchema = z
  .string()
  .max(4096)
  .optional()
  .describe(
    'next_cursor from the previous page. Send the same filters with it; keep paging until next_cursor is null, even after an empty page.',
  );

const IdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,128}$/, '8-128 letters, digits, _ or -')
  .optional()
  .describe(
    'Idempotency-Key for this write. Omit to have one generated; the result echoes it. Reuse it only to retry the identical request.',
  );

const page = { limit: LimitSchema, cursor: CursorSchema };

// ---------------------------------------------------------------------------
// Tool input schemas: studio directory
// ---------------------------------------------------------------------------

export const NoInputSchema = z.object({});
export const ListRoomsInputSchema = z.object({
  locationId: LocationIdSchema,
  ...page,
});

// ---------------------------------------------------------------------------
// Tool input schemas: classes and appointments
// ---------------------------------------------------------------------------

export const ClassInputSchema = z.object({ classId: ClassIdSchema });
export const ServiceInputSchema = z.object({ serviceId: ServiceIdSchema });

export const AppointmentAvailabilityInputSchema = z.object({
  serviceId: ServiceIdSchema,
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .describe(
      'Calendar day in the studio timezone, today or later (YYYY-MM-DD)',
    ),
  instructorId: InstructorIdSchema.optional().describe(
    'Instructor assigned to the service. Give this, or roomId with locationId.',
  ),
  roomId: RoomIdSchema.optional(),
  locationId: LocationIdSchema.optional(),
});

// ---------------------------------------------------------------------------
// Tool input schemas: clients
// ---------------------------------------------------------------------------

export const ClientInputSchema = z.object({ clientId: ClientIdSchema });
export const ClassEligibilityInputSchema = z.object({
  clientId: ClientIdSchema,
  classId: ClassIdSchema,
  purchaseId: PurchaseIdSchema,
});

// ---------------------------------------------------------------------------
// Tool input schemas: reservations, commerce, forms
// ---------------------------------------------------------------------------

export const ReservationInputSchema = z.object({
  reservationId: ReservationIdSchema,
});
// ---------------------------------------------------------------------------
// Tool input schemas: writes (registered only with ARKETA_MCP_WRITES=on)
// ---------------------------------------------------------------------------

const NameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe('Plain-text name, 1-120 characters');

const UtcMinuteSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(\.000)?Z$/,
    'Use an exact UTC minute such as 2027-01-15T15:00:00Z',
  );

export const ScheduleClassInputSchema = z.object({
  templateClassId: ClassIdSchema.describe(
    'Existing class to copy. The new occurrence inherits its service, host, room and price.',
  ),
  startsAt: UtcMinuteSchema.describe(
    'Start time as an exact UTC minute within the next 366 days, e.g. 2027-01-15T15:00:00Z',
  ),
  idempotencyKey: IdempotencyKeySchema,
});

export const RenameClassInputSchema = z.object({
  classId: ClassIdSchema,
  name: NameSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const CreateLocationInputSchema = z.object({
  name: NameSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const RenameLocationInputSchema = z.object({
  locationId: LocationIdSchema,
  name: NameSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const CreateRoomInputSchema = z.object({
  locationId: LocationIdSchema,
  name: NameSchema,
  capacity: z.number().int().min(1).max(500).describe('Room capacity, 1-500'),
  idempotencyKey: IdempotencyKeySchema,
});

export const RenameRoomInputSchema = z.object({
  locationId: LocationIdSchema,
  roomId: RoomIdSchema,
  name: NameSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const RenameServiceInputSchema = z.object({
  serviceId: ServiceIdSchema,
  name: NameSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const UpdateInstructorInputSchema = z.object({
  instructorId: InstructorIdSchema,
  name: NameSchema,
  bio: z
    .string()
    .max(2000)
    .optional()
    .describe(
      'Plain-text studio bio. An empty string clears it; omit to leave it unchanged.',
    ),
  idempotencyKey: IdempotencyKeySchema,
});

const DateOfBirthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .describe('Date of birth (YYYY-MM-DD)');

export const CreateClientInputSchema = z.object({
  email: z.string().trim().email(),
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  phone: z.string().trim().min(1).optional(),
  dateOfBirth: DateOfBirthSchema.optional(),
  gender: z.string().trim().min(1).optional(),
});

export const UpdateClientInputSchema = z
  .object({
    clientId: ClientIdSchema,
    firstName: z.string().trim().min(1).optional(),
    lastName: z.string().trim().min(1).optional(),
    phone: z.string().trim().min(1).optional(),
    dateOfBirth: DateOfBirthSchema.optional(),
    gender: z.string().trim().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    const fields = Object.entries(value).filter(([key]) => key !== 'clientId');
    if (fields.every(([, field]) => field === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Give at least one field to update',
      });
    }
  });

export const ClientTagInputSchema = z.object({
  clientId: ClientIdSchema,
  tagId: TagIdSchema,
});

export const BookClassInputSchema = z.object({
  classId: ClassIdSchema,
  clientId: ClientIdSchema,
  purchaseId: PurchaseIdSchema,
  idempotencyKey: IdempotencyKeySchema,
});

export const CancelReservationInputSchema = z.object({
  reservationId: ReservationIdSchema,
  lateCancel: z
    .boolean()
    .optional()
    .describe(
      'Treat as a late cancellation (studio late-cancel policy applies)',
    ),
});

export const SubmitFormInputSchema = z.object({
  formId: FormIdSchema,
  clientId: ClientIdSchema,
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'The 64-character revision from list_forms')
    .describe('Current form revision from list_forms'),
  answers: z
    .record(z.string(), z.string().min(1).max(2000))
    .refine((answers) => {
      const count = Object.keys(answers).length;
      return count >= 1 && count <= 50;
    }, 'Give 1 to 50 answers')
    .describe(
      'Answers keyed by question id from list_forms. Text and dropdown fields only; dropdown values must match an option exactly.',
    ),
  idempotencyKey: IdempotencyKeySchema,
});

export const JoinWaitlistInputSchema = z
  .object({
    serviceId: ServiceIdSchema,
    clientId: ClientIdSchema,
    startsAt: UtcMinuteSchema.describe('Start of the wanted window (UTC)'),
    endsAt: UtcMinuteSchema.describe(
      'End of the wanted window (UTC), same studio day, at least the service length',
    ),
    instructorId: InstructorIdSchema.optional(),
    roomId: RoomIdSchema.optional(),
    locationId: LocationIdSchema.optional(),
    consent: z
      .literal(true)
      .describe(
        'Must be true: the client explicitly agreed to an opening notification',
      ),
    idempotencyKey: IdempotencyKeySchema,
  })
  .superRefine((value, ctx) => {
    if (!value.instructorId && !(value.roomId && value.locationId)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Give instructorId, or roomId with locationId',
      });
    }
  });

// ---------------------------------------------------------------------------
// Response schemas
//
// Loose objects: fields Arketa adds later pass through instead of being
// dropped. CRM records declare no required fields, hence nullish().
// ---------------------------------------------------------------------------

export function PageOf<T extends z.ZodType>(item: T) {
  return z.looseObject({
    data: z.array(item),
    next_cursor: z.string().nullable(),
  });
}

export function DataOf<T extends z.ZodType>(item: T) {
  return z.looseObject({ data: item });
}

const nstr = z.string().nullish();

export const StudioSchema = z.looseObject({
  id: z.string(),
  name: z.string().nullable(),
  timezone: z.string().nullable(),
  currency: z.string().nullable(),
});

export const LocationSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
});

export const RoomSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  location_id: z.string(),
  capacity: z.number().int().nullable(),
});

export const InstructorSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  bio: nstr,
  image_url: nstr,
});

export const ServiceSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  experience_type: z.string(),
  duration_minutes: z.number().int(),
});

export const OfferingSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  price: z.number().nullable(),
  currency: z.string().nullable(),
});

export const ClassSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  starts_at: z.string(),
  duration_minutes: z.number().int(),
  location_id: nstr,
  canceled: z.boolean(),
  service_id: nstr,
  experience_type: nstr,
  room_id: nstr,
  instructor_ids: z.array(z.string()),
});

export const AvailabilitySchema = z.looseObject({
  class_id: z.string(),
  canceled: z.boolean(),
  capacity: z.number().int().nullable(),
  remaining: z.number().int().nullable(),
  waitlist_count: z.number().int().nullable(),
  waitlist_limit: z.number().int().nullable(),
  available_spot_ids: z.array(z.string()).nullable(),
});

export const AppointmentSlotSchema = z.looseObject({
  starts_at: z.string(),
  ends_at: z.string(),
  instructor_ids: z.array(z.string()),
  room_id: nstr,
  location_id: nstr,
});

export const UrlSchema = z.looseObject({ url: z.string() });

export const ClientRecordSchema = z.looseObject({
  id: z.string(),
  first_name: nstr,
  last_name: nstr,
  email: nstr,
  phone: nstr,
  date_of_birth: nstr,
  gender: nstr,
  removed: z.boolean().nullish(),
  created_at: nstr,
  updated_at: nstr,
});

const nstrs = z.array(z.string()).nullish();

// Fields marked "undocumented" are returned by the live Partner API but are
// not in its OpenAPI document. They are read when present and never required.

export const ClientSchema = ClientRecordSchema.extend({
  client_name: nstr,
  tags: nstrs,
  lifecycle_stage_id: nstr,
  email_marketing_opt_in: z.boolean().nullish(),
  sms_marketing_opt_in: z.boolean().nullish(),
  // Undocumented.
  phone_number: nstr,
  lifecycle_stage: z.looseObject({ id: nstr, name: nstr }).nullish(),
  referrer: z.unknown().optional(),
  created_source: nstr,
  transactional_sms_opt_in: z.boolean().nullish(),
});

export const TagSchema = z.looseObject({ id: z.string(), name: z.string() });

export const TagAssignmentSchema = z.looseObject({
  client_id: z.string(),
  tag_id: z.string(),
  assigned: z.boolean(),
});

export const VisitSchema = z.looseObject({
  id: z.string(),
  client_id: nstr,
  class_id: nstr,
  status: nstr,
  checked_in_at: nstr,
  starts_at: nstr,
  created_at: nstr,
  experience_type: nstr,
  service_id: nstr,
});

export const RosterEntrySchema = z.looseObject({
  id: z.string(),
  client_id: nstr,
  class_id: nstr,
  status: nstr,
  client: z
    .looseObject({
      first_name: nstr,
      last_name: nstr,
      email: nstr,
      phone: nstr,
      date_of_birth: nstr,
      gender: nstr,
    })
    .nullish(),
  checked_in: z.boolean().nullish(),
  checked_in_at: nstr,
  created_at: nstr,
  spot_id: nstr,
  spot_name: nstr,
});

export const ReservationReportSchema = z.looseObject({
  reservation_id: z.string(),
  client_id: nstr,
  class_id: nstr,
  class_time: nstr,
  status: nstr,
  checked_in: z.boolean().nullish(),
  service_id: nstr,
  experience_type: nstr,
  payment_id: nstr,
  purchase_id: nstr,
  // Undocumented.
  booking_id: nstr,
  date_purchased: nstr,
  reservation_type: nstr,
  class_name: nstr,
  instructor_name: nstr,
  location_name: nstr,
  purchase_type: nstr,
  package_name: nstr,
  offering_id: nstr,
  payment_method: nstr,
  estimated_gross_revenue: z.number().nullish(),
  estimated_net_revenue: z.number().nullish(),
  late_cancel: z.boolean().nullish(),
  canceled_at: nstr,
  canceled_by: nstr,
  coupon_code: nstr,
  location_address: nstr,
  checked_in_at: nstr,
  milestone: z.number().nullish(),
});

export const ClientPurchaseSchema = z.looseObject({
  id: z.string(),
  client_id: nstr,
  name: nstr,
  offering_id: nstr,
  type: nstr,
  status: nstr,
  starts_at: nstr,
  expires_at: nstr,
  remaining_uses: z.number().nullish(),
  // Undocumented; read when present.
  price: z.number().nullish(),
});

export const PurchaseSchema = z.looseObject({
  id: z.string(),
  client_id: nstr,
  name: nstr,
  offering_id: nstr,
  type: nstr,
  status: nstr,
  active_substatus: nstr,
  start_date: nstr,
  end_date: nstr,
  remaining_uses: z.number().nullish(),
  updated_at: nstr,
  next_renewal_date: nstr,
  // Undocumented.
  client_email: nstr,
  price: z.number().nullish(),
  cancellation_date: nstr,
  cancel_at_date: nstr,
  pause_start_date: nstr,
  pause_end_date: nstr,
  has_payment_method: z.boolean().nullish(),
});

export const PaymentSchema = z.looseObject({
  id: z.string(),
  amount: z.number().int().nullish().describe('Minor currency units (cents)'),
  amount_refunded: z.number().int().nullish(),
  currency: nstr,
  created_at: nstr,
  status: nstr,
  client: z
    .looseObject({
      id: nstr,
      email: nstr,
      first_name: nstr,
      last_name: nstr,
      phone: nstr,
    })
    .nullish(),
  // Undocumented.
  amount_dollars: z.number().nullish(),
  amount_refunded_dollars: z.number().nullish(),
  description: nstr,
  invoice_id: nstr,
  normalized_category: nstrs,
  net_sales: z.number().nullish(),
  tax: z.number().nullish(),
  location_name: nstr,
  source: nstr,
  payment_type: nstr,
  promo_code: nstr,
  offering_name: nstrs,
  seller_name: nstr,
});

export const ReferralSchema = z.looseObject({
  id: z.string(),
  referring_user_id: nstr,
  referred_user_id: nstr,
  referral_date: nstr,
});

export const FormSchema = z.looseObject({
  form_id: z.string(),
  form_name: nstr,
  is_enabled: z.boolean().nullish(),
  created_at: nstr,
});

export const IntakeFormSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  revision: z.string(),
  accepts_submissions: z.boolean(),
  fields: z.array(
    z.looseObject({
      id: z.string(),
      question: z.string(),
      type: z.string(),
      required: z.boolean(),
      options: z.array(z.string()).nullable(),
    }),
  ),
});

export const SubmissionSchema = z.looseObject({
  submission_id: z.string(),
  form_id: nstr,
  client_id: nstr,
  created_at: nstr,
  answers: z.unknown(),
});

export const WaiverFilingSchema = z.looseObject({
  filed: z.boolean(),
  filed_at: z.string().nullable(),
});

export const EligibilitySchema = z.looseObject({
  status: nstr,
  blockers: z.array(z.string()).nullish(),
  remaining_uses: z.number().nullish(),
  purchase_status: nstr,
});

export const IdOnlySchema = z.looseObject({ id: z.string() });

export const BookingSchema = z.looseObject({
  id: z.string(),
  client_id: nstr,
  class_id: nstr,
  status: nstr,
  created_at: nstr,
});

export const ConfirmationSchema = z.looseObject({
  success: z.boolean().nullish(),
  updated_at: nstr,
});

/** createClient returns 201 with the client, or 202 with an invitation link. */
export const CreateClientResponseSchema = z.looseObject({
  data: z.union([
    ClientRecordSchema,
    z.looseObject({ status: z.string(), email: nstr }),
  ]),
});

export const WaitlistEntrySchema = z.looseObject({
  id: z.string(),
  notification_only: z.boolean(),
});
