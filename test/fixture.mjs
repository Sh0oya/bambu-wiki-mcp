// Builds a made-up Bambu Studio data folder in the temp directory, so the tests run on any computer.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateRawSync } from "node:zlib";

const SERIAL = "03900X000012789";
const ACCESS_CODE = "fixture-access-code";
const API_KEY = "fixture-api-key";
const STUDIO_UUID = "fixture-studio-uuid";
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Minimal ZIP writer: no checksums, which zip.mjs does not read.
function zip(files) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const stored = name.endsWith(".png");
    const body = stored ? raw : deflateRawSync(raw);
    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(stored ? 0 : 8, 4);
    fields.writeUInt32LE(body.length, 14);
    fields.writeUInt32LE(raw.length, 18);
    fields.writeUInt16LE(Buffer.byteLength(name), 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), fields, Buffer.from(name), body]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), fields, tail, Buffer.from(name));
    locals.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(locals.length, 8);
  end.writeUInt16LE(locals.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const PROJECT_FILES = {
  "3D/3dmodel.model":
    '<?xml version="1.0"?><model><metadata name="Application">BambuStudio-02.04.00.70</metadata>' +
    '<metadata name="Title">Cable clip</metadata><metadata name="Designer">Ada</metadata>' +
    "<resources></resources></model>",
  "Metadata/project_settings.config": JSON.stringify({
    printer_settings_id: "Bambu Lab A1 0.4 nozzle",
    printer_model: "Bambu Lab A1",
    nozzle_diameter: ["0.4"],
    print_settings_id: "0.20mm Standard @BBL A1",
    layer_height: "0.2",
    wall_loops: "3",
    sparse_infill_density: "15%",
    sparse_infill_pattern: "gyroid",
    enable_support: "0",
    filament_settings_id: ["My PETG"],
    filament_type: ["PETG"],
    filament_colour: ["#FF6A13"],
    nozzle_temperature: ["250"],
    different_settings_to_system: ["wall_loops", "nozzle_temperature", ""],
    inherits_group: ["0.20mm Standard @BBL A1", "Bambu PETG HF @BBL A1", ""],
  }),
  "Metadata/model_settings.config":
    '<config><object id="2"><metadata key="name" value="clip &amp; base"/><metadata key="extruder" value="1"/>' +
    '<metadata key="wall_loops" value="5"/><part id="1" subtype="normal_part"><metadata key="name" value="clip"/></part></object>' +
    '<plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value="Clips"/>' +
    '<model_instance><metadata key="object_id" value="2"/></model_instance>' +
    '<model_instance><metadata key="object_id" value="2"/></model_instance></plate></config>',
  "Metadata/slice_info.config":
    '<config><plate><metadata key="index" value="1"/><metadata key="prediction" value="5400"/>' +
    '<metadata key="weight" value="12.50"/><filament id="1" type="PETG" color="#FF6A13" used_m="4.10" used_g="12.50"/></plate></config>',
  "Metadata/plate_1.png": PNG_1X1,
};

const listed = (folder, names) => names.map((name) => ({ name, sub_path: `${folder}/${name}.json` }));

function dataFiles(projectPath) {
  const profiles = {
    machine: {
      fdm_machine_common: { instantiation: "false", printable_height: "250", machine_start_gcode: "; old start", printhost_apikey: "" },
      "A1 start template": { instantiation: "false", machine_start_gcode: "; new start" },
      "Bambu Lab A1 0.4 nozzle": {
        instantiation: "true",
        inherits: "fdm_machine_common",
        include: ["A1 start template"],
        printer_model: "Bambu Lab A1",
      },
    },
    process: {
      "0.20mm Standard @BBL A1": { instantiation: "true", layer_height: "0.2", compatible_printers: ["Bambu Lab A1 0.4 nozzle"] },
    },
    filament: {
      fdm_filament_common: { instantiation: "false", filament_flow_ratio: ["1"], fan_max_speed: ["100"] },
      "Bambu PETG HF @base": {
        instantiation: "false",
        inherits: "fdm_filament_common",
        filament_id: "GFG02",
        filament_type: ["PETG"],
        nozzle_temperature: ["245"],
        filament_flow_ratio: ["0.95"],
      },
      "Bambu PETG HF @BBL A1": {
        instantiation: "true",
        inherits: "Bambu PETG HF @base",
        compatible_printers: ["Bambu Lab A1 0.4 nozzle"],
      },
      "Bambu PETG HF @BBL X1C": {
        instantiation: "true",
        inherits: "Bambu PETG HF @base",
        compatible_printers: ["Bambu Lab X1 Carbon 0.4 nozzle"],
      },
    },
  };
  const files = {
    "BambuStudio.conf": `${JSON.stringify({
      access_code: { [SERIAL]: ACCESS_CODE },
      ams_filament_ids: { [SERIAL]: "GFG02,,GFX99," },
      app: {
        version: "02.04.00.70",
        language: "en_GB",
        region: "Europe",
        user_mode: "advanced",
        sync_user_preset: "true",
        preset_folder: "1000000001",
        slicer_uuid: STUDIO_UUID,
        user_last_selected_machine: SERIAL,
      },
      calis: [{ dev_id: SERIAL, flow_ratio: 0.97, cali_finished: 1, presets: [{ name: "My PETG", nozzle_diameter: 0.4, tray_id: 0 }] }],
      models: [{ model: "Bambu Lab A1", nozzle_diameter: "0.4", vendor: "BBL" }],
      presets: { machine: "My A1", process: "0.20mm Standard @BBL A1", filaments: ["My PETG"], filament_colors: "#FF6A13" },
      recent_projects: { "001": projectPath },
    })}\n# MD5 checksum 00000000000000000000000000000000\n`,
    "system/BBL.json": {
      version: "02.04.00.10",
      machine_list: listed("machine", Object.keys(profiles.machine)),
      process_list: listed("process", Object.keys(profiles.process)),
      filament_list: listed("filament", Object.keys(profiles.filament)),
    },
    "user/1000000001/filament/My PETG.json": {
      name: "My PETG",
      inherits: "Bambu PETG HF @BBL A1",
      nozzle_temperature: ["250"],
      filament_flow_ratio: ["0.95"], // same as the parent: not a change
    },
    "user/1000000001/machine/My A1.json": { name: "My A1", inherits: "Bambu Lab A1 0.4 nozzle", printhost_apikey: API_KEY },
    "printers/N2S.json": { "00.00.00.00": { display_name: "Bambu Lab A1", sn_prefix: "039" } },
    "hms/cloud/hms_en_039.json": {
      data: {
        device_hms: { en: [{ ecode: "0300010000010001", intro: "The heatbed temperature is abnormal." }] },
        device_error: { en: [{ ecode: "07008012", intro: "Failed to get the AMS mapping table." }] },
      },
    },
    "hms/cloud/hms_fr_039.json": {
      data: { device_hms: { fr: [{ ecode: "0300010000010001", intro: "La température du plateau est anormale." }] } },
    },
  };
  for (const [type, group] of Object.entries(profiles)) {
    for (const [name, data] of Object.entries(group)) files[`system/BBL/${type}/${name}.json`] = { name, ...data };
  }
  return files;
}

export async function createStudioFixture() {
  const root = await mkdtemp(join(tmpdir(), "bambu-lab-mcp-"));
  const dataDir = join(root, "BambuStudio");
  const projectsDir = join(root, "projects");
  const projectPath = join(projectsDir, "cable-clip.3mf");
  const files = { [projectPath]: zip(PROJECT_FILES) };
  for (const [path, content] of Object.entries(dataFiles(projectPath))) {
    files[join(dataDir, path)] = typeof content === "string" ? content : JSON.stringify(content);
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return {
    env: { BAMBU_STUDIO_DIR: dataDir, BAMBU_STUDIO_PROFILES: join(root, "no-installed-profiles") },
    missingEnv: { BAMBU_STUDIO_DIR: join(root, "nothing-here") },
    projectPath,
    projectsDir,
    secrets: [SERIAL, ACCESS_CODE, API_KEY, STUDIO_UUID],
    remove: () => rm(root, { recursive: true, force: true }),
  };
}
