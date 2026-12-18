// Offline tests: node test/run.mjs
// steam.js is exercised against a fake Steam connection that decodes every frame with its own,
// separately written protobuf reader, so the encoder and the decoder are checked against each other.
import assert from 'node:assert/strict';
import { steamCall } from '../extension/steam.js';
import { buildUpload, preventResize, sniffType, sha1Hex, uploadName, storageKind } from '../extension/storage.js';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('ok  ', name); };

// ---------- an independent protobuf reader/writer for the fake server ----------
function readFields(buf) {
  const fields = {};
  let p = 0;
  const vi = () => { let n = 0n, s = 0n; for (;;) { const b = buf[p++]; n |= BigInt(b & 127) << s; if (b < 128) return n; s += 7n; } };
  while (p < buf.length) {
    const tag = Number(vi()), no = tag >> 3, w = tag & 7;
    let v;
    if (w === 0) v = vi();
    else if (w === 1) { v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(buf[p + i]); p += 8; }
    else if (w === 2) { const len = Number(vi()); v = buf.subarray(p, p + len); p += len; }
    else throw new Error('wire ' + w);
    (fields[no] ||= []).push(v);
  }
  return fields;
}
const str = v => new TextDecoder().decode(v);
function writeFields(list) {
  const out = [];
  const vi = n => { n = BigInt(n); while (n > 127n) { out.push(Number(n & 127n) | 128); n >>= 7n; } out.push(Number(n)); };
  for (const [no, w, v] of list) {
    vi(no * 8 + w);
    if (w === 0) vi(v);
    else if (w === 1) { let n = BigInt(v); for (let i = 0; i < 8; i++) { out.push(Number(n & 255n)); n >>= 8n; } }
    else { const b = typeof v === 'string' ? new TextEncoder().encode(v) : v; vi(b.length); out.push(...b); }
  }
  return Uint8Array.from(out);
}
function frame(emsg, head, body) {
  const f = new Uint8Array(8 + head.length + body.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, (emsg | 0x80000000) >>> 0, true);
  dv.setUint32(4, head.length, true);
  f.set(head, 8); f.set(body, 8 + head.length);
  return f;
}
async function gzip(bytes) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()); }

// ---------- fake page ----------
const sent = [];
let reply = null; // (request) => frames to send back
class FakeSocket {
  constructor() { this.readyState = 1; this.listeners = new Set(); }
  addEventListener(type, fn) { if (type === 'message') this.listeners.add(fn); }
  removeEventListener(type, fn) { this.listeners.delete(fn); }
  send(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    const emsg = (dv.getUint32(0, true) & ~0x80000000) >>> 0;
    const headLen = dv.getUint32(4, true);
    const head = readFields(bytes.subarray(8, 8 + headLen));
    const body = readFields(bytes.subarray(8 + headLen));
    const req = { emsg, head, body, jobId: head[10]?.[0] };
    sent.push(req);
    setTimeout(async () => {
      for (const f of await reply(req)) {
        const data = f.buffer.slice(f.byteOffset, f.byteOffset + f.length);
        for (const fn of [...this.listeners]) fn({ isTrusted: f.untrusted ? false : true, data });
      }
    }, 5);
  }
}
globalThis.WebSocket = FakeSocket;
const socket = new FakeSocket();
globalThis.g_FriendsUIApp = { m_CMInterface: { BIsConnected: () => true, m_bLoggedOn: true, m_Socket: socket, m_steamid: { ConvertTo64BitString: () => '76561190000000001' }, m_Session: { m_nSessionID: 1234 } } };

const replyHead = (jobId, eresult = 1) => writeFields([[11, 1, jobId], [13, 0, eresult]]);
const SHA = 'a'.repeat(40), NAME = 'upload_0123456789abcdef.gif';

// ---------- steam.js ----------
await test('status reports ready', async () => {
  assert.deepEqual(await steamCall('status', {}), { ready: true });
});

