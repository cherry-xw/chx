'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const table = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes, initial = 0xffffffff) {
  let crc = initial;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return crc >>> 0;
}

/** Classic, uncompressed ZIP with bounded memory and UTF-8 names. No shell/SDK. */
function createDesktopArchive(source, destination) {
  source = fs.realpathSync(source);
  destination = path.join(fs.realpathSync(path.dirname(path.resolve(destination))), path.basename(destination));
  const relativeOutput = path.relative(source, destination);
  if (relativeOutput !== '..' && !relativeOutput.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeOutput)) throw new Error('Archive output must be outside its source tree');
  if (fs.existsSync(destination) || fs.existsSync(`${destination}.sha256`)) throw new Error('Archive/checksum already exists; refusing to overwrite');
  const temporary = `${destination}.partial-${crypto.randomUUID()}`;
  const fd = fs.openSync(temporary, 'wx');
  const digest = crypto.createHash('sha256'), directory = [], buffer = Buffer.alloc(1024 * 1024);
  let offset = 0, total = 0, centralBytes = 0, finalized = false;
  function write(bytes) {
    if (offset + bytes.length > 0xffffffff) throw new Error('Desktop ZIP exceeds classic ZIP limits');
    let sent = 0;
    while (sent < bytes.length) sent += fs.writeSync(fd, bytes, sent, bytes.length - sent);
    digest.update(bytes); offset += bytes.length;
  }
  function walk(relative = '') {
    for (const entry of fs.readdirSync(path.join(source, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const name = path.posix.join(relative, entry.name), filename = path.join(source, name);
      if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) throw new Error('Archive contains unsupported links or files');
      if (entry.isDirectory()) { walk(name); continue; }
      if (++total > 65535) throw new Error('Desktop ZIP has too many files');
      const size = fs.statSync(filename).size, encoded = Buffer.from(name);
      if (size > 0xffffffff || encoded.length > 65535 || name.includes('\\') || name.includes(':')) throw new Error('Unsupported ZIP file size/name');
      const localOffset = offset;
      centralBytes += encoded.length + 46;
      if (centralBytes > 16 * 1024 * 1024) throw new Error('Desktop ZIP directory exceeds memory budget');
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0808, 6);
      header.writeUInt16LE(33, 12); header.writeUInt16LE(encoded.length, 26); // 1980-01-01, stable timestamps.
      write(header); write(encoded);
      const input = fs.openSync(filename, 'r');
      let crc = 0xffffffff, length = 0;
      try {
        for (;;) {
          const count = fs.readSync(input, buffer, 0, buffer.length, null);
          if (!count) break;
          const chunk = buffer.subarray(0, count); crc = crc32(chunk, crc); length += count; write(chunk);
        }
      } finally { fs.closeSync(input); }
      if (length !== size) throw new Error('Archive input changed while reading');
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(size, 8); descriptor.writeUInt32LE(size, 12); write(descriptor);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0808, 8);
      central.writeUInt16LE(33, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(size, 20); central.writeUInt32LE(size, 24);
      central.writeUInt16LE(encoded.length, 28); central.writeUInt32LE(localOffset, 42);
      directory.push(central, encoded);
    }
  }
  try {
    walk();
    const start = offset;
    for (const bytes of directory) write(bytes);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(total, 8); end.writeUInt16LE(total, 10);
    end.writeUInt32LE(offset - start, 12); end.writeUInt32LE(start, 16); write(end);
    fs.fsyncSync(fd); fs.closeSync(fd); finalized = true;
    if (fs.existsSync(destination)) throw new Error('Archive output appeared during build');
    fs.renameSync(temporary, destination);
    const checksum = digest.digest('hex');
    fs.writeFileSync(`${destination}.sha256`, `${checksum}  ${path.basename(destination)}\n`, { flag: 'wx' });
    return { destination, sha256: checksum, files: total };
  } finally {
    if (!finalized) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

module.exports = { createDesktopArchive, crc32 };
