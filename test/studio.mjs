// Calls the Bambu Studio tools against this computer's Bambu Studio data; skips when Bambu Studio is not installed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dataDir =
  process.env.BAMBU_STUDIO_DIR ??
  (process.platform === "win32"
    ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "BambuStudio")
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "BambuStudio")
      : join(homedir(), ".config", "BambuStudio"));

let config;
try {
  const raw = await readFile(join(dataDir, "BambuStudio.conf"), "utf8");
  config = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
} catch {
  console.log(`skip  no Bambu Studio data in ${dataDir}`);
  process.exit(0);
}

// Values that must never leave the computer through a tool result.
const secrets = [
  ...Object.values(config.access_code ?? {}),
  ...Object.keys(config.access_code ?? {}),
  config.app?.slicer_uuid,
].filter((value) => typeof value === "string" && value.length >= 6);

const serverPath = fileURLToPath(new URL("../server.mjs", import.meta.url));
const client = new Client({ name: "studio-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath] }));

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  for (const secret of secrets) assert.ok(!text.includes(secret), `${name} leaked a printer secret`);
  return { text, content: res.content, isError: Boolean(res.isError) };
}

const hasRecentProject = Object.values(config.recent_projects ?? {}).length > 0;

const checks = {
  "lists the Bambu Studio tools": async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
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
  },
  "describes the setup without secrets": async () => {
    const { text, isError } = await call("get_bambu_studio_setup");
    assert.ok(!isError, text);
    assert.match(text, /^# Bambu Studio setup/);
    assert.match(text, /## Current selection/);
  },
  "lists user presets and reads the first one": async () => {
    const list = await call("list_bambu_presets");
    assert.ok(!list.isError, list.text);
    const first = list.text.match(/^- (.+?) · based on/m)?.[1];
    if (!first) return; // no user preset on this computer
    const preset = await call("read_bambu_preset", { name: first });
    assert.ok(!preset.isError, preset.text);
    assert.match(preset.text, /^Inheritance: /m);
    assert.match(preset.text, /^## Your changes compared with /m);
  },
  "reads a system preset with its inheritance": async () => {
    const { text, isError } = await call("read_bambu_preset", { name: "fdm_filament_pla", type: "filament" });
    assert.ok(!isError, text);
    assert.match(text, /fdm_filament_pla → fdm_filament_common/);
  },
  "searches the system presets": async () => {
    const { text } = await call("list_bambu_presets", { source: "system", query: "PLA Basic", type: "filament" });
    assert.match(text, /^- Bambu PLA Basic @/m);
  },
  "explains an unknown preset": async () => {
    const { text, isError } = await call("read_bambu_preset", { name: "zzqq no such preset" });
    assert.ok(isError);
    assert.match(text, /No preset named/);
  },
  "lists and reads the most recent project": async () => {
    if (!hasRecentProject) return;
    const list = await call("list_bambu_projects", { limit: 3 });
    assert.ok(!list.isError, list.text);
    assert.match(list.text, /^# Recent Bambu Studio projects/);
    const project = await call("read_bambu_project", { project: "1", include_thumbnails: true });
    if (project.isError && project.text.includes("no longer exists")) return;
    assert.ok(!project.isError, project.text);
    assert.match(project.text, /^## Print setup saved in the project/m);
  },
  "looks up an HMS code in any format": async () => {
    const { text, isError } = await call("lookup_bambu_error_code", { code: "nozzle", limit: 1 });
    assert.ok(!isError, text);
    const code = text.match(/^- ([0-9A-F]{4}(?:-[0-9A-F]{4}){1,3}) /m)?.[1];
    if (!code) return; // no HMS data downloaded yet
    const again = await call("lookup_bambu_error_code", { code: `HMS_${code.replace(/-/g, "_")}` });
    assert.match(again.text, new RegExp(`^# Error ${code}`));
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
