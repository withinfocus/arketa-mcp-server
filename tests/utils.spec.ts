import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import {
  ArketaApiError,
  DEFAULT_API_BASE_URL,
  buildUrl,
  fetchAllPages,
  formatApiTimestamp,
  getApiBaseUrl,
  getApiKey,
  getPartnerId,
  log,
  makeApiRequest,
  mapWithConcurrency,
  newIdempotencyKey,
  seg,
  splitWindows,
  writesEnabled,
} from '../src/utils.js';

const mockFetch = jest.fn<typeof fetch>();

const json = (
  body: unknown,
  status = 200,
  headers: HeadersInit = {},
  statusText = '',
) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('Utility functions', () => {
  const savedFetch = globalThis.fetch;

  beforeEach(() => {
    mockFetch.mockReset();
    globalThis.fetch = mockFetch;
    process.env['ARKETA_API_KEY'] = 'unit-key';
    process.env['ARKETA_PARTNER_ID'] = 'partner-1';
    delete process.env['ARKETA_API_BASE_URL'];
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = savedFetch;
    delete process.env['ARKETA_API_KEY'];
    delete process.env['ARKETA_PARTNER_ID'];
    delete process.env['ARKETA_API_BASE_URL'];
    jest.restoreAllMocks();
  });

  describe('configuration', () => {
    it('should read and trim the API key and partner ID', () => {
      process.env['ARKETA_API_KEY'] = '  spaced-key ';
      expect(getApiKey()).toBe('spaced-key');
      expect(getPartnerId()).toBe('partner-1');
    });

    it('should explain a missing or empty setting', () => {
      delete process.env['ARKETA_API_KEY'];
      expect(() => getApiKey()).toThrow(
        'ARKETA_API_KEY environment variable is required but not set',
      );
      process.env['ARKETA_PARTNER_ID'] = '   ';
      expect(() => getPartnerId()).toThrow(
        'ARKETA_PARTNER_ID environment variable is set but empty',
      );
    });

    it('should default the base URL and honor ARKETA_API_BASE_URL', () => {
      expect(getApiBaseUrl()).toBe(DEFAULT_API_BASE_URL);
      process.env['ARKETA_API_BASE_URL'] = ' http://127.0.0.1:9999/v1/// ';
      expect(getApiBaseUrl()).toBe('http://127.0.0.1:9999/v1');
      process.env['ARKETA_API_BASE_URL'] = '';
      expect(getApiBaseUrl()).toBe(DEFAULT_API_BASE_URL);
    });

    it.each([
      ['on', true],
      ['TRUE', true],
      [' 1 ', true],
      ['off', false],
      ['yes', false],
      [undefined, false],
    ])('should treat ARKETA_MCP_WRITES=%p as %p', (value, expected) => {
      expect(writesEnabled({ ARKETA_MCP_WRITES: value })).toBe(expected);
    });
  });

  describe('buildUrl', () => {
    it('should put the partner ID first and skip undefined query values', () => {
      process.env['ARKETA_PARTNER_ID'] = 'p/1';
      expect(
        buildUrl({
          path: '/classes',
          query: {
            from: '2026-01-01T00:00:00Z',
            limit: 100,
            cursor: undefined,
          },
        }),
      ).toBe(
        'https://partner-api.arketa.com/v1/p%2F1/classes?from=2026-01-01T00%3A00%3A00Z&limit=100',
      );
    });

    it('should compose with a custom base URL', () => {
      process.env['ARKETA_API_BASE_URL'] = 'http://localhost:4010/v1/';
      expect(buildUrl({ path: '/studio' })).toBe(
        'http://localhost:4010/v1/partner-1/studio',
      );
    });
  });

  describe('makeApiRequest', () => {
    it('should send the bearer token and return the parsed body', async () => {
      mockFetch.mockResolvedValueOnce(json({ data: { id: 'x' } }));

      await expect(makeApiRequest({ path: '/studio' })).resolves.toEqual({
        data: { id: 'x' },
      });
      const [url, init] = mockFetch.mock.calls[0]!;
      expect(url).toBe('https://partner-api.arketa.com/v1/partner-1/studio');
      expect(init?.method).toBe('GET');
      expect(init?.headers).toEqual({
        Authorization: 'Bearer unit-key',
        Accept: 'application/json',
      });
      expect(init?.body).toBeUndefined();
    });

    it('should send a JSON body and idempotency key on writes', async () => {
      mockFetch.mockResolvedValueOnce(json({ data: { id: 'new' } }, 201));

      await makeApiRequest({
        method: 'POST',
        path: '/locations',
        body: { name: 'Annex' },
        idempotencyKey: 'abcdefgh',
      });
      const init = mockFetch.mock.calls[0]![1]!;
      expect(init.body).toBe('{"name":"Annex"}');
      expect(init.headers).toMatchObject({
        'Content-Type': 'application/json',
        'Idempotency-Key': 'abcdefgh',
      });
    });

    it('should return null for 204 No Content', async () => {
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await expect(
        makeApiRequest({ method: 'DELETE', path: '/x' }),
      ).resolves.toBeNull();
    });

    it('should describe failures with code, message, hint and request ID', async () => {
      mockFetch.mockResolvedValueOnce(
        json(
          {
            error: {
              code: 'forbidden',
              message: 'Missing scope',
              request_id: 'req_1',
            },
          },
          403,
          {},
          'Forbidden',
        ),
      );

      const error = await makeApiRequest({ path: '/payments' }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ArketaApiError);
      const apiError = error as ArketaApiError;
      expect(apiError.status).toBe(403);
      expect(apiError.code).toBe('forbidden');
      expect(apiError.requestId).toBe('req_1');
      expect(apiError.message).toBe(
        'Arketa API request failed: 403 Forbidden for GET /payments (forbidden: Missing scope) Check ARKETA_PARTNER_ID and that the key has the scopes this endpoint needs. request_id req_1',
      );
    });

    it('should cope with a non-JSON error body', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('<html>teapot</html>', { status: 418 }),
      );
      await expect(makeApiRequest({ path: '/x' })).rejects.toThrow(
        /^Arketa API request failed: 418 .*for GET \/x$/,
      );
    });

    it('should retry reads on 429 and 5xx, honoring Retry-After', async () => {
      mockFetch
        .mockResolvedValueOnce(json({}, 429, { 'retry-after': '0' }))
        .mockResolvedValueOnce(json({}, 503, { 'retry-after': '0' }))
        .mockResolvedValueOnce(json({ ok: true }));

      await expect(makeApiRequest({ path: '/classes' })).resolves.toEqual({
        ok: true,
      });
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should give up after three attempts', async () => {
      mockFetch.mockResolvedValue(json({}, 500, { 'retry-after': '0' }));

      await expect(makeApiRequest({ path: '/classes' })).rejects.toThrow(
        'Arketa had a server error.',
      );
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should not retry 4xx errors other than 429', async () => {
      mockFetch.mockResolvedValue(json({}, 400));

      await expect(makeApiRequest({ path: '/classes' })).rejects.toThrow(
        'Check field names, date ranges and filters.',
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should retry a write only when asked to', async () => {
      mockFetch
        .mockResolvedValueOnce(json({}, 503, { 'retry-after': '0' }))
        .mockResolvedValueOnce(json({ data: [] }));

      await expect(
        makeApiRequest({
          method: 'POST',
          path: '/clients/search',
          retry: true,
        }),
      ).resolves.toEqual({ data: [] });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should report network errors after retrying', async () => {
      mockFetch.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(makeApiRequest({ path: '/studio' })).rejects.toThrow(
        'Could not reach the Arketa API for GET /studio: ECONNREFUSED',
      );
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should not retry a write after a network error', async () => {
      mockFetch.mockRejectedValue('socket hang up');

      await expect(
        makeApiRequest({ method: 'PATCH', path: '/classes/1' }),
      ).rejects.toThrow('socket hang up');
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('fetchAllPages', () => {
    it('should follow next_cursor, including past an empty page', async () => {
      mockFetch
        .mockResolvedValueOnce(json({ data: [1, 2], next_cursor: 'a' }))
        .mockResolvedValueOnce(json({ data: [], next_cursor: 'b' }))
        .mockResolvedValueOnce(json({ data: [3], next_cursor: null }));

      await expect(
        fetchAllPages({ path: '/clients', query: { from: 'x' } }, 100),
      ).resolves.toEqual({ records: [1, 2, 3], truncated: false });
      const urls = mockFetch.mock.calls.map(([url]) => String(url));
      expect(urls[0]).toContain('from=x&limit=100');
      expect(urls[0]).not.toContain('cursor=');
      expect(urls[1]).toContain('cursor=a');
      expect(urls[2]).toContain('cursor=b');
    });

    it('should stop at maxRecords and flag truncation', async () => {
      mockFetch
        .mockResolvedValueOnce(json({ data: [1, 2], next_cursor: 'a' }))
        .mockResolvedValueOnce(json({ data: [3, 4], next_cursor: 'b' }));

      await expect(fetchAllPages({ path: '/clients' }, 3)).resolves.toEqual({
        records: [1, 2, 3],
        truncated: true,
      });
    });

    it('should not flag truncation when the last page fills maxRecords exactly', async () => {
      mockFetch.mockResolvedValueOnce(
        json({ data: [1, 2], next_cursor: null }),
      );

      await expect(fetchAllPages({ path: '/clients' }, 2)).resolves.toEqual({
        records: [1, 2],
        truncated: false,
      });
    });

    it('should treat a page without data as empty', async () => {
      mockFetch.mockResolvedValueOnce(json({ next_cursor: null }));

      await expect(fetchAllPages({ path: '/tags' }, 10)).resolves.toEqual({
        records: [],
        truncated: false,
      });
    });
  });

  describe('date helpers', () => {
    it('should format timestamps to whole UTC seconds', () => {
      expect(formatApiTimestamp(new Date('2026-03-01T12:34:56.789Z'))).toBe(
        '2026-03-01T12:34:56Z',
      );
    });

    it('should split long ranges into 31-day windows', () => {
      const windows = splitWindows(
        new Date('2026-01-01T00:00:00Z'),
        new Date('2026-03-15T00:00:00Z'),
      );
      expect(windows).toEqual([
        { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' },
        { from: '2026-02-01T00:00:00Z', to: '2026-03-04T00:00:00Z' },
        { from: '2026-03-04T00:00:00Z', to: '2026-03-15T00:00:00Z' },
      ]);
    });

    it('should return no windows for an empty range', () => {
      const at = new Date('2026-01-01T00:00:00Z');
      expect(splitWindows(at, at)).toEqual([]);
      expect(
        splitWindows(at, new Date('2026-01-03T00:00:00Z'), 1),
      ).toHaveLength(2);
    });
  });

  describe('misc helpers', () => {
    it('should percent-encode path segments', () => {
      expect(seg('a/b?c')).toBe('a%2Fb%3Fc');
    });

    it('should make idempotency keys the Partner API accepts', () => {
      const a = newIdempotencyKey();
      expect(a).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
      expect(newIdempotencyKey()).not.toBe(a);
    });

    it('should map with bounded concurrency, keeping order', async () => {
      let inFlight = 0;
      let peak = 0;
      const results = await mapWithConcurrency(
        [5, 1, 4, 2, 3],
        2,
        async (n, i) => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await new Promise((resolve) => setTimeout(resolve, n));
          inFlight--;
          return `${i}:${n}`;
        },
      );
      expect(results).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3']);
      expect(peak).toBe(2);
      await expect(mapWithConcurrency([], 3, async () => 1)).resolves.toEqual(
        [],
      );
    });

    it('should log to stderr, never stdout', async () => {
      const stdout = jest.spyOn(console, 'log').mockImplementation(() => {});
      await log('info', 'hello');
      expect(console.error).toHaveBeenCalledWith('[info]', 'hello');
      expect(stdout).not.toHaveBeenCalled();
    });
  });
});
