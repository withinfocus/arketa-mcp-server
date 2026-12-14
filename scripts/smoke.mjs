// Calls tools on the built server over stdio with the SDK client, for manual
// checks against a real studio. Reads ARKETA_* from .env (via --env-file).
// Usage: node --env-file=.env scripts/smoke.mjs '<tool>' '<json args>' [...]
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { ...process.env, ARKETA_MCP_SKILLS: "off" },
    stderr: "ignore",
});
const client = new Client({ name: "smoke", version: "0.0.0" });
await client.connect(transport);

const pairs = process.argv.slice(2);
for (let i = 0; i < pairs.length; i += 2) {
    const name = pairs[i];
    const args = JSON.parse(pairs[i + 1] ?? "{}");
    const started = Date.now();
    const result = await client.callTool({ name, arguments: args });
    const text = result.content?.[0]?.text ?? "";
    console.log(
        `=== ${name} ${JSON.stringify(args)} (${Date.now() - started} ms)${result.isError ? " ERROR" : ""}`,
    );
    console.log(text);
}
await client.close();
