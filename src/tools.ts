import { z } from 'zod';
import {
  AppointmentAvailabilityInputSchema,
  AppointmentSlotSchema,
  BookClassInputSchema,
  BookingSchema,
  CancelReservationInputSchema,
  ClassEligibilityInputSchema,
  ClassInputSchema,
  ClientInputSchema,
  ClientRecordSchema,
  ClientTagInputSchema,
  ConfirmationSchema,
  CreateClientInputSchema,
  CreateClientResponseSchema,
  CreateLocationInputSchema,
  CreateRoomInputSchema,
  DataOf,
  EligibilitySchema,
  IdOnlySchema,
  JoinWaitlistInputSchema,
  ListRoomsInputSchema,
  NoInputSchema,
  PageOf,
  RenameClassInputSchema,
  RenameLocationInputSchema,
  RenameRoomInputSchema,
  RenameServiceInputSchema,
  ReservationInputSchema,
  RoomSchema,
  ScheduleClassInputSchema,
  ServiceInputSchema,
  SubmitFormInputSchema,
  TagAssignmentSchema,
  UpdateClientInputSchema,
  UpdateInstructorInputSchema,
  UrlSchema,
  VisitSchema,
  WaiverFilingSchema,
  WaitlistEntrySchema,
} from './schemas.js';
import {
  type ApiToolDefinition,
  CREATE_API,
  READ_ONLY_API,
  UPDATE_API,
  defineApiTool,
} from './tool-types.js';
import { seg } from './utils.js';

export { CREATE_API, READ_ONLY_API, UPDATE_API };

/** Returns the record inside Arketa's `{ data: ... }` envelope. */
const unwrap = (response: { data: unknown }) => response.data;

const pageQuery = (args: {
  limit?: number | undefined;
  cursor?: string | undefined;
}) => ({ limit: args.limit, cursor: args.cursor });

const PAGING_NOTE =
  ' Returns one page as { data, next_cursor }; pass next_cursor back as cursor until it is null.';

/**
 * Partner API endpoints the Reporting-MCP-style tools do not already cover:
 * booking links, eligibility, waivers, rooms and single reservations, plus
 * every write (registered only when ARKETA_MCP_WRITES is on).
 */
