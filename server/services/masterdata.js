// Stammdaten: Mandanten, Frachtführer-Konten, Packplätze
import { q, json } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { getCarrier } from '../carriers/index.js';
import { HttpError } from '../http.js';

export function clientRow(r) {
  if (!r) return null;
  return { id: r.id, code: r.code, name: r.name, sender: json(r.sender, {}), returnAddress: json(r.return_address, {}), settings: json(r.settings, {}), active: !!r.active };
}

export function getClient(id) { return clientRow(q.get('SELECT * FROM clients WHERE id = ?', id)); }
export function listClients() { return q.all('SELECT * FROM clients ORDER BY name').map(clientRow); }

export function accountRow(r, withSecrets = false) {
  if (!r) return null;
  const carrier = getCarrier(r.carrier);
  let secrets = {};
  try { secrets = r.secrets ? decrypt(r.secrets) : {}; } catch { secrets = {}; }
  const out = {
    id: r.id, clientId: r.client_id, carrier: r.carrier, carrierName: carrier.name, name: r.name, mode: r.mode,
    config: json(r.config, {}), autoCloseTime: r.auto_close_time, active: !!r.active, updatedAt: r.updated_at,
  };
  if (withSecrets) out.secrets = secrets;
  else out.secretsSet = Object.fromEntries(carrier.accountFields.filter(f => f.secret).map(f => [f.key, !!secrets[f.key]]));
  return out;
}

export function loadAccount(id) {
  const r = q.get('SELECT * FROM carrier_accounts WHERE id = ?', id);
  if (!r) throw new HttpError(404, `Frachtführer-Konto ${id} nicht gefunden`);
  return accountRow(r, true);
}

export function listAccounts({ clientId, activeOnly } = {}) {
  return q.all(`SELECT * FROM carrier_accounts WHERE (:c IS NULL OR client_id = :c) AND (:a = 0 OR active = 1) ORDER BY carrier, name`,
    { c: clientId ?? null, a: activeOnly ? 1 : 0 }).map(r => accountRow(r));
}

/** Speichert ein Konto; geheime Felder: leer = unverändert, null = löschen */
export function saveAccount(data, id = null) {
  const carrier = getCarrier(data.carrier);
  const existing = id ? q.get('SELECT * FROM carrier_accounts WHERE id = ?', id) : null;
  let secrets = existing?.secrets ? decrypt(existing.secrets) : {};
  const conf = {};
  for (const f of carrier.accountFields) {
    const v = data.config?.[f.key];
    if (f.secret) {
      if (v === null) delete secrets[f.key];
      else if (v !== undefined && v !== '') secrets[f.key] = String(v);
    } else if (v !== undefined) conf[f.key] = v;
  }
  if (!['simulation', 'sandbox', 'production'].includes(data.mode)) throw new HttpError(400, 'Ungültiger Modus');
  if (data.autoCloseTime && !/^\d{2}:\d{2}$/.test(data.autoCloseTime)) throw new HttpError(400, 'Uhrzeit für automatischen Abschluss als HH:MM angeben');
  for (const f of carrier.accountFields) {
    if (Array.isArray(f.required) && f.required.includes(data.mode)) {
      const has = f.secret ? !!secrets[f.key] : !!conf[f.key];
      if (!has && !(data.carrier === 'dhl' && data.mode === 'sandbox' && ['gkpUser', 'gkpPassword', 'ekp'].includes(f.key))) {
        throw new HttpError(400, `Pflichtfeld fehlt: ${f.label}`);
      }
    }
    if (f.pattern && conf[f.key] && !new RegExp(f.pattern).test(String(conf[f.key]))) throw new HttpError(400, `Ungültiger Wert: ${f.label}`);
  }
  const row = {
    client_id: data.clientId, carrier: data.carrier, name: data.name || carrier.name, mode: data.mode,
    config: conf, secrets: encrypt(secrets), auto_close_time: data.autoCloseTime || null, active: data.active !== false,
  };
  if (id) { q.update('carrier_accounts', id, { ...row, updated_at: new Date().toISOString().replace('T', ' ').slice(0, 19) }); return id; }
  return q.insert('carrier_accounts', row);
}

export function stationRow(r) {
  if (!r) return null;
  return { id: r.id, name: r.name, clientId: r.client_id, labelPrinterId: r.label_printer_id, documentPrinterId: r.document_printer_id, settings: json(r.settings, {}), active: !!r.active };
}
export function getStation(id) { return id ? stationRow(q.get('SELECT * FROM stations WHERE id = ?', id)) : null; }
