import { describe, it, expect } from '@jest/globals';
import {
  AppointmentAvailabilityInputSchema,
  AvailabilitySchema,
  ClassSchema,
  ClientIdSchema,
  ClientSchema,
  CreateClientInputSchema,
  CreateClientResponseSchema,
  CreateRoomInputSchema,
  CursorSchema,
  DataOf,
  JoinWaitlistInputSchema,
  LimitSchema,
  PageOf,
  PaymentSchema,
  PurchaseSchema,
  ReservationReportSchema,
  RosterEntrySchema,
  ScheduleClassInputSchema,
  StudioSchema,
  SubmitFormInputSchema,
  TagSchema,
  UpdateClientInputSchema,
  UpdateInstructorInputSchema,
} from '../src/schemas.js';

describe('Schemas', () => {
  describe('parameter schemas', () => {
    it('should trim IDs and reject empty or huge ones', () => {
      expect(ClientIdSchema.parse('  cli_1 ')).toBe('cli_1');
      expect(() => ClientIdSchema.parse('   ')).toThrow();
      expect(() => ClientIdSchema.parse('x'.repeat(513))).toThrow();
    });

    it('should bound page size and cursor', () => {
      expect(LimitSchema.parse(undefined)).toBeUndefined();
      expect(LimitSchema.parse(100)).toBe(100);
      expect(() => LimitSchema.parse(0)).toThrow();
      expect(() => LimitSchema.parse(1.5)).toThrow();
      expect(() => CursorSchema.parse('c'.repeat(4097))).toThrow();
    });

    it('should require a YYYY-MM-DD availability date', () => {
      expect(
        AppointmentAvailabilityInputSchema.safeParse({
          serviceId: 's',
          date: '2027-01-15',
        }).success,
      ).toBe(true);
      expect(
        AppointmentAvailabilityInputSchema.safeParse({
          serviceId: 's',
          date: '01/15/2027',
        }).success,
      ).toBe(false);
    });
  });

  describe('write input schemas', () => {
    it('should require an exact UTC minute and a valid idempotency key', () => {
      const ok = {
        templateClassId: 'cls_1',
        startsAt: '2027-01-15T15:00:00Z',
      };
      expect(ScheduleClassInputSchema.safeParse(ok).success).toBe(true);
      expect(
        ScheduleClassInputSchema.safeParse({
          ...ok,
          startsAt: '2027-01-15T15:00:00.000Z',
        }).success,
      ).toBe(true);
      expect(
        ScheduleClassInputSchema.safeParse({
          ...ok,
          startsAt: '2027-01-15T15:00:30Z',
        }).success,
      ).toBe(false);
      expect(
        ScheduleClassInputSchema.safeParse({ ...ok, idempotencyKey: 'short' })
          .success,
      ).toBe(false);
      expect(
        ScheduleClassInputSchema.safeParse({
          ...ok,
          idempotencyKey: 'has spaces in it',
        }).success,
      ).toBe(false);
    });

    it('should bound room capacity and names', () => {
      const room = { locationId: 'l', name: 'Room', capacity: 10 };
      expect(CreateRoomInputSchema.safeParse(room).success).toBe(true);
      expect(
        CreateRoomInputSchema.safeParse({ ...room, capacity: 501 }).success,
      ).toBe(false);
      expect(
        CreateRoomInputSchema.safeParse({ ...room, name: 'x'.repeat(121) })
          .success,
      ).toBe(false);
      expect(
        CreateRoomInputSchema.safeParse({ ...room, name: '   ' }).success,
      ).toBe(false);
    });

    it('should allow an empty bio to clear it', () => {
      expect(
        UpdateInstructorInputSchema.parse({
          instructorId: 'i',
          name: 'N',
          bio: '',
        }).bio,
      ).toBe('');
    });

    it('should validate client emails and need one update field', () => {
      expect(
        CreateClientInputSchema.safeParse({
          email: 'not-an-email',
          firstName: 'A',
          lastName: 'B',
        }).success,
      ).toBe(false);
      expect(UpdateClientInputSchema.safeParse({ clientId: 'c' }).success).toBe(
        false,
      );
      expect(
        UpdateClientInputSchema.safeParse({ clientId: 'c', phone: '555' })
          .success,
      ).toBe(true);
    });

    it('should limit form answers to 1-50 with a 64-hex revision', () => {
      const form = {
        formId: 'f',
        clientId: 'c',
        revision: 'f'.repeat(64),
        answers: { q1: 'A' },
      };
      expect(SubmitFormInputSchema.safeParse(form).success).toBe(true);
      expect(
        SubmitFormInputSchema.safeParse({ ...form, answers: {} }).success,
      ).toBe(false);
      expect(
        SubmitFormInputSchema.safeParse({
          ...form,
          answers: Object.fromEntries(
            Array.from({ length: 51 }, (_, i) => [`q${i}`, 'x']),
          ),
        }).success,
      ).toBe(false);
      expect(
        SubmitFormInputSchema.safeParse({ ...form, revision: 'G'.repeat(64) })
          .success,
      ).toBe(false);
    });

    it('should need consent and an instructor or room plus location to join a waitlist', () => {
      const base = {
        serviceId: 's',
        clientId: 'c',
        startsAt: '2027-01-15T15:00:00Z',
        endsAt: '2027-01-15T16:00:00Z',
        consent: true,
      };
      expect(JoinWaitlistInputSchema.safeParse(base).success).toBe(false);
      expect(
        JoinWaitlistInputSchema.safeParse({ ...base, roomId: 'r' }).success,
      ).toBe(false);
      expect(
        JoinWaitlistInputSchema.safeParse({
          ...base,
          roomId: 'r',
          locationId: 'l',
        }).success,
      ).toBe(true);
      expect(
        JoinWaitlistInputSchema.safeParse({
          ...base,
          instructorId: 'i',
          consent: false,
        }).success,
      ).toBe(false);
    });
  });

  describe('response schemas', () => {
    it('should parse a page envelope', () => {
      const schema = PageOf(TagSchema);
      expect(
        schema.parse({ data: [{ id: 't', name: 'VIP' }], next_cursor: null }),
      ).toEqual({ data: [{ id: 't', name: 'VIP' }], next_cursor: null });
      expect(() =>
        schema.parse({ data: [{ id: 't' }], next_cursor: null }),
      ).toThrow();
      expect(() => schema.parse({ data: [] })).toThrow();
    });

    it('should keep fields Arketa adds later', () => {
      const parsed = DataOf(StudioSchema).parse({
        data: {
          id: 's',
          name: null,
          timezone: 'UTC',
          currency: 'USD',
          brand_color: '#000',
        },
        meta: { v: 1 },
      });
      expect(parsed['meta']).toEqual({ v: 1 });
      expect((parsed['data'] as Record<string, unknown>)['brand_color']).toBe(
        '#000',
      );
    });

    it('should accept a sparse client and read undocumented fields', () => {
      expect(ClientSchema.parse({ id: 'c' })).toEqual({ id: 'c' });
      const client = ClientSchema.parse({
        id: 'c',
        email: null,
        tags: ['VIP'],
        lifecycle_stage: { id: 'st', name: null },
        created_source: 'classpass',
      });
      expect(client.lifecycle_stage?.id).toBe('st');
      expect(() => ClientSchema.parse({ id: 'c', tags: 'VIP' })).toThrow();
    });

    it('should require the documented class and availability fields', () => {
      const klass = {
        id: 'c',
        name: 'Flow',
        starts_at: '2026-01-01T10:00:00Z',
        duration_minutes: 60,
        canceled: false,
        instructor_ids: [],
      };
      expect(ClassSchema.safeParse(klass).success).toBe(true);
      expect(
        ClassSchema.safeParse({ ...klass, instructor_ids: undefined }).success,
      ).toBe(false);
      expect(
        AvailabilitySchema.safeParse({
          class_id: 'c',
          canceled: false,
          capacity: null,
          remaining: null,
          waitlist_count: null,
          waitlist_limit: null,
          available_spot_ids: null,
        }).success,
      ).toBe(true);
    });

    it('should take payments in integer minor units', () => {
      expect(PaymentSchema.safeParse({ id: 'p', amount: 1500 }).success).toBe(
        true,
      );
      expect(PaymentSchema.safeParse({ id: 'p', amount: 15.5 }).success).toBe(
        false,
      );
      expect(
        PaymentSchema.parse({ id: 'p', normalized_category: ['tip'] })
          .normalized_category,
      ).toEqual(['tip']);
    });

    it('should parse export, roster and purchase records', () => {
      expect(
        ReservationReportSchema.parse({
          reservation_id: 'r',
          milestone: 1,
          late_cancel: true,
        }).milestone,
      ).toBe(1);
      expect(() => ReservationReportSchema.parse({ id: 'r' })).toThrow();
      expect(
        RosterEntrySchema.parse({ id: 'r', client: { first_name: 'A' } }).client
          ?.first_name,
      ).toBe('A');
      expect(
        PurchaseSchema.parse({ id: 'p', remaining_uses: 999_999 })
          .remaining_uses,
      ).toBe(999_999);
    });

    it('should accept a created client or an invitation', () => {
      expect(
        CreateClientResponseSchema.safeParse({ data: { id: 'c' } }).success,
      ).toBe(true);
      expect(
        CreateClientResponseSchema.safeParse({
          data: { status: 'invited', email: 'x@example.com' },
        }).success,
      ).toBe(true);
      expect(
        CreateClientResponseSchema.safeParse({ data: { email: 'x' } }).success,
      ).toBe(false);
    });
  });
});
