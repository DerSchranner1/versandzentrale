// versandzentrale – Einstiegspunkt
import http from 'node:http';
import path from 'node:path';
import { config, ROOT } from './config.js';
import * as db from './db.js';
import { q, getSetting, setSetting } from './db.js';
import { Router, HttpError, readJson, readBody, sendJson, serveStatic, clientIp } from './http.js';
import { authenticate, requireRole, ensureAdmin } from './auth.js';
import { handleMcp } from './mcp.js';
import { VERSION } from './version.js';
import { log } from './log.js';
import { registerCore } from './api/core.js';
import { registerAdmin } from './api/admin.js';
import { seedRates } from './services/rates.js';
import { saveAccount } from './services/masterdata.js';
import { startScheduler, stopScheduler } from './services/scheduler.js';

const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');
const AGENT = path.join(ROOT, 'agent');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': [
    "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "script-src 'self'",
    "frame-src 'self' blob:", "object-src 'self' blob:",
    // Zebra Browser Print läuft lokal auf dem Arbeitsplatz
    "connect-src 'self' http://127.0.0.1:9100 https://127.0.0.1:9101 http://localhost:9100 https://localhost:9101",
  ].join('; '),
};

/** Erststart: Beispiel-Mandant, Simulationskonten, Browser-Drucker, Packplatz */
function seed() {
  ensureAdmin();
  seedRates();
  if (q.get('SELECT COUNT(*) AS n FROM clients').n) { seedExtras(); return; }
  const clientId = q.insert('clients', {
    code: 'HAUPT', name: 'Mein Unternehmen',
    sender: { name1: 'Mein Unternehmen GmbH', street: 'Bitte unter Einstellungen pflegen', houseNo: '1', postalCode: '80331', city: 'München', country: 'DE', email: 'versand@example.com', phone: '+49 89 0000000' },
    return_address: {},
  });
  saveAccount({ clientId, carrier: 'dhl', name: 'DHL (Simulation)', mode: 'simulation', config: {} });
  saveAccount({ clientId, carrier: 'gls', name: 'GLS (Simulation)', mode: 'simulation', config: {} });
  const printerId = q.insert('printers', { name: 'Browser (PDF)', driver: 'browser', language: 'PDF', dpi: 203, config: { labelWidth: 105, labelHeight: 148 } });
  q.insert('stations', { name: 'Packplatz 1', client_id: clientId, label_printer_id: printerId });
  seedExtras();
  log.info('system', 'Erststart: Beispiel-Mandant, Simulationskonten (DHL, GLS, DPD), Drucker und Packplatz angelegt');
}

/** Einmalig nachgereicht (auch für bestehende Installationen): DPD-Simulationskonto und ZPL-Testdrucker */
function seedExtras() {
  const done = getSetting('seeded', {});
  const clientId = q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id;
  if (!done.dpd && clientId) {
    if (!q.get("SELECT 1 FROM carrier_accounts WHERE carrier = 'dpd'")) {
      saveAccount({ clientId, carrier: 'dpd', name: 'DPD (Simulation)', mode: 'simulation', config: { connection: 'online' } });
      log.info('system', 'DPD-Konto (Simulation) angelegt');
    }
    done.dpd = true;
  }
  if (!done.testPrinter) {
    if (!q.get("SELECT 1 FROM printers WHERE driver = 'file' AND language = 'ZPL'")) {
      q.insert('printers', { name: 'Testdrucker ZPL (Datei)', driver: 'file', language: 'ZPL', dpi: 203, config: { directory: path.join(config.dataDir, 'testdrucker'), labelWidth: 105, labelHeight: 148 } });
      log.info('system', `ZPL-Testdrucker angelegt (schreibt nach ${path.join(config.dataDir, 'testdrucker')})`);
    }
    done.testPrinter = true;
  }
  setSetting('seeded', done);
}

