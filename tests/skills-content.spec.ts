import { describe, it, expect } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { reports, unavailableReports } from '../src/reports.js';
import { toolsFor } from '../src/server.js';
import { loadStudioSkills } from '../src/skills.js';

const SKILLS_ROOT = path.resolve('skills');
const SHARED_ROOT = path.resolve('skills-src/shared');

const skillNames = readdirSync(SKILLS_ROOT).filter((name) =>
  statSync(path.join(SKILLS_ROOT, name)).isDirectory(),
);

// Every SKILL.md has these sections, in this order.
const SECTIONS = [
  '## When to use',
  '## Steps',
  '## What to deliver',
  '## Limits',
];

// Tools that return client names and contact details. A skill that names one
// must point at the shared privacy rules.
const CLIENT_DATA_TOOLS = [
  'clients_at_risk',
  'client_overview',
  'get_client',
  'get_clients',
  'get_class_roster',
  'search_clients',
];

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.md'))
    .map((file) => path.join(dir, file));
}

const allTools = toolsFor(true);
const writeTools = allTools.filter((t) => t.write).map((t) => t.name);
const availableReportIds = new Set(reports.map((r) => r.id));
const allReportIds = new Set([
  ...availableReportIds,
  ...unavailableReports.map((r) => r.id),
]);

/** Property names and enum values anywhere in a JSON Schema. */
function schemaWords(schema: unknown, into: Set<string>): void {
  if (Array.isArray(schema)) {
    for (const item of schema) schemaWords(item, into);
    return;
  }
  if (!schema || typeof schema !== 'object') return;
  const record = schema as Record<string, unknown>;
  if (record['properties'] && typeof record['properties'] === 'object') {
    for (const key of Object.keys(record['properties'])) into.add(key);
  }
  if (Array.isArray(record['enum'])) {
    for (const value of record['enum']) into.add(String(value));
  }
  for (const value of Object.values(record)) schemaWords(value, into);
}

/**
 * snake_case words a skill may use: tool names, tool argument names and enum
 * values, and report fields and parameter values. Anything else snake_case is
 * a typo or an invented tool or field.
 */
const knownWords = new Set<string>(allTools.map((t) => t.name));
for (const tool of allTools) {
  schemaWords(z.toJSONSchema(tool.inputSchema, { io: 'input' }), knownWords);
}
for (const report of reports) {
  for (const f of report.filters) knownWords.add(f.field);
  for (const f of report.aggregateFields) knownWords.add(f.name);
  for (const f of report.segmentFields) knownWords.add(f.name);
  if (report.dateField) knownWords.add(report.dateField);
  for (const p of report.parameters ?? []) {
    knownWords.add(p.name);
    for (const v of p.allowedValues ?? []) {
      for (const part of String(v).split(/,\s*/)) knownWords.add(part);
    }
  }
}

// camelCase words starting like a report id ("sales", "subscriptions", ...)
// are taken to be report ids.
const reportPrefixes = new Set(
  [...allReportIds].map((id) => /^[a-z]+/.exec(id)![0]),
);
function reportIdsIn(text: string): string[] {
  return [...text.matchAll(/\b([a-z]+)[A-Z][A-Za-z]*\b/g)]
    .filter((m) => reportPrefixes.has(m[1]!))
    .map((m) => m[0]);
}

