// DPD GeoRouting (Routendatenbank im neuen Format, Pflicht seit 2023): eine Datei mit Satzarten
//   #FILE;<name>;  #VERSION;<nr>;  #DEF:GEOROUTING:<SATZART>;FELD1;FELD2;…;;  <SATZART>;wert1;wert2;…;  #END;
// Satzarten laut DPDgroup GeoRouting-Spezifikation: VERSION, COUNTRY, POSTALCODE, SOCODE, ASCODE, CUSTOMERROUTE,
// CUSTOMERR3OSORT, DEPOTS, BUSINESSUNIT, NETWORK (weitere wie ELEMENTS, SOSERVICEINFO.XX werden übersprungen).
import { q, tx, setSetting, getSetting } from '../../db.js';
const getInfo = () => getSetting('dpd_routing', {});
import { CarrierError } from '../http.js';
import { VERSION, STARTED_COMMIT, STARTED_AT, gitCommit } from '../../version.js';

// Feldreihenfolge laut Spezifikation – nur genutzt, falls in der Datei keine #DEF-Zeile steht
const DOC_FIELDS = {
  VERSION: 'VersionNumber;ValidFrom;ValidTo;BarcodeID',
  COUNTRY: 'CountryCode;ISONumCountryCode;ISOAlpha3CountryCode;DestinationLanguages;FlagPostCodeNo;PostCodePattern;FlagNeedState;PostCodeValidation;CityValidation;FreeTradeArea;DummyCountryCode',
  SOCODE: 'SOCode;ServiceText;ServiceMark;ElementCodes;ASCodeNeeded',
  ASCODE: 'ASCode;ServiceText;ElementCodes',
  CUSTOMERROUTE: 'BuCode;DestinationCountryCode;TradeStatus;BeginPostCode;EndPostCode;Socodes;SoAsCodes;Priority;DDepot;SSort;PartnerCode;DSort',
  CUSTOMERR3OSORT: 'RoutingPlaces;DestinationCountryCode;DDepot;BeginPostCode;EndPostCode;Socodes;SoasCodes;Priority;OSort',
  DEPOTS: 'GeoPostDepotNumber;DepotStr;IATALikeCode;GroupID;CompanyName;CompanyName2;Street;PropNum;Address2;Address3;Floor;Building;CountryCode;State;PostCode;CityName;Phone;Fax;Mail;WEB;BUCode;SGPSLAT;SGPSLONG;DummyDepot;AddressPostCode',
  BUSINESSUNIT: 'BUAlphaStr;BUCode;BUName;BUDefaultCountry;TypeofBU;BUFinancialGroup;BUGeographGroup;BUTechnicalgroup;DPDContract',
  NETWORK: 'NetworkCode;BUCODE;CountryCode;NetworkName',
};
const key = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const pcNorm = (pc) => String(pc || '').toUpperCase().replace(/[\s-]/g, '');

export const isGeoRouting = (buf) => /#DEF[:;]\s*GEOROUTING:/i.test(buf.subarray(0, 20000).toString('latin1'));

/** Datei zeilenweise lesen (auch bei >100 MB ohne riesiges Zeilen-Array) und je Satzart an onRow geben */
function scan(text, onRow) {
  const defs = {};
  const counts = {};
  let fileVersion = '';
  for (let pos = 0; pos < text.length;) {
    let end = text.indexOf('\n', pos);
    if (end === -1) end = text.length;
    let line = text.slice(pos, end);
    pos = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) continue;
    if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    if (line[0] === '#') {
      const d = /^#DEF[:;]\s*GEOROUTING:([^;]+);(.*)$/i.exec(line);
      if (d) defs[key(d[1].replace(/\./g, '_'))] = d[2].split(';').map(key).filter(Boolean);
      const v = /^#VERSION;([^;]*)/i.exec(line);
      if (v) fileVersion = v[1].trim();
      continue;
    }
    const parts = line.split(';');
    const type = key(parts[0].split(':').pop().replace(/\./g, '_'));
    const fields = defs[type] || (DOC_FIELDS[type] ? DOC_FIELDS[type].split(';').map(key) : null);
    counts[type] = (counts[type] || 0) + 1;
    if (!fields) continue;
    const row = {};
    for (let i = 0; i < fields.length; i++) row[fields[i]] = (parts[i + 1] ?? '').trim();
    onRow(type, row);
  }
  return { defs, counts, fileVersion };
}

