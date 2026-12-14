import type { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/server';
import type { ApiRequest } from './utils.js';

// Read tools change nothing and reach an external system.
export const READ_ONLY_API: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

// Writes that add something (a class, client, booking, room, ...). Repeating
// one with a new idempotency key adds it again.
export const CREATE_API: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

// Writes that overwrite or remove existing values. Repeating them with the
// same arguments has no further effect.
export const UPDATE_API: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

interface BaseTool<Input extends z.ZodObject> {
  /** Tool name exposed to MCP clients (snake_case). */
  name: string;
  /** Human-readable display name. */
  title: string;
  /** Description shown to the model when it picks a tool. */
  description: string;
  /**
   * Zod object schema for the arguments. The MCP SDK converts it to JSON
   * Schema for `tools/list` and validates `tools/call` arguments against it.
   */
  inputSchema: Input;
  /** MCP tool annotations (read-only, destructive, ...). */
  annotations: ToolAnnotations;
  /** Changes studio data; registered only when writes are enabled. */
  write?: boolean;
}

/** A tool backed by exactly one Partner API endpoint. */
export interface ApiToolDefinition<
  Input extends z.ZodObject = z.ZodObject,
> extends BaseTool<Input> {
  kind: 'api';
  /**
   * The endpoint takes an `Idempotency-Key`. The handler fills in
   * `idempotencyKey` when the caller omits it and echoes it in the result.
   */
  idempotencyKey?: boolean;
  /** Builds the Partner API request (below `/{partnerId}`). */
  request(args: z.output<Input>): ApiRequest;
  /** Zod schema the Arketa response must satisfy. */
  responseSchema: z.ZodType;
  /** Optional post-processing of the validated response. */
  select?(response: unknown, args: z.output<Input>): unknown;
}

/** A tool that runs its own logic (joins, fan-out, aggregation). */
export interface RunToolDefinition<
  Input extends z.ZodObject = z.ZodObject,
> extends BaseTool<Input> {
  kind: 'run';
  run(args: z.output<Input>): Promise<unknown>;
}

export type ToolDefinition = ApiToolDefinition | RunToolDefinition;

// An API entry before widening: `select` sees the parsed response type.
type TypedApiTool<I extends z.ZodObject, R extends z.ZodType> = Omit<
  ApiToolDefinition<I>,
  'responseSchema' | 'select' | 'kind'
> & {
  responseSchema: R;
  select?(response: z.output<R>, args: z.output<I>): unknown;
};

// Ties each entry's argument types to its own schemas, then widens it so
// entries with different schemas fit in one array.
export function defineApiTool<I extends z.ZodObject, R extends z.ZodType>(
  definition: TypedApiTool<I, R>,
): ApiToolDefinition {
  return { kind: 'api', ...definition } as ApiToolDefinition;
}

export function defineRunTool<I extends z.ZodObject>(
  definition: Omit<RunToolDefinition<I>, 'kind' | 'annotations'> & {
    annotations?: ToolAnnotations;
  },
): RunToolDefinition {
  return {
    kind: 'run',
    annotations: READ_ONLY_API,
    ...definition,
  } as RunToolDefinition;
}
