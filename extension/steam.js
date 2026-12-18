// steamCall runs inside the Steam Chat page (https://steamcommunity.com/chat), in the page's own world,
// injected by chrome.scripting.executeScript. Chrome sends only this function's source text to the page,
// so it must be fully self-contained: it may use nothing defined outside its own body.
//
// It speaks to Steam over the connection the logged-in chat page already has open, and can do exactly
// four things: report whether that connection is ready, and the three steps of a publish:
//   begin   – Cloud.BeginHTTPUpload: ask Steam for a place to store one file
//   commit  – Cloud.CommitHTTPUpload: tell Steam the file has been stored (or that storing failed)
//   publish – ClientUCMPublishFile: publish the stored file as a Spacewar (app 480) Workshop item
// It never reads, returns or sends anything about the login itself.
//
// Message layouts follow the public protocol definitions collected by SteamDatabase/Protobufs.
export async function steamCall(op, args) {
  const PROTO_FLAG = 0x80000000;
  const EMSG_MULTI = 1;
  const EMSG_SERVICE_CALL = 151;
  const EMSG_UCM_PUBLISH = 7311;
  const EMSG_UCM_PUBLISH_REPLY = 7312;
  const CLOUD_APP = 767; // where Steam keeps the uploaded file
  const WORKSHOP_APP = 480; // Spacewar: the Workshop that profile showcases draw from
  const WORKSHOP_FILE_TYPE = 0;
  const TIMEOUT_MS = 45000;

  const T = { U: 'u', I: 'i', B: 'b', S: 's', BYTES: 'y', F64: 'f' };
  const Header = { steamid: [1, T.F64], client_sessionid: [2, T.I], jobid_source: [10, T.F64], jobid_target: [11, T.F64], target_job_name: [12, T.S], eresult: [13, T.I] };
  const Multi = { size_unzipped: [1, T.U], message_body: [2, T.BYTES] };
  const BeginRequest = { appid: [1, T.U], file_size: [2, T.U], filename: [3, T.S], file_sha: [4, T.S], is_public: [5, T.B] };
  const HeaderPair = { name: [1, T.S], value: [2, T.S] };
  const BeginReply = { url_host: [3, T.S], url_path: [4, T.S], use_https: [5, T.B], request_headers: [6, HeaderPair, true] };
  const CommitRequest = { transfer_succeeded: [1, T.B], appid: [2, T.U], file_sha: [3, T.S], filename: [4, T.S] };
  const CommitReply = { file_committed: [1, T.B] };
  const PublishRequest = { app_id: [1, T.U], file_name: [2, T.S], preview_file_name: [3, T.S], consumer_app_id: [4, T.U], title: [5, T.S], description: [6, T.S], workshop_file: [9, T.B], visibility: [10, T.I], file_type: [11, T.U] };
  const PublishReply = { eresult: [1, T.I], published_file_id: [2, T.F64], needs_workshop_legal_agreement_acceptance: [3, T.B] };

  // ----- protobuf wire format -----
  const utf8 = new TextEncoder();
  const utf8Strict = new TextDecoder('utf-8', { fatal: true });
  const wireOf = type => (type === T.F64 ? 1 : type === T.S || type === T.BYTES || typeof type === 'object' ? 2 : 0);
  const putVarint = (out, value) => {
    let n = BigInt.asUintN(64, BigInt(value));
    while (n > 127n) { out.push(Number(n & 127n) | 128); n >>= 7n; }
    out.push(Number(n));
  };
  const encode = (schema, message) => {
    const out = [];
    for (const [name, [number, type, repeated]] of Object.entries(schema)) {
      if (message[name] === undefined) continue;
      for (const value of repeated ? message[name] : [message[name]]) {
        const wire = wireOf(type);
        putVarint(out, number * 8 + wire);
        if (wire === 0) putVarint(out, type === T.B ? (value ? 1 : 0) : value);
        else if (wire === 1) { const n = BigInt.asUintN(64, BigInt(value)); for (let s = 0n; s < 64n; s += 8n) out.push(Number((n >> s) & 255n)); }
        else {
          const bytes = type === T.S ? utf8.encode(value) : type === T.BYTES ? value : encode(type, value);
          putVarint(out, bytes.length);
          for (const b of bytes) out.push(b);
        }
      }
    }
    return Uint8Array.from(out);
  };
  const decode = (schema, buf) => {
    const byNumber = new Map(Object.entries(schema).map(([name, [number, type, repeated]]) => [number, { name, type, repeated }]));
    const message = {};
    let pos = 0;
    const take = count => {
      if (count < 0 || count > buf.length - pos) throw new RangeError('message cut short');
      pos += count;
      return buf.subarray(pos - count, pos);
    };
    const varint = () => {
      let n = 0n;
      for (let shift = 0n; shift < 70n; shift += 7n) { const b = take(1)[0]; n |= BigInt(b & 127) << shift; if (b < 128) return n; }
      throw new RangeError('number too long');
    };
    const littleEndian = bytes => bytes.reduceRight((n, b) => (n << 8n) | BigInt(b), 0n);
    while (pos < buf.length) {
      const tag = varint();
      if (tag > 0xffffffffn || tag >> 3n === 0n) throw new RangeError('bad field number');
      const wire = Number(tag & 7n), field = byNumber.get(Number(tag >> 3n));
      let raw;
      if (wire === 0) raw = varint();
      else if (wire === 1) raw = littleEndian(take(8));
      else if (wire === 5) raw = littleEndian(take(4));
      else if (wire === 2) raw = take(Number(varint()));
      else throw new RangeError('unsupported wire type ' + wire);
      if (!field) continue;
      let value;
      if (wire === 2) {
        if (field.type === T.S) value = utf8Strict.decode(raw);
        else if (field.type === T.BYTES) value = raw;
        else if (typeof field.type === 'object') value = decode(field.type, raw);
        else continue;
      } else if (field.type === T.B) value = raw !== 0n;
      else if (field.type === T.F64) value = raw.toString(); // 64-bit ids stay decimal text
      else if (field.type === T.I) value = Number(BigInt.asIntN(64, raw));
      else if (field.type === T.U) value = Number(raw);
      else continue;
      if (field.repeated) (message[field.name] ||= []).push(value); else message[field.name] = value;
    }
    return message;
  };
  const u32 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true);
  const gunzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

  // ----- the page's own connection -----
  const cm = globalThis.g_FriendsUIApp?.m_CMInterface;
  const socket = cm?.m_Socket;
  const ready = !!(cm && typeof cm.BIsConnected === 'function' && cm.BIsConnected() && cm.m_bLoggedOn
    && typeof WebSocket === 'function' && socket instanceof WebSocket && socket.readyState === 1
    && cm.m_steamid && typeof cm.m_steamid.ConvertTo64BitString === 'function' && cm.m_Session);
  if (op === 'status') return { ready };
  if (!ready) return { error: 'not_ready' };

  // ----- refuse anything this uploader would never send -----
  const isSha = v => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
  const isName = v => typeof v === 'string' && /^upload_[0-9a-f]{16}\.(gif|png|jpg)$/.test(v);
  const a = args || {};
  if (op === 'begin') {
    if (!Number.isInteger(a.size) || a.size < 1 || a.size > 50 * 1024 * 1024 || !isSha(a.sha) || !isName(a.name)) return { error: 'bad_request' };
  } else if (op === 'commit') {
    if (!isSha(a.sha) || !isName(a.name) || typeof a.ok !== 'boolean') return { error: 'bad_request' };
  } else if (op === 'publish') {
    if (!isName(a.name) || typeof a.title !== 'string' || a.title.length > 128 || ![0, 1, 2].includes(a.visibility)) return { error: 'bad_request' };
  } else {
    return { error: 'unknown_op' };
  }

  // ----- send one message and wait for the reply that names our job -----
  const call = (emsg, schema, body, methodName) => new Promise((resolve, reject) => {
    const jobId = (crypto.getRandomValues(new BigUint64Array(1))[0] >> 1n).toString();
    const head = encode(Header, {
      steamid: cm.m_steamid.ConvertTo64BitString(),
      client_sessionid: cm.m_Session.m_nSessionID,
      jobid_source: jobId,
      target_job_name: methodName,
    });
    const payload = encode(schema, body);
    const frame = new Uint8Array(8 + head.length + payload.length);
    const view = new DataView(frame.buffer);
    view.setUint32(0, (emsg | PROTO_FLAG) >>> 0, true);
    view.setUint32(4, head.length, true);
    frame.set(head, 8);
    frame.set(payload, 8 + head.length);

    let done = false;
    const finish = (fn, value) => { if (done) return; done = true; clearTimeout(timer); socket.removeEventListener('message', onMessage); fn(value); };
    const scan = async (bytes, depth) => {
      if (done || depth > 4 || bytes.length < 8) return;
      const emsgIn = (u32(bytes, 0) & ~PROTO_FLAG) >>> 0;
      const headEnd = 8 + u32(bytes, 4);
      if (headEnd > bytes.length) return;
      if (emsgIn === EMSG_MULTI) {
        const multi = decode(Multi, bytes.subarray(headEnd));
        if (!multi.message_body) return;
        const packed = multi.size_unzipped ? await gunzip(multi.message_body) : multi.message_body;
        for (let at = 0; at + 4 <= packed.length;) {
          const n = u32(packed, at); at += 4;
          if (n > packed.length - at) break;
          await scan(packed.subarray(at, at + n), depth + 1).catch(() => {});
          at += n;
        }
        return;
      }
      const h = decode(Header, bytes.subarray(8, headEnd));
      if (h.jobid_target === jobId) finish(resolve, { emsg: emsgIn, eresult: h.eresult ?? 0, body: bytes.subarray(headEnd) });
    };
    const onMessage = async event => {
      if (!event.isTrusted) return; // only messages that really came from Steam's server
      try {
        const data = event.data instanceof Blob ? await event.data.arrayBuffer() : event.data;
        if (data instanceof ArrayBuffer) await scan(new Uint8Array(data), 0);
      } catch { /* not a message for us */ }
    };
    const timer = setTimeout(() => finish(reject, new Error('timeout')), TIMEOUT_MS);
    socket.addEventListener('message', onMessage);
    socket.send(frame);
  });

  try {
    if (op === 'begin') {
      const r = await call(EMSG_SERVICE_CALL, BeginRequest, { appid: CLOUD_APP, file_size: a.size, filename: a.name, file_sha: a.sha, is_public: false }, 'Cloud.BeginHTTPUpload#1');
      if (r.eresult !== 1) return { eresult: r.eresult };
      const b = decode(BeginReply, r.body);
      return { eresult: 1, https: b.use_https === true, host: b.url_host || '', path: b.url_path || '', headers: (b.request_headers || []).map(p => [p.name || '', p.value || '']) };
    }
    if (op === 'commit') {
      const r = await call(EMSG_SERVICE_CALL, CommitRequest, { transfer_succeeded: a.ok, appid: CLOUD_APP, file_sha: a.sha, filename: a.name }, 'Cloud.CommitHTTPUpload#1');
      return { eresult: r.eresult, committed: r.eresult === 1 && decode(CommitReply, r.body).file_committed === true };
    }
    const r = await call(EMSG_UCM_PUBLISH, PublishRequest, {
      app_id: CLOUD_APP, file_name: a.name, preview_file_name: a.name, consumer_app_id: WORKSHOP_APP,
      title: a.title, description: '', workshop_file: false, visibility: a.visibility, file_type: WORKSHOP_FILE_TYPE,
    });
    if (r.emsg !== EMSG_UCM_PUBLISH_REPLY) return { error: 'unexpected_reply' };
    const p = decode(PublishReply, r.body);
    return { eresult: p.eresult ?? 0, id: p.published_file_id || '', needsAgreement: p.needs_workshop_legal_agreement_acceptance === true };
  } catch (e) {
    return { error: e && e.message === 'timeout' ? 'timeout' : 'failed' };
  }
}