export const tools: ApiToolDefinition[] = [
  defineApiTool({
    name: 'list_rooms',
    title: 'List Rooms at a Location',
    description:
      'List the rooms at one studio location, with capacity (null when uncapped).' +
      PAGING_NOTE,
    inputSchema: ListRoomsInputSchema,
    annotations: READ_ONLY_API,
    request: ({ locationId, ...args }) => ({
      path: `/locations/${seg(locationId)}/rooms`,
      query: pageQuery(args),
    }),
    responseSchema: PageOf(RoomSchema),
  }),
  defineApiTool({
    name: 'get_class_booking_link',
    title: 'Get Class Booking Link',
    description:
      'Get the hosted checkout URL a client can open to book (or join the waitlist for) a future public class. Nothing is booked by this call.',
    inputSchema: ClassInputSchema,
    annotations: READ_ONLY_API,
    request: ({ classId }) => ({
      path: `/classes/${seg(classId)}/booking-link`,
    }),
    responseSchema: DataOf(UrlSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'get_appointment_availability',
    title: 'Get Appointment Availability',
    description:
      'Find open appointment times for one public appointment service on one day (studio timezone). Give instructor_id, or room_id together with location_id. No slot is held.',
    inputSchema: AppointmentAvailabilityInputSchema,
    annotations: READ_ONLY_API,
    request: ({ serviceId, date, instructorId, roomId, locationId }) => ({
      path: `/services/${seg(serviceId)}/availability`,
      query: {
        date,
        instructor_id: instructorId,
        room_id: roomId,
        location_id: locationId,
      },
    }),
    responseSchema: DataOf(z.array(AppointmentSlotSchema)),
    select: unwrap,
  }),
  defineApiTool({
    name: 'get_appointment_booking_link',
    title: 'Get Appointment Booking Link',
    description:
      'Get the hosted booking URL for an appointment service, where the client picks a time and checks out.',
    inputSchema: ServiceInputSchema,
    annotations: READ_ONLY_API,
    request: ({ serviceId }) => ({
      path: `/services/${seg(serviceId)}/booking-link`,
    }),
    responseSchema: DataOf(UrlSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'check_class_eligibility',
    title: 'Check Booking Eligibility',
    description:
      "Screen whether a client can book a class with one of their purchases: returns blockers and the purchase's remaining credits. Checkout still makes the final decision.",
    inputSchema: ClassEligibilityInputSchema,
    annotations: READ_ONLY_API,
    request: ({ clientId, classId, purchaseId }) => ({
      path: `/clients/${seg(clientId)}/classes/${seg(classId)}/eligibility`,
      query: { purchase_id: purchaseId },
    }),
    responseSchema: DataOf(EligibilitySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'get_client_waiver',
    title: "Check a Client's Waiver Filing",
    description:
      'Check whether a client has a waiver on file and when it was filed. A historical filing does not prove they accepted the current terms.',
    inputSchema: ClientInputSchema,
    annotations: READ_ONLY_API,
    request: ({ clientId }) => ({ path: `/clients/${seg(clientId)}/waiver` }),
    responseSchema: DataOf(WaiverFilingSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'get_waiver_link',
    title: 'Get Waiver Signing Link',
    description:
      "Get the URL of the studio's blank hosted waiver, for a member to open and sign.",
    inputSchema: NoInputSchema,
    annotations: READ_ONLY_API,
    request: () => ({ path: '/waiver' }),
    responseSchema: DataOf(UrlSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'get_reservation',
    title: 'Get Reservation',
    description: 'Retrieve one reservation and its current status.',
    inputSchema: ReservationInputSchema,
    annotations: READ_ONLY_API,
    request: ({ reservationId }) => ({
      path: `/reservations/${seg(reservationId)}`,
    }),
    responseSchema: DataOf(VisitSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'schedule_class',
    title: 'Schedule a Class',
    description:
      'Add one public in-person class occurrence by copying an existing class (its service, instructor, room and price) to a new start time within the next 366 days. Changes the live schedule.',
    inputSchema: ScheduleClassInputSchema,
    annotations: CREATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ templateClassId, startsAt, idempotencyKey }) => ({
      method: 'POST',
      path: '/classes',
      body: { template_class_id: templateClassId, starts_at: startsAt },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'rename_class',
    title: 'Rename a Class',
    description:
      'Rename one future class occurrence. Seats, instructor and time stay the same.',
    inputSchema: RenameClassInputSchema,
    annotations: UPDATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ classId, name, idempotencyKey }) => ({
      method: 'PATCH',
      path: `/classes/${seg(classId)}`,
      body: { name },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'create_location',
    title: 'Create a Location',
    description:
      'Create a studio location with an empty address. Add the real address in the Arketa dashboard before scheduling classes there.',
    inputSchema: CreateLocationInputSchema,
    annotations: CREATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ name, idempotencyKey }) => ({
      method: 'POST',
      path: '/locations',
      body: { name },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'rename_location',
    title: 'Rename a Location',
    description: 'Rename a visible studio location.',
    inputSchema: RenameLocationInputSchema,
    annotations: UPDATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ locationId, name, idempotencyKey }) => ({
      method: 'PATCH',
      path: `/locations/${seg(locationId)}`,
      body: { name },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'create_room',
    title: 'Create a Room',
    description:
      'Create a room at a studio location. It starts unassigned to any service and without a spot map.',
    inputSchema: CreateRoomInputSchema,
    annotations: CREATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ locationId, name, capacity, idempotencyKey }) => ({
      method: 'POST',
      path: `/locations/${seg(locationId)}/rooms`,
      body: { name, capacity },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'rename_room',
    title: 'Rename a Room',
    description: 'Rename a visible room at a studio location.',
    inputSchema: RenameRoomInputSchema,
    annotations: UPDATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ locationId, roomId, name, idempotencyKey }) => ({
      method: 'PATCH',
      path: `/locations/${seg(locationId)}/rooms/${seg(roomId)}`,
      body: { name },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'rename_service',
    title: 'Rename a Service',
    description:
      'Rename a visible studio service (class type or appointment type).',
    inputSchema: RenameServiceInputSchema,
    annotations: UPDATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ serviceId, name, idempotencyKey }) => ({
      method: 'PATCH',
      path: `/services/${seg(serviceId)}`,
      body: { name },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'update_instructor',
    title: "Update an Instructor's Display",
    description:
      "Update a non-owner instructor's displayed name and, optionally, studio bio. Their account and access settings are untouched.",
    inputSchema: UpdateInstructorInputSchema,
    annotations: UPDATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ instructorId, name, bio, idempotencyKey }) => ({
      method: 'PATCH',
      path: `/instructors/${seg(instructorId)}`,
      body: bio === undefined ? { name } : { name, bio },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'create_client',
    title: 'Create a Client',
    description:
      'Create a studio client, or restore a removed one with the same email. If the email belongs to an existing Arketa account elsewhere, Arketa may send an invitation instead (status invited).',
    inputSchema: CreateClientInputSchema,
    annotations: CREATE_API,
    write: true,
    request: ({ firstName, lastName, dateOfBirth, ...rest }) => ({
      method: 'POST',
      path: '/clients',
      body: {
        ...rest,
        first_name: firstName,
        last_name: lastName,
        date_of_birth: dateOfBirth,
      },
    }),
    responseSchema: CreateClientResponseSchema,
    select: unwrap,
  }),
  defineApiTool({
    name: 'update_client',
    title: 'Update a Client',
    description:
      "Update a client's name, phone, date of birth or gender. Email cannot be changed here.",
    inputSchema: UpdateClientInputSchema,
    annotations: UPDATE_API,
    write: true,
    request: ({ clientId, firstName, lastName, dateOfBirth, ...rest }) => ({
      method: 'PATCH',
      path: `/clients/${seg(clientId)}`,
      body: {
        ...rest,
        first_name: firstName,
        last_name: lastName,
        date_of_birth: dateOfBirth,
      },
    }),
    responseSchema: DataOf(ClientRecordSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'remove_client',
    title: 'Remove a Client',
    description:
      'Mark a client removed at this studio. Their history stays; create_client with the same email restores them.',
    inputSchema: ClientInputSchema,
    annotations: UPDATE_API,
    write: true,
    request: ({ clientId }) => ({
      method: 'DELETE',
      path: `/clients/${seg(clientId)}`,
    }),
    responseSchema: DataOf(ClientRecordSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'assign_client_tag',
    title: 'Tag a Client',
    description:
      'Assign an existing tag (from get_studio_context) to a client. A new tag can trigger studio automations. Repeating it is safe.',
    inputSchema: ClientTagInputSchema,
    annotations: { ...CREATE_API, idempotentHint: true },
    write: true,
    request: ({ clientId, tagId }) => ({
      method: 'PUT',
      path: `/clients/${seg(clientId)}/tags/${seg(tagId)}`,
    }),
    responseSchema: DataOf(TagAssignmentSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'remove_client_tag',
    title: 'Untag a Client',
    description:
      'Remove one tag from a client. The tag itself still exists. Repeating it is safe.',
    inputSchema: ClientTagInputSchema,
    annotations: UPDATE_API,
    write: true,
    request: ({ clientId, tagId }) => ({
      method: 'DELETE',
      path: `/clients/${seg(clientId)}/tags/${seg(tagId)}`,
    }),
    responseSchema: DataOf(TagAssignmentSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'book_class',
    title: 'Book a Client into a Class',
    description:
      'Book an existing client into a class using one of their purchases (from get_client_purchases). This can use up a real credit. Check check_class_eligibility and get_class first. If the result is unclear, retry only with the same idempotencyKey, or check get_class_roster before trying again.',
    inputSchema: BookClassInputSchema,
    annotations: CREATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ classId, clientId, purchaseId, idempotencyKey }) => ({
      method: 'POST',
      path: `/classes/${seg(classId)}/reservations`,
      body: { client_id: clientId, purchase_id: purchaseId },
      idempotencyKey,
    }),
    responseSchema: DataOf(BookingSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'cancel_reservation',
    title: 'Cancel a Reservation',
    description:
      'Cancel a reservation. Set late_cancel when the studio late-cancellation policy applies. No card refund is issued.',
    inputSchema: CancelReservationInputSchema,
    annotations: UPDATE_API,
    write: true,
    request: ({ reservationId, lateCancel }) => ({
      method: 'POST',
      path: `/reservations/${seg(reservationId)}/cancel`,
      body: lateCancel === undefined ? {} : { late_cancel: lateCancel },
    }),
    responseSchema: DataOf(ConfirmationSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'check_in_reservation',
    title: 'Check In a Reservation',
    description: 'Record attendance for a reservation.',
    inputSchema: ReservationInputSchema,
    annotations: { ...CREATE_API, idempotentHint: true },
    write: true,
    request: ({ reservationId }) => ({
      method: 'POST',
      path: `/reservations/${seg(reservationId)}/check-in`,
    }),
    responseSchema: DataOf(ConfirmationSchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'submit_form_response',
    title: 'Import a Form Response',
    description:
      "Import a client's answers to an approved intake form. Call list_forms first: acceptsSubmissions must be true, and revision and question ids must match. Text and dropdown answers only; never use it for signatures, consent or waivers.",
    inputSchema: SubmitFormInputSchema,
    annotations: CREATE_API,
    write: true,
    idempotencyKey: true,
    request: ({ formId, clientId, revision, answers, idempotencyKey }) => ({
      method: 'POST',
      path: `/forms/${seg(formId)}/submissions`,
      body: { client_id: clientId, revision, answers },
      idempotencyKey,
    }),
    responseSchema: DataOf(IdOnlySchema),
    select: unwrap,
  }),
  defineApiTool({
    name: 'join_appointment_waitlist',
    title: 'Join an Appointment Waitlist',
    description:
      "Ask Arketa to notify a client when an appointment opens in a time window. Only with the client's explicit consent. No booking, priority or payment happens.",
    inputSchema: JoinWaitlistInputSchema,
    annotations: CREATE_API,
    write: true,
    idempotencyKey: true,
    request: ({
      serviceId,
      idempotencyKey,
      clientId,
      instructorId,
      roomId,
      locationId,
      startsAt,
      endsAt,
      consent,
    }) => ({
      method: 'POST',
      path: `/services/${seg(serviceId)}/waitlist`,
      body: {
        client_id: clientId,
        instructor_id: instructorId,
        room_id: roomId,
        location_id: locationId,
        starts_at: startsAt,
        ends_at: endsAt,
        consent,
      },
      idempotencyKey,
    }),
    responseSchema: DataOf(WaitlistEntrySchema),
    select: unwrap,
  }),
];
