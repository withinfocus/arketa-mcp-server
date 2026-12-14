import { describe, it, expect, jest } from '@jest/globals';
import { McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import {
  createServer,
  SERVER_INSTRUCTIONS,
  SERVER_NAME,
} from '../src/server.js';
import { connectInMemoryClient } from './in-memory-client.js';

describe('createServer', () => {
  it('should return an unconnected McpServer', () => {
    const server = createServer('1.2.3');

    expect(server).toBeInstanceOf(McpServer);
    expect(server.isConnected()).toBe(false);
  });

  it('should identify itself, advertise tools and send instructions', async () => {
    const client = await connectInMemoryClient();
    try {
      expect(client.getServerVersion()).toEqual({
        name: SERVER_NAME,
        version: '0.0.0-test',
      });
      expect(client.getServerCapabilities()?.tools).toBeDefined();
      expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    } finally {
      await client.close();
    }
  });

  it('should attach a skills catalog when one is given', () => {
    const attach = jest.fn();
    const skills = { attach } as unknown as SkillCatalog;

    const server = createServer('1.2.3', { skills });

    expect(attach).toHaveBeenCalledWith(server);
  });
});

describe('SERVER_INSTRUCTIONS', () => {
  it('should point clients at the answer tools first', () => {
    for (const name of [
      'studio_brief',
      'clients_at_risk',
      'studio_kpis',
      'sales_summary',
      'client_overview',
      'schedule_attention',
      'run_report',
      'describe_report',
      'search_clients',
    ]) {
      expect(SERVER_INSTRUCTIONS).toContain(name);
    }
  });

  it('should stay short enough to load into every conversation', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(2000);
  });
});
