// Anmeldung, Sitzungen, Rollen, API-Schlüssel und Druckagent-Tokens
import { q } from './db.js';
import { config } from './config.js';
import { hashPassword, verifyPassword, randomToken, sha256 } from './crypto.js';
import { HttpError, parseCookies } from './http.js';
import { log } from './log.js';

export const COOKIE = 'vz_session';
const ROLE_RANK = { leser: 1, versand: 2, admin: 3 };

export function ensureAdmin() {
  const n = q.get('SELECT COUNT(*) AS n FROM users').n;
  if (n > 0) return;
  const pw = config.adminPassword || randomToken('', 9);
  q.insert('users', { username: 'admin', name: 'Administrator', password_hash: hashPassword(pw), role: 'admin', must_change_password: config.adminPassword ? 0 : 1 });
  const msg = config.adminPassword
    ? 'Benutzer "admin" angelegt (Passwort aus VZ_ADMIN_PASSWORD).'
    : `Benutzer "admin" angelegt. Erstes Passwort: ${pw}  (muss bei der ersten Anmeldung geändert werden)`;
  console.log('\n' + '='.repeat(72) + '\n  ' + msg + '\n' + '='.repeat(72) + '\n');
  log.info('auth', 'Erster Administrator angelegt');
}

// --- Brute-Force-Schutz -----------------------------------------------------
const attempts = new Map();
function checkRate(key) {
  const now = Date.now();
  const a = attempts.get(key) || { n: 0, until: 0, first: now };
  if (a.until > now) throw new HttpError(429, `Zu viele Fehlversuche. Bitte ${Math.ceil((a.until - now) / 1000)} s warten.`);
  return a;
}
function failed(key) {
  const now = Date.now();
  const a = attempts.get(key) || { n: 0, until: 0, first: now };
  if (now - a.first > 15 * 60_000) { a.n = 0; a.first = now; }
  a.n++;
  if (a.n >= 5) a.until = now + Math.min(15 * 60_000, 2 ** (a.n - 5) * 30_000);
  attempts.set(key, a);
}

export function login(username, password, ip, userAgent) {
  const key = `${ip}|${String(username).toLowerCase()}`;
  checkRate(key);
  const u = q.get('SELECT * FROM users WHERE username = ? AND active = 1', String(username || ''));
  if (!u || !verifyPassword(password, u.password_hash)) {
    failed(key);
    log.warn('auth', `Anmeldung fehlgeschlagen: ${username}`, { ip });
    throw new HttpError(401, 'Benutzername oder Passwort falsch');
  }
  attempts.delete(key);
  const sid = randomToken('', 32);
  const expires = new Date(Date.now() + config.sessionHours * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
  q.insert('sessions', { id: sha256(sid), user_id: u.id, expires_at: expires, ip, user_agent: String(userAgent || '').slice(0, 200) });
  q.run("UPDATE users SET last_login = datetime('now') WHERE id = ?", u.id);
  return { sid, user: publicUser(u) };
}

export function logout(sid) {
  if (sid) q.run('DELETE FROM sessions WHERE id = ?', sha256(sid));
}

export function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role, clientId: u.client_id, stationId: u.station_id, mustChangePassword: !!u.must_change_password };
}

export function changePassword(userId, oldPw, newPw, requireOld = true) {
  const u = q.get('SELECT * FROM users WHERE id = ?', userId);
  if (!u) throw new HttpError(404, 'Benutzer nicht gefunden');
  if (requireOld && !verifyPassword(oldPw, u.password_hash)) throw new HttpError(400, 'Altes Passwort ist falsch');
  validatePassword(newPw);
  q.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hashPassword(newPw), userId);
}

export function validatePassword(pw) {
  if (!pw || String(pw).length < 8) throw new HttpError(400, 'Das Passwort muss mindestens 8 Zeichen lang sein');
}

/** Ermittelt den Aufrufer: Sitzung (Cookie), API-Schlüssel oder Druckagent */
export function authenticate(req) {
  const authz = req.headers.authorization || '';
  const apiKey = req.headers['x-api-key'] || (authz.startsWith('Bearer vz_') ? authz.slice(7) : null);
  if (apiKey) {
    const k = q.get('SELECT * FROM api_keys WHERE key_hash = ? AND active = 1', sha256(apiKey));
    if (!k) throw new HttpError(401, 'Ungültiger API-Schlüssel');
    q.run("UPDATE api_keys SET last_used = datetime('now') WHERE id = ?", k.id);
    return { kind: 'apikey', id: k.id, username: `api:${k.name}`, role: k.role, clientId: k.client_id, stationId: k.station_id };
  }
  if (authz.startsWith('Bearer pa_')) {
    const a = q.get('SELECT * FROM print_agents WHERE token_hash = ? AND active = 1', sha256(authz.slice(7)));
    if (!a) throw new HttpError(401, 'Ungültiges Agent-Token');
    return { kind: 'agent', id: a.id, username: `agent:${a.name}`, role: 'agent' };
  }
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (!sid) return null;
  const row = q.get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                     WHERE s.id = ? AND s.expires_at > datetime('now') AND u.active = 1`, sha256(sid));
  if (!row) return null;
  return { kind: 'session', ...publicUser(row), sid };
}

export function requireRole(user, role) {
  if (!user) throw new HttpError(401, 'Bitte anmelden');
  if (role === 'agent') {
    if (user.role !== 'agent') throw new HttpError(403, 'Nur für Druckagenten');
    return;
  }
  if (user.role === 'agent') throw new HttpError(403, 'Druckagenten haben hier keinen Zugriff');
  if ((ROLE_RANK[user.role] || 0) < (ROLE_RANK[role] || 0)) throw new HttpError(403, 'Keine Berechtigung für diese Funktion');
  if (user.mustChangePassword && role !== 'leser-pwchange') {
    // Passwortänderung erzwingen – nur /me und /password erlaubt (geprüft im Router)
  }
}

export function createApiKey(data) {
  const key = randomToken('vz_', 30);
  const id = q.insert('api_keys', { name: data.name, prefix: key.slice(0, 10), key_hash: sha256(key), role: data.role || 'versand', client_id: data.clientId || null, station_id: data.stationId || null });
  return { id, key };
}

export function createAgent(name) {
  const token = randomToken('pa_', 30);
  const id = q.insert('print_agents', { name, prefix: token.slice(0, 10), token_hash: sha256(token) });
  return { id, token };
}
