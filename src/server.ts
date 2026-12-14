import { McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { executeTool } from './handlers.js';
import { reportingTools } from './reporting-tools.js';
import type { ToolDefinition } from './tool-types.js';
import { tools as apiTools } from './tools.js';

export const SERVER_NAME = 'Arketa MCP Server';

/**
 * Guidance for clients, adapted from the hosted Reporting MCP's instructions
 * to what the Partner API can answer. Some clients load this into every
 * conversation, so it stays short.
 */
export const SERVER_INSTRUCTIONS = [
  "Arketa studio data from the studio's own Partner API key, scoped to one studio.",
  'Answer tools first: studio_brief (what needs attention), clients_at_risk (the people behind it), studio_kpis (scorecard vs a previous period), sales_summary, client_overview (one client), schedule_attention (next few days).',
  'Operating data: get_studio_context (call early for timezone, location and instructor ids), get_schedule, get_class, get_class_roster, list_services, list_offerings.',
  'History: match the question to a report from list_reports, describe_report it once, then run_report and read its aggregates. Some Arketa reports (sales by category, MRR, intro offers, gift cards) are not available from the Partner API; say so instead of estimating.',
  'Clients: search_clients (by email is exact) then get_client / get_clients; per-client history with get_client_reservations, get_client_purchases, get_client_forms.',
  "Dates are studio-local days with inclusive end dates; money is in the currency's main unit. Quote coverageNotes when they affect the answer.",
].join(' ');

/** Every tool, in the order clients list them; writes only when enabled. */
export function toolsFor(enableWrites: boolean): ToolDefinition[] {
  return [
    ...reportingTools,
    ...apiTools.filter((tool) => enableWrites || !tool.write),
  ];
}

/**
 * Builds the MCP server with every tool registered (writes only when
 * `enableWrites`), and the skills extension attached when a catalog is given.
 *
 * The server is returned unconnected so callers can extend it further and
 * then connect it to a transport.
 */
export function createServer(
  version: string,
  options: { skills?: SkillCatalog; enableWrites?: boolean } = {},
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version },
    { instructions: SERVER_INSTRUCTIONS },
  );

  for (const tool of toolsFor(options.enableWrites ?? false)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { ...tool.annotations, title: tool.title },
      },
      (args: Record<string, unknown>) => executeTool(tool, args),
    );
  }

  options.skills?.attach(server);

  return server;
}
