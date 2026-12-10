// Read-only access to the local Bambu Studio installation: setup, presets, .3mf projects and offline HMS codes.
// It never writes a file, and it never returns the printer access code, a saved password or the full serial number.

import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { withZip } from "./zip.mjs";

const PRESET_TYPES = ["filament", "process", "machine"];
const TYPE_LABELS = { filament: "filament", process: "process", machine: "printer" };
const VENDOR_LIST_TYPES = { filament_list: "filament", process_list: "process", machine_list: "machine" };
const MAX_VALUE_CHARS = 300;
const METADATA_MAX_BYTES = 256 * 1024;
const PROJECT_SCAN_DEPTH = 4;

// Settings worth showing first for each preset type; the rest is available on request.
const KEY_SETTINGS = {
  filament: [
    "filament_type", "filament_vendor", "filament_colour", "filament_density", "filament_cost",
    "nozzle_temperature_initial_layer", "nozzle_temperature", "nozzle_temperature_range_low",
    "nozzle_temperature_range_high", "textured_plate_temp", "hot_plate_temp", "cool_plate_temp", "eng_plate_temp",
    "filament_flow_ratio", "enable_pressure_advance", "pressure_advance", "filament_max_volumetric_speed",
    "fan_min_speed", "fan_max_speed", "overhang_fan_speed", "close_fan_the_first_x_layers", "slow_down_layer_time",
    "filament_retraction_length", "filament_z_hop", "temperature_vitrification", "compatible_printers",
  ],
  process: [
    "layer_height", "initial_layer_print_height", "line_width", "wall_loops", "top_shell_layers",
    "bottom_shell_layers", "sparse_infill_density", "sparse_infill_pattern", "top_surface_pattern", "seam_position",
    "wall_generator", "outer_wall_speed", "inner_wall_speed", "sparse_infill_speed", "top_surface_speed",
    "travel_speed", "default_acceleration", "outer_wall_acceleration", "enable_support", "support_type",
    "support_style", "support_threshold_angle", "brim_type", "brim_width", "ironing_type", "enable_prime_tower",
    "print_sequence", "compatible_printers",
  ],
  machine: [
    "printer_model", "printer_variant", "nozzle_diameter", "nozzle_type", "printable_area", "printable_height",
    "retraction_length", "retraction_speed", "z_hop", "z_hop_types", "min_layer_height", "max_layer_height",
    "default_print_profile", "default_filament_profile",
  ],
};

// ---------------------------------------------------------------------------------------------------------------
// Locations

export function studioDataDir() {
  if (process.env.BAMBU_STUDIO_DIR) return process.env.BAMBU_STUDIO_DIR;
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "BambuStudio");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "BambuStudio");
  const dir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "BambuStudio");
  const flatpakDir = join(homedir(), ".var", "app", "com.bambulab.BambuStudio", "config", "BambuStudio");
  return !existsSync(dir) && existsSync(flatpakDir) ? flatpakDir : dir;
}

// The installed profiles cover the other vendors; the data folder holds the up-to-date Bambu Lab ones.
function installedProfilesDir() {
  if (process.env.BAMBU_STUDIO_PROFILES) return process.env.BAMBU_STUDIO_PROFILES;
  if (process.platform === "win32") return join(process.env.ProgramFiles ?? "C:\\Program Files", "Bambu Studio", "resources", "profiles");
  if (process.platform === "darwin") return "/Applications/BambuStudio.app/Contents/Resources/profiles";
  return undefined;
}

// Opening a \\server\share path makes Windows send the user's credentials to that server.
const isNetworkPath = (path) => /^[\\/]{2}/.test(path);

const exists = (path) => stat(path).then(() => true, () => false);

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function listDir(path) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

// BambuStudio.conf is JSON followed by an "# MD5 checksum" line.
async function loadConfig() {
  const dir = studioDataDir();
  let raw;
  try {
    raw = await readFile(join(dir, "BambuStudio.conf"), "utf8");
  } catch {
    throw new Error(
      `Bambu Studio data not found in ${dir}. Open Bambu Studio once, or set BAMBU_STUDIO_DIR to its data folder.`,
    );
  }
  return JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
}

// ---------------------------------------------------------------------------------------------------------------
// Formatting

const scalar = (value) => (Array.isArray(value) ? (value.length === 1 ? value[0] : value.join(", ")) : value);

function formatValue(value, maxChars = MAX_VALUE_CHARS) {
  // In a filament preset, "nil" means the printer preset's value is used.
  if (scalar(value) === "nil") return "nil (uses the printer preset's value)";
  const text = String(scalar(value) ?? "").replace(/\r?\n/g, "\\n");
  return text.length > maxChars ? `${text.slice(0, maxChars)}… (${text.length} characters)` : text;
}

// Printer presets can hold the password or API key of a print server such as OctoPrint.
const CREDENTIAL_KEY_RE = /api_?key|password|access_code|token|secret/i;

const formatSetting = (key, value, maxChars) =>
  CREDENTIAL_KEY_RE.test(key) && scalar(value) ? "(hidden)" : formatValue(value, maxChars);

