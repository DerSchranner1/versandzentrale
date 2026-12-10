// DPD-Routendatenbank (GeoRouting): Import und Routenermittlung nach „DPD Routing Database“ (Tabellen ROUTES, SERVICE, COUNTRY, DEPOTS)
import path from 'node:path';
import { q, tx, getSetting, setSetting } from '../../db.js';
import { unzip } from '../../zip.js';
import { CarrierError } from '../http.js';
import { isGeoRouting, importGeoRouting, geoRoute } from './georouting.js';

const COLUMNS = {
  ROUTES: ['DestinationCountry', 'BeginPostCode', 'EndPostCode', 'ServiceCodes', 'RoutingPlaces', 'SendingDate', 'O-Sort', 'D-Depot', 'GroupingPriority', 'D-Sort', 'BarcodeID'],
  SERVICE: ['ServiceCode', 'ServiceText', 'ServiceMark', 'ServiceElements'],
  COUNTRY: ['ISO-NumCountryCode', 'ISO-Alpha2CountryCode', 'ISO-Alpha3CountryCode', 'DestinationLanguages', 'FlagPostCodeNo', 'PostCodePattern'],
  DEPOTS: ['GeoPostDepotNumber', 'IATALikeCode', 'GroupID', 'Name1', 'Name2', 'Address1', 'Address2', 'PostCode', 'CityName', 'ISO-Alpha2CountryCode', 'Phone', 'Fax', 'Mail', 'WEB'],
};

/** Datei der Routendatenbank parsen: Kopfzeilen "#Parameter:Wert", Datenzeilen mit "|" getrennt */
export function parseTable(text) {
  const meta = {};
  const rows = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\uFEFF/g, '');
    if (!line.trim()) continue;
    if (line.startsWith('#')) {
      const m = /^#\s*([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
      if (m) meta[m[1].toLowerCase()] = m[2].trim();
      continue;
    }
    const parts = line.split('|');
    if (parts.length > 1 && parts[parts.length - 1].trim() === '') parts.pop();
    rows.push(parts.map(x => x.trim()));
  }
  const fields = meta.fields ? meta.fields.split('|').map(s => s.trim()).filter(Boolean) : null;
  return { meta, fields, rows };
}

function toObjects(table, name) {
  const cols = table.fields?.length ? table.fields : COLUMNS[name];
  return table.rows.map(r => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ''])));
}

/** Dateien aus ZIP (auch verschachtelt) bzw. Objekt { name: Buffer } einsammeln */
function collectFiles(input, prefix = '', depth = 0) {
  const raw = Buffer.isBuffer(input) ? unzip(input) : input;
  const out = {};
  for (const [name, buf] of Object.entries(raw)) {
    if (!buf?.length || name.endsWith('/')) continue;
    if (depth < 2 && /\.zip$/i.test(name) && buf.readUInt32LE(0) === 0x04034b50) Object.assign(out, collectFiles(buf, `${prefix}${name}/`, depth + 1));
    else out[`${prefix}${name}`] = buf;
  }
  return out;
}

const KINDS = ['ROUTES', 'SERVICE', 'COUNTRY', 'DEPOTS'];
const COLS = { 11: 'ROUTES', 4: 'SERVICE', 6: 'COUNTRY', 14: 'DEPOTS' };

/** Text dekodieren: UTF-8, sonst Latin-1 (ältere Dateien) */
function decode(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return buf.toString('latin1'); }
}

/**
 * Eine Datei in Tabellen-Abschnitte zerlegen. DPD liefert die Tabellen als Einzeldateien (ROUTES, SERVICE …) oder –
 * beim Download über den Verteilerdienst – alle in einer Datei („customerfile“), jeweils mit eigenem Kopf „#Filename: ROUTES“.
 */
function sections(buf) {
  const marks = [];
  for (let i = buf.indexOf('#Filename:'); i !== -1; i = buf.indexOf('#Filename:', i + 10)) {
    if (i === 0 || buf[i - 1] === 0x0a) marks.push(i);
  }
  if (marks.length < 2) return [buf];
  const parts = [];
  if (marks[0] > 0 && buf.subarray(0, marks[0]).toString('latin1').trim()) parts.push(buf.subarray(0, marks[0]));
  marks.forEach((m, k) => parts.push(buf.subarray(m, marks[k + 1] ?? buf.length)));
  return parts;
}

