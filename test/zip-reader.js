'use strict';
// A ZIP reader written here on purpose (the tests must not trust the writer, and Windows has no `unzip`). Shared by install.test.js and chat-pack.test.js.
const assert = require('node:assert'); const zlib = require('zlib');
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function readZip(buf) {
  let e = -1; for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  assert.ok(e >= 0, 'end-of-central-directory record');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = {};
  for (let k = 0; k < n; k++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central header');
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8');
    assert.equal(buf.readUInt32LE(off), 0x04034b50, 'local header of ' + name);
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28); const raw = buf.slice(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize);
    assert.ok(method === 0 || method === 8, name + ' method ' + method);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    assert.equal(data.length, usize, name + ' size'); assert.equal(crc32(data), crc, name + ' crc');
    out[name] = data; p += 46 + nl + xl + cl;
  }
  return out;
}
module.exports = { readZip, crc32 };