export function createApp() {
  const router = new Router();
  registerCore(router);
  registerAdmin(router);

  return http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url, 'http://localhost');
    const ip = clientIp(req, config.trustProxy);
    try {
      if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) return await handleMcp(req, res, url, ip);
      if (url.pathname.startsWith('/api/')) {
        const m = router.match(req.method, url.pathname);
        if (!m) throw new HttpError(404, 'Unbekannte API-Route');
        if (m.methodNotAllowed) throw new HttpError(405, 'Methode nicht erlaubt');
        const { opts, handler } = m.route;
        res.setHeader('Cache-Control', 'no-store');
        let user = null;
        try { user = authenticate(req); } catch (e) { if (!opts.public) throw e; }
        const mutating = !['GET', 'HEAD'].includes(req.method);
        if (mutating && (!user || user.kind === 'session') && req.headers['x-requested-with'] !== 'versandzentrale') {
          throw new HttpError(403, 'Anfrage abgelehnt (fehlender X-Requested-With-Header)');
        }
        if (!opts.public) {
          requireRole(user, opts.role || 'admin');
          if (user.mustChangePassword && !opts.allowPwChange) throw new HttpError(403, 'Bitte zuerst das Passwort ändern', { code: 'PASSWORD_CHANGE_REQUIRED' });
        }
        // Routen mit opts.raw bekommen den Rohinhalt (z. B. CSV), alle anderen JSON
        const body = mutating ? (opts.raw ? await readBody(req) : await readJson(req)) : {};
        const query = Object.fromEntries(url.searchParams);
        const result = await handler({ req, res, params: m.params, query, body, user, ip });
        if (!res.headersSent && !res.writableEnded) sendJson(res, 200, result ?? { ok: true });
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Methode nicht erlaubt');
      if (url.pathname.startsWith('/shared/') && serveStatic(res, SHARED, url.pathname.slice(8))) return;
      if (url.pathname.startsWith('/downloads/')) {
        const f = url.pathname.slice(11);
        if (['print-agent.js', 'windows/raw-print.ps1', 'windows/scale-read.ps1', 'agent-config.example.json'].includes(f) && serveStatic(res, AGENT, f)) return;
        throw new HttpError(404, 'Nicht gefunden');
      }
      if (url.pathname === '/health') return sendJson(res, 200, { ok: true, version: VERSION, uptime: Math.round(process.uptime()) });
      if (serveStatic(res, PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname)) return;
      // SPA: alle anderen Pfade liefern die Oberfläche
      if (!path.extname(url.pathname)) { serveStatic(res, PUBLIC, 'index.html'); return; }
      throw new HttpError(404, 'Nicht gefunden');
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) log.error('http', `${req.method} ${url.pathname}: ${e.message}`, { stack: e.stack?.split('\n').slice(0, 5).join(' | ') });
      if (!res.headersSent) sendJson(res, status, { error: status >= 500 ? `Interner Fehler: ${e.message}` : e.message, details: e.details });
      else res.end();
    }
  });
}

export function start(opts = {}) {
  const { port = config.port, host = config.host } = opts;
  db.open();
  seed();
  const server = createApp();
  server.requestTimeout = 120_000;
  // Port belegt oder (unter Windows häufig) von Hyper-V/WSL reserviert: ohne feste Vorgabe auf den nächsten ausweichen
  const fixed = opts.port !== undefined || config.portFixed;
  let tryPort = port;
  server.on('error', (e) => {
    if (!['EACCES', 'EADDRINUSE'].includes(e.code)) throw e;
    const why = e.code === 'EADDRINUSE' ? 'ist schon belegt (läuft versandzentrale bereits?)' : 'ist gesperrt – unter Windows oft für Hyper-V/WSL/Docker reserviert';
    if (!fixed && tryPort < port + 20) {
      log.warn('system', `Port ${tryPort} ${why} – weiche auf Port ${tryPort + 1} aus. Dauerhaft festlegen: VZ_PORT bzw. „port“ in config.json.`);
      tryPort++;
      setTimeout(() => server.listen(tryPort, host), 50);
      return;
    }
    console.error(`\nversandzentrale kann nicht starten: Port ${tryPort} ${why}.\n` +
      'Anderen Port wählen, z. B.\n  Windows (cmd):        set VZ_PORT=3000 && npm start\n  Windows (PowerShell): $env:VZ_PORT=3000; npm start\n  Linux/macOS:          VZ_PORT=3000 npm start\n' +
      (e.code === 'EACCES' ? 'Reservierte Ports unter Windows anzeigen: netsh interface ipv4 show excludedportrange protocol=tcp\n' : ''));
    process.exit(1);
  });
  server.on('listening', () => {
    const addr = server.address();
    log.info('system', `versandzentrale ${VERSION} läuft auf http://${host === '0.0.0.0' ? 'localhost' : host}:${addr.port}`);
    if (!fixed && addr.port !== port) console.log(`\n  → Im Browser öffnen: http://localhost:${addr.port}\n`);
  });
  server.listen(port, host);
  startScheduler();
  const stop = () => { stopScheduler(); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'server', 'main.js')) start();
