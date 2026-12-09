// Zeitgesteuerte Aufgaben: automatischer Tagesabschluss, Hotfolder, Log-Bereinigung
import { q, getSetting, setSetting } from '../db.js';
import { closeDay, openShipments } from './dayclose.js';
import { runInterfaces, migrateLegacyHotfolder } from './interfaces.js';
import { processQueue } from './shipments.js';
import { sendPendingTransfers } from './transfers.js';
import { pollTracking } from './tracking.js';
import { purgeLogs, log } from '../log.js';
import { today, nowHm } from '../util.js';
import { runAlertChecks, checkRangeAlerts } from './alerts-checks.js';
import { onRangeLow } from './numbers.js';
import { scheduledRoutingCheck } from '../carriers/dpd/routing-update.js';

const timers = [];

async function autoClose() {
  const hm = nowHm();
  const d = today();
  const accounts = q.all("SELECT id, name, auto_close_time FROM carrier_accounts WHERE active = 1 AND auto_close_time IS NOT NULL AND auto_close_time != ''");
  for (const a of accounts) {
    if (hm < a.auto_close_time) continue;
    const done = q.get('SELECT id FROM day_closes WHERE carrier_account_id = ? AND close_date = ? AND automatic = 1', a.id, d);
    if (done) continue;
    if (!openShipments(a.id, d).length) continue;
    try { await closeDay(a.id, { date: d, automatic: true, print: false }); }
    catch (e) { log.error('tagesabschluss', `Automatischer Abschluss ${a.name}: ${e.message}`); }
  }
}

function dailyPurge() {
  const d = today();
  if (getSetting('last_purge') === d) return;
  const days = Number(getSetting('logRetentionDays', 90));
  const docDays = Number(getSetting('documentRetentionDays', 180));
  const r = purgeLogs(days);
  // Etiketten-PDFs/ZPL älterer Sendungen entfernen (Sendungsdaten bleiben erhalten)
  const docs = q.run("DELETE FROM documents WHERE created_at < datetime('now', ?)", `-${Math.max(7, docDays)} days`).changes;
  q.run("DELETE FROM print_jobs WHERE created_at < datetime('now', '-30 days')");
  setSetting('last_purge', d);
  log.info('system', `Bereinigung: ${r.app} App-Logs, ${r.comm} Kommunikationslogs, ${docs} Dokumente entfernt`);
}

export function startScheduler() {
  const safe = (fn) => async () => { try { await fn(); } catch (e) { log.error('scheduler', e.message); } };
  timers.push(setInterval(safe(autoClose), 30_000));
  // DPD-Routendatenbank: täglich zur eingestellten Uhrzeit auf neue Version prüfen
  timers.push(setInterval(safe(() => scheduledRoutingCheck(nowHm(), today())), 60_000));
  // Schnittstellen (Datenbank, Hotfolder) – jede mit eigenem Intervall
  try { migrateLegacyHotfolder(); } catch (e) { log.error('scheduler', e.message); }
  timers.push(setInterval(safe(runInterfaces), 5_000));
  // Notbetrieb: gepufferte Sendungen nachsenden; offene Datenübertragungen wiederholen
  timers.push(setInterval(safe(() => processQueue()), 30_000));
  timers.push(setInterval(safe(() => sendPendingTransfers()), 120_000));
  // POD: Sendungsstatus fälliger Sendungen abfragen
  timers.push(setInterval(safe(() => pollTracking()), 300_000));
  timers.push(setInterval(safe(dailyPurge), 3600_000));
  // Warnungen: Nummernkreise sofort beim Unterschreiten, sonst stündlich prüfen (Routendatenbank, Kreise)
  onRangeLow(() => { try { checkRangeAlerts(); } catch (e) { log.error('warnung', e.message); } });
  timers.push(setInterval(safe(runAlertChecks), 3600_000));
  setTimeout(safe(runAlertChecks), 3_000).unref();
  setTimeout(safe(dailyPurge), 5_000).unref();
  timers.forEach(t => t.unref());
}

export function stopScheduler() { timers.splice(0).forEach(clearInterval); }
