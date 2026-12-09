// SSH-2-Client mit SFTP (ohne Zusatzpakete, nur node:crypto/node:net) – für die Datenübertragung an Frachtführer
//
// Umfang (bewusst schlank, reicht für Upload/Liste/Umbenennen):
//   Schlüsseltausch  curve25519-sha256, ecdh-sha2-nistp256/384, diffie-hellman-group14/16 (sha256/512), group14-sha1 (alt)
//   Host-Schlüssel   ssh-ed25519, ecdsa-sha2-nistp256/384, rsa-sha2-512/256, ssh-rsa (alt)
//   Verschlüsselung  aes128/256-gcm@openssh.com, aes128/192/256-ctr mit hmac-sha2-256/512(-etm), hmac-sha1 (alt)
//   Anmeldung        Passwort, keyboard-interactive (Passwort), Schlüssel (Ed25519, RSA, ECDSA; PEM oder OpenSSH ohne Passphrase)
//   Terrapin-Schutz  strikter Schlüsseltausch (kex-strict-c-v00@openssh.com)
import net from 'node:net';
import crypto from 'node:crypto';

const MSG = {
  DISCONNECT: 1, IGNORE: 2, UNIMPLEMENTED: 3, DEBUG: 4, SERVICE_REQUEST: 5, SERVICE_ACCEPT: 6, EXT_INFO: 7,
  KEXINIT: 20, NEWKEYS: 21, KEX_INIT: 30, KEX_REPLY: 31,
  USERAUTH_REQUEST: 50, USERAUTH_FAILURE: 51, USERAUTH_SUCCESS: 52, USERAUTH_BANNER: 53, USERAUTH_INFO_REQUEST: 60, USERAUTH_INFO_RESPONSE: 61,
  GLOBAL_REQUEST: 80, REQUEST_SUCCESS: 81, REQUEST_FAILURE: 82,
  CHANNEL_OPEN: 90, CHANNEL_OPEN_CONFIRMATION: 91, CHANNEL_OPEN_FAILURE: 92, CHANNEL_WINDOW_ADJUST: 93, CHANNEL_DATA: 94, CHANNEL_EXTENDED_DATA: 95,
  CHANNEL_EOF: 96, CHANNEL_CLOSE: 97, CHANNEL_REQUEST: 98, CHANNEL_SUCCESS: 99, CHANNEL_FAILURE: 100,
};
export { MSG };

const KEX = {
  'curve25519-sha256': { kind: 'x25519', hash: 'sha256' },
  'curve25519-sha256@libssh.org': { kind: 'x25519', hash: 'sha256' },
  'ecdh-sha2-nistp256': { kind: 'ecdh', curve: 'prime256v1', hash: 'sha256' },
  'ecdh-sha2-nistp384': { kind: 'ecdh', curve: 'secp384r1', hash: 'sha384' },
  'diffie-hellman-group16-sha512': { kind: 'dh', group: 'modp16', hash: 'sha512' },
  'diffie-hellman-group14-sha256': { kind: 'dh', group: 'modp14', hash: 'sha256' },
  'diffie-hellman-group14-sha1': { kind: 'dh', group: 'modp14', hash: 'sha1' },
};
const HOSTKEYS = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'];
const CIPHERS = {
  'aes128-gcm@openssh.com': { alg: 'aes-128-gcm', key: 16, iv: 12, gcm: true },
  'aes256-gcm@openssh.com': { alg: 'aes-256-gcm', key: 32, iv: 12, gcm: true },
  'aes128-ctr': { alg: 'aes-128-ctr', key: 16, iv: 16 },
  'aes192-ctr': { alg: 'aes-192-ctr', key: 24, iv: 16 },
  'aes256-ctr': { alg: 'aes-256-ctr', key: 32, iv: 16 },
};
const MACS = {
  'hmac-sha2-256-etm@openssh.com': { alg: 'sha256', len: 32, etm: true },
  'hmac-sha2-512-etm@openssh.com': { alg: 'sha512', len: 64, etm: true },
  'hmac-sha2-256': { alg: 'sha256', len: 32 },
  'hmac-sha2-512': { alg: 'sha512', len: 64 },
  'hmac-sha1': { alg: 'sha1', len: 20 },
};
export const ALGORITHMS = { kex: Object.keys(KEX), hostKey: HOSTKEYS, cipher: Object.keys(CIPHERS), mac: Object.keys(MACS) };

// --- Kodierung -----------------------------------------------------------------------------
export class Writer {
  constructor() { this.parts = []; }
  byte(n) { this.parts.push(Buffer.from([n & 0xff])); return this; }
  bool(b) { return this.byte(b ? 1 : 0); }
  u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); this.parts.push(b); return this; }
  u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); this.parts.push(b); return this; }
  string(s) { const b = Buffer.isBuffer(s) ? s : Buffer.from(String(s), 'utf8'); this.u32(b.length); this.parts.push(b); return this; }
  raw(b) { this.parts.push(b); return this; }
  mpint(buf) {
    let i = 0; while (i < buf.length && buf[i] === 0) i++;
    let b = buf.subarray(i);
    if (b.length && b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
    return this.string(b);
  }
  names(list) { return this.string(list.join(',')); }
  done() { return Buffer.concat(this.parts); }
}

export class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (this.o + n > this.b.length) throw new Error('SSH: Nachricht zu kurz'); }
  byte() { this.need(1); return this.b[this.o++]; }
  bool() { return this.byte() !== 0; }
  u32() { this.need(4); const v = this.b.readUInt32BE(this.o); this.o += 4; return v; }
  u64() { this.need(8); const v = this.b.readBigUInt64BE(this.o); this.o += 8; return Number(v); }
  string() { const n = this.u32(); this.need(n); const v = this.b.subarray(this.o, this.o + n); this.o += n; return v; }
  text() { return this.string().toString('utf8'); }
  names() { const s = this.text(); return s ? s.split(',') : []; }
  mpint() { return this.string(); }
  rest() { return this.b.subarray(this.o); }
}

