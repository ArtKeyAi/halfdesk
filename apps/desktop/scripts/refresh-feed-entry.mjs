// CI, macOS: stapling the dmg's notarization ticket changes its bytes after electron-builder wrote the update feed.
// This gives the feed's entry for that file its new sha512 and size, and removes the file's blockmap, which was made
// for the old bytes (macOS updates download the zip, so nothing reads the dmg's blockmap).
//   node refresh-feed-entry.mjs <latest-mac.yml> <file>
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [feed, file] = process.argv.slice(2);
if (!feed || !file) throw new Error('Usage: node refresh-feed-entry.mjs <latest-mac.yml> <file>');
const bytes = readFileSync(file);
const sha512 = createHash('sha512').update(bytes).digest('base64');
const name = basename(file);
const lines = readFileSync(feed, 'utf8').split('\n');

let found = false;
let inEntry = false;
let topLevel = false;
const next = lines.map((line) => {
  const url = /^\s*- url: (.+?)\s*$/.exec(line);
  if (url) {
    inEntry = url[1] === name || decodeURIComponent(url[1]) === name;
    found ||= inEntry;
    return line;
  }
  if (/^\S/.test(line)) {
    inEntry = false;
    // The feed's top-level `path` and `sha512` name one file too (the zip, normally).
    if (/^path: /.test(line)) topLevel = line.slice(6).trim() === name;
    if (topLevel && /^sha512: /.test(line)) return `sha512: ${sha512}`;
    return line;
  }
  if (inEntry && /^\s+sha512: /.test(line)) return line.replace(/sha512: .*/, `sha512: ${sha512}`);
  if (inEntry && /^\s+size: /.test(line)) return line.replace(/size: .*/, `size: ${bytes.length}`);
  return line;
});
if (!found) throw new Error(`${feed} has no entry for ${name}.`);
writeFileSync(feed, next.join('\n'));
rmSync(`${file}.blockmap`, { force: true });
console.log(`${name}: sha512 ${sha512.slice(0, 16)}…, ${bytes.length} bytes, written to ${basename(feed)}.`);