// Local date as YYYY-MM-DD: the Swedish locale formats dates that way.
const formatDate = (date) => date.toLocaleDateString("sv-SE");
const formatSize = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min` : `${minutes} min`;
}

// Keeps the model prefix, which names the printer, and hides the rest of the serial number.
const maskSerial = (serial) => (serial.length > 6 ? `${serial.slice(0, 3)}…${serial.slice(-3)}` : "…");

function decodeXml(text) {
  let current = text;
  // MakerWorld metadata is escaped twice or three times.
  for (let i = 0; i < 3; i++) {
    const next = current
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
      .replace(/&amp;/g, "&");
    if (next === current) break;
    current = next;
  }
  return current;
}

const stripHtml = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function matchesWords(text, query) {
  const haystack = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

function pickSettings(settings, patterns) {
  const wanted = patterns.map((p) => p.toLowerCase());
  return Object.keys(settings)
    .filter((key) => wanted.some((p) => key.toLowerCase() === p || key.toLowerCase().includes(p)))
    .sort();
}

// ---------------------------------------------------------------------------------------------------------------
// System profiles

let systemIndexPromise;

// name -> { type, path, vendor }, from each vendor's index file (e.g. BBL.json).
function systemIndex() {
  systemIndexPromise ??= (async () => {
    const index = new Map();
    for (const root of [join(studioDataDir(), "system"), installedProfilesDir()].filter(Boolean)) {
      for (const file of await listDir(root)) {
        if (!file.isFile() || extname(file.name) !== ".json") continue;
        const vendor = basename(file.name, ".json");
        let vendorIndex;
        try {
          vendorIndex = await readJson(join(root, file.name));
        } catch {
          continue;
        }
        for (const [listKey, type] of Object.entries(VENDOR_LIST_TYPES)) {
          for (const { name, sub_path } of vendorIndex[listKey] ?? []) {
            if (!index.has(name)) index.set(name, { type, vendor, path: join(root, vendor, sub_path) });
          }
        }
      }
    }
    return index;
  })();
  return systemIndexPromise;
}

const profileCache = new Map(); // path -> parsed JSON

async function readProfile(path) {
  if (!profileCache.has(path)) profileCache.set(path, await readJson(path));
  return profileCache.get(path);
}

async function profileLibrarySummary() {
  const dir = join(studioDataDir(), "system");
  const lines = [];
  for (const file of await listDir(dir)) {
    if (!file.isFile() || extname(file.name) !== ".json") continue;
    try {
      const vendorIndex = await readJson(join(dir, file.name));
      const counts = Object.keys(VENDOR_LIST_TYPES).map((key) => `${vendorIndex[key]?.length ?? 0} ${VENDOR_LIST_TYPES[key]}`);
      lines.push(`${basename(file.name, ".json")} ${vendorIndex.version ?? ""} (${counts.join(", ")} profiles)`);
    } catch {
      // A vendor file being rewritten by Bambu Studio is skipped.
    }
  }
  return lines.join("; ");
}

let filamentIdNamesPromise;

// filament_id (e.g. GFL03) -> filament name, from the "@base" profiles that define the ids.
function filamentIdNames() {
  filamentIdNamesPromise ??= (async () => {
    const names = new Map();
    for (const [name, entry] of await systemIndex()) {
      if (entry.type !== "filament" || !name.endsWith("@base")) continue;
      try {
        const id = (await readProfile(entry.path)).filament_id;
        if (id && !names.has(id)) names.set(id, name.replace(/\s*@base$/, ""));
      } catch {
        // Skip unreadable profiles.
      }
    }
    return names;
  })();
  return filamentIdNamesPromise;
}

// ---------------------------------------------------------------------------------------------------------------
// User presets

async function userPresetRoot(config) {
  const root = join(studioDataDir(), "user");
  const folder = config?.app?.preset_folder;
  if (folder && (await exists(join(root, folder)))) return join(root, folder);
  return join(root, "default");
}

async function loadUserPresets(config) {
  const root = await userPresetRoot(config);
  const presets = [];
  for (const type of PRESET_TYPES) {
    for (const file of await listDir(join(root, type))) {
      if (!file.isFile() || extname(file.name) !== ".json") continue;
      const path = join(root, type, file.name);
      try {
        const data = await readJson(path);
        // The file date, not "updated_time" from the .info file: cloud sync can set that one in the future.
        const { mtime } = await stat(path);
        presets.push({ type, name: data.name ?? basename(file.name, ".json"), path, data, updated: mtime });
      } catch {
        // A preset being saved by Bambu Studio is skipped.
      }
    }
  }
  return presets.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

const META_KEYS = new Set(["name", "from", "inherits", "include", "version", "filament_settings_id", "print_settings_id", "printer_settings_id", "setting_id", "instantiation"]);

// Keys the preset sets to a value its parent does not have; Bambu Studio also stores some unchanged ones.
function changedKeys(own, parent) {
  return Object.keys(own)
    .filter((key) => !META_KEYS.has(key) && JSON.stringify(own[key]) !== JSON.stringify(parent[key]))
    .sort();
}

async function findPreset(name, type, userPresets) {
  const wanted = name.trim().toLowerCase();
  const sameType = (presetType) => !type || presetType === type;

  const user = userPresets.filter((p) => sameType(p.type));
  const system = [...(await systemIndex())]
    .filter(([, entry]) => sameType(entry.type))
    .map(([presetName, entry]) => ({ ...entry, name: presetName, source: "system" }));
  const all = [...user.map((p) => ({ ...p, source: "user" })), ...system];

  const exact = all.filter((p) => p.name.toLowerCase() === wanted);
  if (exact.length) return exact[0];
  const partial = all.filter((p) => matchesWords(p.name, wanted));
  if (partial.length === 1) return partial[0];
  if (!partial.length) {
    throw new Error(`No preset named "${name}". List them with list_bambu_presets (source "user" or "system").`);
  }
  const shown = partial.slice(0, 15).map((p) => `- ${p.name} (${p.source} ${TYPE_LABELS[p.type]})`);
  throw new Error(`"${name}" matches ${partial.length} presets; pass the exact name:\n${shown.join("\n")}`);
}

// Bambu Studio 2.x profiles list shared templates in "include", such as a printer's start G-code or a filament's
// dual-nozzle values; they override what the profile inherits.
async function withIncludes(data, index) {
  const templates = [];
  for (const name of [].concat(data.include ?? [])) {
    const entry = index.get(name);
    if (entry) templates.push(await readProfile(entry.path).catch(() => ({})));
  }
  return templates.length ? Object.assign({}, ...templates, data) : data;
}

// Follows "inherits" from the preset to the root profile: user presets first, then system ones.
async function inheritanceChain(preset, userPresets) {
  const index = await systemIndex();
  const ownData = await withIncludes(preset.data ?? (await readProfile(preset.path)), index);
  const chain = [{ name: preset.name, source: preset.source, data: ownData }];
  const userByName = new Map(userPresets.filter((p) => p.type === preset.type).map((p) => [p.name, p]));
  let parent = chain[0].data.inherits;
  while (parent && chain.length < 12 && !chain.some((link) => link.name === parent)) {
    const user = userByName.get(parent);
    const entry = index.get(parent);
    if (user) chain.push({ name: parent, source: "user", data: await withIncludes(user.data, index) });
    else if (entry) chain.push({ name: parent, source: "system", data: await withIncludes(await readProfile(entry.path), index) });
    else {
      chain.push({ name: parent, source: "missing", data: {} });
      break;
    }
    parent = chain.at(-1).data.inherits;
  }
  return chain;
}

function resolveSettings(chain) {
  return Object.assign({}, ...chain.map((link) => link.data).reverse());
}

// ---------------------------------------------------------------------------------------------------------------
// Printers and HMS data

let printerModelsPromise;

// Serial prefix (e.g. 039) -> printer name, from the model files Bambu Studio keeps in "printers".
function printerModelsBySerialPrefix() {
  printerModelsPromise ??= (async () => {
    const models = new Map();
    const dir = join(studioDataDir(), "printers");
    for (const file of await listDir(dir)) {
      if (!file.isFile() || extname(file.name) !== ".json" || file.name.includes("blacklist")) continue;
      try {
        const versions = Object.values(await readJson(join(dir, file.name)));
        const prefix = versions.map((v) => v.sn_prefix).find(Boolean);
        const name = versions.map((v) => v.display_name).find(Boolean);
        if (prefix && name && !models.has(prefix)) models.set(prefix, name);
      } catch {
        // Skip unreadable model files.
      }
    }
    return models;
  })();
  return printerModelsPromise;
}

const HMS_FILE_RE = /^hms_([a-z]{2}(?:-[a-z]{2})?)_([0-9a-z]{3})\.json$/i;

async function hmsMessageFiles() {
  const files = [];
  for (const folder of ["cloud", "local"]) {
    const dir = join(studioDataDir(), "hms", folder);
    for (const file of await listDir(dir)) {
      const match = file.isFile() && file.name.match(HMS_FILE_RE);
      if (match) {
        files.push({ path: join(dir, file.name), language: match[1].toLowerCase(), device: match[2].toUpperCase() });
      }
    }
  }
  return files;
}

// HMS codes are 16 hex digits (0300-0100-0001-0001), print error codes 8 (0700-8012).
function normalizeErrorCode(text) {
  const hex = text.replace(/^\s*HMS/i, "").replace(/[\s_:-]/g, "");
  return /^[0-9a-f]{16}$/i.test(hex) || /^[0-9a-f]{8}$/i.test(hex) ? hex.toUpperCase() : undefined;
}

const dashed = (code) => code.match(/.{4}/g).join("-");

// ---------------------------------------------------------------------------------------------------------------
// Projects

function parseXmlMetadata(xml) {
  const metadata = {};
  for (const [, key, value] of xml.matchAll(/<metadata key="([^"]*)" value="([^"]*)"\s*\/>/g)) {
    metadata[key] = decodeXml(value);
  }
  return metadata;
}

function parseModelSettings(xml) {
  const objects = new Map();
  for (const [, id, body] of xml.matchAll(/<object id="(\d+)">([\s\S]*?)<\/object>/g)) {
    const parts = [...body.matchAll(/<part id="\d+" subtype="([^"]*)"[^>]*>([\s\S]*?)<\/part>/g)].map(([, subtype, partBody]) => ({
      subtype,
      ...parseXmlMetadata(partBody),
    }));
    const ownMetadata = parseXmlMetadata(body.replace(/<part[\s\S]*?<\/part>/g, ""));
    objects.set(id, { id, ...ownMetadata, parts });
  }
  const plates = [...xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map(([, body]) => ({
    ...parseXmlMetadata(body.replace(/<model_instance>[\s\S]*?<\/model_instance>/g, "")),
    objectIds: [...body.matchAll(/<metadata key="object_id" value="(\d+)"/g)].map((m) => m[1]),
  }));
  return { objects, plates };
}

function parseSliceInfo(xml) {
  return [...xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map(([, body]) => ({
    ...parseXmlMetadata(body),
    filaments: [...body.matchAll(/<filament ([^>]*)\/>/g)].map(([, attrs]) =>
      Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, decodeXml(v)])),
    ),
    warnings: [...body.matchAll(/<warning msg="([^"]*)"/g)].map((m) => m[1]),
  }));
}

function parseModelMetadata(xml) {
  const metadata = {};
  for (const [, key, value] of xml.matchAll(/<metadata name="([^"]+)">([^<]*)<\/metadata>/g)) {
    metadata[key] = decodeXml(value).trim();
  }
  return metadata;
}

const OBJECT_KEYS = new Set(["name", "extruder", "face_count", "parts", "id"]);
const PART_KEYS = new Set(["name", "matrix", "subtype", "extruder", "source_file", "source_object_id", "source_volume_id", "source_offset_x", "source_offset_y", "source_offset_z"]);

async function readProject(path, { withSettings = true } = {}) {
  return withZip(path, async (zip) => {
    const settingsText = await zip.readText("Metadata/project_settings.config");
    const modelSettings = await zip.readText("Metadata/model_settings.config");
    const sliceInfo = await zip.readText("Metadata/slice_info.config");
    const modelXml = (await zip.readText("3D/3dmodel.model", METADATA_MAX_BYTES)) ?? "";
    const meshStart = modelXml.search(/<resources\b/);
    return {
      metadata: parseModelMetadata(meshStart > 0 ? modelXml.slice(0, meshStart) : modelXml),
      settings: withSettings && settingsText ? JSON.parse(settingsText) : undefined,
      model: modelSettings ? parseModelSettings(modelSettings) : { objects: new Map(), plates: [] },
      slices: sliceInfo ? parseSliceInfo(sliceInfo) : [],
      thumbnails: zip.names().filter((n) => /^Metadata\/plate_\d+\.png$/.test(n)),
    };
  });
}

function recentProjects(config) {
  return Object.entries(config.recent_projects ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, path]) => path)
    .filter(Boolean);
}

async function findProjectFiles(folder, depth = PROJECT_SCAN_DEPTH) {
  const found = [];
  for (const entry of await listDir(folder)) {
    const path = join(folder, entry.name);
    if (entry.isDirectory() && depth > 0 && !entry.name.startsWith(".") && entry.name !== "node_modules") {
      found.push(...(await findProjectFiles(path, depth - 1)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".3mf")) {
      found.push(path);
    }
  }
  return found;
}

async function resolveProjectPath(ref) {
  const recent = recentProjects(await loadConfig());
  if (/^\d+$/.test(ref)) {
    const path = recent[Number(ref) - 1];
    if (!path) throw new Error(`There are ${recent.length} recent projects; pass a number from 1 to ${recent.length}.`);
    return path;
  }
  if (isAbsolute(ref) || /[\\/]/.test(ref)) {
    if (!/\.3mf$/i.test(ref)) throw new Error(`${ref} is not a .3mf project file.`);
    if (isNetworkPath(ref) && !recent.includes(ref)) {
      throw new Error("Network paths are only read for projects already opened in Bambu Studio. Copy the file to this computer first.");
    }
    return resolve(ref);
  }
  const matches = recent.filter((path) => matchesWords(basename(path), ref));
  if (matches.length === 1) return matches[0];
  if (!matches.length) {
    throw new Error(`No recent project matches "${ref}". Pass a full .3mf path, or list them with list_bambu_projects.`);
  }
  throw new Error(`"${ref}" matches several recent projects; pass one of these paths:\n${matches.map((p) => `- ${p}`).join("\n")}`);
}

// One line per project for the lists: title, printer, process, filaments and slicing state.
async function projectSummary(path) {
  try {
    const info = await stat(path);
    const project = await readProject(path);
    const s = project.settings ?? {};
    const title = project.metadata.Title || basename(path, ".3mf");
    const filaments = [].concat(s.filament_type ?? []);
    const details = [
      s.printer_settings_id && `printer ${s.printer_settings_id}`,
      s.print_settings_id && `process ${s.print_settings_id}`,
      filaments.length && `${filaments.length} filament${filaments.length > 1 ? "s" : ""} (${[...new Set(filaments)].join(", ")})`,
      `${project.model.plates.length || 1} plate${project.model.plates.length > 1 ? "s" : ""}`,
      project.slices.some((p) => p.prediction) ? "sliced" : "not sliced",
    ].filter(Boolean);
    return `${title}\n   ${path}\n   ${formatSize(info.size)}, modified ${formatDate(info.mtime)} · ${details.join(" · ")}`;
  } catch (err) {
    const reason = err.code === "ENOENT" ? "file no longer exists" : err.message;
    return `${basename(path)}\n   ${path}\n   (${reason})`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tool bodies

async function describeSetup() {
  const config = await loadConfig();
  const app = config.app ?? {};
  const lines = ["# Bambu Studio setup", ""];
  lines.push(
    `Bambu Studio ${app.version ?? "?"} · language ${app.language ?? "?"} · region ${app.region ?? "?"} · ` +
      `user mode ${app.user_mode ?? "?"} · preset cloud sync ${app.sync_user_preset === "true" || app.sync_user_preset === true ? "on" : "off"}`,
  );
  lines.push(`Data folder: ${studioDataDir()}`);
  const library = await profileLibrarySummary();
  if (library) lines.push(`System profile library: ${library}`);

  const userPresets = await loadUserPresets(config);
  const userByName = new Map(userPresets.map((p) => [`${p.type}:${p.name}`, p]));
  const presetLabel = (type, name) => {
    const user = userByName.get(`${type}:${name}`);
    return user ? `${name} (your preset, based on ${user.data.inherits ?? "nothing"})` : `${name} (system preset)`;
  };

  const selected = config.presets ?? {};
  lines.push("", "## Current selection (used by the next plate you slice)");
  if (selected.machine) {
    const plate = config.user_bed_type_list?.[selected.machine];
    lines.push(`- Printer: ${presetLabel("machine", selected.machine)}${plate ? ` · plate: ${plate}` : ""}`);
  }
  if (selected.process) lines.push(`- Process: ${presetLabel("process", selected.process)}`);
  const filaments = [].concat(selected.filaments ?? []);
  if (filaments.length) {
    const colors = String(selected.filament_colors ?? "").split(",");
    const mixed = String(selected.filament_is_mixed ?? "").split(",");
    const components = String(selected.filament_mixed_components ?? "").split("|");
    lines.push("- Filaments:");
    filaments.forEach((name, i) => {
      const mix = mixed[i] === "1" && components[i] ? ` · mixed from filaments ${components[i].replace(/,/g, " + ")}` : "";
      lines.push(`  ${i + 1}. ${presetLabel("filament", name)}${colors[i] ? ` · ${colors[i]}` : ""}${mix}`);
    });
  }

  const models = await printerModelsBySerialPrefix();
  const idNames = await filamentIdNames();
  lines.push("", "## Printers");
  for (const model of config.models ?? []) {
    const nozzle = config.nozzle_slots?.[model.model];
    lines.push(`- ${model.model}: nozzles ${String(model.nozzle_diameter).replace(/;/g, ", ")} mm${nozzle ? ` · installed: ${nozzle}` : ""}`);
  }
  const serials = new Set([...Object.keys(config.ams_filament_ids ?? {}), ...(config.calis ?? []).map((c) => c.dev_id)].filter(Boolean));
  for (const serial of serials) {
    const model = models.get(serial.slice(0, 3)) ?? "Bambu Lab printer";
    const last = app.user_last_selected_machine === serial ? " (last selected)" : "";
    lines.push(`- Linked printer: ${model}, serial ${maskSerial(serial)}${last}`);
    const ids = String(config.ams_filament_ids?.[serial] ?? "").split(",").map((id) => id.trim());
    if (ids.some(Boolean)) {
      const slots = ids.map((id, i) => (id ? `${i + 1}: ${idNames.get(id) ?? "unknown"} (${id})` : "")).filter(Boolean);
      lines.push(`  AMS slots, as last synced: ${slots.join(" · ")}`);
    }
    for (const cali of (config.calis ?? []).filter((c) => c.dev_id === serial)) {
      for (const preset of cali.presets ?? []) {
        const ratio = Number(cali.flow_ratio);
        lines.push(
          `  Flow-rate calibration: ${preset.name}, ${Number(preset.nozzle_diameter).toFixed(1)} mm nozzle, ` +
            `AMS slot ${Number(preset.tray_id) + 1}${ratio ? ` → flow ratio ${ratio.toFixed(3)}` : ""}${cali.cali_finished ? "" : " (not finished)"}`,
        );
      }
    }
  }

  const counts = PRESET_TYPES.map((type) => `${userPresets.filter((p) => p.type === type).length} ${TYPE_LABELS[type]}`);
  lines.push("", `## Your presets: ${counts.join(", ")}`, "List them with list_bambu_presets, read one with read_bambu_preset.");

  const recent = recentProjects(config);
  lines.push("", `## Recent projects (${recent.length})`);
  for (const [i, path] of recent.entries()) {
    lines.push(`${i + 1}. ${basename(path)}${(await exists(path)) ? "" : " (missing)"} · ${dirname(path)}`);
  }
  lines.push("Read one with read_bambu_project, passing its number or path.");
  return lines.join("\n");
}