/** Art eines Abschnitts: #Filename, Feldnamen im Kopf, sonst Spaltenzahl der Datenzeilen */
function classify(head, fileName) {
  const fn = /^#\s*Filename\s*:\s*([^\r\n]+)/im.exec(head)?.[1].trim().toUpperCase().replace(/\.[A-Z0-9]{1,4}$/, '');
  if (fn) return KINDS.includes(fn) ? fn : null;
  if (/DestinationCountry\s*\|\s*BeginPostCode/i.test(head)) return 'ROUTES';
  if (/ServiceCode\s*\|\s*ServiceText/i.test(head)) return 'SERVICE';
  if (/GeoPostDepotNumber/i.test(head)) return 'DEPOTS';
  if (/ISO-NumCountryCode/i.test(head)) return 'COUNTRY';
  if (fileName) {
    const tokens = path.basename(fileName).toUpperCase().replace(/\.[A-Z0-9]{1,4}$/, '').split(/[^A-Z]+/).filter(Boolean);
    const k = KINDS.find(x => tokens.includes(x));
    if (k) return k;
  }
  const line = head.split(/\r?\n/).find(l => l.trim() && !l.startsWith('#'));
  if (!line) return null;
  const n = line.replace(/\|\s*$/, '').split('|').length;
  return COLS[n] || null;
}

/**
 * Importiert die Routendatenbank. files: { DATEINAME: Buffer } oder eine ZIP-Datei (GeoRouteDB_R*.zip bzw. customerfile).
 */