await test('begin: request fields and decoded reply', async () => {
  reply = req => [frame(147, replyHead(req.jobId), writeFields([[3, 2, 'steamcloud-sydney.storage.googleapis.com'], [4, 2, '/ugc/abc?sig=1'], [5, 0, 1], [6, 2, writeFields([[1, 2, 'Content-Type'], [2, 2, 'image/gif']])]]))];
  const r = await steamCall('begin', { size: 1000, sha: SHA, name: NAME });
  const req = sent.at(-1);
  assert.equal(req.emsg, 151);
  assert.equal(str(req.head[12][0]), 'Cloud.BeginHTTPUpload#1');
  assert.equal(req.head[1][0], 76561190000000001n);
  assert.equal(req.head[2][0], 1234n);
  assert.equal(req.body[1][0], 767n);
  assert.equal(req.body[2][0], 1000n);
  assert.equal(str(req.body[3][0]), NAME);
  assert.equal(str(req.body[4][0]), SHA);
  assert.equal(req.body[5][0], 0n);
  assert.deepEqual(r, { eresult: 1, https: true, host: 'steamcloud-sydney.storage.googleapis.com', path: '/ugc/abc?sig=1', headers: [['Content-Type', 'image/gif']] });
});

await test('reply inside a gzip Multi message is found', async () => {
  reply = async req => {
    const inner = frame(147, replyHead(req.jobId), writeFields([[1, 0, 1]]));
    const packed = new Uint8Array(4 + inner.length);
    new DataView(packed.buffer).setUint32(0, inner.length, true);
    packed.set(inner, 4);
    return [frame(1, new Uint8Array(0), writeFields([[1, 0, packed.length], [2, 2, await gzip(packed)]]))];
  };
  const r = await steamCall('commit', { sha: SHA, name: NAME, ok: true });
  const req = sent.at(-1);
  assert.equal(str(req.head[12][0]), 'Cloud.CommitHTTPUpload#1');
  assert.equal(req.body[1][0], 1n);
  assert.equal(req.body[2][0], 767n);
  assert.deepEqual(r, { eresult: 1, committed: true });
});

await test('replies for other jobs and untrusted events are ignored', async () => {
  reply = req => {
    const fakeOther = frame(147, replyHead(999n), writeFields([[1, 0, 0]]));
    const forged = frame(147, replyHead(req.jobId, 2), writeFields([[1, 0, 0]])); forged.untrusted = true;
    const real = frame(147, replyHead(req.jobId), writeFields([[1, 0, 1]]));
    return [fakeOther, forged, real];
  };
  const r = await steamCall('commit', { sha: SHA, name: NAME, ok: false });
  assert.equal(sent.at(-1).body[1][0], 0n);
  assert.deepEqual(r, { eresult: 1, committed: true });
});

await test('publish: Spacewar workshop item with title and visibility', async () => {
  reply = req => [frame(7312, replyHead(req.jobId), writeFields([[1, 0, 1], [2, 1, 3858156157n]]))];
  const r = await steamCall('publish', { name: NAME, title: '薇薇安 · 1-1', visibility: 2 });
  const req = sent.at(-1);
  assert.equal(req.emsg, 7311);
  assert.equal(req.body[1][0], 767n);
  assert.equal(str(req.body[2][0]), NAME);
  assert.equal(str(req.body[3][0]), NAME);
  assert.equal(req.body[4][0], 480n);
  assert.equal(str(req.body[5][0]), '薇薇安 · 1-1');
  assert.equal(req.body[9][0], 0n);
  assert.equal(req.body[10][0], 2n);
  assert.equal(req.body[11][0], 0n);
  assert.deepEqual(r, { eresult: 1, id: '3858156157', needsAgreement: false });
});

await test('publish: legal agreement flag is reported', async () => {
  reply = req => [frame(7312, replyHead(req.jobId), writeFields([[1, 0, 2], [3, 0, 1]]))];
  const r = await steamCall('publish', { name: NAME, title: 'x', visibility: 0 });
  assert.equal(r.needsAgreement, true);
});

await test('requests the uploader would never make are refused before sending', async () => {
  const before = sent.length;
  assert.equal((await steamCall('begin', { size: 0, sha: SHA, name: NAME })).error, 'bad_request');
  assert.equal((await steamCall('begin', { size: 10, sha: 'x', name: NAME })).error, 'bad_request');
  assert.equal((await steamCall('begin', { size: 10, sha: SHA, name: '../evil.gif' })).error, 'bad_request');
  assert.equal((await steamCall('publish', { name: NAME, title: 'x'.repeat(129), visibility: 0 })).error, 'bad_request');
  assert.equal((await steamCall('publish', { name: NAME, title: 'x', visibility: 5 })).error, 'bad_request');
  assert.equal((await steamCall('delete', {})).error, 'unknown_op');
  assert.equal(sent.length, before);
});

await test('not ready when the chat is not logged in', async () => {
  globalThis.g_FriendsUIApp.m_CMInterface.m_bLoggedOn = false;
  assert.deepEqual(await steamCall('status', {}), { ready: false });
  assert.equal((await steamCall('commit', { sha: SHA, name: NAME, ok: true })).error, 'not_ready');
  globalThis.g_FriendsUIApp.m_CMInterface.m_bLoggedOn = true;
});