// Schmale numerische PLZ-Bereiche (≤ WIDE) lassen sich über den Index eng eingrenzen; alle anderen werden extra gesucht
const WIDE = 2000;
const isWide = (b, e) => !b || !/^\d+$/.test(b) || (e && (!/^\d+$/.test(e) || e.length !== b.length || Number(e) - Number(b) > WIDE));

const yyyymmdd = (s) => { const v = String(s || '').replace(/\D/g, ''); return /^20\d{6}$/.test(v) ? v : ''; };

export function importGeoRouting(buf, extra = {}) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = buf.toString('latin1'); }
  const n = { routes: 0, osorts: 0, services: 0, countries: 0, depots: 0, bus: 0 };
  const versions = [];
  let result;
  tx(() => {
    q.exec('DELETE FROM dpd_routes; DELETE FROM dpd_services; DELETE FROM dpd_countries; DELETE FROM dpd_depots; DELETE FROM dpd_geo_routes; DELETE FROM dpd_geo_osort; DELETE FROM dpd_bu; DELETE FROM dpd_network;');
    result = scan(text, (type, r) => {
      switch (type) {
        case 'VERSION': versions.push({ version: r.VERSIONNUMBER, validFrom: r.VALIDFROM, validTo: r.VALIDTO, barcodeId: Number(r.BARCODEID) || 37 }); break;
        case 'COUNTRY':
          q.run('INSERT OR REPLACE INTO dpd_countries (num, a2, a3, languages, no_postcode) VALUES (?,?,?,?,?)', r.ISONUMCOUNTRYCODE || r.COUNTRYCODE, (r.COUNTRYCODE || '').toUpperCase(), r.ISOALPHA3COUNTRYCODE, r.DESTINATIONLANGUAGES, r.FLAGPOSTCODENO === '1' ? 1 : 0);
          n.countries++; break;
        case 'SOCODE':
          q.run('INSERT OR REPLACE INTO dpd_services (code, text, mark, elements) VALUES (?,?,?,?)', r.SOCODE, r.SERVICETEXT, r.SERVICEMARK, r.ELEMENTCODES);
          n.services++; break;
        case 'CUSTOMERROUTE':
          q.run(`INSERT INTO dpd_geo_routes (bu, country, trade_status, begin_pc, end_pc, socodes, soascodes, priority, d_depot, s_sort, partner, d_sort, wide) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            r.BUCODE, (r.DESTINATIONCOUNTRYCODE || '').toUpperCase(), r.TRADESTATUS, pcNorm(r.BEGINPOSTCODE), pcNorm(r.ENDPOSTCODE), r.SOCODES, r.SOASCODES, Number(r.PRIORITY) || 0, r.DDEPOT, r.SSORT, r.PARTNERCODE, r.DSORT,
            isWide(pcNorm(r.BEGINPOSTCODE), pcNorm(r.ENDPOSTCODE)) ? 1 : 0);
          n.routes++; break;
        case 'CUSTOMERR3OSORT':
          q.run(`INSERT INTO dpd_geo_osort (places, country, d_depot, begin_pc, end_pc, socodes, soascodes, priority, o_sort) VALUES (?,?,?,?,?,?,?,?,?)`,
            r.ROUTINGPLACES, (r.DESTINATIONCOUNTRYCODE || '').toUpperCase(), r.DDEPOT, pcNorm(r.BEGINPOSTCODE), pcNorm(r.ENDPOSTCODE), r.SOCODES, r.SOASCODES, Number(r.PRIORITY) || 0, r.OSORT);
          n.osorts++; break;
        case 'DEPOTS':
          q.run(`INSERT OR REPLACE INTO dpd_depots (depot, iata, groups, name1, name2, address1, address2, postcode, city, country, phone, fax, mail, web, depot_str, bu) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            r.GEOPOSTDEPOTNUMBER, r.IATALIKECODE, r.GROUPID, r.COMPANYNAME, r.COMPANYNAME2, [r.STREET, r.PROPNUM].filter(Boolean).join(' '), [r.ADDRESS2, r.ADDRESS3].filter(Boolean).join(', '),
            r.POSTCODE, r.CITYNAME, (r.COUNTRYCODE || '').toUpperCase(), r.PHONE, r.FAX, r.MAIL, r.WEB, r.DEPOTSTR || r.GEOPOSTDEPOTNUMBER, r.BUCODE);
          n.depots++; break;
        case 'BUSINESSUNIT':
          q.run('INSERT OR REPLACE INTO dpd_bu (code, alpha, name, country) VALUES (?,?,?,?)', r.BUCODE, r.BUALPHASTR, r.BUNAME, r.BUDEFAULTCOUNTRY);
          n.bus++; break;
        case 'NETWORK':
          q.run('INSERT INTO dpd_network (country, bu, code, name) VALUES (?,?,?,?)', (r.COUNTRYCODE || '').toUpperCase(), r.BUCODE, r.NETWORKCODE, r.NETWORKNAME);
          break;
        default:
      }
    });
    const missing = [['CUSTOMERROUTE', n.routes], ['SOCODE', n.services], ['COUNTRY', n.countries], ['DEPOTS', n.depots]].filter(([, c]) => !c).map(([k]) => k);
    if (missing.length) {
      const found = Object.entries(result.counts).map(([k, c]) => `${k} ${c}`).join(', ');
      throw new CarrierError(`GeoRouting-Datei unvollständig: keine Sätze ${missing.join(', ')}. Gefunden: ${found || 'nichts'}. Satzarten laut #DEF: ${Object.keys(result.defs).join(', ') || 'keine'}`);
    }
  });
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const cur = pickVersion(versions, today);
  const expiration = versions.map(v => yyyymmdd(v.validTo)).filter(Boolean).sort().at(-1) || '';
  const info = {
    format: 'georouting', version: cur?.version || result.fileVersion, fileVersion: result.fileVersion, expiration, versions: versions.slice(0, 20),
    importedAt: new Date().toISOString(), routes: n.routes, osorts: n.osorts, services: n.services, countries: n.countries, depots: n.depots, businessUnits: n.bus, source: 'Datei', ...extra,
  };
  setSetting('dpd_routing', info);
  return info;
}

