// Offline tests of the Bambu Studio tools, against the made-up data of fixture.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createStudioFixture } from "./fixture.mjs";
import { startServer } from "./helpers.mjs";

let fixture;
let server;
const call = (name, args) => server.call(name, args);

before(async () => {
  fixture = await createStudioFixture();
  server = await startServer(fixture);
});

after(async () => {
  await server?.close();
  await fixture?.remove();
});

test("lists eight tools, all read-only", async () => {
  const { tools } = await server.client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "get_bambu_studio_setup",
    "list_bambu_presets",
    "list_bambu_projects",
    "lookup_bambu_error_code",
    "read_bambu_preset",
    "read_bambu_project",
    "read_bambu_wiki_page",
    "search_bambu_wiki",
  ]);
  for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, true, tool.name);
});

test("describes the setup and masks the serial number", async () => {
  const { text } = await call("get_bambu_studio_setup");
  assert.match(text, /^- Printer: My A1 \(your preset, based on Bambu Lab A1 0\.4 nozzle\)$/m);
  assert.match(text, /^- Linked printer: Bambu Lab A1, serial 039…789 \(last selected\)$/m);
  assert.match(text, /AMS slots, as last synced: 1: Bambu PETG HF \(GFG02\) · 3: unknown \(GFX99\)/);
  assert.match(text, /Flow-rate calibration: My PETG, 0\.4 mm nozzle, AMS slot 1 → flow ratio 0\.970/);
  assert.match(text, /^1\. cable-clip\.3mf · /m);
});

test("lists user presets with their number of real changes", async () => {
  const { text } = await call("list_bambu_presets");
  assert.match(text, /^- My PETG · based on Bambu PETG HF @BBL A1 · 1 changed setting · /m);
});

test("compares a preset with its parent", async () => {
  const { text } = await call("read_bambu_preset", { name: "My PETG", settings: ["fan"] });
  assert.match(text, /^Inheritance: My PETG \(user\) → Bambu PETG HF @BBL A1 → Bambu PETG HF @base → fdm_filament_common$/m);
  assert.match(text, /^\| nozzle_temperature \| 250 \| 245 \|$/m);
  assert.match(text, /^- fan_max_speed: 100$/m);
});

test("asks for the exact name when several presets match", async () => {
  const { text, isError } = await call("read_bambu_preset", { name: "PETG HF" });
  assert.ok(isError);
  assert.match(text, /matches 3 presets/);
});

test("applies include templates over inherited values", async () => {
  const { text } = await call("read_bambu_preset", { name: "Bambu Lab A1 0.4 nozzle", settings: ["start_gcode"] });
  assert.match(text, /^- machine_start_gcode: ; new start$/m);
});

test("hides print-server credentials", async () => {
  const { text } = await call("read_bambu_preset", { name: "My A1", full: true });
  assert.match(text, /^- printhost_apikey: \(hidden\)$/m);
  assert.match(text, /^\| printhost_apikey \| \(hidden\) \|/m);
});

test("searches the built-in presets by printer", async () => {
  const { text } = await call("list_bambu_presets", { source: "system", query: "PETG", printer: "A1 0.4" });
  assert.match(text, /^- Bambu PETG HF @BBL A1 \(filament, BBL\)$/m);
  assert.doesNotMatch(text, /X1C/);
});

test("explains an unknown preset", async () => {
  const { text, isError } = await call("read_bambu_preset", { name: "no such preset" });
  assert.ok(isError);
  assert.match(text, /No preset named "no such preset"/);
});

test("reads a project by number, name or path", async () => {
  for (const project of ["1", "cable", fixture.projectPath]) {
    const { text } = await call("read_bambu_project", { project });
    assert.match(text, /^# Cable clip$/m, project);
    assert.match(text, /^- process \(from 0\.20mm Standard @BBL A1\): wall_loops$/m);
    assert.match(text, /^1\. "Clips" · 2 objects: 2× clip & base$/m);
    assert.match(text, /^ {3}Sliced: 1 h 30 min, 12\.50 g$/m);
    assert.match(text, /own settings: wall_loops=5/);
  }
});

test("returns plate previews on request", async () => {
  const { content } = await call("read_bambu_project", { project: "1", include_thumbnails: true });
  assert.deepEqual(content.map((c) => c.type), ["text", "image"]);
});

test("scans a folder for projects", async () => {
  const { text } = await call("list_bambu_projects", { folder: fixture.projectsDir });
  assert.match(text, /^1\. Cable clip$/m);
  assert.match(text, /1 filament \(PETG\) · 1 plate · sliced/);
});

test("only opens local .3mf files", async () => {
  for (const project of ["/etc/passwd", "//server.invalid/share/model.3mf", "\\\\server.invalid\\share\\model.3mf"]) {
    const { isError } = await call("read_bambu_project", { project });
    assert.ok(isError, project);
  }
  const folder = await call("list_bambu_projects", { folder: "\\\\server.invalid\\share" });
  assert.ok(folder.isError);
});

test("looks up error codes in any format and language", async () => {
  for (const code of ["0300-0100-0001-0001", "HMS_0300_0100_0001_0001", "0300010000010001"]) {
    const { text } = await call("lookup_bambu_error_code", { code });
    assert.match(text, /^- 0300-0100-0001-0001 · Bambu Lab A1\n {2}The heatbed temperature is abnormal\.$/m);
  }
  assert.match((await call("lookup_bambu_error_code", { code: "0700-8012" })).text, /AMS mapping table/);
  assert.match((await call("lookup_bambu_error_code", { code: "heatbed" })).text, /^- 0300-0100-0001-0001/m);
  assert.match((await call("lookup_bambu_error_code", { code: "0300010000010001", language: "fr" })).text, /plateau/);
});

test("explains a missing Bambu Studio", async () => {
  const bare = await startServer({ env: fixture.missingEnv });
  try {
    const { text, isError } = await bare.call("get_bambu_studio_setup");
    assert.ok(isError);
    assert.match(text, /Bambu Studio data not found/);
  } finally {
    await bare.close();
  }
});