async function listUserPresets(type, query) {
  const userPresets = await loadUserPresets(await loadConfig());
  const presets = userPresets.filter((p) => (type === "all" || p.type === type) && (!query || matchesWords(p.name, query)));
  if (!presets.length) return `No user preset found${query ? ` for "${query}"` : ""}.`;
  const lines = [`# Your Bambu Studio presets (${presets.length})`];
  for (const presetType of PRESET_TYPES) {
    const group = presets.filter((p) => p.type === presetType);
    if (!group.length) continue;
    lines.push("", `## ${TYPE_LABELS[presetType]} (${group.length})`);
    for (const p of group) {
      const chain = await inheritanceChain({ ...p, source: "user" }, userPresets);
      const changes = changedKeys(p.data, resolveSettings(chain.slice(1))).length;
      lines.push(
        `- ${p.name} · based on ${p.data.inherits || "nothing"} · ${changes} changed setting${changes === 1 ? "" : "s"} · updated ${formatDate(p.updated)}`,
      );
    }
  }
  lines.push("", "Read one with read_bambu_preset to see its changes and its resolved settings.");
  return lines.join("\n");
}

async function listSystemPresets(type, query, printer, limit) {
  const candidates = [...(await systemIndex())].filter(
    ([name, entry]) => (type === "all" || entry.type === type) && (!query || matchesWords(name, query)),
  );
  const matches = [];
  for (const [name, entry] of candidates) {
    if (matches.length >= limit) break;
    const data = await readProfile(entry.path).catch(() => undefined);
    // Profiles that are not instantiated are templates that cannot be selected in Bambu Studio.
    if (!data || data.instantiation !== "true") continue;
    const compatible = [].concat(data.compatible_printers ?? []);
    if (printer && !compatible.some((p) => matchesWords(p, printer)) && !matchesWords(name, printer)) continue;
    matches.push(`- ${name} (${TYPE_LABELS[entry.type]}, ${entry.vendor})`);
  }
  if (!matches.length) return `No selectable system preset found for "${query ?? ""}"${printer ? ` on ${printer}` : ""}.`;
  return `# System presets${query ? ` matching "${query}"` : ""}${printer ? ` for ${printer}` : ""} (first ${matches.length})\n\n${matches.join("\n")}`;
}

