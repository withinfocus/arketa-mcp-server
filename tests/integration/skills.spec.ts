import fs from 'fs';
import path from 'path';
import { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { toolsFor } from '../../src/server.js';
import { test, expect, getServerPath, serverEnv } from './setup.js';
import type { MockApiServer } from './mock-api-server.js';

const SKILLS_DIR = path.join(process.cwd(), 'skills');

// The skills shipped in skills/, one folder with a SKILL.md each.
const STUDIO_SKILLS = fs
  .readdirSync(SKILLS_DIR, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      fs.existsSync(path.join(SKILLS_DIR, entry.name, 'SKILL.md')),
  )
  .map((entry) => entry.name)
  .sort();

async function connect(
  api: MockApiServer,
  modern: boolean,
  skills: 'on' | 'off' = 'on',
): Promise<Client> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        !entry[0].startsWith('ARKETA_') && entry[1] !== undefined,
    ),
  );
  const client = new Client(
    { name: 'skills-integration-test', version: '1.0.0' },
    modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  await client.connect(
    new StdioClientTransport({
      command: 'node',
      args: [getServerPath()],
      env: { ...inherited, ...serverEnv(api, { ARKETA_MCP_SKILLS: skills }) },
      stderr: 'ignore',
    }),
  );
  return client;
}

test.describe('Studio skills over stdio', () => {
  test('lists and reads skills on the 2026-07-28 protocol', async ({
    mockApi,
  }) => {
    expect(STUDIO_SKILLS.length).toBeGreaterThan(0);
    const client = await connect(mockApi, true);
    try {
      const skills = new SkillsClient(client);
      expect(skills.supported).toBe(true);

      const { skills: entries } = await skills.list();
      expect(entries.map((s) => s.frontmatter.name).sort()).toEqual(
        STUDIO_SKILLS,
      );

      const first = entries.find(
        (s) => s.uri === `skill://${STUDIO_SKILLS[0]}/SKILL.md`,
      );
      expect(first).toBeDefined();
      const manifest = await skills.read(first!);
      expect(manifest.verified).toBe(true);
      expect(manifest.text).toContain(`name: ${STUDIO_SKILLS[0]}`);
    } finally {
      await client.close();
    }
  });

  test('legacy clients still get every tool', async ({ mockApi }) => {
    const client = await connect(mockApi, false);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        toolsFor(false)
          .map((t) => t.name)
          .sort(),
      );
    } finally {
      await client.close();
    }
  });

  test('ARKETA_MCP_SKILLS=off serves tools without skills', async ({
    mockApi,
  }) => {
    const client = await connect(mockApi, true, 'off');
    try {
      expect(new SkillsClient(client).supported).toBe(false);
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(toolsFor(false).length);
    } finally {
      await client.close();
    }
  });
});
