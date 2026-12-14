import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { z } from 'zod';
import type { Client, Tool } from '@modelcontextprotocol/client';
import { reportingTools } from '../src/reporting-tools.js';
import { toolsFor } from '../src/server.js';
import { CREATE_API, READ_ONLY_API, UPDATE_API, tools } from '../src/tools.js';
import type { ApiRequest } from '../src/utils.js';
import { connectInMemoryClient } from './in-memory-client.js';

// Sample arguments covering every input field of the Partner API tools.
const SAMPLE_ARGS: Record<string, unknown> = {
  locationId: 'loc_1',
  classId: 'cls_1',
  serviceId: 'svc_1',
  clientId: 'cli_1',
  purchaseId: 'pur_1',
  reservationId: 'res_1',
  roomId: 'room_1',
  instructorId: 'ins_1',
  tagId: 'tag_1',
  formId: 'form_1',
  templateClassId: 'cls_0',
  date: '2027-01-15',
  startsAt: '2027-01-15T15:00:00Z',
  endsAt: '2027-01-15T17:00:00Z',
  name: 'New Name',
  capacity: 12,
  bio: 'Short bio',
  email: 'new.client@example.com',
  firstName: 'Pat',
  lastName: 'Sample',
  lateCancel: true,
  revision: 'b'.repeat(64),
  answers: { q1: 'Yes' },
  consent: true,
  idempotencyKey: 'retry-key-0001',
  limit: 10,
  cursor: 'abc',
};

// The Partner API request each tool sends for the sample arguments.
const EXPECTED_REQUESTS: Record<string, ApiRequest> = {
  list_rooms: {
    path: '/locations/loc_1/rooms',
    query: { limit: 10, cursor: 'abc' },
  },
  get_class_booking_link: { path: '/classes/cls_1/booking-link' },
  get_appointment_availability: {
    path: '/services/svc_1/availability',
    query: {
      date: '2027-01-15',
      instructor_id: 'ins_1',
      room_id: 'room_1',
      location_id: 'loc_1',
    },
  },
  get_appointment_booking_link: { path: '/services/svc_1/booking-link' },
  check_class_eligibility: {
    path: '/clients/cli_1/classes/cls_1/eligibility',
    query: { purchase_id: 'pur_1' },
  },
  get_client_waiver: { path: '/clients/cli_1/waiver' },
  get_waiver_link: { path: '/waiver' },
  get_reservation: { path: '/reservations/res_1' },
  schedule_class: {
    method: 'POST',
    path: '/classes',
    body: { template_class_id: 'cls_0', starts_at: '2027-01-15T15:00:00Z' },
    idempotencyKey: 'retry-key-0001',
  },
  rename_class: {
    method: 'PATCH',
    path: '/classes/cls_1',
    body: { name: 'New Name' },
    idempotencyKey: 'retry-key-0001',
  },
  create_location: {
    method: 'POST',
    path: '/locations',
    body: { name: 'New Name' },
    idempotencyKey: 'retry-key-0001',
  },
  rename_location: {
    method: 'PATCH',
    path: '/locations/loc_1',
    body: { name: 'New Name' },
    idempotencyKey: 'retry-key-0001',
  },
  create_room: {
    method: 'POST',
    path: '/locations/loc_1/rooms',
    body: { name: 'New Name', capacity: 12 },
    idempotencyKey: 'retry-key-0001',
  },
  rename_room: {
    method: 'PATCH',
    path: '/locations/loc_1/rooms/room_1',
    body: { name: 'New Name' },
    idempotencyKey: 'retry-key-0001',
  },
  rename_service: {
    method: 'PATCH',
    path: '/services/svc_1',
    body: { name: 'New Name' },
    idempotencyKey: 'retry-key-0001',
  },
  update_instructor: {
    method: 'PATCH',
    path: '/instructors/ins_1',
    body: { name: 'New Name', bio: 'Short bio' },
    idempotencyKey: 'retry-key-0001',
  },
  create_client: {
    method: 'POST',
    path: '/clients',
    body: {
      email: 'new.client@example.com',
      first_name: 'Pat',
      last_name: 'Sample',
      date_of_birth: undefined,
    },
  },
  update_client: {
    method: 'PATCH',
    path: '/clients/cli_1',
    body: {
      first_name: 'Pat',
      last_name: 'Sample',
      date_of_birth: undefined,
    },
  },
  remove_client: { method: 'DELETE', path: '/clients/cli_1' },
  assign_client_tag: { method: 'PUT', path: '/clients/cli_1/tags/tag_1' },
  remove_client_tag: { method: 'DELETE', path: '/clients/cli_1/tags/tag_1' },
  book_class: {
    method: 'POST',
    path: '/classes/cls_1/reservations',
    body: { client_id: 'cli_1', purchase_id: 'pur_1' },
    idempotencyKey: 'retry-key-0001',
  },
  cancel_reservation: {
    method: 'POST',
    path: '/reservations/res_1/cancel',
    body: { late_cancel: true },
  },
  check_in_reservation: {
    method: 'POST',
    path: '/reservations/res_1/check-in',
  },
  submit_form_response: {
    method: 'POST',
    path: '/forms/form_1/submissions',
    body: {
      client_id: 'cli_1',
      revision: 'b'.repeat(64),
      answers: { q1: 'Yes' },
    },
    idempotencyKey: 'retry-key-0001',
  },
  join_appointment_waitlist: {
    method: 'POST',
    path: '/services/svc_1/waitlist',
    body: {
      client_id: 'cli_1',
      instructor_id: 'ins_1',
      room_id: 'room_1',
      location_id: 'loc_1',
      starts_at: '2027-01-15T15:00:00Z',
      ends_at: '2027-01-15T17:00:00Z',
      consent: true,
    },
    idempotencyKey: 'retry-key-0001',
  },
};

