import { test, expect, createMCPClient, getServerPath } from './setup.js';
import { MCPClient } from './mcp-client.js';
import { startMockApi } from './mock-api-server.js';

test.describe('Error handling', () => {
  test('should exit at startup without credentials', async () => {
    const client = new MCPClient(getServerPath(), {
      ARKETA_MCP_SKILLS: 'off',
    });
    await expect(client.start()).rejects.toThrow(
      'Server process exited with code 1',
    );
    expect(client.serverLog).toContain('Missing Arketa configuration');
    await client.stop();
  });

  test('should turn an API 404 into an error result with a hint', async ({
    mcpClient,
  }) => {
    const result = await mcpClient.callToolRaw('get_class', {
      classId: 'cls_does_not_exist',
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('404');
    expect(result.content[0]!.text).toContain(
      'Check the ID belongs to this studio.',
    );
  });

  test('should explain a rejected API key', async ({ mockApi }) => {
    const client = await createMCPClient(mockApi, {
      ARKETA_API_KEY: 'not-the-test-key',
    });
    try {
      await client.getServerInfo();
      const result = await client.callToolRaw('get_studio_context');
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('401');
      expect(result.content[0]!.text).toContain('ARKETA_API_KEY');
    } finally {
      await client.stop();
    }
  });

  test('should explain an unreachable API', async () => {
    const api = await startMockApi();
    const baseUrl = api.baseUrl;
    await api.close();
    const client = await createMCPClient({ ...api, baseUrl });
    try {
      await client.getServerInfo();
      const result = await client.callToolRaw('list_services');
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain(
        'Could not reach the Arketa API',
      );
    } finally {
      await client.stop();
    }
  });

  test('should keep serving after a failed tool call', async ({
    mcpClient,
  }) => {
    const failed = await mcpClient.callToolRaw('find_payment', {});
    expect(failed.isError).toBe(true);
    expect(failed.content[0]!.text).toContain('Pass paymentId or invoiceId');
    const services = await mcpClient.callToolJson<{ services: unknown[] }>(
      'list_services',
    );
    expect(services.services).toHaveLength(4);
  });

  test('should reject out-of-range dates', async ({ mcpClient }) => {
    const result = await mcpClient.callToolRaw('run_report', {
      report: 'reservationsAll',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('accepts at most 93 days');
  });
});