describe('skill content', () => {
  it('has skills to check', () => {
    expect(skillNames.length).toBeGreaterThan(0);
  });

  it('shared references are in sync', () => {
    const shared = readdirSync(SHARED_ROOT);
    expect(shared.length).toBeGreaterThan(0);

    const problems: string[] = [];
    for (const skill of skillNames) {
      for (const file of shared) {
        const copy = path.join(SKILLS_ROOT, skill, 'references', file);
        if (!existsSync(copy)) {
          problems.push(`${skill}: references/${file} is missing`);
        } else if (
          !readFileSync(copy).equals(readFileSync(path.join(SHARED_ROOT, file)))
        ) {
          problems.push(`${skill}: references/${file} differs from source`);
        }
      }
    }
    // Run `pnpm run skills:sync` to fix.
    expect(problems).toEqual([]);
  });

  it('skills only name real tools and fields', () => {
    const unknown = new Set<string>();
    for (const file of [
      ...markdownFiles(SKILLS_ROOT),
      ...markdownFiles(SHARED_ROOT),
    ]) {
      for (const match of readFileSync(file, 'utf8').matchAll(
        /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g,
      )) {
        if (!knownWords.has(match[0])) {
          unknown.add(`${path.relative('.', file)}: ${match[0]}`);
        }
      }
    }
    expect([...unknown]).toEqual([]);
  });

  it('skills only name real reports, and run only available ones', () => {
    const problems = new Set<string>();
    for (const file of [
      ...markdownFiles(SKILLS_ROOT),
      ...markdownFiles(SHARED_ROOT),
    ]) {
      const isSkill = path.basename(file) === 'SKILL.md';
      for (const id of reportIdsIn(readFileSync(file, 'utf8'))) {
        if (!allReportIds.has(id)) {
          problems.add(`${path.relative('.', file)}: unknown report ${id}`);
        } else if (isSkill && !availableReportIds.has(id)) {
          problems.add(`${path.relative('.', file)}: unavailable report ${id}`);
        }
      }
    }
    expect([...problems]).toEqual([]);
  });

  it('skills work without write tools', () => {
    // The default install and the Claude plugin are read-only.
    const named = new Set<string>();
    for (const file of [
      ...markdownFiles(SKILLS_ROOT),
      ...markdownFiles(SHARED_ROOT),
    ]) {
      const text = readFileSync(file, 'utf8');
      for (const name of writeTools) {
        if (new RegExp(`\\b${name}\\b`).test(text)) {
          named.add(`${path.relative('.', file)}: ${name}`);
        }
      }
    }
    expect(writeTools.length).toBeGreaterThan(0);
    expect([...named]).toEqual([]);
  });

  it('shared references keep the data limits and privacy rules', () => {
    const coverage = readFileSync(
      path.join(SHARED_ROOT, 'data-coverage.md'),
      'utf8',
    );
    for (const gap of [
      /processing fees/i,
      /MRR/,
      /billing cadence/i,
      /scheduled cancellations/i,
      /pause/i,
      /contract end dates/i,
      /intro offers are recognized by name/i,
      /never add up `studio_brief`/i,
    ]) {
      expect(coverage).toMatch(gap);
    }
    const privacy = readFileSync(
      path.join(SHARED_ROOT, 'client-privacy.md'),
      'utf8',
    );
    expect(privacy).toMatch(/never send/i);
    expect(privacy).toContain('canEmail');
    expect(privacy).toContain('canText');
  });

  it.each(skillNames.length > 0 ? skillNames : ['(none)'])(
    'SKILL.md structure: %s',
    (skill) => {
      if (skill === '(none)') return;
      const text = readFileSync(
        path.join(SKILLS_ROOT, skill, 'SKILL.md'),
        'utf8',
      );
      expect(text.split('\n').length).toBeLessThan(200);

      const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
      expect(/^name:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim()).toBe(skill);
      const description =
        /^description:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim() ?? '';
      expect(description).not.toBe('');
      expect(description.length).toBeLessThanOrEqual(1024);

      // The sections appear once each, in order.
      const positions = SECTIONS.map((heading) =>
        text.indexOf(`\n${heading}\n`),
      );
      for (const position of positions) expect(position).toBeGreaterThan(-1);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);

      // Limits points at the shared data-coverage note.
      const limits = text.slice(positions[SECTIONS.length - 1]!);
      expect(limits).toContain('references/data-coverage.md');

      // Every referenced file ships with the skill.
      for (const match of text.matchAll(/references\/([\w.-]+\.md)/g)) {
        expect(
          existsSync(path.join(SKILLS_ROOT, skill, 'references', match[1]!)),
        ).toBe(true);
      }

      // Skills that handle client details follow the privacy rules.
      if (
        CLIENT_DATA_TOOLS.some((tool) => new RegExp(`\\b${tool}\\b`).test(text))
      ) {
        expect(text).toContain('references/client-privacy.md');
      }

      // studio_brief's dollar figures overlap.
      if (/\bstudio_brief\b/.test(text)) {
        expect(text).toMatch(/never (add|sum)/i);
      }
    },
  );

  it('the real catalog loads strictly', async () => {
    await expect(
      loadStudioSkills(SKILLS_ROOT, { strict: true }),
    ).resolves.toBeDefined();
  });

  it('npm package includes skills', () => {
    const output = execFileSync('pnpm', ['pack', '--dry-run', '--json'], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    const packed = (
      JSON.parse(output) as { files: { path: string }[] }
    ).files.map((f) => f.path);

    for (const skill of skillNames) {
      expect(packed).toContain(`skills/${skill}/SKILL.md`);
      expect(packed).toContain(`skills/${skill}/references/data-coverage.md`);
    }
    expect(packed.filter((p) => p.startsWith('skills-src/'))).toEqual([]);
    expect(packed.filter((p) => p.startsWith('plugin/'))).toEqual([]);
  }, 60_000);
});