const WRITE_TOOLS = tools.filter((t) => t.write).map((t) => t.name);
const READ_API_TOOLS = tools.filter((t) => !t.write).map((t) => t.name);

function sampleFor(schema: z.ZodObject): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(schema.shape)
      .filter((key) => key in SAMPLE_ARGS)
      .map((key) => [key, SAMPLE_ARGS[key]]),
  );
}

describe('Partner API tool table', () => {
  it('should define 26 tools, 18 of them writes', () => {
    expect(tools).toHaveLength(26);
    expect(WRITE_TOOLS).toHaveLength(18);
  });

  it('should have unique snake_case names across every tool', () => {
    const names = [...reportingTools, ...tools].map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    names.forEach((name) => expect(name).toMatch(/^[a-z][a-z_]+$/));
  });

  it('should give every tool a title, description, schemas and request', () => {
    tools.forEach((tool) => {
      expect(tool.kind).toBe('api');
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toBeInstanceOf(z.ZodType);
      expect(tool.responseSchema).toBeInstanceOf(z.ZodType);
      expect(typeof tool.request).toBe('function');
    });
  });

  it('should mark reads read-only and writes as create or update', () => {
    tools.forEach((tool) => {
      if (tool.write) {
        expect(tool.annotations.readOnlyHint).toBe(false);
        expect([
          CREATE_API.destructiveHint,
          UPDATE_API.destructiveHint,
        ]).toContain(tool.annotations.destructiveHint);
      } else {
        expect(tool.annotations).toEqual(READ_ONLY_API);
      }
    });
  });

  it('should build the expected Partner API request for every tool', () => {
    expect(Object.keys(EXPECTED_REQUESTS).sort()).toEqual(
      tools.map((tool) => tool.name).sort(),
    );
    tools.forEach((tool) => {
      const args = tool.inputSchema.parse(sampleFor(tool.inputSchema));
      expect({ name: tool.name, request: tool.request(args) }).toEqual({
        name: tool.name,
        request: EXPECTED_REQUESTS[tool.name],
      });
    });
  });

  it('should percent-encode IDs in paths', () => {
    const tool = tools.find((t) => t.name === 'get_reservation')!;
    expect(tool.request({ reservationId: 'a/b c' }).path).toBe(
      '/reservations/a%2Fb%20c',
    );
  });

  it('should send an empty cancel body without lateCancel', () => {
    const tool = tools.find((t) => t.name === 'cancel_reservation')!;
    expect(tool.request({ reservationId: 'res_1' }).body).toEqual({});
  });

  it('should leave bio out of update_instructor when not given', () => {
    const tool = tools.find((t) => t.name === 'update_instructor')!;
    expect(tool.request({ instructorId: 'ins_1', name: 'X' }).body).toEqual({
      name: 'X',
    });
  });
});

describe('Answer tool table', () => {
  it('should define the Reporting MCP answer tools as run tools', () => {
    const names = reportingTools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'get_studio_context',
        'get_schedule',
        'get_class',
        'get_class_roster',
        'list_services',
        'list_offerings',
        'list_forms',
        'list_form_responses',
        'get_client_forms',
        'search_clients',
        'get_client',
        'get_clients',
        'get_client_purchases',
        'get_client_reservations',
        'client_overview',
        'find_clients_by_tag_or_segment',
        'find_payment',
        'list_reports',
        'describe_report',
        'run_report',
        'studio_kpis',
        'sales_summary',
        'schedule_attention',
        'clients_at_risk',
        'studio_brief',
      ]),
    );
    expect(reportingTools).toHaveLength(25);
    reportingTools.forEach((tool) => {
      expect(tool.kind).toBe('run');
      expect(tool.annotations).toEqual(READ_ONLY_API);
      expect(tool.write).toBeUndefined();
    });
  });
});