async function describePreset(name, type, settingPatterns, full) {
  const userPresets = await loadUserPresets(await loadConfig());
  const preset = await findPreset(name, type, userPresets);
  const chain = await inheritanceChain(preset, userPresets);
  const settings = resolveSettings(chain);
  const own = chain[0].data;
  const lines = [`# ${preset.name} (${preset.source} ${TYPE_LABELS[preset.type]} preset)`];
  lines.push(`File: ${preset.path}`);
  if (preset.updated) lines.push(`Updated: ${formatDate(preset.updated)}`);
  lines.push(`Inheritance: ${chain.map((link) => `${link.name}${link.source === "system" ? "" : ` (${link.source})`}`).join(" → ")}`);
  if (preset.type === "filament" && settings.filament_id) lines.push(`Filament id: ${settings.filament_id}`);

  if (preset.source === "user" && chain.length > 1) {
    const parent = resolveSettings(chain.slice(1));
    const keys = changedKeys(own, parent);
    lines.push("", `## Your changes compared with ${chain[1].name} (${keys.length})`, "");
    lines.push("| Setting | Yours | Parent |", "| --- | --- | --- |");
    for (const key of keys) {
      lines.push(`| ${key} | ${formatSetting(key, own[key], 120)} | ${formatSetting(key, parent[key] ?? "(not set)", 120)} |`);
    }
  }

  const keys = full
    ? Object.keys(settings).sort()
    : settingPatterns?.length
      ? pickSettings(settings, settingPatterns)
      : KEY_SETTINGS[preset.type].filter((key) => key in settings);
  const heading = full ? "All resolved settings" : settingPatterns?.length ? "Requested settings" : "Key settings";
  lines.push("", `## ${heading} (${keys.length})`, "");
  if (!keys.length) lines.push(`No setting matches ${settingPatterns.join(", ")}.`);
  for (const key of keys) lines.push(`- ${key}: ${formatSetting(key, settings[key], settingPatterns?.length ? 4000 : MAX_VALUE_CHARS)}`);
  if (!full) lines.push("", "Pass settings (names or parts of names, e.g. 'temperature') or full=true for more.");
  return lines.join("\n");
}

