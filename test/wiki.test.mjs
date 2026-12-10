// Calls the wiki tools against the live Bambu Lab Wiki: needs an internet connection.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startServer } from "./helpers.mjs";

const ARTICLE = "a1-mini/troubleshooting/nozzle-clog";

let server;
const call = (name, args) => server.call(name, args);

before(async () => {
  server = await startServer();
});

after(() => server?.close());

test("lists both wiki tools", async () => {
  const names = (await server.client.listTools()).tools.map((t) => t.name);
  for (const name of ["read_bambu_wiki_page", "search_bambu_wiki"]) assert.ok(names.includes(name), name);
});

test("finds an article", async () => {
  const { text, isError } = await call("search_bambu_wiki", { query: "A1 mini nozzle clog", limit: 3 });
  assert.ok(!isError, text);
  assert.ok(text.includes(ARTICLE), text);
});

test("accepts HMS codes written with underscores", async () => {
  const { text } = await call("search_bambu_wiki", { query: "HMS_0300_0100_0001_0001", limit: 1 });
  assert.ok(text.includes("hmscode/0300_0100_0001_0001"), text);
});

test("explains an empty search", async () => {
  const { text, isError } = await call("search_bambu_wiki", { query: "zzqqxx" });
  assert.ok(!isError);
  assert.match(text, /^No wiki article found/);
});

test("reads an article as Markdown", async () => {
  const { text, isError } = await call("read_bambu_wiki_page", { path: ARTICLE });
  assert.ok(!isError, text);
  assert.match(text, /^# A1\/A1 mini/);
  assert.match(text, /^## How to resolve a filament clog\?$/m);
  assert.ok(!text.includes("[Cut:"), "a 20 000-character budget should hold this article");
});

test("reads one section from a URL anchor", async () => {
  const { text } = await call("read_bambu_wiki_page", {
    path: `https://wiki.bambulab.com/en/${ARTICLE}#tools-needed`,
  });
  assert.match(text, /^### Tools needed$/m);
  assert.ok(!text.includes("Notes before you start"), text);
});

test("cuts long articles and says how to continue", async () => {
  const { text } = await call("read_bambu_wiki_page", { path: ARTICLE, max_chars: 1000 });
  const offset = Number(text.match(/offset=(\d+)/)?.[1]);
  assert.ok(offset > 0, text);
  const next = await call("read_bambu_wiki_page", { path: ARTICLE, max_chars: 1000, offset });
  assert.match(next.text, new RegExp(`continuing from character ${offset}`));
});

test("converts tables", async () => {
  const { text } = await call("read_bambu_wiki_page", { path: "p3c/manual/filament-compatibility-guide" });
  assert.match(text, /^\| PLA Basic \|/m);
});

test("converts tables without a header row", async () => {
  const { text } = await call("read_bambu_wiki_page", { path: "filament-acc/filament/print-quality/stringing-oozing" });
  assert.doesNotMatch(text, /<t(able|r|d)\b/);
  assert.match(text, /^\| \[image\] \| \[image\] \|$/m);
});

test("reports a missing page", async () => {
  const { text, isError } = await call("read_bambu_wiki_page", { path: "this/does/not-exist" });
  assert.ok(isError);
  assert.match(text, /No wiki page at "this\/does\/not-exist"/);
});
