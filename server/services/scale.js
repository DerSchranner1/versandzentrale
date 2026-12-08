// Waagen: je Packplatz einstellbar
//   browser – Web Serial direkt im Browser (Chrome/Edge, COM-Port am Packplatz-PC)
//   agent   – COM-/USB-Seriell-Port am PC mit dem Druckagenten (Windows COM3, Linux /dev/ttyUSB0)
//   tcp     – Netzwerkwaage bzw. Seriell-Ethernet-Wandler (z. B. Port 4001/8000)
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { HttpError } from '../http.js';
import { getStation } from './masterdata.js';
import { getSetting } from '../db.js';

export const SCALE_DEFAULTS = { mode: 'none', baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, command: '', pattern: '([0-9]+[.,][0-9]+)\\s*kg', unit: 'kg', timeoutMs: 3000, tcpPort: 4001 };

/** Steuerzeichen-Schreibweise (\r, \n, \x05) in Bytes umsetzen */
export function decodeCommand(cmd) {
  return String(cmd || '').replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\x([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
}

/** Gewicht aus Waagen-Text lesen; liefert kg oder null */
export function parseWeight(text, cfg = {}) {
  const re = new RegExp(cfg.pattern || SCALE_DEFAULTS.pattern, 'i');
  const m = re.exec(String(text));
  if (!m) return null;
  let n = Number(String(m[1] ?? m[0]).replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  if (/^g$/i.test(cfg.unit || '')) n /= 1000;
  return Math.round(n * 1000) / 1000;
}

export function stationScale(stationId) {
  const st = getStation(stationId);
  const global = getSetting('scale', {});
  const cfg = { ...SCALE_DEFAULTS, ...global, ...(st?.settings?.scale || {}) };
  return { station: st, cfg };
}

function readTcp(cfg) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: cfg.host, port: Number(cfg.tcpPort) || 4001 });
    let buf = '';
    const done = (err, val) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => done(new HttpError(504, `Waage ${cfg.host}: keine Gewichtsangabe innerhalb ${cfg.timeoutMs / 1000} s`)), Number(cfg.timeoutMs) || 3000);
    sock.on('connect', () => { if (cfg.command) sock.write(decodeCommand(cfg.command), 'latin1'); });
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      const w = parseWeight(buf, cfg);
      if (w !== null) done(null, { weight: w, raw: buf.slice(-200) });
      if (buf.length > 4000) buf = buf.slice(-1000);
    });
    sock.on('error', (e) => done(new HttpError(502, `Waage ${cfg.host}: ${e.message}`)));
  });
}

// --- Weiterleitung an den Druckagenten ---------------------------------------------
const pending = new Map();   // id → { agentId, request, resolve, reject, timer, taken }
const waiters = new Map();   // agentId → Set<fn> (wartende Long-Polls wecken)

export function agentScaleRequests(agentId) {
  const out = [];
  for (const [id, p] of pending) if (p.agentId === agentId && !p.taken) { p.taken = true; out.push({ id, ...p.request }); }
  return out;
}

export function onAgentWork(agentId, fn) {
  if (!waiters.has(agentId)) waiters.set(agentId, new Set());
  waiters.get(agentId).add(fn);
  return () => waiters.get(agentId)?.delete(fn);
}

export function agentScaleResult(agentId, id, body) {
  const p = pending.get(id);
  if (!p || p.agentId !== agentId) return false;
  pending.delete(id);
  clearTimeout(p.timer);
  if (body.ok === false) { p.reject(new HttpError(502, `Waage am Druckagenten: ${body.error || 'Fehler'}`)); return true; }
  const w = body.weight !== undefined ? Number(body.weight) : parseWeight(body.raw || '', p.cfg);
  if (w === null || !Number.isFinite(w)) p.reject(new HttpError(502, 'Waage am Druckagenten: keine Gewichtsangabe erkannt'));
  else p.resolve({ weight: w, raw: String(body.raw || '').slice(-200) });
  return true;
}

function readViaAgent(cfg) {
  if (!cfg.agentId) throw new HttpError(400, 'Für die Waage ist kein Druckagent eingestellt');
  if (!cfg.port) throw new HttpError(400, 'Für die Waage ist kein Port eingestellt (z. B. COM3 oder /dev/ttyUSB0)');
  const id = randomUUID();
  const agentId = Number(cfg.agentId);
  return new Promise((resolve, reject) => {
    const timeout = (Number(cfg.timeoutMs) || 3000) + 8000; // Agent muss die Anfrage erst abholen
    const timer = setTimeout(() => { pending.delete(id); reject(new HttpError(504, 'Druckagent hat die Waage nicht rechtzeitig gelesen – läuft der Agent?')); }, timeout);
    pending.set(id, {
      agentId, cfg, resolve, reject, timer, taken: false,
      request: { port: cfg.port, baudRate: Number(cfg.baudRate) || 9600, dataBits: Number(cfg.dataBits) || 8, parity: cfg.parity || 'none', stopBits: Number(cfg.stopBits) || 1, command: cfg.command || '', pattern: cfg.pattern || SCALE_DEFAULTS.pattern, unit: cfg.unit || 'kg', timeoutMs: Number(cfg.timeoutMs) || 3000 },
    });
    for (const fn of waiters.get(agentId) || []) fn();
  });
}

/** Gewicht für einen Packplatz lesen (Modus tcp oder agent; browser liest der Browser selbst) */
export async function readScale(stationId) {
  const { station, cfg } = stationScale(stationId);
  if (!station) throw new HttpError(400, 'Kein Packplatz gewählt');
  if (cfg.mode === 'tcp') {
    if (!cfg.host) throw new HttpError(400, 'IP-Adresse der Waage fehlt (Packplatz-Einstellungen)');
    return readTcp(cfg);
  }
  if (cfg.mode === 'agent') return readViaAgent(cfg);
  throw new HttpError(400, cfg.mode === 'browser' ? 'Diese Waage wird direkt im Browser gelesen' : 'Am Packplatz ist keine Waage eingestellt');
}
