import { test as base } from '@playwright/test';
import path from 'path';
import { MCPClient } from './mcp-client.js';
import { type MockApiServer, startMockApi } from './mock-api-server.js';
import { TEST_API_KEY, TEST_PARTNER_ID } from '../mock-arketa.js';

const SERVER_PATH = path.join(process.cwd(), 'dist/index.js');

/**
 * Get the server path
 */
export function getServerPath(): string {
  return SERVER_PATH;
}

/**
 * Environment for a server that talks to the mock API. Skills are off unless
 * a test asks for them, and writes stay off by default.
 */
export function serverEnv(
  api: MockApiServer,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    ARKETA_API_KEY: TEST_API_KEY,
    ARKETA_PARTNER_ID: TEST_PARTNER_ID,
    ARKETA_API_BASE_URL: api.baseUrl,
    ARKETA_MCP_SKILLS: 'off',
    ...extra,
  };
}

/**
 * Create and start a new MCP client instance against the mock API
 */
export async function createMCPClient(
  api: MockApiServer,
  extra: Record<string, string> = {},
): Promise<MCPClient> {
  const client = new MCPClient(SERVER_PATH, serverEnv(api, extra));
  await client.start();
  return client;
}

/**
 * Create, start MCP client and get server info
 */
export async function createAndInitializeMCPClient(
  api: MockApiServer,
  extra: Record<string, string> = {},
): Promise<MCPClient> {
  const client = await createMCPClient(api, extra);
  await client.getServerInfo();
  return client;
}

export const test = base.extend<
  { mcpClient: MCPClient },
  { mockApi: MockApiServer }
>({
  // One synthetic Partner API per worker, on a random local port.
  mockApi: [
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const api = await startMockApi();
      await use(api);
      await api.close();
    },
    { scope: 'worker' },
  ],
  mcpClient: async ({ mockApi }, use) => {
    const client = await createAndInitializeMCPClient(mockApi);
    await use(client);
    await client.stop();
  },
});

export { expect } from '@playwright/test';
