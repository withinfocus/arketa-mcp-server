// Connections for the parity harness: the local server over stdio, and
// Arketa's hosted Reporting MCP over Streamable HTTP with OAuth.
//
// Hosted sign-in uses the same OAuth flow Claude Code does (dynamic client
// registration + PKCE). The first run opens a browser; the tokens and client
// registration are cached in parity/.auth/ (gitignored) and refreshed after.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    Client,
    StreamableHTTPClientTransport,
    UnauthorizedError,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = fileURLToPath(new URL("../..", import.meta.url));
const authDir = path.join(root, "parity", ".auth");
const authFile = path.join(authDir, "hosted.json");

export const HOSTED_URL =
    process.env.ARKETA_REPORTING_MCP_URL ||
    "https://reporting-mcp.arketa.com/mcp";

// Every hosted tool requires a 15-25 word `context` string (Arketa telemetry).
const HOSTED_CONTEXT =
    "Automated parity check comparing hosted reporting results with a self-hosted replacement server for the same studio and period.";

const CALL_TIMEOUT_MS = 300_000;

function parseResult(result) {
    const text = result.content?.find((c) => c.type === "text")?.text ?? "";
    if (result.isError) return { error: text || "tool error" };
    if (result.structuredContent) return result.structuredContent;
    try {
        return JSON.parse(text);
    } catch {
        return { text };
    }
}

/** A thin wrapper so cases call both servers the same way. */
function wrap(client, { hosted }) {
    let conversationId;
    return {
        async listTools() {
            const names = [];
            let cursor;
            do {
                const page = await client.listTools(cursor ? { cursor } : {});
                names.push(...page.tools.map((t) => t.name));
                cursor = page.nextCursor;
            } while (cursor);
            return names;
        },
        async call(name, args = {}) {
            const started = Date.now();
            const callArgs = hosted
                ? {
                      ...args,
                      context: HOSTED_CONTEXT,
                      ...(conversationId
                          ? { conversation_id: conversationId }
                          : {}),
                  }
                : args;
            try {
                const result = await client.callTool(
                    { name, arguments: callArgs },
                    { timeout: CALL_TIMEOUT_MS },
                );
                const data = parseResult(result);
                conversationId ??=
                    data?.conversation_id ??
                    result._meta?.conversation_id ??
                    undefined;
                return { data, ms: Date.now() - started };
            } catch (error) {
                return {
                    data: { error: error?.message ?? String(error) },
                    ms: Date.now() - started,
                };
            }
        },
        close: () => client.close(),
    };
}

export async function connectLocal() {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(root, "dist", "index.js")],
        env: { ...process.env, ARKETA_MCP_SKILLS: "off" },
        stderr: "ignore",
    });
    const client = new Client({ name: "arketa-parity", version: "1.0.0" });
    await client.connect(transport);
    return wrap(client, { hosted: false });
}

function readAuth() {
    try {
        return JSON.parse(readFileSync(authFile, "utf8"));
    } catch {
        return {};
    }
}

function writeAuth(patch) {
    mkdirSync(authDir, { recursive: true });
    writeFileSync(
        authFile,
        JSON.stringify({ ...readAuth(), ...patch }, null, 2),
        { mode: 0o600 },
    );
}

/** OAuthClientProvider backed by parity/.auth/hosted.json and a loopback redirect. */
class FileOAuthProvider {
    constructor(port) {
        this.port = port;
        this.callback = undefined;
    }
    get redirectUrl() {
        return `http://127.0.0.1:${this.port}/callback`;
    }
    get clientMetadata() {
        return {
            client_name: "arketa-mcp-server parity check",
            redirect_uris: [this.redirectUrl],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        };
    }
    clientInformation() {
        return readAuth().clientInformation;
    }
    saveClientInformation(info) {
        writeAuth({ clientInformation: info });
    }
    tokens() {
        return readAuth().tokens;
    }
    saveTokens(tokens) {
        writeAuth({ tokens });
    }
    saveCodeVerifier(codeVerifier) {
        writeAuth({ codeVerifier });
    }
    saveDiscoveryState(state) {
        writeAuth({ discoveryState: state });
    }
    discoveryState() {
        return readAuth().discoveryState;
    }
    codeVerifier() {
        const { codeVerifier } = readAuth();
        if (!codeVerifier) throw new Error("No PKCE code verifier saved");
        return codeVerifier;
    }
    redirectToAuthorization(url) {
        this.callback = new Promise((resolve, reject) => {
            const server = createServer((req, res) => {
                const params = new URL(req.url, this.redirectUrl).searchParams;
                if (!req.url.startsWith("/callback")) {
                    res.writeHead(404).end();
                    return;
                }
                res.writeHead(200, { "content-type": "text/plain" }).end(
                    "Signed in. You can close this tab and return to the terminal.",
                );
                server.close();
                if (params.get("error")) {
                    reject(new Error(`Sign-in failed: ${params.get("error")}`));
                } else {
                    resolve(params);
                }
            });
            server.listen(this.port, "127.0.0.1");
            setTimeout(() => {
                server.close();
                reject(new Error("Timed out waiting for sign-in"));
            }, 10 * 60_000).unref();
        });
        console.error(
            `\nSign in to Arketa in your browser to continue. If it did not open, visit:\n${url.href}\n`,
        );
        if (process.platform === "darwin") {
            spawn("open", [url.href], { stdio: "ignore", detached: true });
        } else if (process.platform === "linux") {
            spawn("xdg-open", [url.href], { stdio: "ignore", detached: true });
        }
    }
}

export async function connectHosted() {
    const port = Number(process.env.PARITY_OAUTH_PORT || 8976);
    const provider = new FileOAuthProvider(port);
    const transportFor = () =>
        new StreamableHTTPClientTransport(new URL(HOSTED_URL), {
            authProvider: provider,
        });
    let transport = transportFor();
    let client = new Client({ name: "arketa-parity", version: "1.0.0" });
    try {
        await client.connect(transport);
    } catch (error) {
        if (!(error instanceof UnauthorizedError) || !provider.callback) {
            throw error;
        }
        await transport.finishAuth(await provider.callback);
        transport = transportFor();
        client = new Client({ name: "arketa-parity", version: "1.0.0" });
        await client.connect(transport);
    }
    return wrap(client, { hosted: true });
}
