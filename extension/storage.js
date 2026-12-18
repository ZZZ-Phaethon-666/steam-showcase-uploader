// Checks on where a file may be sent, and the one change made to a file before sending.

// Steam answers "begin" with an address on its cloud storage (Google, Amazon or Azure, by region).
// Valve publishes no list of those names, so the shape of the name is checked. Names seen in practice include
// steamcloud-sydney / steamcloud-us-west1 (Google), steamcloud-us-east (Amazon) and steamcloudsyd2 (Azure).
const GOOGLE = /^steamcloud-[a-z0-9]+(-[a-z0-9]+)*\.storage\.googleapis\.com$/;
const AMAZON = /^steamcloud-[a-z0-9]+(-[a-z0-9]+)*\.s3(\.dualstack)?\.[a-z]{2}(-[a-z]+)+-[0-9]\.amazonaws\.com$/;
const AZURE = /^steamcloud[a-z0-9]{2,20}\.blob\.core\.windows\.net$/;

// Headers Steam asks the upload to carry. Only these kinds are passed on; anything that could change who may
// read the file, copy other data or redirect is refused, whatever the storage service.
const AZURE_HEADERS = /^(authorization|content-type|content-disposition|x-ms-blob-content-disposition|x-ms-blob-type|x-ms-date|x-ms-version|x-ms-meta-[a-z0-9-]+)$/i;
const OTHER_HEADERS = /^(content-type|content-disposition|cache-control|x-goog-[a-z0-9-]+|x-amz-[a-z0-9-]+)$/i;
const NEVER = /acl|grant|copy|source|rename|redirect|tagging|storage-class|object-lock|legal-hold|encryption|security-token|user-project|public-access/i;
const BROWSER_SETS = /^(content-length|host)$/i; // the browser fills these in itself

export function storageKind(hostname) {
  if (GOOGLE.test(hostname)) return 'google';
  if (AMAZON.test(hostname)) return 'amazon';
  if (AZURE.test(hostname)) return 'azure';
  return null;
}

// Turns Steam's "begin" answer into a request the panel may send, or throws if anything looks wrong.
export function buildUpload(begin) {
  if (!begin || begin.https !== true) throw new Error('upload address is not https');
  if (typeof begin.host !== 'string' || typeof begin.path !== 'string' || !begin.path.startsWith('/')) throw new Error('upload address is malformed');
  const url = new URL('https://' + begin.host + begin.path);
  if (url.host !== begin.host || url.username || url.password || url.port) throw new Error('upload address is malformed');
  const kind = storageKind(url.hostname);
  if (!kind) throw new Error('upload address is not Steam storage: ' + url.hostname);
  const headers = {};
  for (const pair of begin.headers || []) {
    const [name, value] = pair;
    if (typeof name !== 'string' || typeof value !== 'string' || /[\r\n]/.test(name + value)) throw new Error('bad header');
    if (BROWSER_SETS.test(name)) continue;
    const allowed = kind === 'azure' ? AZURE_HEADERS.test(name) : OTHER_HEADERS.test(name) && !NEVER.test(name);
    if (!allowed) throw new Error('unexpected header: ' + name);
    headers[name] = value;
  }
  return { url: url.toString(), headers };
}

// Steam's image server shrinks showcase images to a 150x150 box with black bars. When the very last byte of a
// GIF or PNG is changed, that server can no longer read the file and sends the original instead; browsers still
// show the image normally (they ignore that byte). This is the trick showcase profiles use.
// Returns a copy; the original bytes are left alone.
export function preventResize(bytes, type) {
  const out = new Uint8Array(bytes);
  const last = out.length - 1;
  if (last < 0) return { bytes: out, changed: false };
  const expected = type === 'gif' ? 0x3b : type === 'png' ? 0x82 : null;
  if (expected === null || out[last] !== expected) return { bytes: out, changed: false };
  out[last] = 0x21;
  return { bytes: out, changed: true };
}

// Works out the real type from the first bytes, not from the file name.
export function sniffType(bytes) {
  const b = bytes;
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  return null;
}

export async function sha1Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
}

export function uploadName(type) {
  const hex = [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, '0')).join('');
  return 'upload_' + hex + '.' + type;
}
