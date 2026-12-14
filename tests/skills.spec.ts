import { describe, it, expect } from '@jest/globals';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { createServer, toolsFor } from '../src/server.js';
import {
  loadStudioSkills,
  skillsEnabled,
  skillsRootFor,
} from '../src/skills.js';

const fixturesRoot = path.resolve('tests/fixtures/skills');

const STUDIO_SKILLS = [
  'client-retention-outreach',
  'fill-the-schedule',
  'month-end-sales-review',
  'weekly-studio-review',
];

/** An SDK client connected to a fresh server over an in-memory transport. */
async function connect(
  options: { skills?: SkillCatalog } = {},
): Promise<Client> {
  const server = createServer('0.0.0-test', options);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'skills-test-client', version: '1.0.0' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

describe('skillsRootFor', () => {
  it('resolves the skills folder next to the module folder', () => {
    const moduleUrl = pathToFileURL(
      path.resolve('/pkg/dist/index.js'),
    ).toString();

    expect(skillsRootFor(moduleUrl)).toBe(path.resolve('/pkg/skills'));
  });
});

describe('skillsEnabled', () => {
  it('serves skills when ARKETA_MCP_SKILLS is unset', () => {
    expect(skillsEnabled({})).toBe(true);
  });

  it.each(['off', 'OFF', ' off ', 'false', '0'])(
    'turns skills off for ARKETA_MCP_SKILLS=%j',
    (value) => {
      expect(skillsEnabled({ ARKETA_MCP_SKILLS: value })).toBe(false);
    },
  );

  it.each(['on', 'true', '1', ''])(
    'keeps skills on for ARKETA_MCP_SKILLS=%j',
    (value) => {
      expect(skillsEnabled({ ARKETA_MCP_SKILLS: value })).toBe(true);
    },
  );
});

describe('loadStudioSkills', () => {
  it('loads a catalog from a folder', async () => {
    const catalog = await loadStudioSkills(fixturesRoot, { strict: true });

    expect(catalog?.entries.map((e) => e.frontmatter.name)).toEqual([
      'demo-skill',
    ]);
  });

  it('returns undefined for a missing folder', async () => {
    await expect(
      loadStudioSkills('/nonexistent/skills'),
    ).resolves.toBeUndefined();
  });
});

describe('skills over MCP', () => {
  it('serves skills over MCP', async () => {
    const skills = await loadStudioSkills(fixturesRoot, { strict: true });
    const client = await connect(skills ? { skills } : {});
    try {
      const listing = await new SkillsClient(client).list();
      expect(listing.skills.map((s) => s.uri)).toEqual([
        'skill://demo-skill/SKILL.md',
      ]);

      const result = await client.readResource({
        uri: 'skill://demo-skill/SKILL.md',
      });
      const first = result.contents[0];
      expect(first && 'text' in first ? first.text : '').toContain(
        'name: demo-skill',
      );
    } finally {
      await client.close();
    }
  });

  it('still lists tools without skills', async () => {
    const client = await connect();
    try {
      const { tools: listed } = await client.listTools();
      expect(listed).toHaveLength(toolsFor(false).length);
    } finally {
      await client.close();
    }
  });

  it('advertises the answer tools in its instructions', async () => {
    const client = await connect();
    try {
      const instructions = client.getInstructions() ?? '';
      expect(instructions).toContain('studio_brief');
      expect(instructions).toContain('run_report');
    } finally {
      await client.close();
    }
  });
});

describe('studio skills catalog', () => {
  const realRoot = path.resolve('skills');

  async function servedUris(): Promise<string[]> {
    const catalog = await loadStudioSkills(realRoot, { strict: true });
    return catalog?.entries.map((e) => e.uri) ?? [];
  }

  it.each(STUDIO_SKILLS)('%s is served', async (skill) => {
    expect(await servedUris()).toContain(`skill://${skill}/SKILL.md`);
  });

  it('serves exactly the four studio skills', async () => {
    const catalog = await loadStudioSkills(realRoot, { strict: true });
    expect(catalog?.entries.map((e) => e.frontmatter.name).sort()).toEqual(
      STUDIO_SKILLS,
    );
  });

  it('serves the shared references with each skill', async () => {
    const skills = await loadStudioSkills(realRoot, { strict: true });
    const client = await connect(skills ? { skills } : {});
    try {
      const result = await client.readResource({
        uri: 'skill://weekly-studio-review/references/data-coverage.md',
      });
      const first = result.contents[0];
      expect(first && 'text' in first ? first.text : '').toContain(
        'Processing fees',
      );
    } finally {
      await client.close();
    }
  });
});
