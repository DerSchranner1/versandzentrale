// Konfiguration: Umgebungsvariablen > config.json > Standardwerte
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let fileConfig = {};
const cfgPath = process.env.VZ_CONFIG || path.join(ROOT, 'config.json');
if (fs.existsSync(cfgPath)) {
  try { fileConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); }
  catch (e) { console.error(`config.json kann nicht gelesen werden: ${e.message}`); process.exit(1); }
}

function pick(envName, key, def) {
  if (process.env[envName] !== undefined && process.env[envName] !== '') return process.env[envName];
  if (fileConfig[key] !== undefined) return fileConfig[key];
  return def;
}

const dataDir = path.resolve(ROOT, pick('VZ_DATA_DIR', 'dataDir', 'data'));

export const config = {
  port: Number(pick('VZ_PORT', 'port', 8080)),
  // Port fest vorgegeben? Dann bei belegtem Port nicht ausweichen
  portFixed: (process.env.VZ_PORT !== undefined && process.env.VZ_PORT !== '') || fileConfig.port !== undefined,
  host: pick('VZ_HOST', 'host', '0.0.0.0'),
  dataDir,
  dbFile: path.join(dataDir, 'versandzentrale.db'),
  // Geheimnis zum Verschlüsseln der Zugangsdaten der Frachtführer. Wird beim ersten Start erzeugt.
  secret: pick('VZ_SECRET', 'secret', null),
  sessionHours: Number(pick('VZ_SESSION_HOURS', 'sessionHours', 12)),
  // Hinter einem Reverse-Proxy mit HTTPS: true setzen (Secure-Cookies, X-Forwarded-For)
  trustProxy: String(pick('VZ_TRUST_PROXY', 'trustProxy', 'false')) === 'true',
  hotfolder: path.resolve(ROOT, pick('VZ_HOTFOLDER', 'hotfolder', path.join(dataDir, 'hotfolder'))),
  adminPassword: pick('VZ_ADMIN_PASSWORD', 'adminPassword', null),
  // Timeout für Aufrufe der Frachtführer-APIs in ms
  carrierTimeout: Number(pick('VZ_CARRIER_TIMEOUT', 'carrierTimeout', 30000)),
  // Tests: Frachtführer-URLs überschreiben (z. B. Mock-Server)
  dhlBaseUrl: pick('VZ_DHL_BASE_URL', 'dhlBaseUrl', null),
  dhlAuthUrl: pick('VZ_DHL_AUTH_URL', 'dhlAuthUrl', null),
  dhlTrackUrl: pick('VZ_DHL_TRACK_URL', 'dhlTrackUrl', null),
  dhlTrackGapMs: Number(pick('VZ_DHL_TRACK_GAP_MS', 'dhlTrackGapMs', 5000)),
  silent: String(pick('VZ_SILENT', 'silent', 'false')) === 'true',
};

fs.mkdirSync(config.dataDir, { recursive: true });
