// E-Mail-Versandavis über SMTP (ohne Abhängigkeiten; SMTPS, STARTTLS, AUTH PLAIN)
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';
import { q, json, getSetting, setSetting } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { getCarrier } from '../carriers/index.js';
import { log } from '../log.js';

export const MAIL_DEFAULTS = {
  enabled: false, host: '', port: 587, security: 'starttls', user: '', from: '', bcc: '', sendInSimulation: false,
  subject: 'Ihre Sendung {referenz} ist unterwegs',
  body: 'Guten Tag {name},\n\nIhre Sendung wurde heute an {frachtfuehrer} übergeben.\n\nSendungsnummer(n): {sendungsnummern}\nSendungsverfolgung: {link}\n\nViele Grüße\n{absender}',
};

export function getMailSettings() {
  const s = { ...MAIL_DEFAULTS, ...getSetting('mail', {}) };
  s.passwordSet = !!getSetting('mail_secret', null);
  return s;
}

export function saveMailSettings(data) {
  const cur = getSetting('mail', {});
  const next = { ...MAIL_DEFAULTS, ...cur };
  for (const k of Object.keys(MAIL_DEFAULTS)) if (data[k] !== undefined) next[k] = data[k];
  next.port = Number(next.port) || 587;
  setSetting('mail', next);
  if (data.password) setSetting('mail_secret', encrypt({ password: data.password }));
  if (data.password === null) q.run("DELETE FROM settings WHERE key = 'mail_secret'");
}

function encodeHeader(s) {
  return /^[\x20-\x7E]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

class SmtpConn {
  constructor(sock) { this.attach(sock); }
  attach(sock) {
    this.sock = sock; this.buf = ''; this.waiters = [];
    sock.setEncoding('utf8');
    sock.on('data', (d) => { this.buf += d; this.flush(); });
    sock.on('error', (e) => { for (const w of this.waiters.splice(0)) w.reject(e); this.error = e; });
  }
  flush() {
    while (this.waiters.length) {
      const lines = this.buf.split('\r\n');
      let end = -1;
      for (let i = 0; i < lines.length - 1; i++) if (/^\d{3} /.test(lines[i])) { end = i; break; }
      if (end < 0) return;
      const resp = lines.slice(0, end + 1);
      this.buf = lines.slice(end + 1).join('\r\n');
      const w = this.waiters.shift();
      w.resolve({ code: Number(resp[end].slice(0, 3)), text: resp.join('\n') });
    }
  }
  read(timeout = 20000) {
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('SMTP: Zeitüberschreitung')), timeout);
      this.waiters.push({ resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.flush();
    });
  }
  async cmd(line, expect) {
    this.sock.write(line + '\r\n');
    const r = await this.read();
    if (expect && !expect.includes(r.code)) throw new Error(`SMTP ${line.split(' ')[0]}: ${r.text}`);
    return r;
  }
}

export async function sendMail({ to, subject, text, settings, noBcc = false }) {
  const toList = (Array.isArray(to) ? to : String(to || '').split(/[,;\s]+/)).map(x => x.trim()).filter(Boolean);
  if (!toList.length) throw new Error('Kein Empfänger');
  const s = settings || getMailSettings();
  const secret = getSetting('mail_secret', null);
  const password = secret ? decrypt(secret).password : '';
  if (!s.host || !s.from) throw new Error('SMTP-Server und Absender in den Einstellungen hinterlegen');
  const connect = () => new Promise((res, rej) => {
    const opts = { host: s.host, port: Number(s.port), servername: s.host };
    const sock = s.security === 'tls' ? tls.connect(opts, () => res(sock)) : net.connect(opts, () => res(sock));
    sock.once('error', rej);
    sock.setTimeout(30000, () => sock.destroy(new Error('SMTP: Zeitüberschreitung')));
  });
  const sock = await connect();
  const c = new SmtpConn(sock);
  try {
    let r = await c.read();
    if (r.code !== 220) throw new Error(`SMTP: ${r.text}`);
    const host = os.hostname() || 'localhost';
    await c.cmd(`EHLO ${host}`, [250]);
    if (s.security === 'starttls') {
      await c.cmd('STARTTLS', [220]);
      const secure = await new Promise((res, rej) => { const t = tls.connect({ socket: sock, servername: s.host }, () => res(t)); t.once('error', rej); });
      sock.removeAllListeners('data');
      c.attach(secure);
      await c.cmd(`EHLO ${host}`, [250]);
    }
    if (s.user) await c.cmd(`AUTH PLAIN ${Buffer.from(`\0${s.user}\0${password}`).toString('base64')}`, [235]);
    const from = /<([^>]+)>/.exec(s.from)?.[1] || s.from;
    await c.cmd(`MAIL FROM:<${from}>`, [250]);
    const rcpts = [...toList, ...(noBcc ? [] : String(s.bcc || '').split(/[,;\s]+/).filter(Boolean))];
    for (const rc of rcpts) await c.cmd(`RCPT TO:<${rc}>`, [250, 251]);
    await c.cmd('DATA', [354]);
    const body = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
    const msg = [
      `From: ${encodeHeader(s.from)}`, `To: ${toList.map(x => `<${x}>`).join(', ')}`, `Subject: ${encodeHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@${host}>`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body,
    ].join('\r\n');
    c.sock.write(msg.replace(/^\./gm, '..') + '\r\n.\r\n');
    r = await c.read();
    if (r.code !== 250) throw new Error(`SMTP DATA: ${r.text}`);
    await c.cmd('QUIT').catch(() => {});
  } finally { c.sock.destroy(); }
}

function fill(tpl, vars) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

export async function notifyShipment(id, { force = false } = {}) {
  const s = getMailSettings();
  if (!s.enabled && !force) return false;
  const r = q.get('SELECT * FROM shipments WHERE id = ?', id);
  if (!r || r.status === 'cancelled') return false;
  if (r.mode === 'simulation' && !s.sendInSimulation && !force) return false;
  const consignee = json(r.consignee, {});
  if (!consignee.email) return false;
  const carrier = getCarrier(r.carrier);
  const numbers = (r.tracking_numbers || '').split(',').filter(Boolean);
  const shipper = json(r.shipper, {});
  const vars = {
    name: [consignee.contact || consignee.name1].filter(Boolean).join(' '),
    referenz: r.reference || '', sendungsnummern: numbers.join(', '),
    link: numbers[0] ? carrier.trackingUrl(numbers[0]) : '', frachtfuehrer: carrier.name,
    datum: new Date(r.ship_date).toLocaleDateString('de-DE'), absender: shipper.name1 || '',
  };
  await sendMail({ to: consignee.email, subject: fill(s.subject, vars), text: fill(s.body, vars), settings: s });
  q.run("UPDATE shipments SET notified_at = datetime('now') WHERE id = ?", id);
  log.info('mail', `Versandavis für Sendung ${id} an ${consignee.email} gesendet`);
  return true;
}
