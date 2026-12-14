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
import { z } from 'zod';
import { clearCache } from '../src/data.js';
import { executeTool } from '../src/handlers.js';
import { defineRunTool } from '../src/tool-types.js';
import { tools } from '../src/tools.js';
import { connectInMemoryClient } from './in-memory-client.js';
import { type Fixtures, buildFixtures, installMockApi } from './mock-arketa.js';

type TextResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

const tool = (name: string) => tools.find((t) => t.name === name)!;

describe('Handler functions', () => {
  let client: Client;
  let writeClient: Client;
  let fixtures: Fixtures;
  let restore: () => void;

  // Calls a tool through the MCP SDK, so input validation and error mapping
  // run exactly as they do for a real client.
  async function call(
    name: string,
    args: Record<string, unknown>,
    on: Client = client,
  ): Promise<TextResult> {
    return (await on.callTool({ name, arguments: args })) as TextResult;
  }

  beforeAll(async () => {
    client = await connectInMemoryClient();
    writeClient = await connectInMemoryClient({ enableWrites: true });
  });

  afterAll(async () => {
    await client.close();
    await writeClient.close();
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

  describe('tools/call for Partner API tools', () => {
    it('should return the unwrapped record as JSON text', async () => {
      const result = await call('get_waiver_link', {});
      expect(result.isError).toBeFalsy();
      expect(result.content[0]!.type).toBe('text');
      expect(JSON.parse(result.content[0]!.text)).toEqual({
        url: 'https://book.example.com/waiver',
      });
    });

    it('should return one page with next_cursor for list tools', async () => {
      const result = await call('list_rooms', {
        locationId: 'loc_main',
        limit: 1,
      });
      const page = JSON.parse(result.content[0]!.text);
      expect(page.data).toHaveLength(1);
      expect(page.next_cursor).toBe('1');
      expect(fixtures.requests.at(-1)).toMatchObject({
        path: '/locations/loc_main/rooms',
        query: { limit: '1' },
      });
    });

    it('should read one reservation', async () => {
      const result = await call('get_reservation', {
        reservationId: 'res_p1a',
      });
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        id: 'res_p1a',
        client_id: 'cli_regular',
        status: 'checkedIn',
      });
    });

    it('should pass query parameters for appointment availability', async () => {
      const result = await call('get_appointment_availability', {
        serviceId: 'svc_private',
        date: '2027-01-15',
        instructorId: 'ins_2',
      });
      const slots = JSON.parse(result.content[0]!.text);
      expect(slots[0].instructor_ids).toEqual(['ins_2']);
      expect(fixtures.requests.at(-1)?.query).toEqual({
        date: '2027-01-15',
        instructor_id: 'ins_2',
      });
    });

    it('should return an error result with a hint on a 404', async () => {
      const result = await call('get_reservation', { reservationId: 'nope' });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(
        /^Error: Arketa API request failed: 404/,
      );
      expect(result.content[0]!.text).toContain('Reservation not found');
      expect(result.content[0]!.text).toContain(
        'Check the ID belongs to this studio.',
      );
      expect(result.content[0]!.text).toContain('request_id req_404');
    });

    it('should return an error result on a bad API key', async () => {
      process.env['ARKETA_API_KEY'] = 'wrong-key';
      const result = await call('get_waiver_link', {});
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('401');
      expect(result.content[0]!.text).toContain('ARKETA_API_KEY');
    });

    it('should return an error result when the API key is missing', async () => {
      delete process.env['ARKETA_API_KEY'];
      const result = await call('get_waiver_link', {});
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain(
        'ARKETA_API_KEY environment variable is required',
      );
    });

    it('should return an error result for an unexpected response shape', async () => {
      fixtures.override = () => ({ status: 200, body: { data: { nope: 1 } } });
      const result = await call('get_waiver_link', {});
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/^Error: /);
    });

    it('should reject invalid arguments before calling the API', async () => {
      const result = await call('get_class_booking_link', { classId: '' });
      expect(result.isError).toBe(true);
      expect(fixtures.requests).toHaveLength(0);
    });

    it('should reject a missing required argument', async () => {
      const result = await call('list_rooms', {});
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('locationId');
    });

    it('should reject an out-of-range limit', async () => {
      const result = await call('list_rooms', {
        locationId: 'loc_main',
        limit: 101,
      });
      expect(result.isError).toBe(true);
    });

    it('should reject an unknown tool', async () => {
      const result = await call('no_such_tool', {}).catch(
        (error: Error) =>
          ({
            content: [{ type: 'text', text: error.message }],
            isError: true,
          }) as TextResult,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('no_such_tool');
    });

    it('should not expose write tools when writes are off', async () => {
      const result = await call('create_location', { name: 'Annex' }).catch(
        (error: Error) =>
          ({
            content: [{ type: 'text', text: error.message }],
            isError: true,
          }) as TextResult,
      );
      expect(result.isError).toBe(true);
      expect(fixtures.requests).toHaveLength(0);
    });
  });

  describe('tools/call for write tools', () => {
    it('should generate and echo an idempotency key', async () => {
      const result = await call(
        'create_location',
        { name: 'Annex' },
        writeClient,
      );
      const parsed = JSON.parse(result.content[0]!.text);
      expect(parsed.result).toEqual({ id: 'locations_new' });
      expect(parsed.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
      expect(fixtures.requests.at(-1)).toMatchObject({
        method: 'POST',
        path: '/locations',
        body: { name: 'Annex' },
      });
    });

    it('should reuse a given idempotency key', async () => {
      const result = await call(
        'book_class',
        {
          classId: 'cls_up1',
          clientId: 'cli_regular',
          purchaseId: 'sub_regular',
          idempotencyKey: 'retry-key-0001',
        },
        writeClient,
      );
      const parsed = JSON.parse(result.content[0]!.text);
      expect(parsed.idempotencyKey).toBe('retry-key-0001');
      expect(parsed.result).toMatchObject({
        id: 'res_new',
        class_id: 'cls_up1',
      });
    });

    it('should return writes without idempotency keys as-is', async () => {
      const result = await call(
        'cancel_reservation',
        { reservationId: 'res_u1a', lateCancel: false },
        writeClient,
      );
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        success: true,
      });
      expect(fixtures.requests.at(-1)).toMatchObject({
        path: '/reservations/res_u1a/cancel',
        body: { late_cancel: false },
      });
    });

    it('should not retry a write that fails with a server error', async () => {
      fixtures.override = () => ({
        status: 503,
        body: { error: { code: 'unavailable', message: 'Try later' } },
      });
      const result = await call(
        'rename_room',
        { locationId: 'loc_main', roomId: 'room_a', name: 'Big Room' },
        writeClient,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Arketa had a server error.');
      expect(fixtures.requests).toHaveLength(1);
    });

    it('should enforce the write input rules', async () => {
      const noFields = await call(
        'update_client',
        { clientId: 'cli_1' },
        writeClient,
      );
      expect(noFields.isError).toBe(true);
      expect(noFields.content[0]!.text).toContain(
        'Give at least one field to update',
      );
      const noConsent = await call(
        'join_appointment_waitlist',
        {
          serviceId: 'svc_private',
          clientId: 'cli_regular',
          startsAt: '2027-01-15T15:00:00Z',
          endsAt: '2027-01-15T16:00:00Z',
          instructorId: 'ins_1',
          consent: false,
        },
        writeClient,
      );
      expect(noConsent.isError).toBe(true);
      expect(fixtures.requests).toHaveLength(0);
    });
  });

  describe('executeTool', () => {
    it('should run a run tool and return its result as JSON', async () => {
      const runTool = defineRunTool({
        name: 'echo',
        title: 'Echo',
        description: 'Echoes its argument back.',
        inputSchema: z.object({ value: z.string() }),
        run: async ({ value }) => ({ echoed: value }),
      });
      const result = await executeTool(runTool, { value: 'hi' });
      expect(result.isError).toBeUndefined();
      expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({
        echoed: 'hi',
      });
    });

    it('should turn a thrown error into an error result', async () => {
      const runTool = defineRunTool({
        name: 'boom',
        title: 'Boom',
        description: 'Always fails.',
        inputSchema: z.object({}),
        run: async () => {
          throw new Error('kaboom');
        },
      });
      const result = await executeTool(runTool, {});
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: 'Error: kaboom' }]);
    });

    it('should stringify non-Error throws', async () => {
      const runTool = defineRunTool({
        name: 'odd',
        title: 'Odd',
        description: 'Throws a string.',
        inputSchema: z.object({}),
        run: async () => {
          throw 'plain string';
        },
      });
      const result = await executeTool(runTool, {});
      expect(result.content).toEqual([
        { type: 'text', text: 'Error: plain string' },
      ]);
    });

    it('should apply select to the validated API response', async () => {
      const result = await executeTool(tool('get_client_waiver'), {
        clientId: 'cli_regular',
      });
      expect(
        JSON.parse((result.content[0] as { text: string }).text),
      ).toMatchObject({ filed: true });
    });
  });
});
