// Writes release/halfdesk-browser-<version>.zip from dist/ for the Chrome Web Store: manifest.json at the zip's root,
// without its `key` (the store gives the extension its own id). No dependencies: zlib's deflate and crc32 (Node 22+).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
delete manifest.key;

const files = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => relative(dist, join(entry.parentPath, entry.name)).split('\\').join('/'))
  .sort();

// A fixed time (1980-01-01, the first DOS date), so the same build makes the same zip.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;
const UTF8_NAMES = 0x0800;

const locals = [];
const centrals = [];
let offset = 0;
for (const name of files) {
  const data = name === 'manifest.json'
    ? Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
    : readFileSync(join(dist, name));
  const deflated = deflateRawSync(data, { level: 9 });
  const stored = deflated.length >= data.length;
  const body = stored ? data : deflated;
  const nameBytes = Buffer.from(name);
  const fields = { method: stored ? 0 : 8, crc: crc32(data), size: body.length, rawSize: data.length };

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(UTF8_NAMES, 6);
  local.writeUInt16LE(fields.method, 8);
  local.writeUInt16LE(DOS_TIME, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(fields.crc, 14);
  local.writeUInt32LE(fields.size, 18);
  local.writeUInt32LE(fields.rawSize, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  local.writeUInt16LE(0, 28);
  locals.push(local, nameBytes, body);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(UTF8_NAMES, 8);
  central.writeUInt16LE(fields.method, 10);
  central.writeUInt16LE(DOS_TIME, 12);
  central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(fields.crc, 16);
  central.writeUInt32LE(fields.size, 20);
  central.writeUInt32LE(fields.rawSize, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  // Extra field, comment, disk number, internal and external attributes stay 0.
  central.writeUInt32LE(offset, 42);
  centrals.push(central, nameBytes);

  offset += local.length + nameBytes.length + body.length;
}

const centralSize = centrals.reduce((size, part) => size + part.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);

const zipPath = join(root, 'release', `halfdesk-browser-${manifest.version}.zip`);
mkdirSync(dirname(zipPath), { recursive: true });
writeFileSync(zipPath, Buffer.concat([...locals, ...centrals, end]));
console.log(`${relative(root, zipPath)}: ${files.length} files, ${offset + centralSize + end.length} bytes`);
