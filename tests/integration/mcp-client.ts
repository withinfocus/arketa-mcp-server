import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';

export interface MCPRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown> | undefined;
}

export interface MCPResponse {
  jsonrpc: '2.0';
  id: string | number;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface ToolResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

export interface ListedTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

/**
 * A raw JSON-RPC client that drives the built server over stdio, so the tests
 * see exactly the bytes a real MCP client would.
 */
export class MCPClient extends EventEmitter {
  private serverProcess: ChildProcess | null = null;
  private requestIdCounter = 0;
  private stderr = '';
  private pendingRequests = new Map<
    string | number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
      timeout: NodeJS.Timeout;
    }
  >();

  constructor(
    private serverPath: string,
    private env: Record<string, string> = {},
  ) {
    super();
  }

  /** Everything the server wrote to stderr (its log). */
  get serverLog(): string {
    return this.stderr;
  }

  async start(): Promise<void> {
    // Never pass the developer's own Arketa settings through to the server:
    // the tests talk only to the mock API.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('ARKETA_')),
    );
    return new Promise((resolve, reject) => {
      this.serverProcess = spawn('node', [this.serverPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...inherited, ...this.env },
      });

      if (
        !this.serverProcess.stdout ||
        !this.serverProcess.stdin ||
        !this.serverProcess.stderr
      ) {
        reject(new Error('Failed to create server process streams'));
        return;
      }

      let buffer = '';
      let serverReady = false;

      this.serverProcess.stdout.on('data', (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.trim()) {
            try {
              const response: MCPResponse = JSON.parse(line);
              this.handleResponse(response);
              // If we get any valid JSON-RPC response, the server is ready
              if (!serverReady) {
                serverReady = true;
                resolve();
              }
            } catch (error) {
              console.error('Failed to parse response:', line, error);
            }
          }
        }
      });

      this.serverProcess.stderr.on('data', (chunk) => {
        this.stderr += chunk.toString();
      });

      this.serverProcess.on('error', (error) => {
        reject(error);
      });

      this.serverProcess.on('exit', (code) => {
        if (code !== 0 && !serverReady) {
          reject(new Error(`Server process exited with code ${code}`));
        }
      });

      // Send an initialization request to check if server is ready
      setTimeout(() => {
        if (!serverReady && this.serverProcess?.stdin?.writable) {
          try {
            const initRequest = {
              jsonrpc: '2.0' as const,
              id: 'startup-test',
              method: 'initialize',
            };
            this.serverProcess.stdin.write(JSON.stringify(initRequest) + '\n');
          } catch {
            // Ignore errors during initialization test
          }
        }
      }, 1000);

      setTimeout(() => {
        if (!serverReady) {
          reject(new Error('Server startup timeout'));
        }
      }, 10000);
    });
  }

  private handleResponse(response: MCPResponse): void {
    const pending = this.pendingRequests.get(response.id);
    if (pending) {
      clearTimeout(pending.timeout);
      this.pendingRequests.delete(response.id);

      if (response.error) {
        pending.reject(
          new Error(`${response.error.code}: ${response.error.message}`),
        );
      } else {
        pending.resolve(response.result);
      }
    }
  }

  async sendRequest(
    method: string,
    params?: Record<string, unknown> | undefined,
    timeoutMs = 20000,
  ): Promise<unknown> {
    if (!this.serverProcess || !this.serverProcess.stdin) {
      throw new Error('Server not started');
    }

    const id = ++this.requestIdCounter;
    const request: MCPRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Request timeout for method: ${method}`));
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timeout });

      this.serverProcess!.stdin!.write(JSON.stringify(request) + '\n');
    });
  }

  /** Sends a raw line (for malformed-input tests). */
  writeRaw(line: string): void {
    this.serverProcess?.stdin?.write(line + '\n');
  }

  async listTools(): Promise<{ tools: ListedTool[] }> {
    return this.sendRequest('tools/list') as Promise<{ tools: ListedTool[] }>;
  }

  /** Calls a tool and returns the result as-is, error results included. */
  async callToolRaw(
    name: string,
    arguments_: Record<string, unknown> = {},
  ): Promise<ToolResult> {
    return (await this.sendRequest('tools/call', {
      name,
      arguments: arguments_,
    })) as ToolResult;
  }

  /** Calls a tool and returns its content, throwing on an error result. */
  async callTool(
    name: string,
    arguments_: Record<string, unknown> = {},
  ): Promise<ToolResult> {
    const response = await this.callToolRaw(name, arguments_);
    if (response.isError) {
      throw new Error(response.content[0]?.text || 'Tool call failed');
    }
    return response;
  }

  /** Calls a tool and parses its JSON text result. */
  async callToolJson<T = Record<string, unknown>>(
    name: string,
    arguments_: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await this.callTool(name, arguments_);
    return JSON.parse(response.content[0]!.text) as T;
  }

  async getServerInfo(): Promise<{
    protocolVersion: string;
    capabilities: Record<string, unknown>;
    serverInfo: Record<string, unknown>;
    instructions?: string;
  }> {
    return this.sendRequest('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: {
        name: 'playwright-test-client',
        version: '1.0.0',
      },
    }) as Promise<{
      protocolVersion: string;
      capabilities: Record<string, unknown>;
      serverInfo: Record<string, unknown>;
      instructions?: string;
    }>;
  }

  async stop(): Promise<void> {
    if (this.serverProcess) {
      this.serverProcess.kill();
      this.serverProcess = null;
    }
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout);
    }
    this.pendingRequests.clear();
  }
}