async function listProjects(folder, limit) {
  if (folder && isNetworkPath(folder)) throw new Error("Network folders are not scanned. Pass a local folder or a mapped drive.");
  const paths = folder ? await findProjectFiles(resolve(folder)) : recentProjects(await loadConfig());
  if (!paths.length) return folder ? `No .3mf project found in ${folder}.` : "Bambu Studio has no recent project.";
  if (folder) {
    const withTimes = await Promise.all(paths.map(async (path) => ({ path, mtime: (await stat(path)).mtime })));
    paths.splice(0, paths.length, ...withTimes.sort((a, b) => b.mtime - a.mtime).map((p) => p.path));
  }
  const shown = paths.slice(0, limit);
  const summaries = [];
  for (const [i, path] of shown.entries()) summaries.push(`${i + 1}. ${await projectSummary(path)}`);
  const source = folder ? `.3mf projects in ${folder}, newest first` : "Recent Bambu Studio projects, most recent first";
  const more = paths.length > shown.length ? `\n\n(${paths.length - shown.length} more not shown; raise limit.)` : "";
  return `# ${source} (${shown.length} of ${paths.length})\n\n${summaries.join("\n\n")}${more}\n\nRead one with read_bambu_project.`;
}

function describeProjectSetup(s) {
  const lines = ["", "## Print setup saved in the project"];
  const nozzle = formatValue(s.nozzle_diameter ?? "?");
  lines.push(`- Printer: ${s.printer_settings_id ?? "?"} (${s.printer_model ?? "?"}, ${nozzle} mm nozzle) · plate: ${s.curr_bed_type ?? "?"}`);
  const infill = `${s.sparse_infill_density ?? "?"} ${s.sparse_infill_pattern ?? ""}`.trim();
  const support = s.enable_support === "1" ? `supports on (${s.support_type ?? "?"})` : "supports off";
  lines.push(
    `- Process: ${s.print_settings_id ?? "?"} · layer ${s.layer_height ?? "?"} mm · ${s.wall_loops ?? "?"} walls · ` +
      `${infill} infill · ${support} · brim ${s.brim_type ?? "?"} · seam ${s.seam_position ?? "?"}`,
  );
  const names = [].concat(s.filament_settings_id ?? []);
  names.forEach((name, i) => {
    const pick = (key) => [].concat(s[key] ?? [])[i];
    const temp = pick("nozzle_temperature");
    lines.push(`- Filament ${i + 1}: ${name} · ${pick("filament_type") ?? "?"} · ${pick("filament_colour") ?? "?"}${temp ? ` · nozzle ${temp} °C` : ""}`);
  });

  // Order: process, then one entry per filament, then the printer.
  const changed = [].concat(s.different_settings_to_system ?? []);
  const groups = [].concat(s.inherits_group ?? []);
  const labels = ["process", ...names.map((_, i) => `filament ${i + 1}`), "printer"];
  const changeLines = changed
    .map((keys, i) => ({ keys: keys.split(";").filter(Boolean), label: labels[i] ?? `group ${i + 1}`, base: groups[i] }))
    .filter((group) => group.keys.length)
    .map((group) => `- ${group.label}${group.base ? ` (from ${group.base})` : ""}: ${group.keys.join(", ")}`);
  if (changeLines.length) lines.push("", "## Settings changed from the system presets", ...changeLines);
  return lines;
}

