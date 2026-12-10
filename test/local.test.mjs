// Calls the Bambu Studio tools against this computer's own Bambu Studio data; skipped when there is none.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { studioDataDir } from "../studio.mjs";
import { startServer } from "./helpers.mjs";

const dataDir = studioDataDir();
const raw = await readFile(join(dataDir, "BambuStudio.conf"), "utf8").catch(() => undefined);
const config = raw ? JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) : {};
const skip = raw ? false : `no Bambu Studio data in ${dataDir}`;
const test = (name, run) => nodeTest(name, { skip }, run);
const hasRecentProject = Object.values(config.recent_projects ?? {}).length > 0;

// Values that must never leave the computer through a tool result.
const secrets = [
  ...Object.values(config.access_code ?? {}),
  ...Object.keys(config.access_code ?? {}),
  config.app?.slicer_uuid,
].filter((value) => typeof value === "string" && value.length >= 6);

let server;
const call = (name, args) => server.call(name, args);

before(async () => {
  server = await startServer({ secrets });
});

after(() => server?.close());

test("lists the Bambu Studio tools", async () => {
  const names = (await server.client.listTools()).tools.map((t) => t.name);
  for (const name of [
    "get_bambu_studio_setup",
    "list_bambu_presets",
    "read_bambu_preset",
    "list_bambu_projects",
    "read_bambu_project",
    "lookup_bambu_error_code",
  ]) {
    assert.ok(names.includes(name), name);
  }
});

test("describes the setup without secrets", async () => {
  const { text, isError } = await call("get_bambu_studio_setup");
  assert.ok(!isError, text);
  assert.match(text, /^# Bambu Studio setup/);
  assert.match(text, /## Current selection/);
});

test("lists user presets and reads the first one", async () => {
  const list = await call("list_bambu_presets");
  assert.ok(!list.isError, list.text);
  const first = list.text.match(/^- (.+?) · based on/m)?.[1];
  if (!first) return; // no user preset on this computer
  const preset = await call("read_bambu_preset", { name: first });
  assert.ok(!preset.isError, preset.text);
  assert.match(preset.text, /^Inheritance: /m);
  assert.match(preset.text, /^## Your changes compared with /m);
});

test("reads a system preset with its inheritance", async () => {
  const { text, isError } = await call("read_bambu_preset", { name: "fdm_filament_pla", type: "filament" });
  assert.ok(!isError, text);
  assert.match(text, /fdm_filament_pla → fdm_filament_common/);
});

test("searches the system presets", async () => {
  const { text } = await call("list_bambu_presets", { source: "system", query: "PLA Basic", type: "filament" });
  assert.match(text, /^- Bambu PLA Basic @/m);
});

test("explains an unknown preset", async () => {
  const { text, isError } = await call("read_bambu_preset", { name: "zzqq no such preset" });
  assert.ok(isError);
  assert.match(text, /No preset named/);
});

test("lists and reads the most recent project", async () => {
  if (!hasRecentProject) return;
  const list = await call("list_bambu_projects", { limit: 3 });
  assert.ok(!list.isError, list.text);
  assert.match(list.text, /^# Recent Bambu Studio projects/);
  const project = await call("read_bambu_project", { project: "1", include_thumbnails: true });
  if (project.isError && project.text.includes("no longer exists")) return;
  assert.ok(!project.isError, project.text);
  assert.match(project.text, /^## Print setup saved in the project/m);
});

test("looks up an HMS code in any format", async () => {
  const { text, isError } = await call("lookup_bambu_error_code", { code: "nozzle", limit: 1 });
  assert.ok(!isError, text);
  const code = text.match(/^- ([0-9A-F]{4}(?:-[0-9A-F]{4}){1,3}) /m)?.[1];
  if (!code) return; // no HMS data downloaded yet
  const again = await call("lookup_bambu_error_code", { code: `HMS_${code.replace(/-/g, "_")}` });
  assert.match(again.text, new RegExp(`^# Error ${code}`));
});