const b64u = (b) => Buffer.from(b).toString('base64url');
const unsigned = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; return b.subarray(i); };
const padTo = (b, n) => { const u = unsigned(b); return u.length >= n ? u.subarray(u.length - n) : Buffer.concat([Buffer.alloc(n - u.length), u]); };

/** Fingerabdruck wie OpenSSH: SHA256:Base64 ohne „=“ */
export const fingerprint = (blob) => `SHA256:${crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;

// --- Host-Schlüssel und Signaturen -----------------------------------------------------------
function publicKeyFromBlob(blob) {
  const r = new Reader(blob);
  const type = r.text();
  if (type === 'ssh-ed25519') return { type, key: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(r.string()) }, format: 'jwk' }) };
  if (type === 'ssh-rsa') { const e = r.mpint(), n = r.mpint(); return { type, key: crypto.createPublicKey({ key: { kty: 'RSA', e: b64u(unsigned(e)), n: b64u(unsigned(n)) }, format: 'jwk' }) }; }
  if (type.startsWith('ecdsa-sha2-')) {
    const curve = r.text(); const q = r.string();
    const len = { nistp256: 32, nistp384: 48, nistp521: 66 }[curve];
    const crv = { nistp256: 'P-256', nistp384: 'P-384', nistp521: 'P-521' }[curve];
    if (!len || q[0] !== 4) throw new Error(`SSH: Kurve ${curve} nicht unterstützt`);
    return { type, curve, len, key: crypto.createPublicKey({ key: { kty: 'EC', crv, x: b64u(q.subarray(1, 1 + len)), y: b64u(q.subarray(1 + len)) }, format: 'jwk' }) };
  }
  throw new Error(`SSH: Schlüsseltyp ${type} nicht unterstützt`);
}

function verifySignature(blob, sigBlob, data) {
  const pk = publicKeyFromBlob(blob);
  const r = new Reader(sigBlob);
  const alg = r.text(); const sig = r.string();
  if (pk.type === 'ssh-ed25519' && alg === 'ssh-ed25519') return crypto.verify(null, data, pk.key, sig);
  if (pk.type === 'ssh-rsa') {
    const h = { 'rsa-sha2-512': 'sha512', 'rsa-sha2-256': 'sha256', 'ssh-rsa': 'sha1' }[alg];
    if (!h) return false;
    return crypto.verify(h, data, pk.key, sig);
  }
  if (pk.type.startsWith('ecdsa-sha2-') && alg === pk.type) {
    const sr = new Reader(sig); const rr = sr.mpint(), ss = sr.mpint();
    const h = { 32: 'sha256', 48: 'sha384', 66: 'sha512' }[pk.len];
    return crypto.verify(h, data, { key: pk.key, dsaEncoding: 'ieee-p1363' }, Buffer.concat([padTo(rr, pk.len), padTo(ss, pk.len)]));
  }
  return false;
}

/** Privaten Schlüssel lesen: PEM (PKCS#1/#8/SEC1) oder OpenSSH-Format ohne Passphrase */
export function loadPrivateKey(text, passphrase) {
  const pem = String(text || '').trim();
  if (!pem) return null;
  if (pem.includes('BEGIN OPENSSH PRIVATE KEY')) return parseOpenSshKey(pem);
  let key;
  try { key = crypto.createPrivateKey({ key: pem, passphrase: passphrase || undefined }); }
  catch (e) { throw new Error(`Privater Schlüssel nicht lesbar (${e.message.replace(/^error:\S+:/, '')})`); }
  return wrapKey(key);
}

function wrapKey(key) {
  const t = key.asymmetricKeyType;
  const jwk = key.export({ format: 'jwk' });
  if (t === 'ed25519') return { key, alg: 'ssh-ed25519', blob: new Writer().string('ssh-ed25519').string(Buffer.from(jwk.x, 'base64url')).done() };
  if (t === 'rsa') return { key, alg: 'rsa-sha2-256', blob: new Writer().string('ssh-rsa').mpint(Buffer.from(jwk.e, 'base64url')).mpint(Buffer.from(jwk.n, 'base64url')).done() };
  if (t === 'ec') {
    const curve = { 'P-256': 'nistp256', 'P-384': 'nistp384' }[jwk.crv];
    if (!curve) throw new Error(`Kurve ${jwk.crv} nicht unterstützt`);
    const q = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
    const type = `ecdsa-sha2-${curve}`;
    return { key, alg: type, ecLen: curve === 'nistp256' ? 32 : 48, blob: new Writer().string(type).string(curve).string(q).done() };
  }
  throw new Error(`Schlüsseltyp ${t} nicht unterstützt (Ed25519, RSA oder ECDSA verwenden)`);
}

function parseOpenSshKey(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const buf = Buffer.from(b64, 'base64');
  const magic = 'openssh-key-v1\0';
  if (buf.subarray(0, magic.length).toString('latin1') !== magic) throw new Error('Kein OpenSSH-Schlüssel');
  const r = new Reader(buf.subarray(magic.length));
  const cipher = r.text(); r.text(); r.string();
  if (cipher !== 'none') throw new Error('Der Schlüssel ist mit Passphrase geschützt – bitte ohne Passphrase oder im PEM-Format hinterlegen (ssh-keygen -p -m PEM -f datei)');
  if (r.u32() !== 1) throw new Error('Datei enthält mehrere Schlüssel');
  r.string();
  const p = new Reader(r.string());
  if (p.u32() !== p.u32()) throw new Error('OpenSSH-Schlüssel beschädigt');
  const type = p.text();
  const big = (b) => BigInt(`0x${unsigned(b).toString('hex') || '0'}`);
  const hex = (n) => { let s = n.toString(16); if (s.length % 2) s = `0${s}`; return Buffer.from(s, 'hex'); };
  let jwk;
  if (type === 'ssh-ed25519') { const pub = p.string(); const priv = p.string(); jwk = { kty: 'OKP', crv: 'Ed25519', x: b64u(pub), d: b64u(priv.subarray(0, 32)) }; }
  else if (type === 'ssh-rsa') {
    const n = p.mpint(), e = p.mpint(), d = p.mpint(), iqmp = p.mpint(), pp = p.mpint(), qq = p.mpint();
    const D = big(d), P = big(pp), Q = big(qq);
    jwk = { kty: 'RSA', n: b64u(unsigned(n)), e: b64u(unsigned(e)), d: b64u(unsigned(d)), p: b64u(unsigned(pp)), q: b64u(unsigned(qq)), dp: b64u(hex(D % (P - 1n))), dq: b64u(hex(D % (Q - 1n))), qi: b64u(unsigned(iqmp)) };
  } else if (type.startsWith('ecdsa-sha2-')) {
    const curve = p.text(); const q = p.string(); const d = p.mpint();
    const len = { nistp256: 32, nistp384: 48 }[curve]; const crv = { nistp256: 'P-256', nistp384: 'P-384' }[curve];
    if (!len) throw new Error(`Kurve ${curve} nicht unterstützt`);
    jwk = { kty: 'EC', crv, x: b64u(q.subarray(1, 1 + len)), y: b64u(q.subarray(1 + len)), d: b64u(padTo(d, len)) };
  } else throw new Error(`Schlüsseltyp ${type} nicht unterstützt`);
  return wrapKey(crypto.createPrivateKey({ key: jwk, format: 'jwk' }));
}

function signWith(k, data) {
  if (k.alg === 'ssh-ed25519') return new Writer().string('ssh-ed25519').string(crypto.sign(null, data, k.key)).done();
  if (k.alg === 'rsa-sha2-256') return new Writer().string('rsa-sha2-256').string(crypto.sign('sha256', data, k.key)).done();
  const sig = crypto.sign(k.ecLen === 32 ? 'sha256' : 'sha384', data, { key: k.key, dsaEncoding: 'ieee-p1363' });
  const inner = new Writer().mpint(sig.subarray(0, k.ecLen)).mpint(sig.subarray(k.ecLen)).done();
  return new Writer().string(k.alg).string(inner).done();
}

// --- Paketschicht ----------------------------------------------------------------------------
/** Ver- und Entschlüsselung einer Richtung */
class Direction {
  constructor() { this.seq = 0; this.c = null; }
  set({ cipher, mac, key, iv, macKey }, encrypt) {
    const def = CIPHERS[cipher];
    this.c = { def, key, iv: Buffer.from(iv), mac: def.gcm ? null : MACS[mac], macKey, encrypt };
    if (!def.gcm) this.c.stream = (encrypt ? crypto.createCipheriv : crypto.createDecipheriv)(def.alg, key, iv);
    this.pending = null;
  }
  get blockSize() { return this.c ? 16 : 8; }
  nextIv() { const iv = this.c.iv; const ctr = iv.readBigUInt64BE(4); const out = Buffer.from(iv); iv.writeBigUInt64BE((ctr + 1n) & 0xffffffffffffffffn, 4); return out; }
  hmac(...parts) { const h = crypto.createHmac(this.c.mac.alg, this.c.macKey); const s = Buffer.alloc(4); s.writeUInt32BE(this.seq >>> 0); h.update(s); for (const p of parts) h.update(p); return h.digest(); }
}

export class PacketStream {
  constructor(socket) {
    this.socket = socket;
    this.out = new Direction();
    this.in = new Direction();
    this.buf = Buffer.alloc(0);
  }

  send(payload) {
    const d = this.out;
    const bs = d.blockSize;
    const aligned = d.c && (d.c.def.gcm || d.c.mac?.etm);
    let pad = bs - ((aligned ? 1 : 5) + payload.length) % bs;
    if (pad < 4) pad += bs;
    const len = 1 + payload.length + pad;
    const pkt = Buffer.concat([Buffer.alloc(4), Buffer.from([pad]), payload, crypto.randomBytes(pad)]);
    pkt.writeUInt32BE(len, 0);
    let wire;
    if (!d.c) wire = pkt;
    else if (d.c.def.gcm) {
      const ci = crypto.createCipheriv(d.c.def.alg, d.c.key, d.nextIv());
      ci.setAAD(pkt.subarray(0, 4));
      const ct = Buffer.concat([ci.update(pkt.subarray(4)), ci.final()]);
      wire = Buffer.concat([pkt.subarray(0, 4), ct, ci.getAuthTag()]);
    } else if (d.c.mac.etm) {
      const ct = d.c.stream.update(pkt.subarray(4));
      wire = Buffer.concat([pkt.subarray(0, 4), ct, d.hmac(pkt.subarray(0, 4), ct)]);
    } else {
      const mac = d.hmac(pkt);
      wire = Buffer.concat([d.c.stream.update(pkt), mac]);
    }
    d.seq = (d.seq + 1) >>> 0;
    this.socket.write(wire);
  }

  /** Eingehende Bytes anhängen; liefert fertige Nutzdaten (payloads) */
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    while (!this.paused) {
      const p = this.readOne();
      if (!p) break;
      out.push(p);
      // nach NEWKEYS erst weiterlesen, wenn die neuen Schlüssel gesetzt sind
      if (p[0] === MSG.NEWKEYS) this.paused = true;
    }
    return out;
  }

  readOne() {
    const d = this.in;
    const b = this.buf;
    let plain, used;
    const check = (len) => { if (len < 5 || len > 1024 * 1024) throw new Error('SSH: ungültige Paketlänge – Verbindung gestört oder falscher Schlüssel'); };
    if (!d.c) {
      if (b.length < 4) return null;
      const len = b.readUInt32BE(0); check(len);
      if (b.length < 4 + len) return null;
      plain = b.subarray(0, 4 + len); used = 4 + len;
    } else if (d.c.def.gcm) {
      if (b.length < 4) return null;
      const len = b.readUInt32BE(0); check(len);
      if (b.length < 4 + len + 16) return null;
      const de = crypto.createDecipheriv(d.c.def.alg, d.c.key, d.nextIv());
      de.setAAD(b.subarray(0, 4)); de.setAuthTag(b.subarray(4 + len, 4 + len + 16));
      let pt;
      try { pt = Buffer.concat([de.update(b.subarray(4, 4 + len)), de.final()]); } catch { throw new Error('SSH: Prüfsumme falsch (GCM)'); }
      plain = Buffer.concat([b.subarray(0, 4), pt]); used = 4 + len + 16;
    } else if (d.c.mac.etm) {
      if (b.length < 4) return null;
      const len = b.readUInt32BE(0); check(len);
      const ml = d.c.mac.len;
      if (b.length < 4 + len + ml) return null;
      const ct = b.subarray(4, 4 + len);
      if (!crypto.timingSafeEqual(d.hmac(b.subarray(0, 4), ct), b.subarray(4 + len, 4 + len + ml))) throw new Error('SSH: Prüfsumme falsch (MAC)');
      plain = Buffer.concat([b.subarray(0, 4), d.c.stream.update(ct)]); used = 4 + len + ml;
    } else {
      if (!d.pending) {
        if (b.length < 16) return null;
        const first = d.c.stream.update(b.subarray(0, 16));
        const len = first.readUInt32BE(0); check(len);
        d.pending = { first, len };
      }
      const { first, len } = d.pending;
      const ml = d.c.mac.len;
      if (b.length < 4 + len + ml) return null;
      plain = Buffer.concat([first, d.c.stream.update(b.subarray(16, 4 + len))]);
      if (!crypto.timingSafeEqual(d.hmac(plain), b.subarray(4 + len, 4 + len + ml))) throw new Error('SSH: Prüfsumme falsch (MAC)');
      d.pending = null; used = 4 + len + ml;
    }
    this.buf = b.subarray(used);
    d.seq = (d.seq + 1) >>> 0;
    const pad = plain[4];
    return plain.subarray(5, plain.length - pad);
  }
}

/** Schlüssel ableiten (RFC 4253 7.2) */
export function deriveKey(hash, K, H, letter, sessionId, len) {
  let out = crypto.createHash(hash).update(K).update(H).update(letter).update(sessionId).digest();
  while (out.length < len) out = Buffer.concat([out, crypto.createHash(hash).update(K).update(H).update(out).digest()]);
  return out.subarray(0, len);
}

export const pick = (mine, theirs, what) => {
  const hit = mine.find(a => theirs.includes(a));
  if (!hit) throw Object.assign(new Error(`Keine gemeinsame ${what} – Server bietet: ${theirs.filter(x => !x.startsWith('kex-strict') && !x.startsWith('ext-info')).join(', ') || '–'}`), { code: 'ALGO' });
  return hit;
};

// --- Client ---------------------------------------------------------------------------------
const CLIENT_ID = 'SSH-2.0-versandzentrale_1.0';

export class SshClient {
  /**
   * opts: { host, port=22, username, password, privateKey, passphrase, hostVerifier({type, fingerprint}) → bool|Promise<bool>, timeout=20000, onStep(name) }
   */
  constructor(opts) {
    this.o = { port: 22, timeout: 20000, ...opts };
    this.queue = []; this.waiters = [];
    this.channels = new Map();
    this.closed = false;
    this.info = {};
  }

  step(name, data) { this.stage = name; this.o.onStep?.(name, data); }

  /** Verbinden, Schlüsseltausch, Anmeldung */
  async connect() {
    const { host, port } = this.o;
    const socket = net.connect({ host, port });
    this.socket = socket;
    socket.setNoDelay(true);
    this.ps = new PacketStream(socket);
    let failed = null;
    const fail = (e) => { if (failed) return; failed = e; this.closed = true; for (const w of this.waiters.splice(0)) w.reject(e); for (const c of this.channels.values()) c.onClose?.(e); };
    this.fail = fail;
    socket.on('error', (e) => fail(netError(e, host, port)));
    socket.on('close', () => fail(new Error(this.disconnectReason || 'Verbindung vom Server geschlossen')));
    const sec = Math.round(this.o.timeout / 1000);
    const timeoutText = () => ({
      undefined: `Keine Verbindung zu ${host}:${port} innerhalb von ${sec} s – vermutlich blockiert die Firewall ausgehend Port ${port} (oder Servername/Port falsch)`,
      tcp: `Verbindung zu ${host}:${port} steht, aber der Server antwortet nicht mit SSH – ist das der SFTP-Port? (Proxy/Firewall mit Paketprüfung?)`,
      banner: 'Schlüsseltausch hängt – Server antwortet nicht',
    }[this.stage] || `Zeitüberschreitung nach ${sec} s (${this.stage})`);
    const timer = setTimeout(() => { fail(Object.assign(new Error(timeoutText()), { code: 'TIMEOUT' })); socket.destroy(); }, this.o.timeout);
    this.timer = timer;
    // TCP + Kennung
    await new Promise((res, rej) => { socket.once('connect', res); socket.once('error', rej); this.waiters.push({ resolve: res, reject: rej }); })
      .catch(e => { throw e.code === 'TIMEOUT' ? e : netError(e, host, port); });
    this.waiters.length = 0;
    this.step('tcp', { address: socket.remoteAddress });
    socket.write(`${CLIENT_ID}\r\n`);
    this.serverId = await this.readIdent();
    this.step('banner', { server: this.serverId });
    socket.on('data', (chunk) => {
      try { for (const p of this.ps.push(chunk)) this.dispatch(p); }
      catch (e) { fail(e); socket.destroy(); }
    });
    if (this.rest?.length) { const r = this.rest; this.rest = null; socket.emit('data', r); }
    await this.kex();
    await this.auth();
    return this;
  }

  readIdent() {
    return new Promise((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const onData = (c) => {
        buf = Buffer.concat([buf, c]);
        for (;;) {
          const i = buf.indexOf('\n');
          if (i < 0) { if (buf.length > 8192) done(new Error('Server sendet keine SSH-Kennung – ist das wirklich ein SFTP-Server (Port 22)?')); return; }
          const line = buf.subarray(0, i).toString('latin1').replace(/\r$/, '');
          buf = buf.subarray(i + 1);
          if (line.startsWith('SSH-')) {
            if (!/^SSH-(2\.0|1\.99)-/.test(line)) return done(new Error(`Server spricht nur ${line.split('-').slice(0, 2).join('-')} – SSH-2 nötig`));
            this.rest = buf;
            return done(null, line);
          }
          if (line.trim()) seen.push(line.trim());
        }
      };
      const onEnd = () => done(new Error('Server hat die Verbindung ohne SSH-Kennung beendet (Firewall/Proxy dazwischen?)'));
      let finished = false;
      const seen = [];
      const done = (e, v) => {
        if (finished) return; finished = true;
        this.socket.off('data', onData); this.socket.off('close', onEnd); this.waiters.length = 0;
        if (e && seen.length && e.code !== 'TIMEOUT') e = new Error(`Gegenstelle spricht kein SSH (Antwort: „${seen[0].slice(0, 60)}“) – Servername/Port prüfen`);
        e ? reject(e) : resolve(v);
      };
      this.waiters.push({ resolve: () => {}, reject: (e) => done(e) });
      this.socket.on('data', onData);
      this.socket.on('close', onEnd);
    });
  }

  dispatch(p) {
    const t = p[0];
    if (t === MSG.IGNORE || t === MSG.DEBUG || t === MSG.UNIMPLEMENTED || t === MSG.EXT_INFO) return;
    if (t === MSG.DISCONNECT) { const r = new Reader(p.subarray(1)); r.u32(); this.disconnectReason = `Server hat getrennt: ${r.text() || 'ohne Grund'}`; return; }
    if (t === MSG.USERAUTH_BANNER) { this.info.banner = new Reader(p.subarray(1)).text(); return; }
    if (t === MSG.GLOBAL_REQUEST) { const r = new Reader(p.subarray(1)); r.text(); if (r.bool()) this.ps.send(Buffer.from([MSG.REQUEST_FAILURE])); return; }
    if (t === MSG.KEXINIT && this.kexDone) { this.fail(new Error('Server verlangt neuen Schlüsseltausch – bei kurzen Übertragungen nicht vorgesehen')); return; }
    if (t >= MSG.CHANNEL_WINDOW_ADJUST && t <= MSG.CHANNEL_FAILURE && t !== MSG.CHANNEL_OPEN_CONFIRMATION && t !== MSG.CHANNEL_OPEN_FAILURE) {
      const r = new Reader(p.subarray(1)); const id = r.u32(); const ch = this.channels.get(id);
      if (ch) { ch.handle(t, r); return; }
    }
    if (this.strictPending && t !== MSG.KEXINIT && t !== MSG.KEX_REPLY && t !== MSG.NEWKEYS) { this.fail(new Error('SSH: unerwartete Nachricht während des Schlüsseltauschs')); return; }
    const w = this.waiters.shift();
    if (w) w.resolve(p); else this.queue.push(p);
  }

  next(expected) {
    const take = (p) => {
      if (expected && !expected.includes(p[0])) throw new Error(`SSH: unerwartete Nachricht ${p[0]} (erwartet ${expected.join('/')})`);
      return p;
    };
    if (this.queue.length) return Promise.resolve(take(this.queue.shift()));
    if (this.closed) return Promise.reject(new Error(this.disconnectReason || 'Verbindung geschlossen'));
    return new Promise((resolve, reject) => this.waiters.push({ resolve: (p) => { try { resolve(take(p)); } catch (e) { reject(e); } }, reject }));
  }

  async kex() {
    const myKexinit = new Writer().byte(MSG.KEXINIT).raw(crypto.randomBytes(16))
      .names([...ALGORITHMS.kex, 'kex-strict-c-v00@openssh.com']).names(HOSTKEYS).names(ALGORITHMS.cipher).names(ALGORITHMS.cipher)
      .names(ALGORITHMS.mac).names(ALGORITHMS.mac).names(['none']).names(['none']).names([]).names([]).bool(false).u32(0).done();
    this.ps.send(myKexinit);
    const theirs = await this.next([MSG.KEXINIT]);
    const r = new Reader(theirs.subarray(17));
    const sKex = r.names(), sHost = r.names(), sEncC = r.names(), sEncS = r.names(), sMacC = r.names(), sMacS = r.names(), sCompC = r.names(), sCompS = r.names();
    r.names(); r.names(); const follows = r.bool();
    const strict = sKex.includes('kex-strict-s-v00@openssh.com');
    if (strict && this.ps.in.seq !== 1) throw new Error('SSH: Schlüsseltausch nicht als erste Nachricht (Terrapin-Schutz)');
    this.strictPending = strict;
    if (!sCompC.includes('none') || !sCompS.includes('none')) throw new Error('Server verlangt Kompression – nicht unterstützt');
    const kexName = pick(ALGORITHMS.kex, sKex, 'Schlüsseltausch-Methode');
    const hostAlg = pick(HOSTKEYS, sHost, 'Host-Schlüssel-Art');
    const encC = pick(ALGORITHMS.cipher, sEncC, 'Verschlüsselung'), encS = pick(ALGORITHMS.cipher, sEncS, 'Verschlüsselung');
    const macC = CIPHERS[encC].gcm ? null : pick(ALGORITHMS.mac, sMacC, 'Prüfsummen-Methode (MAC)');
    const macS = CIPHERS[encS].gcm ? null : pick(ALGORITHMS.mac, sMacS, 'Prüfsummen-Methode (MAC)');
    if (follows && sKex[0] !== kexName) await this.next(); // falsch geratenes Paket verwerfen
    const k = KEX[kexName];
    let initPayload, clientPub, secretFn;
    if (k.kind === 'x25519') {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
      clientPub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
      initPayload = new Writer().byte(MSG.KEX_INIT).string(clientPub).done();
      secretFn = (q) => { if (q.length !== 32) throw new Error('SSH: ungültiger X25519-Schlüssel'); const s = crypto.diffieHellman({ privateKey, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: b64u(q) }, format: 'jwk' }) }); if (s.every(x => x === 0)) throw new Error('SSH: ungültiger Schlüsseltausch'); return s; };
    } else if (k.kind === 'ecdh') {
      const ec = crypto.createECDH(k.curve); clientPub = ec.generateKeys();
      initPayload = new Writer().byte(MSG.KEX_INIT).string(clientPub).done();
      secretFn = (q) => ec.computeSecret(q);
    } else {
      const dh = crypto.getDiffieHellman(k.group); dh.generateKeys(); clientPub = dh.getPublicKey();
      initPayload = new Writer().byte(MSG.KEX_INIT).mpint(clientPub).done();
      secretFn = (f) => dh.computeSecret(unsigned(f));
    }
    this.ps.send(initPayload);
    const reply = new Reader((await this.next([MSG.KEX_REPLY])).subarray(1));
    const hostBlob = reply.string(); const serverPub = reply.string(); const sig = reply.string();
    const secret = secretFn(serverPub);
    const K = new Writer().mpint(secret).done();
    const hw = new Writer().string(CLIENT_ID).string(this.serverId).string(myKexinit).string(theirs).string(hostBlob);
    if (k.kind === 'dh') hw.mpint(clientPub).mpint(serverPub); else hw.string(clientPub).string(serverPub);
    const H = crypto.createHash(k.hash).update(hw.mpint(secret).done()).digest();
    const hostType = new Reader(hostBlob).text();
    if (hostAlg.startsWith('rsa-sha2') ? hostType !== 'ssh-rsa' : hostType !== hostAlg) throw new Error(`SSH: Host-Schlüssel ${hostType} passt nicht zu ${hostAlg}`);
    if (new Reader(sig).text() !== hostAlg) throw new Error('SSH: Signaturart passt nicht');
    if (!verifySignature(hostBlob, sig, H)) throw new Error('SSH: Signatur des Servers ungültig – Verbindung abgebrochen');
    this.info.hostKey = { type: hostType, fingerprint: fingerprint(hostBlob) };
    this.info.algorithms = { kex: kexName, hostKey: hostAlg, cipher: encC, mac: macC || 'implizit (GCM)' };
    this.step('kex', { ...this.info.hostKey, ...this.info.algorithms });
    const ok = await (this.o.hostVerifier ? this.o.hostVerifier(this.info.hostKey) : true);
    if (!ok) throw Object.assign(new Error(`Host-Schlüssel nicht bestätigt (${this.info.hostKey.fingerprint})`), { code: 'HOSTKEY' });
    this.sessionId = H;
    const mk = (cipher, mac, ivL, keyL, macL) => {
      const c = CIPHERS[cipher]; const m = mac ? MACS[mac] : null;
      return { cipher, mac, iv: deriveKey(k.hash, K, H, ivL, H, c.iv), key: deriveKey(k.hash, K, H, keyL, H, c.key), macKey: m ? deriveKey(k.hash, K, H, macL, H, m.len) : null };
    };
    this.ps.send(Buffer.from([MSG.NEWKEYS]));
    this.ps.out.set(mk(encC, macC, 'A', 'C', 'E'), true);
    if (strict) this.ps.out.seq = 0;
    await this.next([MSG.NEWKEYS]);
    this.ps.in.set(mk(encS, macS, 'B', 'D', 'F'), false);
    if (strict) this.ps.in.seq = 0;
    this.strictPending = false;
    this.kexDone = true;
    this.ps.paused = false;
    for (const p of this.ps.push(Buffer.alloc(0))) this.dispatch(p);
  }

  async auth() {
    const { username, password, privateKey, passphrase } = this.o;
    this.ps.send(new Writer().byte(MSG.SERVICE_REQUEST).string('ssh-userauth').done());
    await this.next([MSG.SERVICE_ACCEPT]);
    const req = () => new Writer().byte(MSG.USERAUTH_REQUEST).string(username).string('ssh-connection');
    let methods = null;
    const result = async () => {
      for (;;) {
        const p = await this.next([MSG.USERAUTH_SUCCESS, MSG.USERAUTH_FAILURE, MSG.USERAUTH_INFO_REQUEST]);
        if (p[0] === MSG.USERAUTH_SUCCESS) return true;
        if (p[0] === MSG.USERAUTH_FAILURE) { methods = new Reader(p.subarray(1)).names(); return false; }
        // keyboard-interactive: alle verdeckten Fragen mit dem Passwort beantworten
        const r = new Reader(p.subarray(1)); r.text(); r.text(); r.text();
        const n = r.u32(); const answers = [];
        for (let i = 0; i < n; i++) { const prompt = r.text(); const echo = r.bool(); answers.push(echo && !/pass|kennwort/i.test(prompt) ? username : password || ''); }
        const w = new Writer().byte(MSG.USERAUTH_INFO_RESPONSE).u32(answers.length);
        for (const a of answers) w.string(a);
        this.ps.send(w.done());
      }
    };
    const key = privateKey ? loadPrivateKey(privateKey, passphrase) : null;
    if (key) {
      const data = new Writer().string(this.sessionId).byte(MSG.USERAUTH_REQUEST).string(username).string('ssh-connection').string('publickey').bool(true).string(key.alg).string(key.blob).done();
      this.ps.send(req().string('publickey').bool(true).string(key.alg).string(key.blob).string(signWith(key, data)).done());
      if (await result()) { this.info.authMethod = 'Schlüssel'; return this.step('auth', { method: 'Schlüssel' }); }
    }
    if (password != null && password !== '') {
      if (!methods || methods.includes('password')) {
        this.ps.send(req().string('password').bool(false).string(password).done());
        if (await result()) { this.info.authMethod = 'Passwort'; return this.step('auth', { method: 'Passwort' }); }
      }
      if (methods?.includes('keyboard-interactive')) {
        this.ps.send(req().string('keyboard-interactive').string('').string('').done());
        if (await result()) { this.info.authMethod = 'Passwort (interaktiv)'; return this.step('auth', { method: 'Passwort (interaktiv)' }); }
      }
    }
    throw Object.assign(new Error(`Anmeldung abgelehnt – Benutzername, Passwort bzw. Schlüssel prüfen${methods?.length ? ` (Server erlaubt: ${methods.join(', ')})` : ''}`), { code: 'AUTH' });
  }

  /** Kanal „session“ öffnen und Subsystem starten (z. B. sftp) */
  async subsystem(name) {
    const id = this.channels.size;
    const ch = new Channel(this, id);
    this.channels.set(id, ch);
    this.ps.send(new Writer().byte(MSG.CHANNEL_OPEN).string('session').u32(id).u32(ch.localWindow).u32(32768).done());
    const p = await this.next([MSG.CHANNEL_OPEN_CONFIRMATION, MSG.CHANNEL_OPEN_FAILURE]);
    const r = new Reader(p.subarray(1));
    if (p[0] === MSG.CHANNEL_OPEN_FAILURE) { r.u32(); r.u32(); throw new Error(`Server lehnt Sitzung ab: ${r.text()}`); }
    r.u32(); ch.remoteId = r.u32(); ch.remoteWindow = r.u32(); ch.remoteMax = r.u32();
    ch.request = true;
    this.ps.send(new Writer().byte(MSG.CHANNEL_REQUEST).u32(ch.remoteId).string('subsystem').bool(true).string(name).done());
    await ch.waitReply(`Subsystem ${name} nicht verfügbar – Server erlaubt evtl. nur SCP/Shell`);
    return ch;
  }

  end() {
    clearTimeout(this.timer);
    if (this.closed) return;
    this.closed = true;
    try { this.ps.send(new Writer().byte(MSG.DISCONNECT).u32(11).string('fertig').string('').done()); } catch { /* egal */ }
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 500).unref();
  }
}

class Channel {
  constructor(client, id) {
    this.client = client; this.id = id;
    this.localWindow = 2 * 1024 * 1024;
    this.received = 0;
    this.onData = null; this.replyWaiter = null; this.windowWaiters = [];
  }
  handle(t, r) {
    if (t === MSG.CHANNEL_DATA) {
      const data = r.string();
      this.received += data.length;
      if (this.received > this.localWindow / 2) {
        this.client.ps.send(new Writer().byte(MSG.CHANNEL_WINDOW_ADJUST).u32(this.remoteId).u32(this.received).done());
        this.received = 0;
      }
      this.onData?.(data);
    } else if (t === MSG.CHANNEL_WINDOW_ADJUST) { this.remoteWindow += r.u32(); for (const w of this.windowWaiters.splice(0)) w(); }
    else if (t === MSG.CHANNEL_SUCCESS || t === MSG.CHANNEL_FAILURE) { const w = this.replyWaiter; this.replyWaiter = null; w?.(t === MSG.CHANNEL_SUCCESS); }
    else if (t === MSG.CHANNEL_CLOSE || t === MSG.CHANNEL_EOF) { this.onClose?.(new Error('Kanal vom Server geschlossen')); }
  }
  waitReply(msg) {
    return new Promise((resolve, reject) => {
      this.replyWaiter = (ok) => ok ? resolve() : reject(new Error(msg));
      this.onClose = reject;
    });
  }
  async write(buf) {
    let o = 0;
    while (o < buf.length) {
      if (this.client.closed) throw new Error('Verbindung geschlossen');
      if (this.remoteWindow <= 0) { await new Promise(res => this.windowWaiters.push(res)); continue; }
      const n = Math.min(buf.length - o, this.remoteWindow, this.remoteMax - 64, 32000);
      this.client.ps.send(new Writer().byte(MSG.CHANNEL_DATA).u32(this.remoteId).string(buf.subarray(o, o + n)).done());
      this.remoteWindow -= n; o += n;
    }
  }
}

function netError(e, host, port) {
  const m = {
    ENOTFOUND: `Servername „${host}“ nicht gefunden (DNS) – Schreibweise prüfen oder DNS/Proxy der Firma`,
    EAI_AGAIN: `Servername „${host}“ konnte nicht aufgelöst werden (DNS gerade nicht erreichbar)`,
    ECONNREFUSED: `Server ${host} lehnt Port ${port} ab – Port falsch oder Dienst aus`,
    ETIMEDOUT: `Keine Antwort von ${host}:${port} – vermutlich blockiert die Firewall ausgehend Port ${port}`,
    EHOSTUNREACH: `${host} nicht erreichbar (keine Route) – Netzwerk/Firewall prüfen`,
    ENETUNREACH: 'Netzwerk nicht erreichbar – Internetverbindung des Servers prüfen',
    ECONNRESET: `Verbindung zu ${host}:${port} zurückgesetzt – Firewall oder Proxy bricht ab`,
  }[e.code];
  return Object.assign(new Error(m || e.message), { code: e.code || 'NET' });
}

// --- SFTP (Version 3) -------------------------------------------------------------------------
const FXP = { INIT: 1, VERSION: 2, OPEN: 3, CLOSE: 4, WRITE: 6, OPENDIR: 11, READDIR: 12, REMOVE: 13, REALPATH: 16, STAT: 17, RENAME: 18, STATUS: 101, HANDLE: 102, NAME: 104, ATTRS: 105 };
const FX_TEXT = { 1: 'Ende', 2: 'Datei/Verzeichnis nicht vorhanden', 3: 'keine Berechtigung', 4: 'Fehler', 5: 'ungültige Anfrage', 6: 'keine Verbindung', 7: 'Verbindung verloren', 8: 'nicht unterstützt' };
export { FXP };

function readAttrs(r) {
  const flags = r.u32(); const a = {};
  if (flags & 1) a.size = r.u64();
  if (flags & 2) { a.uid = r.u32(); a.gid = r.u32(); }
  if (flags & 4) a.mode = r.u32();
  if (flags & 8) { a.atime = r.u32(); a.mtime = r.u32(); }
  if (flags & 0x80000000) { const n = r.u32(); for (let i = 0; i < n; i++) { r.string(); r.string(); } }
  return a;
}

export class Sftp {
  constructor(channel) {
    this.ch = channel; this.buf = Buffer.alloc(0); this.reqId = 1; this.pending = new Map();
    channel.onData = (d) => this.onData(d);
    channel.onClose = (e) => { for (const p of this.pending.values()) p.reject(e); this.pending.clear(); };
  }
  static async open(client) {
    const ch = await client.subsystem('sftp');
    const s = new Sftp(ch);
    const v = await new Promise((resolve, reject) => {
      s.versionWaiter = { resolve, reject };
      ch.onClose = reject;
      ch.write(new Writer().u32(5).byte(FXP.INIT).u32(3).done()).catch(reject);
    });
    s.version = v;
    ch.onClose = (e) => { for (const p of s.pending.values()) p.reject(e); s.pending.clear(); };
    return s;
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32BE(0);
      if (this.buf.length < 4 + len) return;
      const pkt = this.buf.subarray(4, 4 + len); this.buf = this.buf.subarray(4 + len);
      const r = new Reader(pkt); const type = r.byte();
      if (type === FXP.VERSION) { this.versionWaiter?.resolve(r.u32()); this.versionWaiter = null; continue; }
      const id = r.u32(); const p = this.pending.get(id);
      if (!p) continue;
      this.pending.delete(id);
      p.resolve({ type, r });
    }
  }
  async req(type, build) {
    const id = this.reqId++;
    const body = build(new Writer().byte(type).u32(id)).done();
    const res = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    await this.ch.write(Buffer.concat([new Writer().u32(body.length).done(), body]));
    return res;
  }
  static status(res, what) {
    if (res.type !== FXP.STATUS) return null;
    const code = res.r.u32(); const msg = (() => { try { return res.r.text(); } catch { return ''; } })();
    return Object.assign(new Error(`${what}: ${FX_TEXT[code] || `Status ${code}`}${msg && !FX_TEXT[code]?.includes(msg) ? ` (${msg})` : ''}`), { sftpCode: code });
  }
  async realpath(p = '.') {
    const res = await this.req(FXP.REALPATH, w => w.string(p));
    const e = Sftp.status(res, `Pfad ${p}`); if (e) throw e;
    res.r.u32(); return res.r.text();
  }
  async stat(p) {
    const res = await this.req(FXP.STAT, w => w.string(p));
    const e = Sftp.status(res, p); if (e) throw e;
    return readAttrs(res.r);
  }
  async list(dir) {
    const h = await this.req(FXP.OPENDIR, w => w.string(dir));
    const e = Sftp.status(h, `Verzeichnis ${dir}`); if (e) throw e;
    const handle = h.r.string(); const out = [];
    for (;;) {
      const res = await this.req(FXP.READDIR, w => w.string(handle));
      if (res.type === FXP.STATUS) { const err = Sftp.status(res, dir); if (err.sftpCode === 1) break; throw err; }
      const n = res.r.u32();
      for (let i = 0; i < n; i++) { const name = res.r.text(); res.r.text(); const a = readAttrs(res.r); if (name !== '.' && name !== '..') out.push({ name, size: a.size, mtime: a.mtime, dir: a.mode != null ? (a.mode & 0o170000) === 0o040000 : false }); }
    }
    await this.req(FXP.CLOSE, w => w.string(handle));
    return out;
  }
  async writeFile(p, data) {
    const res = await this.req(FXP.OPEN, w => w.string(p).u32(0x02 | 0x08 | 0x10).u32(0));
    const e = Sftp.status(res, `Datei ${p} anlegen`); if (e) throw e;
    const handle = res.r.string();
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    for (let o = 0; o < buf.length || o === 0; o += 30000) {
      const chunk = buf.subarray(o, o + 30000);
      const st = await this.req(FXP.WRITE, w => w.string(handle).u64(o).string(chunk));
      const err = Sftp.status(st, `Schreiben ${p}`); if (err && err.sftpCode !== 0) throw err;
      if (!buf.length) break;
    }
    const c = await this.req(FXP.CLOSE, w => w.string(handle));
    const err = Sftp.status(c, `Schließen ${p}`); if (err && err.sftpCode !== 0) throw err;
  }
  async rename(a, b) {
    const res = await this.req(FXP.RENAME, w => w.string(a).string(b));
    const e = Sftp.status(res, `Umbenennen ${a}`); if (e && e.sftpCode !== 0) throw e;
  }
  async remove(p) {
    const res = await this.req(FXP.REMOVE, w => w.string(p));
    const e = Sftp.status(res, `Löschen ${p}`); if (e && e.sftpCode !== 0) throw e;
  }
}

/** Verbinden, SFTP öffnen, fn(sftp, client) ausführen, sauber trennen */
export async function withSftp(opts, fn) {
  const c = new SshClient(opts);
  try {
    await c.connect();
    const s = await Sftp.open(c);
    opts.onStep?.('sftp', { version: s.version });
    return await fn(s, c);
  } finally { c.end(); }
}
