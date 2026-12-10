// Starts the server over stdio, as an AI assistant does, and calls its tools.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url));

/** `secrets` are values that must never appear in a tool result. */
export async function startServer({ env = {}, secrets = [] } = {}) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env, ...env } }));

  async function call(name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    for (const secret of secrets) assert.ok(!text.includes(secret), `${name} leaked a private value`);
    return { text, content: res.content, isError: Boolean(res.isError) };
  }

  return { client, call, close: () => client.close() };
}
