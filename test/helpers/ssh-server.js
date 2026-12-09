// Kleiner SSH/SFTP-Testserver (nur für die Tests): curve25519 + Ed25519-Host-Schlüssel, AES-CTR + HMAC oder AES-GCM,
// Passwort-Anmeldung, Subsystem sftp mit OPEN/WRITE/CLOSE/OPENDIR/READDIR/REALPATH/STAT/RENAME/REMOVE auf einem Verzeichnis.
// Gegen eine unabhängige Implementierung (libssh) wurde der Client separat geprüft.
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PacketStream, Writer, Reader, deriveKey, MSG, FXP, fingerprint } from '../../server/services/ssh.js';

const SERVER_ID = 'SSH-2.0-TestSFTP_1.0';

export function startSshServer({ root, user = 'kunde', password = 'geheim', cipher = 'aes128-ctr', mac = 'hmac-sha2-256', readOnly = false } = {}) {
  fs.mkdirSync(root, { recursive: true });
  const host = crypto.generateKeyPairSync('ed25519');
  const hostPub = Buffer.from(host.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const hostBlob = new Writer().string('ssh-ed25519').string(hostPub).done();
  const stats = { connections: 0, logins: 0, uploads: [] };
  const srv = net.createServer((sock) => session(sock).catch(() => sock.destroy()));
  stats.fingerprint = fingerprint(hostBlob);

  async function session(sock) {
    stats.connections++;
    sock.write(`${SERVER_ID}\r\n`);
    const ps = new PacketStream(sock);
    const queue = []; let waiter = null; let ident = null; let pre = Buffer.alloc(0);
    const channelData = [];
    let onChannel = null;
    const next = () => queue.length ? Promise.resolve(queue.shift()) : new Promise(r => { waiter = r; });
    sock.on('data', (c) => {
      if (!ident) {
        pre = Buffer.concat([pre, c]);
        const i = pre.indexOf('\n'); if (i < 0) return;
        ident = pre.subarray(0, i).toString().replace(/\r$/, ''); c = pre.subarray(i + 1);
      }
      for (const p of ps.push(c)) {
        if (p[0] === MSG.CHANNEL_DATA) { const r = new Reader(p.subarray(1)); r.u32(); onChannel?.(r.string()); continue; }
        if (p[0] === MSG.CHANNEL_WINDOW_ADJUST || p[0] === MSG.IGNORE) continue;
        if (waiter) { const w = waiter; waiter = null; w(p); } else queue.push(p);
      }
    });
    sock.on('error', () => {});
    // Schlüsseltausch
    const myKexinit = new Writer().byte(MSG.KEXINIT).raw(crypto.randomBytes(16)).names(['curve25519-sha256']).names(['ssh-ed25519'])
      .names([cipher]).names([cipher]).names([mac]).names([mac]).names(['none']).names(['none']).names([]).names([]).bool(false).u32(0).done();
    ps.send(myKexinit);
    const theirs = await next();
    const init = new Reader((await next()).subarray(1)).string();
    const kp = crypto.generateKeyPairSync('x25519');
    const qs = Buffer.from(kp.publicKey.export({ format: 'jwk' }).x, 'base64url');
    const secret = crypto.diffieHellman({ privateKey: kp.privateKey, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: init.toString('base64url') }, format: 'jwk' }) });
    const K = new Writer().mpint(secret).done();
    const H = crypto.createHash('sha256').update(new Writer().string(ident).string(SERVER_ID).string(theirs).string(myKexinit).string(hostBlob).string(init).string(qs).mpint(secret).done()).digest();
    const sig = new Writer().string('ssh-ed25519').string(crypto.sign(null, H, host.privateKey)).done();
    ps.send(new Writer().byte(MSG.KEX_REPLY).string(hostBlob).string(qs).string(sig).done());
    ps.send(Buffer.from([MSG.NEWKEYS]));
    const gcm = cipher.includes('gcm');
    const keyLen = cipher.includes('256') ? 32 : 16;
    const macLen = { 'hmac-sha2-256': 32, 'hmac-sha2-512': 64 }[mac] || 32;
    const keys = (iv, k, m) => ({ cipher, mac: gcm ? null : mac, iv: deriveKey('sha256', K, H, iv, H, gcm ? 12 : 16), key: deriveKey('sha256', K, H, k, H, keyLen), macKey: gcm ? null : deriveKey('sha256', K, H, m, H, macLen) });
    ps.out.set(keys('B', 'D', 'F'), true);
    const nk = await next(); if (nk[0] !== MSG.NEWKEYS) throw new Error('NEWKEYS erwartet');
    ps.in.set(keys('A', 'C', 'E'), false);
    ps.paused = false; for (const p of ps.push(Buffer.alloc(0))) queue.push(p);
    // Dienst + Anmeldung
    await next();
    ps.send(new Writer().byte(MSG.SERVICE_ACCEPT).string('ssh-userauth').done());
    for (;;) {
      const r = new Reader((await next()).subarray(1));
      const u = r.text(); r.text(); const method = r.text();
      if (method === 'password') { r.bool(); if (u === user && r.text() === password) { stats.logins++; ps.send(Buffer.from([MSG.USERAUTH_SUCCESS])); break; } }
      ps.send(new Writer().byte(MSG.USERAUTH_FAILURE).names(['password']).bool(false).done());
    }
    // Kanal + Subsystem
    const open = new Reader((await next()).subarray(1)); open.text(); const remoteId = open.u32();
    ps.send(new Writer().byte(MSG.CHANNEL_OPEN_CONFIRMATION).u32(remoteId).u32(0).u32(1 << 20).u32(32768).done());
    await next();
    ps.send(new Writer().byte(MSG.CHANNEL_SUCCESS).u32(remoteId).done());
    const reply = (buf) => { const all = Buffer.concat([new Writer().u32(buf.length).done(), buf]); ps.send(new Writer().byte(MSG.CHANNEL_DATA).u32(remoteId).string(all).done()); };
    const status = (id, code, msg = '') => reply(new Writer().byte(FXP.STATUS).u32(id).u32(code).string(msg).string('').done());
    const handles = new Map(); let hn = 1;
    const full = (p) => { const s = String(p); const abs = s.startsWith('/') ? s : path.join(root, s); return abs === '/' || abs === '.' ? root : abs; };
    let buf = Buffer.alloc(0);
    onChannel = (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const len = buf.readUInt32BE(0); const r = new Reader(buf.subarray(4, 4 + len)); buf = buf.subarray(4 + len);
        const t = r.byte();
        if (t === FXP.INIT) { reply(new Writer().byte(FXP.VERSION).u32(3).done()); continue; }
        const id = r.u32();
        try {
          if (t === FXP.REALPATH) { const p = full(r.text() || '.'); reply(new Writer().byte(FXP.NAME).u32(id).u32(1).string(p === root ? root : p).string('').u32(0).done()); }
          else if (t === FXP.OPEN) {
            const p = full(r.text());
            if (readOnly) { status(id, 3, 'read only'); continue; }
            const h = String(hn++); handles.set(h, { fd: fs.openSync(p, 'w'), p }); reply(new Writer().byte(FXP.HANDLE).u32(id).string(h).done());
          } else if (t === FXP.WRITE) { const h = handles.get(r.text()); const off = r.u64(); const data = r.string(); fs.writeSync(h.fd, data, 0, data.length, off); status(id, 0); }
          else if (t === FXP.CLOSE) { const hid = r.text(); const h = handles.get(hid); if (h?.fd != null) { fs.closeSync(h.fd); stats.uploads.push(path.basename(h.p)); } handles.delete(hid); status(id, 0); }
          else if (t === FXP.OPENDIR) { const p = full(r.text()); if (!fs.existsSync(p)) { status(id, 2, 'no such dir'); continue; } const h = String(hn++); handles.set(h, { list: fs.readdirSync(p), done: false }); reply(new Writer().byte(FXP.HANDLE).u32(id).string(h).done()); }
          else if (t === FXP.READDIR) {
            const h = handles.get(r.text());
            if (h.done) { status(id, 1); continue; }
            h.done = true;
            const w = new Writer().byte(FXP.NAME).u32(id).u32(h.list.length);
            for (const n of h.list) w.string(n).string(n).u32(1).u64(fs.statSync(path.join(root, n)).size);
            reply(w.done());
          } else if (t === FXP.RENAME) { fs.renameSync(full(r.text()), full(r.text())); status(id, 0); }
          else if (t === FXP.REMOVE) { fs.rmSync(full(r.text())); status(id, 0); }
          else status(id, 8, 'unsupported');
        } catch (e) { status(id, 4, e.message); }
      }
    };
  }

  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, fingerprint: stats.fingerprint, stats, close: () => new Promise(r => srv.close(r)) })));
}