describe('toolsFor', () => {
  it('should leave write tools out by default', () => {
    const names = toolsFor(false).map((tool) => tool.name);
    expect(names).toHaveLength(reportingTools.length + READ_API_TOOLS.length);
    WRITE_TOOLS.forEach((name) => expect(names).not.toContain(name));
  });

  it('should include write tools when enabled, answer tools first', () => {
    const names = toolsFor(true).map((tool) => tool.name);
    expect(names).toHaveLength(reportingTools.length + tools.length);
    expect(names.slice(0, reportingTools.length)).toEqual(
      reportingTools.map((tool) => tool.name),
    );
  });
});

describe('Tool definitions served by tools/list', () => {
  let client: Client;
  let listed: Tool[];

  beforeAll(async () => {
    client = await connectInMemoryClient();
    listed = (await client.listTools()).tools;
  });

  afterAll(async () => {
    await client.close();
  });

  it('should list every read tool in table order', () => {
    expect(listed.map((tool) => tool.name)).toEqual(
      toolsFor(false).map((tool) => tool.name),
    );
  });

  it('should hide write tools unless writes are enabled', () => {
    const names = listed.map((tool) => tool.name);
    WRITE_TOOLS.forEach((name) => expect(names).not.toContain(name));
  });

  it('should have valid JSON Schema for inputSchema', () => {
    listed.forEach((tool) => {
      expect(tool.inputSchema.type).toBe('object');
      expect(typeof tool.inputSchema.properties).toBe('object');
    });
  });

  it('should carry the table title, description and annotations', () => {
    const table = toolsFor(false);
    listed.forEach((tool) => {
      const definition = table.find((t) => t.name === tool.name)!;
      expect(tool.title).toBe(definition.title);
      expect(tool.description).toBe(definition.description);
      expect(tool.annotations).toEqual({
        ...definition.annotations,
        title: definition.title,
      });
    });
  });

  describe('specific tool definitions', () => {
    const find = (name: string) => listed.find((t) => t.name === name);

    it('should require report for run_report and describe its filters', () => {
      const tool = find('run_report');
      expect(tool?.inputSchema.required).toEqual(['report']);
      expect(tool?.inputSchema.properties).toHaveProperty('filters');
      expect(tool?.inputSchema.properties).toHaveProperty('parameters');
    });

    it('should require startDate and endDate for get_schedule', () => {
      const tool = find('get_schedule');
      expect(tool?.inputSchema.required).toEqual(
        expect.arrayContaining(['startDate', 'endDate']),
      );
    });

    it('should list the risk reasons on clients_at_risk', () => {
      const reasons = find('clients_at_risk')?.inputSchema.properties?.[
        'reasons'
      ] as { items?: { enum?: string[] } } | undefined;
      expect(reasons?.items?.enum).toEqual(
        expect.arrayContaining([
          'past_due',
          'lapsed_regular',
          'pack_expiring_unused',
          'intro_expiring',
          'intro_stalled',
          'intro_cold',
        ]),
      );
    });

    it('should take no arguments on studio_brief', () => {
      expect(find('studio_brief')?.inputSchema.properties).toEqual({});
    });
  });
});

describe('tools/list with writes enabled', () => {
  let client: Client;

  beforeAll(async () => {
    client = await connectInMemoryClient({ enableWrites: true });
  });

  afterAll(async () => {
    await client.close();
  });

  it('should list every tool, writes included', async () => {
    const { tools: listed } = await client.listTools();
    const names = listed.map((tool) => tool.name);
    expect(names).toEqual(toolsFor(true).map((tool) => tool.name));
    WRITE_TOOLS.forEach((name) => expect(names).toContain(name));
  });

  it('should annotate write tools as not read-only', async () => {
    const { tools: listed } = await client.listTools();
    const book = listed.find((tool) => tool.name === 'book_class');
    expect(book?.annotations?.readOnlyHint).toBe(false);
    expect(book?.annotations?.idempotentHint).toBe(false);
    const cancel = listed.find((tool) => tool.name === 'cancel_reservation');
    expect(cancel?.annotations?.destructiveHint).toBe(true);
  });
});
