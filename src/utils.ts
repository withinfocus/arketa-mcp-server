import { randomUUID } from 'node:crypto';

export const DEFAULT_API_BASE_URL = 'https://partner-api.arketa.com/v1';

/** Longest `from`/`to` window the Partner API accepts on one list request. */
export const MAX_WINDOW_DAYS = 31;

const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_READ_ATTEMPTS = 3;

// Server logs go to stderr. stdout carries the stdio JSON-RPC stream.
export async function log(
  level: 'debug' | 'info' | 'notice' | 'warning' | 'error',
  data: unknown,
): Promise<void> {
  console.error(`[${level}]`, data);
}

function requireEnv(name: string, purpose: string): string {
  const value = process.env[name];
  if (value === undefined) {
    throw new Error(
      `${name} environment variable is required but not set. Set it to ${purpose}.`,
    );
  }
  if (value.trim() === '') {
    throw new Error(
      `${name} environment variable is set but empty. Set it to ${purpose}.`,
    );
  }
  return value.trim();
}

/**
 * The studio's Partner API key, sent as a Bearer token. Read on every call so
 * tests (and long-running hosts) can change it without a restart.
 */
export function getApiKey(): string {
  return requireEnv(
    'ARKETA_API_KEY',
    'your Arketa Partner API key (Settings → Integrations → Arketa Partner API)',
  );
}

/** The studio's Partner ID, the first path segment of every endpoint. */
export function getPartnerId(): string {
  return requireEnv('ARKETA_PARTNER_ID', 'your Arketa studio Partner ID');
}

/** Partner API base URL. Overridable for tests and proxies. */
export function getApiBaseUrl(): string {
  const value = process.env['ARKETA_API_BASE_URL']?.trim();
  return (value || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
}

/**
 * Whether write tools are registered. Off unless `ARKETA_MCP_WRITES` is `on`,
 * `true` or `1`, so the default matches Arketa's read-only Reporting MCP.
 */
export function writesEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = env['ARKETA_MCP_WRITES']?.trim().toLowerCase();
  return value === 'on' || value === 'true' || value === '1';
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type QueryValue = string | number | boolean | undefined;

/** One Partner API call, relative to `/{partnerId}`. */
export interface ApiRequest {
  method?: HttpMethod | undefined;
  /** Path below the partner segment, starting with `/` (e.g. `/classes`). */
  path: string;
  query?: Record<string, QueryValue> | undefined;
  body?: unknown;
  /** Sent as the `Idempotency-Key` header on writes that accept one. */
  idempotencyKey?: string | undefined;
  /**
   * Safe to retry on 429/5xx and network errors. Defaults to true for GET.
   * Writes are never retried automatically: Arketa asks integrations to
   * reconcile state before retrying.
   */
  retry?: boolean | undefined;
}

/** Arketa's error envelope: `{ error: { code, message, request_id } }`. */
interface FailureBody {
  error?: { code?: unknown; message?: unknown; request_id?: unknown };
}

// What to do about each status, from Arketa's "Pagination and errors" guide.
const STATUS_HINTS: Record<number, string> = {
  400: 'Check field names, date ranges and filters.',
  401: 'Check that ARKETA_API_KEY is an active v1 studio credential.',
  403: 'Check ARKETA_PARTNER_ID and that the key has the scopes this endpoint needs.',
  404: 'Check the ID belongs to this studio.',
  409: 'Inspect the current state before retrying; the action may already have taken effect.',
  429: 'Rate limited by Arketa; wait before trying again.',
};

export class ArketaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ArketaApiError';
  }
}

/** Percent-encodes one path segment (an ID taken from tool arguments). */
export function seg(value: string): string {
  return encodeURIComponent(value);
}

