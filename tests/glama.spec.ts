import { describe, it, expect } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { toolsFor } from '../src/server.js';

// glama.json is hand-maintained metadata for the Glama directory. These
// checks keep it from drifting when tools, skills, environment variables or
// toolchain versions change.
const glama = JSON.parse(readFileSync('glama.json', 'utf8')) as {
  version: string;
  tools: { name: string; description: string }[];
  skills: { name: string; description: string }[];
  configuration: { env: Record<string, { required: boolean }> };
  requirements: { node: string; pnpm: string };
};
const serverJson = JSON.parse(readFileSync('server.json', 'utf8')) as {
  name: string;
  version: string;
  packages: { identifier: string; version: string }[];
};
const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
  name: string;
  mcpName: string;
  version: string;
  packageManager: string;
  engines: { node: string };
};

function major(version: string): string | undefined {
  return /(\d+)/.exec(version)?.[1];
}

describe('glama.json', () => {
  it('should list every read-only tool in the tool table, in order', () => {
    // Write tools are registered only with ARKETA_MCP_WRITES=on, so the
    // listing shows what a default install serves.
    expect(glama.tools.map((tool) => tool.name)).toEqual(
      toolsFor(false).map((tool) => tool.name),
    );
  });

  it('should give every tool and skill a description', () => {
    for (const entry of [...glama.tools, ...glama.skills]) {
      expect(entry.description.trim()).not.toBe('');
    }
  });

  it('should list every skill', () => {
    const skills = readdirSync('skills', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(glama.skills.map((skill) => skill.name)).toEqual(skills);
  });

  it('should require the API key and partner id', () => {
    expect(glama.configuration.env['ARKETA_API_KEY']?.required).toBe(true);
    expect(glama.configuration.env['ARKETA_PARTNER_ID']?.required).toBe(true);
  });

  it('should document every environment variable in .env.example', () => {
    const example = readFileSync('.env.example', 'utf8');
    for (const name of Object.keys(glama.configuration.env)) {
      expect(example).toContain(name);
    }
  });

  it('should match the package version', () => {
    expect(glama.version).toBe(packageJson.version);
  });

  it('should require the same Node and pnpm majors as package.json', () => {
    expect(major(glama.requirements.node)).toBe(
      major(packageJson.engines.node),
    );
    expect(major(glama.requirements.pnpm)).toBe(
      major(packageJson.packageManager.replace('pnpm@', '')),
    );
  });
});

describe('server.json', () => {
  it('should match the package name, MCP name and version', () => {
    expect(serverJson.name).toBe(packageJson.mcpName);
    expect(serverJson.version).toBe(packageJson.version);
    expect(serverJson.packages[0]?.identifier).toBe(packageJson.name);
    expect(serverJson.packages[0]?.version).toBe(packageJson.version);
  });
});

describe('.env.example', () => {
  it('should document every ARKETA_ variable the server reads', () => {
    const example = readFileSync('.env.example', 'utf8');
    const used = new Set<string>();
    for (const file of readdirSync('src', {
      recursive: true,
      encoding: 'utf8',
    })) {
      if (!file.endsWith('.ts')) continue;
      for (const match of readFileSync(`src/${file}`, 'utf8').matchAll(
        /\bARKETA_[A-Z_]+\b/g,
      )) {
        used.add(match[0]);
      }
    }
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((name) => !example.includes(name))).toEqual([]);
  });

  it('should hold placeholders only', () => {
    const example = readFileSync('.env.example', 'utf8');
    for (const line of example.split('\n')) {
      const value = /^ARKETA_(?:API_KEY|PARTNER_ID)=(.*)$/.exec(line)?.[1];
      if (value !== undefined) expect(value).toMatch(/^your_.*_here$/);
    }
  });
});