// ---------- storage.js ----------
await test('storage hosts', async () => {
  assert.equal(storageKind('steamcloud-sydney.storage.googleapis.com'), 'google');
  assert.equal(storageKind('steamcloud-us-west1.storage.googleapis.com'), 'google');
  assert.equal(storageKind('steamcloudsyd2.blob.core.windows.net'), 'azure');
  assert.equal(storageKind('steamcloud-us-east.s3.us-east-1.amazonaws.com'), 'amazon');
  assert.equal(storageKind('evil.storage.googleapis.com'), null);
  assert.equal(storageKind('steamcloud-x.storage.googleapis.com.evil.com'), null);
  assert.equal(storageKind('attackerblob.blob.core.windows.net'), null);
});

await test('buildUpload accepts Steam answers and refuses odd ones', async () => {
  const ok = buildUpload({ https: true, host: 'steamcloudsyd2.blob.core.windows.net', path: '/ugc/f?sv=1', headers: [['Content-Length', '5'], ['x-ms-blob-type', 'BlockBlob'], ['Authorization', 'SharedKey x']] });
  assert.equal(ok.url, 'https://steamcloudsyd2.blob.core.windows.net/ugc/f?sv=1');
  assert.deepEqual(ok.headers, { 'x-ms-blob-type': 'BlockBlob', Authorization: 'SharedKey x' });
  assert.throws(() => buildUpload({ https: false, host: 'steamcloudsyd2.blob.core.windows.net', path: '/a', headers: [] }));
  assert.throws(() => buildUpload({ https: true, host: 'example.com', path: '/a', headers: [] }));
  assert.throws(() => buildUpload({ https: true, host: 'steamcloud-sydney.storage.googleapis.com', path: '/a', headers: [['x-goog-acl', 'public-read']] }));
  assert.throws(() => buildUpload({ https: true, host: 'steamcloud-sydney.storage.googleapis.com', path: '/a', headers: [['x-amz-copy-source', '/b']] }));
  assert.throws(() => buildUpload({ https: true, host: 'steamcloud-sydney.storage.googleapis.com', path: '@evil.com/a', headers: [] }));
  assert.throws(() => buildUpload({ https: true, host: 'steamcloud-sydney.storage.googleapis.com:8443', path: '/a', headers: [] }));
});

await test('preventResize changes only the last byte of GIF and PNG', async () => {
  const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 0x3b]);
  const r = preventResize(gif, 'gif');
  assert.equal(r.changed, true);
  assert.equal(r.bytes.at(-1), 0x21);
  assert.deepEqual(r.bytes.subarray(0, -1), gif.subarray(0, -1));
  assert.equal(gif.at(-1), 0x3b, 'original untouched');
  assert.equal(preventResize(Uint8Array.from([1, 2, 0x82]), 'png').bytes.at(-1), 0x21);
  assert.equal(preventResize(Uint8Array.from([1, 2, 0xd9]), 'jpg').changed, false);
  assert.equal(preventResize(Uint8Array.from([1, 2, 0x21]), 'gif').changed, false);
});

await test('sniffType, sha1Hex, uploadName', async () => {
  assert.equal(sniffType(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), 'gif');
  assert.equal(sniffType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png');
  assert.equal(sniffType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(sniffType(Uint8Array.from([0x3c, 0x73, 0x76, 0x67])), null);
  assert.equal(await sha1Hex(new TextEncoder().encode('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.match(uploadName('gif'), /^upload_[0-9a-f]{16}\.gif$/);
});

await test('steamCall is self-contained (Chrome injects only its source text)', async () => {
  const vm = await import('node:vm');
  const ctx = vm.createContext({ TextEncoder, TextDecoder, BigInt, BigUint64Array, Uint8Array, DataView, Blob, Response, DecompressionStream, crypto, setTimeout, clearTimeout, Promise, Object, Map, Number, String, Error, RangeError, Array });
  const fn = vm.runInContext('(' + steamCall.toString() + ')', ctx);
  // objects from another realm have another prototype, so compare their JSON
  assert.equal(JSON.stringify(await fn('status', {})), '{"ready":false}');
  assert.equal(JSON.stringify(await fn('begin', { size: 1, sha: SHA, name: NAME })), '{"error":"not_ready"}');
});

console.log(`\n${passed} tests passed`);
