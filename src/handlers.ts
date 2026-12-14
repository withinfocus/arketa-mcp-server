import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ToolDefinition } from './tool-types.js';
import { log, makeApiRequest, newIdempotencyKey } from './utils.js';

/**
 * Runs one tool call.
 *
 * `args` must already be validated against `tool.inputSchema`; the MCP SDK
 * does that before invoking the registered callback. API tools send their one
 * request, validate the response against `tool.responseSchema` and pass it
 * through `tool.select`; run tools execute their own logic. Results come back
 * as pretty-printed JSON text. Any failure (HTTP, network, unexpected
 * response shape, a gap in the Partner API) is returned as an `isError`
 * result rather than thrown, so the client can show it to the model.
 */
export async function executeTool(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  try {
    let result: unknown;
    if (tool.kind === 'run') {
      result = await tool.run(args);
    } else {
      // Fill in an idempotency key so a retry of an uncertain write can
      // reuse it, and echo it back to the caller.
      const callArgs =
        tool.idempotencyKey && !args['idempotencyKey']
          ? { ...args, idempotencyKey: newIdempotencyKey() }
          : args;
      const data = await makeApiRequest(tool.request(callArgs));
      const parsed = tool.responseSchema.parse(data);
      result = tool.select ? tool.select(parsed, callArgs) : parsed;
      if (tool.idempotencyKey) {
        result = { result, idempotencyKey: callArgs['idempotencyKey'] };
      }
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await log('error', `Tool execution error for '${tool.name}': ${message}`);
    return {
      content: [{ type: 'text', text: `Error: ${message}` }],
      isError: true,
    };
  }
}