/** gültige Version zum Versanddatum: die neueste mit ValidFrom ≤ Datum */
function pickVersion(versions, day) {
  const dated = versions.filter(v => yyyymmdd(v.validFrom));
  if (!dated.length) return versions[0] || null;
  return dated.filter(v => yyyymmdd(v.validFrom) <= day).sort((a, b) => yyyymmdd(b.validFrom).localeCompare(yyyymmdd(a.validFrom)))[0] || null;
}

function pcIn(pc, begin, end) {
  if (!begin) return true;
  if (!pc) return false;
  const e = end || begin;
  if (pc.length !== begin.length || pc.length !== e.length) return false;
  return pc >= begin && pc <= e;
}

/** Service in einer Liste wie „0101,0136“, „101“, „S101“ oder „0101-0109“. Es zählen nur die Ziffern (führende Nullen egal,
 *  beliebige Trennzeichen – auch unsichtbare Zeichen aus der Datei stören nicht). */
const codeNum = (c) => Number(String(c).replace(/\D/g, '')) || 0;
function codeIn(list, code) {
  const want = codeNum(code);
  if (!want) return false;
  for (const tok of String(list || '').match(/\d+(?:\s*-\s*\d+)?/g) || []) {
    const [a, b] = tok.split(/\s*-\s*/).map(Number);
    if (b !== undefined ? (want >= a && want <= b) : a === want) return true;
  }
  return false;
}
const serviceMatch = (row, code) => (!row.socodes && !row.soascodes) || codeIn(row.socodes, code);
const specificity = (r) => (r.begin_pc ? 1e9 - ((Number.parseInt(r.end_pc || r.begin_pc, 36) - Number.parseInt(r.begin_pc, 36)) || 0) : 0);
const best = (rows) => rows.sort((a, b) => (b.priority - a.priority) || (specificity(b) - specificity(a)))[0];

/** Alle Routen, deren PLZ-Bereich passt (Service noch egal) – über den Index (Land, breit/schmal, PLZ-Beginn) */
function routeRowsByPlz(codes, pc) {
  const ph = codes.map(() => '?').join(',');
  return [
    // breite/allgemeine Bereiche (auch ohne PLZ) – wenige Zeilen
    ...q.all(`SELECT * FROM dpd_geo_routes WHERE country IN (${ph}) AND wide = 1 AND begin_pc <= ? AND (end_pc >= ? OR end_pc = '')`, ...codes, pc, pc),
    // schmale numerische Bereiche
    ...(pc && /^\d+$/.test(pc) ? q.all(`SELECT * FROM dpd_geo_routes WHERE country IN (${ph}) AND wide = 0 AND begin_pc BETWEEN ? AND ? AND (end_pc >= ? OR (end_pc = '' AND begin_pc = ?))`, ...codes, String(Math.max(0, Number(pc) - WIDE)).padStart(pc.length, '0'), pc, pc, pc) : []),
  ].filter(r => pcIn(pc, r.begin_pc, r.end_pc));
}

