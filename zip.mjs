// Read-only ZIP reader for .3mf projects: it reads the central directory, then only the entries asked for,
// so a 100 MB project costs a few small reads.

import { open } from "node:fs/promises";
import { constants, inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const MAX_EOCD_SIZE = 22 + 0xffff; // fixed record plus the longest archive comment
const STORED = 0;
const DEFLATED = 8;
const U32_MAX = 0xffffffff;

async function readAt(file, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

async function findCentralDirectory(file, size) {
  const tailStart = Math.max(0, size - MAX_EOCD_SIZE);
  const tail = await readAt(file, tailStart, size - tailStart);
  const eocd = tail.lastIndexOf(EOCD_SIGNATURE);
  if (eocd < 0) throw new Error("not a ZIP archive (a .3mf project is one)");

  const count = tail.readUInt16LE(eocd + 10);
  const length = tail.readUInt32LE(eocd + 12);
  const offset = tail.readUInt32LE(eocd + 16);
  if (offset !== U32_MAX && count !== 0xffff) return { count, length, offset };

  const locator = eocd - 20;
  if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) {
    throw new Error("damaged ZIP64 archive");
  }
  const record = await readAt(file, Number(tail.readBigUInt64LE(locator + 8)), 56);
  return {
    count: Number(record.readBigUInt64LE(32)),
    length: Number(record.readBigUInt64LE(40)),
    offset: Number(record.readBigUInt64LE(48)),
  };
}

// Sizes and offsets too large for 32 bits move to the ZIP64 extra field, in this order.
function applyZip64Extra(entry, directory, start, end) {
  for (let pos = start; pos + 4 <= end; pos += 4 + directory.readUInt16LE(pos + 2)) {
    if (directory.readUInt16LE(pos) !== 0x0001) continue;
    let field = pos + 4;
    for (const key of ["size", "compressedSize", "localOffset"]) {
      if (entry[key] !== U32_MAX) continue;
      entry[key] = Number(directory.readBigUInt64LE(field));
      field += 8;
    }
  }
}

function parseCentralDirectory(directory, count) {
  const entries = new Map();
  let pos = 0;
  for (let i = 0; i < count && directory.readUInt32LE(pos) === CENTRAL_ENTRY_SIGNATURE; i++) {
    const nameLength = directory.readUInt16LE(pos + 28);
    const extraLength = directory.readUInt16LE(pos + 30);
    const commentLength = directory.readUInt16LE(pos + 32);
    const nameStart = pos + 46;
    const entry = {
      name: directory.toString("utf8", nameStart, nameStart + nameLength),
      method: directory.readUInt16LE(pos + 10),
      compressedSize: directory.readUInt32LE(pos + 20),
      size: directory.readUInt32LE(pos + 24),
      localOffset: directory.readUInt32LE(pos + 42),
    };
    applyZip64Extra(entry, directory, nameStart + nameLength, nameStart + nameLength + extraLength);
    entries.set(entry.name, entry);
    pos = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

// With maxBytes, a large entry is only partly inflated: enough for the metadata at the top of an XML file.
async function readEntry(file, entry, maxBytes = Infinity) {
  const header = await readAt(file, entry.localOffset, 30);
  if (header.length < 30 || header.readUInt32LE(0) !== LOCAL_HEADER_SIGNATURE) {
    throw new Error(`damaged ZIP entry ${entry.name}`);
  }
  const dataStart = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  const partial = entry.size > maxBytes;

  if (entry.method === STORED) return readAt(file, dataStart, Math.min(entry.size, maxBytes));
  if (entry.method !== DEFLATED) throw new Error(`unsupported compression in ZIP entry ${entry.name}`);

  const compressed = await readAt(file, dataStart, partial ? Math.min(entry.compressedSize, maxBytes) : entry.compressedSize);
  // Z_SYNC_FLUSH accepts a cut deflate stream and returns what it decoded so far.
  const data = inflateRawSync(compressed, partial ? { finishFlush: constants.Z_SYNC_FLUSH } : {});
  return partial ? data.subarray(0, maxBytes) : data;
}

/** Opens the ZIP at `path`, passes a reader to `use`, and closes the file whatever happens. */
export async function withZip(path, use) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const { count, length, offset } = await findCentralDirectory(file, size);
    const entries = parseCentralDirectory(await readAt(file, offset, length), count);
    return await use({
      names: () => [...entries.keys()],
      has: (name) => entries.has(name),
      readText: async (name, maxBytes) => {
        const entry = entries.get(name);
        return entry ? (await readEntry(file, entry, maxBytes)).toString("utf8") : undefined;
      },
      readBuffer: async (name) => {
        const entry = entries.get(name);
        return entry ? readEntry(file, entry) : undefined;
      },
    });
  } finally {
    await file.close();
  }
}