// ["A", "B", "A"] -> ["2× A", "B"], in order of first appearance.
function countRepeats(items) {
  const counts = new Map();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].map(([item, count]) => (count > 1 ? `${count}× ${item}` : item));
}

function describeObject(object) {
  const overrides = Object.entries(object).filter(([key]) => !OBJECT_KEYS.has(key));
  const parts = object.parts.map((part) => {
    const partOverrides = Object.entries(part).filter(([key]) => !PART_KEYS.has(key));
    const extra = partOverrides.length ? ` [${partOverrides.map(([k, v]) => `${k}=${formatValue(v, 60)}`).join(", ")}]` : "";
    const kind = part.subtype && part.subtype !== "normal_part" ? ` (${part.subtype.replace(/_/g, " ")})` : "";
    return `${part.name ?? "part"}${kind}${part.extruder ? ` filament ${part.extruder}` : ""}${extra}`;
  });
  return (
    `${object.name ?? `object ${object.id}`}${object.extruder ? ` · filament ${object.extruder}` : ""}` +
    (overrides.length ? ` · own settings: ${overrides.map(([k, v]) => `${k}=${formatValue(v, 60)}`).join(", ")}` : "") +
    (parts.length > 1 || parts.some((p) => p.includes("[")) ? `\n  parts: ${parts.join("; ")}` : "")
  );
}