export function buildUrl(request: ApiRequest): string {
  const url = new URL(
    `${getApiBaseUrl()}/${seg(getPartnerId())}${request.path}`,
  );
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function describeFailure(
  response: Response,
  request: ApiRequest,
): Promise<ArketaApiError> {
  let code: string | undefined;
  let detail: string | undefined;
  let requestId: string | undefined;
  try {
    const body = (await response.json()) as FailureBody;
    if (typeof body?.error?.code === 'string') code = body.error.code;
    if (typeof body?.error?.message === 'string') detail = body.error.message;
    if (typeof body?.error?.request_id === 'string') {
      requestId = body.error.request_id;
    }
  } catch {
    // Not JSON; the status line is all there is.
  }
  const status = [response.status, response.statusText]
    .filter(Boolean)
    .join(' ');
  const parts = [
    `Arketa API request failed: ${status} for ${request.method ?? 'GET'} ${request.path}`,
  ];
  if (code || detail)
    parts.push(`(${[code, detail].filter(Boolean).join(': ')})`);
  const hint =
    STATUS_HINTS[response.status] ??
    (response.status >= 500 ? 'Arketa had a server error.' : undefined);
  if (hint) parts.push(hint);
  if (requestId) parts.push(`request_id ${requestId}`);
  return new ArketaApiError(parts.join(' '), response.status, code, requestId);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function retryDelayMs(attempt: number, response?: Response): number {
  const retryAfter = response?.headers?.get?.('retry-after');
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 10_000);
  }
  return 250 * 2 ** (attempt - 1);
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends one Partner API request and returns the parsed JSON body. Throws an
 * `ArketaApiError` (with Arketa's error code, message, request ID and a hint)
 * on a non-2xx status. Reads are retried with backoff on 429, 5xx and network
 * errors; writes are sent once.
 */
export async function makeApiRequest(request: ApiRequest): Promise<unknown> {
  const method = request.method ?? 'GET';
  const retry = request.retry ?? method === 'GET';
  const url = buildUrl(request);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${getApiKey()}`,
    Accept: 'application/json',
  };
  if (request.body !== undefined) headers['Content-Type'] = 'application/json';
  if (request.idempotencyKey) {
    headers['Idempotency-Key'] = request.idempotencyKey;
  }

  const attempts = retry ? MAX_READ_ATTEMPTS : 1;
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(request.body !== undefined
          ? { body: JSON.stringify(request.body) }
          : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (attempt < attempts) {
        await sleep(retryDelayMs(attempt));
        continue;
      }
      const message = error instanceof Error ? error.message : String(error);
      await log(
        'error',
        `Network error for ${method} ${request.path}: ${message}`,
      );
      throw new Error(
        `Could not reach the Arketa API for ${method} ${request.path}: ${message}`,
        { cause: error },
      );
    }

    if (response.ok) {
      if (response.status === 204) return null;
      return response.json();
    }

    if (attempt < attempts && isRetryableStatus(response.status)) {
      await sleep(retryDelayMs(attempt, response));
      continue;
    }

    const failure = await describeFailure(response, request);
    await log('error', failure.message);
    throw failure;
  }
}

/** A page from any Partner API list endpoint. */
export interface Page<T = unknown> {
  data: T[];
  next_cursor: string | null;
}

/**
 * Follows `next_cursor` until it is null (empty pages can still carry a
 * cursor), sending identical filters each time, and stops after `maxRecords`.
 */
export async function fetchAllPages<T>(
  request: ApiRequest,
  maxRecords: number,
): Promise<{ records: T[]; truncated: boolean }> {
  const records: T[] = [];
  let cursor: string | undefined;
  // A cursor that never ends would otherwise loop forever.
  for (let pages = 0; pages < 10_000; pages++) {
    const page = (await makeApiRequest({
      ...request,
      query: { ...request.query, limit: 100, cursor },
    })) as Page<T>;
    records.push(...(page.data ?? []));
    if (records.length >= maxRecords) {
      return {
        records: records.slice(0, maxRecords),
        truncated: records.length > maxRecords || page.next_cursor != null,
      };
    }
    if (!page.next_cursor) return { records, truncated: false };
    cursor = page.next_cursor;
  }
  return { records, truncated: true };
}

/** Formats a date as the Partner API's whole-second UTC form. */
export function formatApiTimestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Splits `[from, to)` into consecutive windows the Partner API accepts (at
 * most 31 days each), so report tools can cover longer ranges.
 */
export function splitWindows(
  from: Date,
  to: Date,
  maxDays: number = MAX_WINDOW_DAYS,
): Array<{ from: string; to: string }> {
  const windows: Array<{ from: string; to: string }> = [];
  const step = maxDays * DAY_MS;
  for (let start = from.getTime(); start < to.getTime(); start += step) {
    const end = Math.min(start + step, to.getTime());
    windows.push({
      from: formatApiTimestamp(new Date(start)),
      to: formatApiTimestamp(new Date(end)),
    });
  }
  return windows;
}

/** An `Idempotency-Key` the Partner API accepts (`[A-Za-z0-9_-]{8,128}`). */
export function newIdempotencyKey(): string {
  return randomUUID();
}

/**
 * Runs `fn` over `items` with at most `limit` in flight, keeping order. Used
 * by reports that fan out per class, well under Arketa's 25 requests/second.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!, index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}
