// Automatische Aktualisierung der DPD-Routendatenbank (GeoRouting) über den Verteildienst von DPD
//
// DPD veröffentlicht die aktuelle Version ohne Zugangsdaten per HTTPS:
//   GET <url>                 → {"version":"JJMMTTVV"}   (z. B. 26120701 = 07.12.2026, Version 01)
//   GET <url>?version=<v>     → ZIP mit ROUTES, SERVICE, COUNTRY, DEPOTS …
// DPD empfiehlt, täglich zu prüfen. Die bisherige Version bleibt aktiv, bis die neue vollständig eingelesen ist.
import { getSetting, setSetting, q } from '../../db.js';
import { importRouting, routingInfo } from './routing.js';
import { raiseAlert, resolveAlert } from '../../services/alerts.js';
import { checkRoutingAlert } from '../../services/alerts-checks.js';
import { log } from '../../log.js';

export const DEFAULT_URL = 'https://esolutions.dpd.com/partnerloesungen/rdbdistributionservice.aspx';
const MAX_ZIP = 200 * 1024 * 1024;

export function autoSettings() {
  return { enabled: true, time: '05:30', url: '', ...getSetting('dpdRoutingAuto', {}) };
}
export function autoState() { return getSetting('dpdRoutingAutoState', null); }

export function saveAutoSettings({ enabled, time, url }) {
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Uhrzeit als HH:MM');
  if (url && !/^https:\/\//i.test(url)) throw new Error('Adresse muss mit https:// beginnen');
  const s = { enabled: enabled !== false, time: time || '05:30', url: String(url || '').trim() };
  setSetting('dpdRoutingAuto', s);
  return s;
}

/** Wird DPD offline genutzt (aktives DPD-Konto mit Anbindung „offline“)? Nur dann lohnt die Prüfung. */
export function dpdOfflineInUse() {
  return q.all("SELECT config FROM carrier_accounts WHERE carrier = 'dpd' AND active = 1").some(a => { try { return JSON.parse(a.config || '{}').connection === 'offline'; } catch { return false; } });
}

async function get(url, timeout) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'versandzentrale' } });
    if (!r.ok) throw new Error(`HTTP ${r.status} von ${new URL(url).host}`);
    return r;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Keine Antwort von ${new URL(url).host} innerhalb von ${Math.round(timeout / 1000)} s`);
    const c = e.cause?.code;
    if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') throw new Error(`${new URL(url).host} nicht erreichbar (DNS) – Internetzugang/Proxy des Servers prüfen`);
    if (c === 'ECONNREFUSED' || c === 'ETIMEDOUT' || c === 'ECONNRESET' || c === 'UND_ERR_CONNECT_TIMEOUT') throw new Error(`Keine Verbindung zu ${new URL(url).host} (${c}) – Firewall muss HTTPS (Port 443) dorthin erlauben`);
    throw e.message === 'fetch failed' ? new Error(`Download von ${new URL(url).host} fehlgeschlagen${c ? ` (${c})` : ''}`) : e;
  } finally { clearTimeout(t); }
}

/**
 * Neue Version prüfen und ggf. laden. force = auch laden, wenn die Version schon installiert ist.
 * @returns {{ status: 'current'|'updated', latest: string, installed?: string, info?: object }}
 */
export async function checkRoutingUpdate({ force = false, reason = 'manuell' } = {}) {
  const cfg = autoSettings();
  const url = process.env.VZ_DPD_ROUTING_URL || cfg.url || DEFAULT_URL;
  const state = { lastCheck: new Date().toISOString(), reason };
  try {
    const r = await get(url, 20_000);
    let j;
    try { j = await r.json(); } catch { throw new Error('Antwort des DPD-Verteildienstes ist kein JSON – Adresse prüfen'); }
    const latest = String(j?.version || '').trim();
    if (!/^[0-9A-Za-z._-]{4,20}$/.test(latest)) throw new Error(`Unerwartete Versionsangabe von DPD: ${JSON.stringify(j).slice(0, 80)}`);
    const cur = routingInfo();
    const installed = cur?.distVersion || cur?.version || '';
    const same = installed === latest || (/^\d{8}$/.test(installed) && /^\d{8}$/.test(latest) && installed > latest);
    if (same && !force) {
      setSetting('dpdRoutingAutoState', { ...state, status: 'current', latest, installed });
      resolveAlert('dpd-routing-update');
      return { status: 'current', latest, installed };
    }
    const dl = await get(`${url}${url.includes('?') ? '&' : '?'}version=${encodeURIComponent(latest)}`, 300_000);
    const len = Number(dl.headers.get('content-length') || 0);
    if (len > MAX_ZIP) throw new Error(`Datei zu groß (${Math.round(len / 1048576)} MB)`);
    const buf = Buffer.from(await dl.arrayBuffer());
    if (buf.length > MAX_ZIP) throw new Error('Datei zu groß');
    if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error(`DPD lieferte keine ZIP-Datei (${buf.subarray(0, 40).toString('latin1').replace(/[^\x20-\x7e]/g, '.')})`);
    const info = importRouting(buf, { distVersion: latest, source: 'automatisch', sourceUrl: new URL(url).host });
    setSetting('dpdRoutingAutoState', { ...state, status: 'updated', latest, installed: latest, previous: installed || null, size: buf.length });
    log.info('dpd', `Routendatenbank automatisch aktualisiert: ${installed || 'keine'} → ${latest} (${info.routes} Routen)`);
    resolveAlert('dpd-routing-update');
    checkRoutingAlert();
    return { status: 'updated', latest, installed: latest, previous: installed || null, info };
  } catch (e) {
    const cur = routingInfo();
    setSetting('dpdRoutingAutoState', { ...state, status: 'error', message: e.message });
    log.warn('dpd', `Routendatenbank: automatische Aktualisierung fehlgeschlagen: ${e.message}`);
    raiseAlert('dpd-routing-update', {
      level: cur?.expired || !cur ? 'error' : 'warn',
      title: 'DPD-Routendatenbank: automatische Aktualisierung fehlgeschlagen',
      message: `${e.message}. ${cur ? `Weiter aktiv ist Version ${cur.version}${cur.expiration ? ` (gültig bis ${String(cur.expiration).replace(/^(\d{4})(\d\d)(\d\d)$/, '$3.$2.$1')})` : ''}.` : 'Es ist noch keine Routendatenbank eingespielt.'} Nächster Versuch beim nächsten Prüftermin, oder unter Einstellungen → Offline & EDI „Jetzt prüfen“.`,
      link: '#/admin/offline',
    });
    throw e;
  }
}

/** Vom Planer jede Minute aufgerufen: einmal täglich zur eingestellten Uhrzeit (bzw. nachholen, wenn der Server aus war) */
export async function scheduledRoutingCheck(nowHm, today) {
  const cfg = autoSettings();
  if (!cfg.enabled || !dpdOfflineInUse()) return;
  const st = autoState();
  const lastDay = st?.lastCheck ? new Date(st.lastCheck).toLocaleDateString('sv-SE') : '';
  if (lastDay === today || nowHm < cfg.time) return;
  // nach einem Fehler höchstens stündlich neu versuchen
  if (st?.status === 'error' && Date.now() - Date.parse(st.lastCheck) < 3600_000) return;
  await checkRoutingUpdate({ reason: 'zeitgesteuert' }).catch(() => {});
}