export function importRouting(input, extra = {}) {
  const files = collectFiles(input);
  // neues GeoRouting-Format (eine Datei mit #DEF:GEOROUTING:…-Satzarten) – so liefert der DPD-Verteiler seit 2023
  for (const buf of Object.values(files)) if (isGeoRouting(buf)) return importGeoRouting(buf, extra);
  const byName = {};
  const seen = [];
  for (const [name, buf] of Object.entries(files)) {
    const parts = sections(buf);
    for (const part of parts) {
      const head = part.subarray(0, 4000).toString('latin1');
      const kind = classify(head, parts.length === 1 ? name : null);
      const label = /^#\s*Filename\s*:\s*([^\r\n]+)/im.exec(head)?.[1].trim();
      seen.push(`${name}${parts.length > 1 ? ` → ${label || 'Abschnitt'}` : ''} (${Math.round(part.length / 1024)} KB${kind ? `, ${kind}` : ''})`);
      if (kind && !byName[kind]) byName[kind] = decode(part);
    }
  }
  const missing = KINDS.filter(k => !byName[k]);
  if (missing.length) {
    const first = Object.values(files)[0];
    const peek = first ? first.subarray(0, 160).toString('latin1').replace(/[^\x20-\x7e\u00a0-\u00ff]+/g, '⏎').slice(0, 160) : '';
    throw new CarrierError(`Routendatenbank unvollständig: ${missing.join(', ')} nicht gefunden. Enthalten: ${seen.slice(0, 20).join(', ') || 'keine Dateien'}${peek ? `. Dateianfang: „${peek}“` : ''}`);
  }
  const t = Object.fromEntries(Object.entries(byName).map(([k, v]) => [k, parseTable(v)]));
  const routes = toObjects(t.ROUTES, 'ROUTES');
  tx(() => {
    q.exec('DELETE FROM dpd_routes; DELETE FROM dpd_services; DELETE FROM dpd_countries; DELETE FROM dpd_depots;');
    for (const r of routes) {
      q.run(`INSERT INTO dpd_routes (country, begin_pc, end_pc, services, places, sending_date, o_sort, d_depot, grouping_priority, d_sort, barcode_id)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)`, r.DestinationCountry.toUpperCase(), norm(r.BeginPostCode), norm(r.EndPostCode), r.ServiceCodes, r.RoutingPlaces, r.SendingDate,
      r['O-Sort'], r['D-Depot'], r.GroupingPriority, r['D-Sort'], Number(r.BarcodeID) || 37);
    }
    for (const s of toObjects(t.SERVICE, 'SERVICE')) q.run('INSERT OR REPLACE INTO dpd_services (code, text, mark, elements) VALUES (?,?,?,?)', s.ServiceCode, s.ServiceText, s.ServiceMark, s.ServiceElements);
    for (const c of toObjects(t.COUNTRY, 'COUNTRY')) q.run('INSERT OR REPLACE INTO dpd_countries (num, a2, a3, languages, no_postcode) VALUES (?,?,?,?,?)', c['ISO-NumCountryCode'], c['ISO-Alpha2CountryCode'].toUpperCase(), c['ISO-Alpha3CountryCode'], c.DestinationLanguages, c.FlagPostCodeNo === '1' ? 1 : 0);
    for (const d of toObjects(t.DEPOTS, 'DEPOTS')) q.run('INSERT OR REPLACE INTO dpd_depots (depot, iata, groups, name1, name2, address1, address2, postcode, city, country, phone, fax, mail, web) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      d.GeoPostDepotNumber, d.IATALikeCode, d.GroupID, d.Name1, d.Name2, d.Address1, d.Address2, d.PostCode, d.CityName, d['ISO-Alpha2CountryCode'], d.Phone, d.Fax, d.Mail, d.WEB);
  });
  q.exec('DELETE FROM dpd_geo_routes; DELETE FROM dpd_geo_osort; DELETE FROM dpd_bu; DELETE FROM dpd_network;');
  const info = { format: 'bic7', version: t.ROUTES.meta.version || '', expiration: t.ROUTES.meta.expiration || '', importedAt: new Date().toISOString(), routes: routes.length, services: t.SERVICE.rows.length, countries: t.COUNTRY.rows.length, depots: t.DEPOTS.rows.length, source: 'Datei', ...extra };
  setSetting('dpd_routing', info);
  return info;
}

export function routingInfo() {
  const info = getSetting('dpd_routing', null);
  if (!info) return null;
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return { ...info, expired: info.expiration && info.expiration < today };
}

const norm = (pc) => String(pc || '').toUpperCase().replace(/[\s-]/g, '');

function inRange(pc, begin, end) {
  if (!begin && !end) return true;
  if (!end) return pc === begin;
  if (/^\d+$/.test(pc) && /^\d+$/.test(begin) && /^\d+$/.test(end) && begin.length === end.length) {
    if (pc.length !== begin.length) return false;
    return Number(pc) >= Number(begin) && Number(pc) <= Number(end);
  }
  return pc >= begin && pc <= end;
}

function serviceMatch(list, code) {
  for (const tok of String(list || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const m = /^S?(\d{3})(\d{3})?$/.exec(tok);
    if (!m) continue;
    if (!m[2] && m[1] === code) return true;
    if (m[2] && code >= m[1] && code <= m[2]) return true;
  }
  return false;
}

function placeMatch(list, depot, country, groups) {
  for (const tok of String(list || '').split(',').map(s => s.trim()).filter(Boolean)) {
    if (tok[0] === 'D' && tok.length === 5 && tok.slice(1) === depot) return true;
    if (tok[0] === 'D' && tok.length === 9 && depot >= tok.slice(1, 5) && depot <= tok.slice(5)) return true;
    if (tok[0] === 'C' && tok.slice(1).toUpperCase() === country) return true;
    if (tok[0] === 'G' && groups.includes(tok.slice(1))) return true;
  }
  return false;
}

/**
 * Route ermitteln (Abschnitt 3.7/3.8 der Spezifikation).
 * @returns {{ dDepot, oSort, dSort, groupingPriority, barcodeId, iata, lot, serviceText, serviceMark, countryNum, version }}
 */
export function route({ sendingDepot, serviceCode, country, postalCode, shipDate }) {
  const info = routingInfo();
  if (!info) throw new CarrierError('DPD-Routendatenbank fehlt – unter Einstellungen → Offline & EDI → „DPD-Routendatenbank“ importieren');
  if (info.format === 'georouting') return geoRoute(info, { sendingDepot, serviceCode, country, postalCode, shipDate });
  const cc = String(country || '').toUpperCase();
  const cRow = q.get('SELECT * FROM dpd_countries WHERE a2 = ?', cc);
  if (!cRow) throw new CarrierError(`DPD: Zielland ${cc} nicht in der Routendatenbank`);
  const dep = q.get('SELECT * FROM dpd_depots WHERE depot = ?', String(sendingDepot));
  if (!dep) throw new CarrierError(`DPD: Versanddepot ${sendingDepot} nicht in der Routendatenbank`);
  const svc = q.get('SELECT * FROM dpd_services WHERE code = ?', String(serviceCode));
  if (!svc) throw new CarrierError(`DPD: Servicecode ${serviceCode} unbekannt`);
  const pc = norm(postalCode);
  if (!pc && !cRow.no_postcode) throw new CarrierError('DPD: Postleitzahl fehlt');
  let rows = q.all('SELECT * FROM dpd_routes WHERE country = ?', cc).filter(r => !pc || inRange(pc, r.begin_pc, r.end_pc));
  if (!rows.length) throw new CarrierError(`DPD: keine Route für ${cc}-${postalCode}`);
  const bySvc = rows.filter(r => r.services && serviceMatch(r.services, String(serviceCode)));
  rows = bySvc.length ? bySvc : rows.filter(r => !r.services);
  const groups = String(dep.groups || '').split(',').map(s => s.trim()).filter(Boolean);
  const byPlace = rows.filter(r => r.places && placeMatch(r.places, dep.depot, (dep.country || '').toUpperCase(), groups));
  rows = byPlace.length ? byPlace : rows.filter(r => !r.places);
  if (!rows.length) throw new CarrierError(`DPD: keine Route vom Depot ${sendingDepot} nach ${cc}-${postalCode}`);
  const noDate = rows.filter(r => !r.sending_date);
  if (noDate.length) rows = noDate;
  const r = rows[0];
  const dDep = q.get('SELECT * FROM dpd_depots WHERE depot = ?', r.d_depot);
  return {
    dDepot: r.d_depot, oSort: r.o_sort, dSort: r.d_sort, groupingPriority: r.grouping_priority, barcodeId: r.barcode_id || 37,
    iata: dDep?.iata || '', lot: `${dDep?.iata || ''}${r.grouping_priority || ''}`,
    serviceText: svc.text, serviceMark: svc.mark, countryNum: cRow.num, countryA2: cc,
    version: info.version, ambiguous: rows.length > 1,
    sendingDepotInfo: dep,
  };
}