/** Route nach GeoRouting-Spezifikation (Abschnitt Routing-Algorithmus) */
export function geoRoute(info, { sendingDepot, serviceCode, country, postalCode, shipDate }) {
  const day = String(shipDate || new Date().toISOString().slice(0, 10)).replace(/-/g, '').slice(0, 8);
  const ver = pickVersion(info.versions || [], day);
  if ((info.versions || []).length && !ver) throw new CarrierError('DPD: Routendatenbank für das Versanddatum noch nicht gültig (ROUTING OUTDATED)');
  const cc = String(country || '').toUpperCase();
  const cRow = q.get('SELECT * FROM dpd_countries WHERE a2 = ? OR num = ?', cc, cc);
  if (!cRow) throw new CarrierError(`DPD: Zielland ${cc} nicht in der Routendatenbank`);
  const codes = [cRow.a2, cRow.num, cRow.a3].filter(Boolean);
  const dep = q.get('SELECT * FROM dpd_depots WHERE depot = ? OR depot_str = ?', String(sendingDepot), String(sendingDepot));
  if (!dep) throw new CarrierError(`DPD: Versanddepot ${sendingDepot} nicht in der Routendatenbank`);
  const code = String(serviceCode).padStart(3, '0');
  const svc = q.get("SELECT * FROM dpd_services WHERE code = ? OR (ltrim(code, '0') = ltrim(?, '0') AND ltrim(?, '0') <> '') ORDER BY length(code) DESC", code, code, code);
  if (!svc) throw new CarrierError(`DPD: Servicecode (SOCode) ${code} unbekannt`);
  // Die PLZ immer verwenden, wenn eine da ist: das Kennzeichen FlagPostCodeNo im COUNTRY-Satz ist je Datei unterschiedlich belegt
  // und darf nicht dazu führen, dass nur noch Routen ohne PLZ-Bereich gefunden werden.
  const pc = pcNorm(postalCode);
  if (!pc && !cRow.no_postcode) throw new CarrierError('DPD: Postleitzahl fehlt');
  const ph = codes.map(() => '?').join(',');
  const cand = routeRowsByPlz(codes, pc).filter(r => serviceMatch(r, code));
  // Routen der eigenen Geschäftseinheit (BU des Versanddepots) haben Vorrang vor denen anderer BUs
  const own = dep.bu ? cand.filter(x => !x.bu || x.bu === dep.bu) : [];
  let r = best(own.length ? own : cand);
  if (!r) {
    // Sicherheitsnetz: ohne Index alle Routen des Landes prüfen (falls Bereiche in der Datei anders aufgebaut sind)
    const all = q.all(`SELECT * FROM dpd_geo_routes WHERE country IN (${ph})`, ...codes).filter(x => pcIn(pc, x.begin_pc, x.end_pc) && serviceMatch(x, code));
    const allOwn = dep.bu ? all.filter(x => !x.bu || x.bu === dep.bu) : [];
    r = best(allOwn.length ? allOwn : all);
  }
  if (!r) {
    const byPlz = routeRowsByPlz(codes, pc);
    throw new CarrierError(`DPD: keine Route für ${cc}-${postalCode} mit Service ${code} (${byPlz.length} Routen zur PLZ, keine mit diesem Service) – Details unter Einstellungen → Offline & EDI → „Route testen“`);
  }
  const dDep = q.get('SELECT * FROM dpd_depots WHERE depot = ?', r.d_depot);
  const bu = r.bu ? q.get('SELECT * FROM dpd_bu WHERE code = ?', r.bu) : null;
  // O-Sort: Routingort passt auf Versanddepot (D), BU (B), Versandland (C) oder ist leer
  const places = (p) => !p || String(p).split(/[,|\s]+/).filter(Boolean).some(t => {
    const k = t[0].toUpperCase(), v = t.slice(1);
    return (k === 'D' && (v === dep.depot || v === dep.depot_str)) || (k === 'B' && v === dep.bu) || (k === 'C' && v.toUpperCase() === (dep.country || '').toUpperCase());
  });
  const os = best(q.all(`SELECT * FROM dpd_geo_osort WHERE country IN (${ph}, '') AND d_depot IN (?, '')`, ...codes, r.d_depot)
    .filter(o => (!o.d_depot || o.d_depot === r.d_depot) && pcIn(pc, o.begin_pc, o.end_pc) && serviceMatch(o, code) && places(o.places)));
  return {
    dDepot: r.d_depot, dDepotStr: dDep?.depot_str || r.d_depot, oSort: os?.o_sort || '', dSort: r.d_sort || '', sSort: r.s_sort || '',
    groupingPriority: '', barcodeId: ver?.barcodeId || 37, iata: dDep?.iata || '', lot: r.s_sort || dDep?.iata || '', buAlpha: bu?.alpha || '',
    serviceText: svc.text, serviceMark: svc.mark, countryNum: cRow.num, countryA2: cRow.a2 || cc,
    version: ver?.version || info.version, ambiguous: cand.filter(x => x.priority === r.priority).length > 1, sendingDepotInfo: dep,
  };
}

