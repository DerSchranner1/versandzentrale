// Geführte Einrichtung: Checkliste mit Status je Schritt (Einstellungen → Einrichtung)
import { q, json, getSetting } from '../db.js';
import { getMailSettings } from './mail.js';
import { alertSettings } from './alerts.js';
import { routingInfo } from '../carriers/dpd/routing.js';

const step = (id, title, status, detail, link, extra = {}) => ({ id, title, status, detail, link, ...extra });
const okCheck = (c) => { const v = json(c, null); return v?.ok ? v : null; };

export function setupStatus() {
  const steps = [];

  // 1. Absender
  const clients = q.all('SELECT id, name, sender FROM clients WHERE active = 1');
  const placeholder = clients.filter(c => { const s = json(c.sender, {}); return !s.street || /bitte unter einstellungen/i.test(s.street) || /example\.com/.test(s.email || ''); });
  steps.push(step('absender', 'Absenderadresse pflegen', placeholder.length ? 'todo' : 'ok',
    placeholder.length ? `Noch Beispieladresse bei: ${placeholder.map(c => c.name).join(', ')} – erscheint so auf dem Etikett` : `${clients.length} Mandant(en) mit Absender`,
    placeholder.length ? `#/admin/mandanten/${placeholder[0].id}` : '#/admin/mandanten'));

  // 2. Frachtführer-Konten
  const accs = q.all('SELECT * FROM carrier_accounts WHERE active = 1 ORDER BY carrier, id');
  const real = accs.filter(a => a.mode !== 'simulation');
  const accItems = accs.map(a => {
    const cfg = json(a.config, {});
    const check = okCheck(a.last_check);
    const offline = cfg.connection === 'offline';
    let status = a.mode === 'simulation' ? 'info' : (a.last_ok_at || check) ? 'ok' : a.last_error_at ? 'warn' : 'todo';
    let detail = a.mode === 'simulation' ? 'Simulation – erzeugt keine echten Sendungen' : a.last_ok_at ? 'Sendungen erfolgreich' : check ? 'Verbindungstest erfolgreich' : a.last_error ? `Fehler: ${a.last_error}` : 'noch nicht getestet – „Verbindung testen“ bzw. Testsendung';
    if (offline && a.mode !== 'simulation') {
      const ranges = q.get('SELECT COUNT(*) AS n FROM number_ranges WHERE carrier_account_id = ? AND active = 1 AND next_value <= range_end', a.id).n;
      const transferOk = okCheck(a.transfer_check);
      const missing = [];
      if (!ranges) missing.push('Nummernkreis');
      if (!cfg.transferMode || cfg.transferMode === 'none') missing.push('Datenübertragung (EDI)');
      else if (cfg.transferMode === 'sftp' && !transferOk) missing.push('SFTP-Test');
      if (a.carrier === 'dpd') { const r = routingInfo(); if (!r) missing.push('Routendatenbank'); else if (r.expired) missing.push('Routendatenbank abgelaufen'); }
      if (missing.length) { status = 'todo'; detail = `Offline: es fehlt ${missing.join(', ')}`; }
    }
    return { id: a.id, carrier: a.carrier, name: a.name, mode: a.mode, offline, status, detail, link: `#/admin/konten/${a.id}${offline && /Datenübertragung|SFTP/.test(detail) ? '/edi' : ''}` };
  });
  steps.push(step('konten', 'Frachtführer-Konten mit echten Zugangsdaten', !real.length ? 'todo' : accItems.some(i => i.mode !== 'simulation' && i.status !== 'ok') ? 'warn' : 'ok',
    !real.length ? 'Alle Konten im Simulationsmodus. Zugangsdaten eintragen, auf „Testumgebung“ stellen, „Verbindung testen“.' : `${real.length} echte(s) Konto/Konten`, '#/admin/konten', { items: accItems }));

  // 3. Drucker
  const printers = q.all('SELECT id, name, driver, language, last_ok_at, last_status, last_error FROM printers WHERE active = 1');
  const tested = printers.filter(p => p.last_ok_at);
  steps.push(step('drucker', 'Etikettendrucker anlegen und Testdruck', tested.some(p => p.driver !== 'browser' && p.driver !== 'file') ? 'ok' : tested.length ? 'warn' : 'todo',
    tested.length ? `Erfolgreich: ${tested.map(p => p.name).join(', ')}${tested.every(p => ['browser', 'file'].includes(p.driver)) ? ' – noch kein echter Etikettendrucker' : ''}` : 'Noch kein erfolgreicher Druck. Drucker anlegen (z. B. Zebra per Netzwerk, Port 9100) und „Testdruck“.',
    '#/admin/drucker', { items: printers.map(p => ({ id: p.id, name: p.name, status: p.last_ok_at ? 'ok' : p.last_status === 'error' ? 'warn' : 'todo', detail: p.last_ok_at ? `zuletzt erfolgreich ${p.last_ok_at}` : p.last_error ? `Fehler: ${p.last_error}` : 'noch nicht getestet', link: `#/admin/drucker/${p.id}` })) }));

  // 4. Packplätze
  const stations = q.all('SELECT s.id, s.name, s.label_printer_id, p.name AS printer, p.driver FROM stations s LEFT JOIN printers p ON p.id = s.label_printer_id WHERE s.active = 1');
  const noPrinter = stations.filter(s => !s.label_printer_id);
  steps.push(step('packplatz', 'Packplätze mit Drucker verbinden', !stations.length || noPrinter.length ? 'todo' : stations.every(s => s.driver === 'browser') ? 'warn' : 'ok',
    !stations.length ? 'Kein Packplatz angelegt' : noPrinter.length ? `Ohne Etikettendrucker: ${noPrinter.map(s => s.name).join(', ')}` : stations.map(s => `${s.name} → ${s.printer}`).join(' · '), '#/admin/packplaetze'));

  // 5. Preislisten
  const rates = q.all('SELECT name FROM rate_tables WHERE active = 1');
  const own = rates.filter(r => !/beispiel/i.test(r.name));
  steps.push(step('preise', 'Eigene Preislisten (Vertragspreise)', own.length ? 'ok' : 'todo',
    own.length ? `${own.length} eigene Preisliste(n)` : 'Nur Beispielpreise – davon hängen Preisvergleich, automatische Frachtführerwahl und Rechnungsprüfung ab', '#/frachtkosten'));

  // 6. Warnungen per E-Mail
  const mail = getMailSettings();
  const alerts = alertSettings();
  steps.push(step('warnungen', 'E-Mail für Störungsmeldungen', mail.enabled && mail.host && alerts.mailTo ? 'ok' : 'todo',
    !mail.enabled || !mail.host ? 'Mailserver (SMTP) noch nicht eingerichtet' : !alerts.mailTo ? 'Empfänger für Warnungen fehlt' : `Warnungen an ${alerts.mailTo}`, '#/admin/einstellungen'));

  // 7. Benutzer
  const users = q.all('SELECT username, role, must_change_password FROM users WHERE active = 1');
  steps.push(step('benutzer', 'Benutzer für die Mitarbeiter', users.length > 1 ? 'ok' : 'optional',
    users.length > 1 ? `${users.length} Benutzer` : 'Nur „admin“ – für den Versand eigene Benutzer mit Rolle „Versand“ anlegen', '#/admin/benutzer'));

  // 8. Schnittstellen (optional)
  const keys = q.all('SELECT name, last_used FROM api_keys WHERE active = 1');
  const ifaces = q.all('SELECT name, kind, last_status FROM interfaces WHERE active = 1');
  steps.push(step('erp', 'ERP-Anbindung (API-Schlüssel / Schnittstelle)', keys.some(k => k.last_used) || ifaces.some(i => i.last_status === 'ok') ? 'ok' : keys.length || ifaces.length ? 'warn' : 'optional',
    keys.length || ifaces.length ? [keys.length ? `${keys.length} API-Schlüssel${keys.some(k => k.last_used) ? ' (in Benutzung)' : ' (noch nicht benutzt)'}` : null, ifaces.length ? `${ifaces.length} Schnittstelle(n)` : null].filter(Boolean).join(' · ') : 'Nur nötig, wenn ein ERP/Shop Sendungen oder Aufträge liefert', '#/admin/schnittstellen', { wizard: 'apikey' }));

  // 9. Datensicherung
  const lastBackup = q.get("SELECT ts FROM audit_log WHERE action = 'backup' ORDER BY id DESC LIMIT 1")?.ts;
  const days = lastBackup ? (Date.now() - Date.parse(lastBackup.replace(' ', 'T') + (lastBackup.endsWith('Z') ? '' : 'Z'))) / 864e5 : null;
  steps.push(step('sicherung', 'Datensicherung', lastBackup && days < 30 ? 'ok' : 'todo',
    lastBackup ? `Letzte Sicherung aus der Oberfläche: ${lastBackup.slice(0, 10)}` : 'Noch keine Sicherung heruntergeladen – plus data/secret.key sichern', '#/admin/system'));

  const counted = steps.filter(s => s.status !== 'optional' && s.status !== 'info');
  return { steps, done: counted.filter(s => s.status === 'ok').length, total: counted.length, dismissed: !!getSetting('setup_dismissed', false) };
}

