// Regelmäßige Prüfungen, die Warnungen setzen oder zurücknehmen (Nummernkreise, DPD-Routendatenbank)
import { q } from '../db.js';
import { listRanges } from './numbers.js';
import { routingInfo } from '../carriers/dpd/routing.js';
import { raiseAlert, resolveAlert, alertSettings, testAlertMail } from './alerts.js';
import { today } from '../util.js';

export { alertSettings, testAlertMail };

const nf = (n) => Number(n).toLocaleString('de-DE');

/** Nummernkreise je Konto: Warnung, wenn die freien Nummern aller aktiven Kreise unter die Warnschwelle fallen */
export function checkRangeAlerts() {
  const ranges = listRanges(null).filter(r => r.active);
  const byAccount = new Map();
  for (const r of ranges) (byAccount.get(r.carrier_account_id) || byAccount.set(r.carrier_account_id, []).get(r.carrier_account_id)).push(r);
  const seen = new Set();
  for (const [accountId, list] of byAccount) {
    const acc = q.get('SELECT name, carrier, active FROM carrier_accounts WHERE id = ?', accountId);
    if (!acc?.active) continue;
    for (const name of new Set(list.map(r => r.name))) {
      const rs = list.filter(r => r.name === name);
      const free = rs.reduce((a, r) => a + r.remaining, 0);
      const warn = Math.max(...rs.map(r => r.warn_remaining || 0));
      const key = `range:${accountId}:${name}`;
      seen.add(key);
      if (free <= warn) {
        raiseAlert(key, {
          level: free === 0 ? 'error' : 'warn',
          title: free === 0 ? `Nummernkreis aufgebraucht: ${name} (${acc.name})` : `Nummernkreis fast aufgebraucht: ${name} (${acc.name})`,
          message: free === 0 ? 'Es können keine Etiketten mehr erzeugt werden. Neuen Nummernbereich beim Frachtführer anfordern (DPD: Depot) und unter Einstellungen → Offline & EDI eintragen.'
            : `Noch ${nf(free)} freie Nummern (Warnschwelle ${nf(warn)}). Rechtzeitig einen neuen Bereich beim Frachtführer anfordern und unter Einstellungen → Offline & EDI eintragen.`,
          link: '#/admin/offline',
        });
      } else resolveAlert(key);
    }
  }
  // Kreise, die es nicht mehr gibt oder die deaktiviert wurden
  for (const a of q.all("SELECT key FROM alerts WHERE key LIKE 'range:%' AND resolved_at IS NULL")) if (!seen.has(a.key)) resolveAlert(a.key);
}

/** DPD-Routendatenbank: Warnung 14 Tage vor Ablauf, Fehler danach (nur wenn DPD offline genutzt wird) */
export function checkRoutingAlert() {
  const offline = q.get("SELECT 1 FROM number_ranges n JOIN carrier_accounts a ON a.id = n.carrier_account_id WHERE a.carrier = 'dpd' AND a.active = 1 AND n.active = 1");
  if (!offline) { resolveAlert('dpd-routing'); return; }
  const info = routingInfo();
  const d = today();
  const soon = new Date(Date.now() + 14 * 86400_000).toLocaleDateString('sv-SE');
  const raw = String(info?.expiration || '').replace(/-/g, '');
  const exp = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : null;
  if (!info) raiseAlert('dpd-routing', { level: 'error', title: 'DPD-Routendatenbank fehlt', message: 'Ohne Routendatenbank druckt DPD offline keine Etiketten. Unter Einstellungen → Offline & EDI importieren.', link: '#/admin/offline' });
  else if (exp && exp < d) raiseAlert('dpd-routing', { level: 'error', title: 'DPD-Routendatenbank abgelaufen', message: `Version ${info.version} war gültig bis ${exp}. Neue Version von DPD holen und importieren.`, link: '#/admin/offline' });
  else if (exp && exp <= soon) raiseAlert('dpd-routing', { level: 'warn', title: 'DPD-Routendatenbank läuft bald ab', message: `Version ${info.version} gilt bis ${exp}. Neue Version von DPD holen und importieren.`, link: '#/admin/offline' });
  else resolveAlert('dpd-routing');
}

export function runAlertChecks() {
  checkRangeAlerts();
  checkRoutingAlert();
}