/** Diagnose für „Route testen“: was steht für Land/PLZ in der Datenbank – unabhängig vom Service */
export function geoDiagnose({ country, postalCode, serviceCode, sendingDepot }) {
  const cc = String(country || 'DE').toUpperCase();
  const cRow = q.get('SELECT * FROM dpd_countries WHERE a2 = ? OR num = ?', cc, cc);
  const codes = cRow ? [cRow.a2, cRow.num, cRow.a3].filter(Boolean) : [cc];
  const ph = codes.map(() => '?').join(',');
  const pc = pcNorm(postalCode);
  const code = String(serviceCode || '').padStart(3, '0');
  const total = q.get(`SELECT COUNT(*) AS n FROM dpd_geo_routes WHERE country IN (${ph})`, ...codes).n;
  const countryValues = q.all('SELECT country, COUNT(*) AS n FROM dpd_geo_routes GROUP BY country ORDER BY n DESC LIMIT 12');
  const near = pc ? q.all(`SELECT * FROM dpd_geo_routes WHERE country IN (${ph}) AND begin_pc <= ? ORDER BY begin_pc DESC LIMIT 400`, ...codes, pc) : [];
  const matching = [...q.all(`SELECT * FROM dpd_geo_routes WHERE country IN (${ph}) AND (begin_pc = '' OR begin_pc IS NULL)`, ...codes), ...near]
    .filter(r => pcIn(pc, r.begin_pc, r.end_pc));
  const foundIds = new Set(routeRowsByPlz(codes, pc).map(r => r.id));
  const row = (r) => ({ found: foundIds.has(r.id), bu: r.bu, country: r.country, trade: r.trade_status, from: r.begin_pc, to: r.end_pc, socodes: r.socodes, soascodes: r.soascodes, priority: r.priority, dDepot: r.d_depot, sSort: r.s_sort, dSort: r.d_sort, serviceOk: serviceMatch(r, code) });
  const byPlz = matching.length;
  let result = null, error = null;
  try { result = geoRoute(getInfo(), { sendingDepot, serviceCode: code, country: cc, postalCode, shipDate: null }); } catch (e) { error = e.message; }
  return {
    country: cRow, service: q.get("SELECT * FROM dpd_services WHERE code = ? OR (ltrim(code, '0') = ltrim(?, '0') AND ltrim(?, '0') <> '')", code, code, code), serviceCount: q.get('SELECT COUNT(*) AS n FROM dpd_services').n,
    services: q.all('SELECT code, text, mark FROM dpd_services ORDER BY code LIMIT 60'),
    routesForCountry: total, countryValues, matching: matching.slice(0, 40).map(row), sample: near.slice(0, 8).map(row),
    sendingDepot: q.get('SELECT depot, depot_str, name1, city, bu FROM dpd_depots WHERE depot = ? OR depot_str = ?', String(sendingDepot || ''), String(sendingDepot || '')),
    result, error, flagNoPostcode: !!cRow?.no_postcode, code, codeNum: codeNum(code), matchingCount: byPlz, server: { version: VERSION, startedCommit: STARTED_COMMIT, startedAt: STARTED_AT, nowCommit: gitCommit() },
  };
}
