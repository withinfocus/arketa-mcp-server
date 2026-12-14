import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Fixtures, buildFixtures, handleRequest } from '../mock-arketa.js';

export interface MockApiServer {
  /** Pass as ARKETA_API_BASE_URL, e.g. http://127.0.0.1:12345/v1 */
  baseUrl: string;
  fixtures: Fixtures;
  close(): Promise<void>;
}

/**
 * Serves the synthetic Partner API (tests/mock-arketa.ts) on a random local
 * port, so the spawned server makes real HTTP requests without credentials
 * or network access.
 */
export async function startMockApi(
  fixtures: Fixtures = buildFixtures(),
): Promise<MockApiServer> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body: unknown;
      const text = Buffer.concat(chunks).toString('utf8');
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'bad_json' } }));
          return;
        }
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const response = handleRequest(
        fixtures,
        req.method ?? 'GET',
        url,
        req.headers.authorization,
        body,
      );
      res.writeHead(response.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    fixtures,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
