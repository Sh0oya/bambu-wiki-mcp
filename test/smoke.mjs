// Starts the server over stdio, as Claude does, and calls both tools against the live wiki.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverPath = fileURLToPath(new URL("../server.mjs", import.meta.url));
const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath] }));

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  return { text: res.content.map((c) => c.text).join("\n"), isError: Boolean(res.isError) };
}

const ARTICLE = "a1-mini/troubleshooting/nozzle-clog";

const checks = {
  "lists both wiki tools": async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const name of ["read_bambu_wiki_page", "search_bambu_wiki"]) assert.ok(names.includes(name), name);
  },
  "finds an article": async () => {
    const { text, isError } = await call("search_bambu_wiki", { query: "A1 mini nozzle clog", limit: 3 });
    assert.ok(!isError, text);
    assert.ok(text.includes(ARTICLE), text);
  },
  "accepts HMS codes written with underscores": async () => {
    const { text } = await call("search_bambu_wiki", { query: "HMS_0300_0100_0001_0001", limit: 1 });
    assert.ok(text.includes("hmscode/0300_0100_0001_0001"), text);
  },
  "explains an empty search": async () => {
    const { text, isError } = await call("search_bambu_wiki", { query: "zzqqxx" });
    assert.ok(!isError);
    assert.match(text, /^No wiki article found/);
  },
  "reads an article as Markdown": async () => {
    const { text, isError } = await call("read_bambu_wiki_page", { path: ARTICLE });
    assert.ok(!isError, text);
    assert.match(text, /^# A1\/A1 mini/);
    assert.match(text, /^## How to resolve a filament clog\?$/m);
    assert.ok(!text.includes("[Cut:"), "a 20 000-character budget should hold this article");
  },
  "reads one section from a URL anchor": async () => {
    const { text } = await call("read_bambu_wiki_page", {
      path: `https://wiki.bambulab.com/en/${ARTICLE}#tools-needed`,
    });
    assert.match(text, /^### Tools needed$/m);
    assert.ok(!text.includes("Notes before you start"), text);
  },
  "cuts long articles and says how to continue": async () => {
    const { text } = await call("read_bambu_wiki_page", { path: ARTICLE, max_chars: 1000 });
    const offset = Number(text.match(/offset=(\d+)/)?.[1]);
    assert.ok(offset > 0, text);
    const next = await call("read_bambu_wiki_page", { path: ARTICLE, max_chars: 1000, offset });
    assert.match(next.text, new RegExp(`continuing from character ${offset}`));
  },
  "converts tables": async () => {
    const { text } = await call("read_bambu_wiki_page", { path: "p3c/manual/filament-compatibility-guide" });
    assert.match(text, /^\| PLA Basic \|/m);
  },
  "reports a missing page": async () => {
    const { text, isError } = await call("read_bambu_wiki_page", { path: "this/does/not-exist" });
    assert.ok(isError);
    assert.match(text, /No wiki page at "this\/does\/not-exist"/);
  },
};

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  try {
    await check();
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(err.message).split("\n")[0]}`);
  }
}
await client.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exitCode = failed ? 1 : 0;
