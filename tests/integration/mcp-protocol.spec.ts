import { test, expect, createAndInitializeMCPClient } from './setup.js';

const WRITE_TOOLS = [
  'schedule_class',
  'rename_class',
  'create_location',
  'rename_location',
  'create_room',
  'rename_room',
  'rename_service',
  'update_instructor',
  'create_client',
  'update_client',
  'remove_client',
  'assign_client_tag',
  'remove_client_tag',
  'book_class',
  'cancel_reservation',
  'check_in_reservation',
  'submit_form_response',
  'join_appointment_waitlist',
];

test.describe('MCP Protocol Compliance', () => {
  test('should support MCP protocol initialization', async ({ mcpClient }) => {
    const serverInfo = await mcpClient.getServerInfo();

    expect(serverInfo).toHaveProperty('protocolVersion');
    expect(serverInfo.capabilities).toHaveProperty('tools');
    expect(serverInfo.serverInfo).toMatchObject({ name: 'Arketa MCP Server' });
    expect(serverInfo.serverInfo['version']).toMatch(/^\d+\.\d+\.\d+/);
    expect(serverInfo.instructions).toContain('studio_brief');
  });

  test('should list the read-only tools with proper structure', async ({
    mcpClient,
  }) => {
    const { tools } = await mcpClient.listTools();
    const names = tools.map((tool) => tool.name);

    expect(tools).toHaveLength(33);
    expect(new Set(names).size).toBe(names.length);
    expect(names.slice(0, 3)).toEqual([
      'get_studio_context',
      'get_schedule',
      'get_class',
    ]);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema['type']).toBe('object');
      expect(tool.inputSchema).toHaveProperty('properties');
      expect(tool.annotations?.['readOnlyHint']).toBe(true);
    }
    for (const name of WRITE_TOOLS) expect(names).not.toContain(name);
  });

  test('should list write tools only with ARKETA_MCP_WRITES=on', async ({
    mockApi,
  }) => {
    const client = await createAndInitializeMCPClient(mockApi, {
      ARKETA_MCP_WRITES: 'on',
    });
    try {
      const { tools } = await client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(tools).toHaveLength(51);
      for (const name of WRITE_TOOLS) expect(names).toContain(name);
      expect(client.serverLog).toContain('Write tools enabled');
    } finally {
      await client.stop();
    }
  });

  test('should send a write to the API when writes are on', async ({
    mockApi,
  }) => {
    const client = await createAndInitializeMCPClient(mockApi, {
      ARKETA_MCP_WRITES: 'on',
    });
    try {
      const result = await client.callToolJson<{
        result: { id: string };
        idempotencyKey: string;
      }>('rename_room', {
        locationId: 'loc_main',
        roomId: 'room_a',
        name: 'Big Room',
      });
      expect(result.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
      expect(mockApi.fixtures.requests).toContainEqual(
        expect.objectContaining({
          method: 'PATCH',
          path: '/locations/loc_main/rooms/room_a',
          body: { name: 'Big Room' },
        }),
      );
    } finally {
      await client.stop();
    }
  });

  test('should reject an unknown method', async ({ mcpClient }) => {
    await expect(mcpClient.sendRequest('invalid_method')).rejects.toThrow(
      /-32601/,
    );
  });

  test('should answer ping', async ({ mcpClient }) => {
    await expect(mcpClient.sendRequest('ping')).resolves.toEqual({});
  });

  test('should report an unknown tool', async ({ mcpClient }) => {
    const outcome = await mcpClient
      .callToolRaw('no_such_tool', {})
      .then((result) => result.content[0]?.text ?? '')
      .catch((error: Error) => error.message);
    expect(outcome).toContain('no_such_tool');
  });

  test('should reject bad arguments as an error result', async ({
    mcpClient,
  }) => {
    const missing = await mcpClient.callToolRaw('get_schedule', {
      startDate: '2026-01-01',
    });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain('endDate');

    const wrongType = await mcpClient.callToolRaw('clients_at_risk', {
      limit: 'ten',
    });
    expect(wrongType.isError).toBe(true);

    const badEnum = await mcpClient.callToolRaw('run_report', {
      report: 'salesAll',
      filters: [{ field: 'status', operator: 'like', value: 'x' }],
    });
    expect(badEnum.isError).toBe(true);
  });

  test('should keep working after malformed input', async ({ mcpClient }) => {
    mcpClient.writeRaw('{ this is not json');
    const { tools } = await mcpClient.listTools();
    expect(tools.length).toBeGreaterThan(0);
  });

  test('should handle concurrent requests', async ({ mcpClient }) => {
    const results = await Promise.all([
      mcpClient.callToolJson('list_services'),
      mcpClient.callToolJson('get_studio_context'),
      mcpClient.callToolJson('list_reports'),
      mcpClient.listTools(),
    ]);
    expect(results).toHaveLength(4);
    results.forEach((result) => expect(result).toBeTruthy());
  });
});