function describeProjectPlates(project) {
  const { objects, plates } = project.model;
  const lines = [];
  const slices = new Map(project.slices.map((p) => [p.index, p]));
  if (plates.length) lines.push("", `## Plates (${plates.length})`);
  for (const plate of plates) {
    const names = plate.objectIds.map((id) => objects.get(id)?.name ?? `object ${id}`);
    const title = plate.plater_name ? `"${plate.plater_name}" · ` : "";
    const content = countRepeats(names).join(", ") || "none";
    lines.push(`${plate.plater_id}. ${title}${names.length} object${names.length === 1 ? "" : "s"}: ${content}`);
    const slice = slices.get(plate.plater_id);
    if (slice?.prediction) lines.push(`   Sliced: ${formatDuration(Number(slice.prediction))}, ${slice.weight} g${slice.support_used === "true" ? ", with supports" : ""}`);
    for (const f of slice?.filaments ?? []) lines.push(`   Filament ${f.id}: ${f.type} ${f.color} · ${f.used_m} m · ${f.used_g} g`);
    if (slice?.warnings?.length) lines.push(`   Slicer warnings: ${slice.warnings.join(", ")}`);
  }
  if (project.slices.length && !project.slices.some((p) => p.prediction)) {
    lines.push("", "Not sliced in this file: print time and weight are only saved in sliced projects (.gcode.3mf).");
  }

  if (objects.size) lines.push("", `## Objects (${objects.size})`);
  for (const line of countRepeats([...objects.values()].map(describeObject))) lines.push(`- ${line}`);
  return lines;
}

async function describeProject(ref, settingPatterns, includeThumbnails) {
  const path = await resolveProjectPath(ref);
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error(`The project file ${path} no longer exists.`);
  }
  const project = await readProject(path);
  const meta = project.metadata;
  const s = project.settings ?? {};
  const lines = [`# ${meta.Title || basename(path, ".3mf")}`, `File: ${path} · ${formatSize(info.size)} · modified ${formatDate(info.mtime)}`];
  if (meta.Application) lines.push(`Saved with ${meta.Application}${meta.CreationDate ? ` · created ${meta.CreationDate}` : ""}`);
  const credits = [
    meta.Designer && `designer ${meta.Designer}`,
    meta.License && `license ${meta.License}`,
    meta.DesignModelId && `MakerWorld model ${meta.DesignModelId}`,
    meta.ProfileTitle && `print profile "${meta.ProfileTitle}"`,
  ].filter(Boolean);
  if (credits.length) lines.push(`From MakerWorld: ${credits.join(" · ")}`);
  const description = stripHtml(meta.ProfileDescription || meta.Description || "");
  if (description) lines.push(`Description: ${description.length > 500 ? `${description.slice(0, 500)}…` : description}`);

  if (project.settings) lines.push(...describeProjectSetup(s));
  lines.push(...describeProjectPlates(project));

  if (settingPatterns?.length && project.settings) {
    const keys = pickSettings(s, settingPatterns);
    lines.push("", `## Requested project settings (${keys.length})`);
    if (!keys.length) lines.push(`No setting matches ${settingPatterns.join(", ")}.`);
    for (const key of keys) lines.push(`- ${key}: ${formatSetting(key, s[key], 4000)}`);
  } else if (project.settings) {
    lines.push("", "Pass settings (names or parts of names, e.g. 'speed') to read any of the project's settings.");
  }

  const content = [{ type: "text", text: lines.join("\n") }];
  if (includeThumbnails) {
    const images = await withZip(path, async (zip) => {
      const buffers = [];
      for (const name of project.thumbnails.slice(0, 6)) buffers.push(await zip.readBuffer(name));
      return buffers;
    });
    for (const image of images) content.push({ type: "image", data: image.toString("base64"), mimeType: "image/png" });
  }
  return content;
}

