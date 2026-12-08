#!/usr/bin/env node
// versandzentrale Druckagent – läuft am Packplatz und druckt auf lokale Drucker (USB, Windows-Freigabe, CUPS, Netzwerk).
// Keine Abhängigkeiten, Node.js ≥ 18.
//
//   node print-agent.js                  (liest agent-config.json im selben Ordner)
//   node print-agent.js --config pfad.json
//   node print-agent.js --list           (zeigt die Drucker dieses Agenten laut Server)
//
// Ziel je Drucker (in der Admin-Oberfläche beim Drucker unter „Ziel am Agenten“ oder in agent-config.json "targets"):
//   tcp://192.168.1.50:9100             Netzwerkdrucker, Rohdaten an Port 9100
//   windows:ZDesigner ZD421-203dpi      Windows-Druckerwarteschlange, Rohdaten (ZPL) über winspool
//   cups:Zebra_ZD421                    CUPS (Linux/macOS): ZPL roh, PDF normal
//   sumatra:HP LaserJet                 PDF unter Windows über SumatraPDF (Pfad in "sumatraPath")
//   cmd:lp -d etiketten -o raw {file}   beliebiger Befehl, {file} = Druckdatei, {copies} = Anzahl
//   file:C:\Druck\Ausgang               Datei in ein Verzeichnis schreiben
//
// Waage: Ist am Packplatz „Waage über Druckagent“ eingestellt, liest der Agent den COM-Port
// (Windows: COM3 über PowerShell/.NET, Linux/macOS: /dev/ttyUSB0 über stty) und schickt den Text an den Server.
import fs from 'node:fs';
import tty from 'node:tty';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { exec, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSION = '0.2.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const cfgPath = args.includes('--config') ? args[args.indexOf('--config') + 1] : path.join(HERE, 'agent-config.json');

if (!fs.existsSync(cfgPath)) {
  console.error(`Konfiguration fehlt: ${cfgPath}\nVorlage: agent-config.example.json kopieren und Server-URL + Token eintragen.`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const SERVER = String(cfg.server || '').replace(/\/+$/, '');
if (!SERVER || !cfg.token) { console.error('In agent-config.json fehlen "server" und/oder "token".'); process.exit(1); }

const log = (...a) => console.log(new Date().toLocaleString('de-DE'), ...a);

async function api(method, p, body) {
  const res = await fetch(`${SERVER}/api/v1${p}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json;
}

function rawTcp(host, port, data) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection({ host, port: Number(port) || 9100 });
    s.setTimeout(15000, () => { s.destroy(); reject(new Error(`Zeitüberschreitung ${host}:${port}`)); });
    s.on('connect', () => s.end(data, () => { resolve(); setTimeout(() => s.destroy(), 1500).unref(); }));
    s.on('error', reject);
  });
}

function run(cmd) {
  return new Promise((resolve, reject) => exec(cmd, { timeout: 60_000, windowsHide: true }, (e, out, err) => e ? reject(new Error((err || e.message).trim())) : resolve(out)));
}
function runFile(file, argv) {
  return new Promise((resolve, reject) => execFile(file, argv, { timeout: 60_000, windowsHide: true }, (e, out, err) => e ? reject(new Error((err || e.message).trim())) : resolve(out)));
}

function targetFor(printer) {
  return cfg.targets?.[String(printer.id)] || cfg.targets?.[printer.name] || printer.config?.agentTarget;
}

async function print(job) {
  const target = targetFor(job.printer);
  if (!target) throw new Error(`Kein Ziel für Drucker "${job.printer.name}" (ID ${job.printer.id}) hinterlegt`);
  const data = Buffer.from(job.data, 'base64');
  const ext = { ZPL: 'zpl', PDF: 'pdf', PNG: 'png' }[job.format] || 'bin';
  const copies = Math.max(1, job.copies || 1);
  const [kind, ...rest] = target.split(':');
  const value = rest.join(':');
  const tmp = () => { const f = path.join(os.tmpdir(), `vz-agent-${job.id}.${ext}`); fs.writeFileSync(f, data); return f; };

  switch (kind) {
    case 'tcp': {
      const m = /^\/\/([^:/]+)(?::(\d+))?/.exec(value);
      if (!m) throw new Error(`Ungültiges Ziel ${target}`);
      for (let i = 0; i < copies; i++) await rawTcp(m[1], m[2] || 9100, data);
      return;
    }
    case 'windows': {
      if (job.format !== 'ZPL') throw new Error('Windows-Rohdruck nur für ZPL – für PDF "sumatra:" verwenden');
      const f = tmp();
      try {
        const ps1 = path.join(HERE, 'windows', 'raw-print.ps1');
        for (let i = 0; i < copies; i++) await runFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-PrinterName', value, '-Path', f]);
      } finally { fs.rmSync(f, { force: true }); }
      return;
    }
    case 'cups': {
      const f = tmp();
      try { await runFile('lp', ['-d', value, '-n', String(copies), ...(job.format === 'ZPL' ? ['-o', 'raw'] : []), f]); }
      finally { fs.rmSync(f, { force: true }); }
      return;
    }
    case 'sumatra': {
      if (job.format === 'ZPL') throw new Error('ZPL kann nicht über SumatraPDF gedruckt werden');
      const f = tmp();
      const exe = cfg.sumatraPath || 'C:\\Program Files\\SumatraPDF\\SumatraPDF.exe';
      try { await runFile(exe, ['-print-to', value, '-print-settings', `${copies}x,noscale`, '-silent', f]); }
      finally { fs.rmSync(f, { force: true }); }
      return;
    }
    case 'cmd': {
      const f = tmp();
      try { await run(value.replaceAll('{file}', JSON.stringify(f)).replaceAll('{copies}', String(copies))); }
      finally { fs.rmSync(f, { force: true }); }
      return;
    }
    case 'file': {
      fs.mkdirSync(value, { recursive: true });
      fs.writeFileSync(path.join(value, `${Date.now()}_${job.kind}_${job.id}.${ext}`), data);
      return;
    }
    default: throw new Error(`Unbekannte Zielart "${kind}" (${target})`);
  }
}

// --- Waage am COM-Port --------------------------------------------------------------
const decodeCmd = (c) => String(c || '').replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\x([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));

function readSerialWindows(r) {
  const script = path.join(HERE, 'windows', 'scale-read.ps1');
  const parity = { none: 'None', even: 'Even', odd: 'Odd', mark: 'Mark', space: 'Space' }[r.parity] || 'None';
  const argv = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Port', r.port, '-Baud', String(r.baudRate), '-DataBits', String(r.dataBits),
    '-Parity', parity, '-StopBits', Number(r.stopBits) === 2 ? 'Two' : 'One', '-TimeoutMs', String(r.timeoutMs),
    '-CommandB64', Buffer.from(decodeCmd(r.command), 'latin1').toString('base64'), '-PatternB64', Buffer.from(r.pattern || '', 'utf8').toString('base64')];
  return new Promise((resolve, reject) => execFile('powershell.exe', argv, { timeout: r.timeoutMs + 5000, windowsHide: true, encoding: 'latin1' },
    (e, out, err) => e ? reject(new Error((err || e.message).trim().slice(0, 300))) : resolve(out)));
}

function readSerialUnix(r) {
  const flag = process.platform === 'darwin' ? '-f' : '-F';
  const parity = r.parity === 'even' ? 'parenb -parodd' : r.parity === 'odd' ? 'parenb parodd' : '-parenb';
  const sttyCmd = `stty ${flag} ${JSON.stringify(r.port)} ${Number(r.baudRate)} cs${Number(r.dataBits) === 7 ? 7 : 8} ${parity} ${Number(r.stopBits) === 2 ? 'cstopb' : '-cstopb'} raw -echo clocal`;
  return run(sttyCmd).then(() => new Promise((resolve, reject) => {
    const fd = fs.openSync(r.port, fs.constants.O_RDWR | fs.constants.O_NOCTTY | (fs.constants.O_NONBLOCK || 0));
    let buf = '', finished = false;
    const re = new RegExp(r.pattern || '([0-9]+[.,][0-9]+)\\s*kg', 'i');
    const stream = new tty.ReadStream(fd);
    const end = (err) => { if (finished) return; finished = true; clearTimeout(timer); stream.destroy(); err ? reject(err) : resolve(buf); };
    const timer = setTimeout(() => end(), r.timeoutMs);
    stream.on('data', (d) => { buf += Buffer.from(d).toString('latin1'); if (re.test(buf)) end(); });
    stream.on('error', end);
    if (r.command) fs.write(fd, Buffer.from(decodeCmd(r.command), 'latin1'), (e) => { if (e) end(e); });
  }));
}

async function handleScale(r) {
  try {
    const raw = process.platform === 'win32' ? await readSerialWindows(r) : await readSerialUnix(r);
    await api('POST', `/agent/scale/${r.id}`, { ok: true, raw });
    log(`Waage ${r.port}: ${raw.trim().slice(-40) || '(keine Daten)'}`);
  } catch (e) {
    log(`FEHLER Waage ${r.port}: ${e.message}`);
    await api('POST', `/agent/scale/${r.id}`, { ok: false, error: e.message }).catch(() => {});
  }
}

async function main() {
  const hello = await api('POST', '/agent/hello', { hostname: os.hostname(), version: VERSION });
  log(`Verbunden mit ${SERVER}. Drucker dieses Agenten:`);
  for (const p of hello.printers) log(`  #${p.id} ${p.name} (${p.language}, ${p.dpi} dpi) → ${targetFor(p) || 'KEIN ZIEL'}`);
  if (args.includes('--list')) return;
  let backoff = 1000;
  for (;;) {
    try {
      const { jobs, scaleRequests = [] } = await api('GET', `/agent/jobs?wait=${cfg.pollWait || 25}`);
      backoff = 1000;
      for (const r of scaleRequests) handleScale(r); // parallel zu Druckaufträgen
      for (const job of jobs) {
        try {
          await print(job);
          await api('POST', `/agent/jobs/${job.id}/result`, { ok: true });
          log(`Gedruckt: Auftrag ${job.id} (${job.kind}, ${job.format}) auf ${job.printer.name}`);
        } catch (e) {
          log(`FEHLER Auftrag ${job.id}: ${e.message}`);
          await api('POST', `/agent/jobs/${job.id}/result`, { ok: false, error: e.message }).catch(() => {});
        }
      }
    } catch (e) {
      log(`Server nicht erreichbar (${e.message}) – neuer Versuch in ${backoff / 1000} s`);
      await new Promise(r => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
}

main().catch(e => { console.error(e.message); process.exit(1); });