async function lookupErrorCode(query, language, limit) {
  const code = normalizeErrorCode(query);
  const kind = code?.length === 16 ? "device_hms" : "device_error";
  const files = await hmsMessageFiles();
  if (!files.length) throw new Error("No HMS data found in Bambu Studio's data folder. Connect a printer in Bambu Studio once.");
  const languages = new Set(files.map((f) => f.language));
  const lang = languages.has(language) ? language : "en";
  const models = await printerModelsBySerialPrefix();

  const results = new Map(); // code + text -> printers
  for (const file of files.filter((f) => f.language === lang)) {
    let data;
    try {
      data = (await readJson(file.path)).data ?? {};
    } catch {
      continue;
    }
    const printer = models.get(file.device) ?? `printer ${file.device}`;
    for (const listKind of code ? [kind] : ["device_hms", "device_error"]) {
      for (const entry of Object.values(data[listKind] ?? {}).find(Array.isArray) ?? []) {
        const ecode = String(entry.ecode).toUpperCase();
        if (code ? ecode !== code : !matchesWords(entry.intro ?? "", query)) continue;
        const key = `${ecode}\n${entry.intro}`;
        if (!results.has(key)) results.set(key, { ecode, intro: entry.intro, printers: new Set() });
        results.get(key).printers.add(printer);
      }
    }
  }

  const label = code ? dashed(code) : `"${query}"`;
  if (!results.size) {
    return (
      `No ${code ? "error code" : "message"} ${label} in Bambu Studio's offline HMS data (${lang}). ` +
      `Search the wiki with search_bambu_wiki${code ? ` for "${dashed(code)}"` : ""}.`
    );
  }
  const shown = [...results.values()].slice(0, limit);
  const lines = [`# ${code ? `Error ${label}` : `HMS messages matching ${label}`} (offline data from Bambu Studio, ${lang})`, ""];
  for (const r of shown) lines.push(`- ${dashed(r.ecode)} · ${[...r.printers].join(", ")}\n  ${r.intro}`);
  if (results.size > shown.length) lines.push("", `(${results.size - shown.length} more; raise limit or refine the words.)`);
  lines.push(
    "",
    "This is the message the printer shows. For causes and fixes, search the wiki with search_bambu_wiki using the dashed code.",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Registration

const LOCAL_READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const text = (body) => ({ content: [{ type: "text", text: body }] });
const presetType = z.enum(["filament", "process", "printer", "all"]).default("all");
// Bambu Studio calls printer presets "machine" presets.
const internalType = (type) => (type === "printer" ? "machine" : type);
const settingList = z
  .array(z.string().trim().min(2).max(80))
  .max(30)
  .optional()
  .describe("Setting names or parts of names to show, e.g. ['nozzle_temperature', 'speed']");

export const STUDIO_INSTRUCTIONS =
  " The bambu_studio tools read the user's own Bambu Studio installation on this computer (read-only): " +
  "get_bambu_studio_setup for their printers, AMS and current selection; list_bambu_presets and read_bambu_preset " +
  "for their filament, process and printer presets; list_bambu_projects and read_bambu_project for their .3mf " +
  "projects; lookup_bambu_error_code for an HMS or print error message. Use them when the user talks about " +
  "\"my\" printer, profiles, filaments, settings or projects, and combine them with the wiki for fixes.";

export function registerStudioTools(server) {
  server.registerTool(
    "get_bambu_studio_setup",
    {
      title: "Bambu Studio setup",
      description:
        "Overview of the user's Bambu Studio installation: version, current printer, process and filament " +
        "selection with colors, printers and nozzles, linked printer with its AMS slots and flow-rate " +
        "calibrations, number of user presets and the recent projects. Start here for any question about the " +
        "user's own printer, profiles or projects.",
      inputSchema: {},
      annotations: LOCAL_READ_ONLY,
    },
    async () => text(await describeSetup()),
  );

  server.registerTool(
    "list_bambu_presets",
    {
      title: "List Bambu Studio presets",
      description:
        "List presets: by default the user's own filament, process and printer presets, with the preset each " +
        "is based on, the number of changed settings and the update date. With source 'system', search Bambu " +
        "Studio's built-in profiles (thousands of them: give a query, and optionally a printer).",
      inputSchema: {
        type: presetType.describe("Preset type: 'filament', 'process' (print settings), 'printer' or 'all'"),
        source: z.enum(["user", "system"]).default("user").describe("'user' (the user's presets) or 'system' (built-in)"),
        query: z.string().trim().min(1).max(100).optional().describe("Words that must appear in the name, e.g. 'PETG HF'"),
        printer: z.string().trim().min(1).max(100).optional().describe("System presets only: compatible printer, e.g. 'A1 0.4'"),
        limit: z.number().int().min(1).max(200).default(50).describe("Maximum system presets to return"),
      },
      annotations: LOCAL_READ_ONLY,
    },
    async ({ type, source, query, printer, limit }) => {
      if (source === "system" && !query && !printer) {
        throw new Error("Give a query (e.g. 'PLA Matte') or a printer to search the system presets.");
      }
      const kind = internalType(type);
      return text(source === "user" ? await listUserPresets(kind, query) : await listSystemPresets(kind, query, printer, limit));
    },
  );

  server.registerTool(
    "read_bambu_preset",
    {
      title: "Read a Bambu Studio preset",
      description:
        "Read a filament, process or printer preset by name: its file, inheritance chain, the settings the " +
        "user changed compared with the parent preset (side by side), and its key resolved settings. Pass " +
        "settings to read specific values, or full=true for every resolved setting.",
      inputSchema: {
        name: z.string().trim().min(1).max(200).describe("Preset name, exact or a few words of it, e.g. 'eSUN PLA+ Black'"),
        type: presetType.describe("Narrow the search to 'filament', 'process' or 'printer'"),
        settings: settingList,
        full: z.boolean().default(false).describe("Return every resolved setting (long)"),
      },
      annotations: LOCAL_READ_ONLY,
    },
    async ({ name, type, settings, full }) =>
      text(await describePreset(name, type === "all" ? undefined : internalType(type), settings, full)),
  );

  server.registerTool(
    "list_bambu_projects",
    {
      title: "List Bambu Studio projects",
      description:
        "List the user's .3mf projects with title, printer and process, filaments, plate count and whether " +
        "they are sliced. By default the recent projects of Bambu Studio; pass folder to scan a folder instead.",
      inputSchema: {
        folder: z.string().trim().min(1).max(500).optional().describe("Folder to scan for .3mf files (4 levels deep)"),
        limit: z.number().int().min(1).max(100).default(20).describe("Maximum projects to describe"),
      },
      annotations: LOCAL_READ_ONLY,
    },
    async ({ folder, limit }) => text(await listProjects(folder, limit)),
  );

  server.registerTool(
    "read_bambu_project",
    {
      title: "Read a Bambu Studio project",
      description:
        "Read a .3mf project: title and MakerWorld credits, saved printer, process and filament presets, the " +
        "settings changed from the system presets, plates with their objects, per-object settings, and for " +
        "sliced projects the print time, weight and filament used. Pass a recent-project number, a few words " +
        "of its file name, or a full path.",
      inputSchema: {
        project: z.string().trim().min(1).max(500).describe("Recent-project number (1 = most recent), file-name words or a .3mf path"),
        settings: settingList,
        include_thumbnails: z.boolean().default(false).describe("Also return the plate preview images"),
      },
      annotations: LOCAL_READ_ONLY,
    },
    async ({ project, settings, include_thumbnails }) => ({ content: await describeProject(project, settings, include_thumbnails) }),
  );

  server.registerTool(
    "lookup_bambu_error_code",
    {
      title: "Look up a Bambu Lab error code offline",
      description:
        "Look up an HMS code (0300-0100-0001-0001) or a print error code (0700-8012) in the HMS data Bambu " +
        "Studio keeps on this computer, and return the printer's message for each printer model. Words instead " +
        "of a code search the messages (e.g. 'nozzle temperature'). Then use search_bambu_wiki for the fix.",
      inputSchema: {
        code: z.string().trim().min(2).max(120).describe("Error code in any format (dashes, underscores, HMS_ prefix) or words"),
        language: z.string().trim().toLowerCase().max(10).default("en").describe("Message language: 'en', 'fr', 'de', 'zh-cn'..."),
        limit: z.number().int().min(1).max(50).default(15).describe("Maximum messages to return"),
      },
      annotations: LOCAL_READ_ONLY,
    },
    async ({ code, language, limit }) => text(await lookupErrorCode(code, language, limit)),
  );
}
