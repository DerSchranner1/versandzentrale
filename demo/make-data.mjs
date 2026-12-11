// Demo-Daten: startet den echten Server mit leerer Datenbank, legt realistische Beispieldaten an
// (30 Tage Versand, Tagesabschlüsse, Sendungsstatus, Rechnungsprüfung, Schnittstellen …) und speichert
// die Antworten der API als Schnappschuss für die Demo-Oberfläche (demo/mock.js).
//   node --disable-warning=ExperimentalWarning demo/make-data.mjs dist/demo
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';

// optional: sharp verkleinert die Vorschaubilder deutlich (4-Farben-PNG); ohne sharp bleiben sie wie von pdftoppm
let sharp = null;
for (const p of [process.cwd(), process.env.VZ_TOOLS_DIR].filter(Boolean)) { try { sharp = createRequire(path.join(p, 'x.js'))('sharp'); break; } catch { /* nicht installiert */ } }

const OUT = path.resolve(process.argv[2] || 'dist/demo');
fs.mkdirSync(OUT, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-demo-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';
process.env.VZ_ADMIN_PASSWORD = 'Demo-Admin-2026';

// Zufall mit festem Startwert → bei jedem Lauf dieselben Daten
let seed = 20261209;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const chance = (p) => rnd() < p;

// GLS-Testsystem, das gerade ausfällt (für Notbetrieb und Kommunikationsprotokoll)
const down = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('Service Unavailable'); }); });
await new Promise(r => down.listen(0, '127.0.0.1', r));

const main = await import('../server/main.js');
const server = main.start({ port: 0, host: '127.0.0.1' });
await new Promise(r => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}/api/v1`;
const db = await import('../server/db.js');
const { q } = db;
const md = await import('../server/services/masterdata.js');
const numbers = await import('../server/services/numbers.js');
const routing = await import('../server/carriers/dpd/routing.js');
const alertsSvc = await import('../server/services/alerts.js');

let cookie = '';
async function call(method, p, body, { raw = false, ok = true } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'X-Requested-With': 'versandzentrale', Cookie: cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  if (raw) return r;
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  if (ok && !r.ok) throw new Error(`${method} ${p}: ${r.status} ${typeof j === 'string' ? j.slice(0, 200) : j.error}`);
  return j;
}
await call('POST', '/auth/login', { username: 'admin', password: 'Demo-Admin-2026' });

// --- Stammdaten -----------------------------------------------------------------
let meta = await call('GET', '/meta');
const clientId = meta.clients[0].id;
const sender = { name1: 'Mustermann Versand GmbH', name2: 'Lager Wang', street: 'Hagsdorfer Straße', houseNo: '3', postalCode: '85368', city: 'Wang', country: 'DE', phone: '08761 72000', email: 'versand@mustermann-versand.example' };
await call('PUT', `/admin/clients/${clientId}`, { code: 'MV', name: 'Mustermann Versand GmbH', sender, returnAddress: { ...sender, name2: 'Retourenannahme' } });
await call('PUT', '/admin/settings', { fcc: { tolerance: { abs: 0.05, percent: 1 }, fuelSurcharges: { dhl: [{ from: '2026-10', percent: 14.5 }, { from: '2026-12', percent: 15.25 }], gls: [{ from: '2026-11', percent: 13 }], dpd: [{ from: '2026-11', percent: 16.5 }] } } });

const accs = await call('GET', '/admin/accounts');
const dhlAcc = accs.find(a => a.carrier === 'dhl').id;
const glsAcc = accs.find(a => a.carrier === 'gls').id;
md.saveAccount({ ...md.loadAccount(dhlAcc), name: 'DHL Paket (Simulation)', clientId, config: { ...md.loadAccount(dhlAcc).config, queueOnFailure: true } }, dhlAcc);

// DPD offline mit Routendatenbank (synthetisch, nur für die Demo) und Nummernkreis
const R = (rows) => rows.map(r => r.join('|') + '|').join('\n');
routing.importRouting({
  'ROUTES.txt': Buffer.from(`#Version: 20261201\n#Expiration: 20270131\n#Fields: DestinationCountry|BeginPostCode|EndPostCode|ServiceCodes|RoutingPlaces|SendingDate|O-Sort|D-Depot|GroupingPriority|D-Sort|BarcodeID|\n${R([
    ['DE', '01000', '19999', '', '', '', '31', '0110', '', 'B14', '37'], ['DE', '20000', '29999', '', '', '', '22', '0120', '', 'H07', '37'], ['DE', '30000', '39999', '', '', '', '23', '0130', '', 'N33', '37'],
    ['DE', '40000', '59999', '', '', '', '41', '0140', '', 'D21', '37'], ['DE', '60000', '69999', '', '', '', '52', '0160', '', 'F45', '37'], ['DE', '70000', '79999', '', '', '', '61', '0170', '', 'S18', '37'],
    ['DE', '80000', '87999', '', '', '', '14', '0182', '', 'H52', '37'], ['DE', '88000', '89999', '', '', '', '15', '0185', '', 'U11', '37'], ['DE', '90000', '99999', '', '', '', '12', '0190', '', 'N08', '37']])}\n`, 'latin1'),
  'SERVICE.txt': Buffer.from('#Fields: ServiceCode|ServiceText|ServiceMark|ServiceElements|\n101|D||001|\n327|D-PREDICT|P|001,013|\n109|D-COD|N|001,010|\n136|KP||001|\n328|KP-PREDICT|P|001,013|\n', 'latin1'),
  'COUNTRY.txt': Buffer.from('#Fields: ISO-NumCountryCode|ISO-Alpha2CountryCode|ISO-Alpha3CountryCode|DestinationLanguages|FlagPostCodeNo|PostCodePattern|\n276|DE|DEU|DE||\n', 'latin1'),
  'DEPOTS.txt': Buffer.from(`#Fields: GeoPostDepotNumber|IATALikeCode|GroupID|Name1|Name2|Address1|Address2|PostCode|CityName|ISO-Alpha2CountryCode|Phone|Fax|Mail|WEB|\n${R([
    ['0163', 'NUE', '', 'DPD Depot Nürnberg-Feucht', '', 'Industriestraße 9', '', '90537', 'Feucht', 'DE', '09128 7000', '', '', ''],
    ...['0110:BER', '0120:HAM', '0130:HAJ', '0140:DUS', '0160:FRA', '0170:STR', '0182:MUC', '0185:FDH', '0190:NUE'].map(x => [x.split(':')[0], x.split(':')[1], '', `Depot ${x.split(':')[0]}`, '', '', '', '', '', 'DE', '', '', '', ''])])}\n`, 'latin1'),
});
const dpdAcc = md.saveAccount({ carrier: 'dpd', name: 'DPD Offline (Simulation)', clientId, mode: 'simulation', active: true,
  config: { connection: 'offline', delisId: 'mustermann01', sendingDepot: '0163', customerNumber: '163123456', transferMode: 'directory', transferDirectory: '/srv/versand/dpd-out', codIban: 'DE02120300000000202051', codAccountHolder: 'Mustermann Versand GmbH' } });
// Vertragspreise (verhandelt, je Konto) – die Beispielpreise bleiben als allgemeine Listen daneben
const rule = (label, calc, amount, when = 'always', extra = {}) => ({ label, calc, amount, when, fuel: true, ...extra });
const dhlContract = await call('POST', '/fcc/rates', { carrier: 'dhl', product: 'V01PAK', name: 'DHL Paket – Vertrag 2026', accountId: dhlAcc, validFrom: '2026-01-01', validTo: '2026-12-31',
  note: 'Rahmenvertrag vom 14.11.2025, Staffel ab 25.000 Pakete/Jahr. Ansprechpartner: Vertrieb Region Süd.',
  zones: [{ name: 'Inseln', countries: 'DE', postalCodes: '18565 25849 25859 25863 25869 25938 25946 25980 25992 25996 25997 25999 26465 26474 26486 26548 26571 26579 26757 27498' }, { name: 'DE', countries: 'DE' }],
  prices: [[1, 3.49], [2, 3.79], [5, 4.29], [10, 5.39], [20, 7.19], [31.5, 9.49]].flatMap(([w, p]) => [{ zone: 'DE', maxWeight: w, price: p }, { zone: 'Inseln', maxWeight: w, price: Math.round((p + 4.5) * 100) / 100 }]),
  options: { roundUp: 0.1, minPrice: 3.49 },
  rules: [rule('Maut', 'kg', 0.012), rule('Energiezuschlag', 'pctFreight', 1.5), rule('Sperrgut', 'parcel', 22, 'girth', { value: 300 }), rule('Überlänge', 'parcel', 12.5, 'length', { value: 120 }),
    rule('', 'shipment', 2.2, 'service', { value: 'cashOnDelivery', fuel: false }), rule('Nachnahme Inkasso', 'pctValue', 0.8, 'service', { value: 'cashOnDelivery', min: 0.5, fuel: false }),
    rule('Transportversicherung bis 2.500 €', 'shipment', 6, 'service', { value: 'additionalInsurance', vMax: 2500 }), rule('Transportversicherung bis 25.000 €', 'shipment', 18, 'service', { value: 'additionalInsurance', vMin: 2500 }),
    rule('', 'shipment', 1.4, 'service', { value: 'visualCheckOfAge' }), rule('', 'shipment', 2.1, 'service', { value: 'identCheck' }), rule('', 'shipment', 0, 'service', { value: 'preferredNeighbour' }),
    rule('Packstation/Filiale', 'shipment', -0.15, 'consignee', { value: 'locker' }), rule('Peak Season', 'parcel', 0.25, 'season', { value: '11-20', value2: '12-24' })] });
await call('POST', `/fcc/rates/${dhlContract.id}/copy`, { name: 'DHL Paket – Vertrag 2027', validFrom: '2027-01-01', percent: 3.9, surcharges: true, endPrevious: true });
await call('POST', '/fcc/rates', { carrier: 'gls', product: 'PARCEL', name: 'GLS Paket – Vertrag 2026', accountId: glsAcc, validFrom: '2026-03-01', note: 'Angebot vom 02.02.2026, Zone „Nah“ = eigene Region Bayern.',
  zones: [{ name: 'Nah', countries: 'DE', postalCodes: '80-87 90-97' }, { name: 'DE', countries: 'DE' }, { name: 'EU 1', countries: 'AT BE NL LU DK FR CZ PL' }, { name: 'EU 2', countries: 'IT ES PT SE FI IE SK SI HU HR RO BG GR EE LV LT' }],
  prices: [...[[2, 3.55], [5, 3.95], [10, 4.95], [20, 6.85], [31.5, 8.9], [40, 12.4]].map(([w, p]) => ({ zone: 'Nah', maxWeight: w, price: p })),
    ...[[2, 3.85], [5, 4.35], [10, 5.45], [20, 7.45], [31.5, 9.7], [40, 13.6]].map(([w, p]) => ({ zone: 'DE', maxWeight: w, price: p })),
    ...[[5, 8.9], [10, 11.2], [20, 14.9], [31.5, 19.5, 0.35], [40, 23.9, 0.35]].map(([w, p, k]) => ({ zone: 'EU 1', maxWeight: w, price: p, ...(k ? { perKg: k } : {}) })),
    ...[[5, 11.4], [10, 14.2], [20, 18.9], [31.5, 24.5, 0.45], [40, 29.9, 0.45]].map(([w, p, k]) => ({ zone: 'EU 2', maxWeight: w, price: p, ...(k ? { perKg: k } : {}) }))],
  options: { volumetricDivisor: 5000, roundUp: 0.5 },
  rules: [rule('Maut', 'parcel', 0.12, 'always', { countries: 'DE' }), rule('Inselzuschlag', 'shipment', 14.5, 'postal', { value: '18565 25849 25938 25946 25980 25992 25996 25997 25999 26465 26474 26486 26548 26571 26579 26757 27498', countries: 'DE' }),
    rule('', 'shipment', 2.9, 'service', { value: 'cash', fuel: false }), rule('', 'shipment', 4.5, 'service', { value: 'guaranteed24' }), rule('', 'shipment', 0.35, 'service', { value: 'flexdelivery' }),
    rule('Sperrgut', 'parcel', 18, 'girth', { value: 300 }), rule('PaketShop-Zustellung', 'shipment', -0.2, 'consignee', { value: 'parcelshop' })] });
numbers.saveRange({ accountId: dpdAcc, name: 'DPD Paketnummern', prefix: '0163', rangeStart: 4500000, rangeEnd: 4599999, digits: 10, warnRemaining: 5000 });
const glsTest = md.saveAccount({ carrier: 'gls', name: 'GLS Testumgebung', clientId, mode: 'sandbox', active: true,
  config: { endpoint: `http://127.0.0.1:${down.address().port}/backend/rs`, user: 'mv-test', password: 'geheim', contactId: '276a1b2c3d', queueOnFailure: true } });

// Drucker, Packplätze, Agent, Benutzer, API-Schlüssel
const agent = await call('POST', '/admin/agents', { name: 'PC Packplatz 2' });
q.run("UPDATE print_agents SET hostname = 'LAGER-PP2', version = '0.2.0', last_seen = datetime('now', '-1 minutes') WHERE id = ?", agent.id);
const zebra = await call('POST', '/admin/printers', { name: 'Zebra ZD621 Packplatz 1', driver: 'raw-tcp', language: 'ZPL', dpi: 203, config: { host: '192.168.10.51', port: 9100 } });
const zebra2 = await call('POST', '/admin/printers', { name: 'Zebra GK420d Packplatz 2', driver: 'agent', agentId: agent.id, language: 'ZPL', dpi: 203, config: { target: 'windows:ZDesigner GK420d' } });
const laser = await call('POST', '/admin/printers', { name: 'Laser Büro (Listen, Zoll)', driver: 'agent', agentId: agent.id, language: 'PDF', dpi: 600, config: { target: 'sumatra:HP LaserJet M404' } });
q.run("UPDATE printers SET last_status = 'ok', last_used = datetime('now', '-3 minutes') WHERE id IN (?, ?, ?)", zebra.id, zebra2.id, laser.id);
const st1 = meta.stations[0].id;
await call('PUT', `/admin/stations/${st1}`, { name: 'Packplatz 1', clientId, labelPrinterId: zebra.id, documentPrinterId: laser.id, active: true, settings: { scale: { mode: 'tcp', host: '192.168.10.60', tcpPort: 4001, command: 'W\\r\\n' } } });
const st2 = (await call('POST', '/admin/stations', { name: 'Packplatz 2', clientId, labelPrinterId: zebra2.id, documentPrinterId: laser.id, active: true, settings: { scale: { mode: 'agent', agentId: agent.id, port: 'COM3', baudRate: 9600 } } })).id;
await call('POST', '/admin/stations', { name: 'Retourenplatz', clientId, labelPrinterId: zebra2.id, active: true, settings: { scale: { mode: 'browser' } } });
await call('PUT', '/me/station', { stationId: st1 });
await call('POST', '/admin/users', { username: 'lena.huber', name: 'Lena Huber', password: 'Packen-2026!x', role: 'versand', stationId: st1, mustChangePassword: false });
await call('POST', '/admin/users', { username: 'tobias.berger', name: 'Tobias Berger', password: 'Packen-2026!y', role: 'versand', stationId: st2, mustChangePassword: false });
await call('POST', '/admin/users', { username: 'buchhaltung', name: 'Sabine Lechner', password: 'Zahlen-2026!z', role: 'leser', mustChangePassword: false });
await call('POST', '/admin/apikeys', { name: 'Warenwirtschaft (ERP)', role: 'versand', stationId: st1 });
await call('POST', '/admin/apikeys', { name: 'Onlineshop', role: 'versand', stationId: st2 });
q.run("UPDATE api_keys SET last_used = datetime('now', '-8 minutes')");
q.run("UPDATE users SET last_login = datetime('now', '-2 hours') WHERE username != 'admin'");

// --- Empfänger (erfundene Beispieladressen) ----------------------------------------
const P = [
  ['Anna Schneider', '', 'Lindwurmstraße', '88', '80337', 'München'], ['Bäckerei Huber', 'z. Hd. Georg Huber', 'Marktplatz', '4', '84028', 'Landshut'],
  ['Elektro Maier GmbH', 'Wareneingang', 'Gewerbering', '12', '93055', 'Regensburg'], ['Jonas Weber', '', 'Kaiserstraße', '17', '60311', 'Frankfurt am Main'],
  ['Laura Fischer', '', 'Schanzenstraße', '41', '20357', 'Hamburg'], ['Sportgeschäft Alpin KG', '', 'Bahnhofstraße', '2', '83435', 'Bad Reichenhall'],
  ['Thomas Becker', '', 'Ehrenfeldgürtel', '130', '50823', 'Köln'], ['Marie Hoffmann', 'c/o Praxis Dr. Wolf', 'Königstraße', '21', '70173', 'Stuttgart'],
  ['Werkzeug Kraus e.K.', '', 'Industriestraße', '7', '90765', 'Fürth'], ['Felix Wagner', '', 'Oranienstraße', '185', '10999', 'Berlin'],
  ['Sophie Zimmermann', '', 'Hauptstraße', '56', '69117', 'Heidelberg'], ['Getränke Lindner', 'Lager 2', 'Am Hafen', '9', '94032', 'Passau'],
  ['Lukas Braun', '', 'Prinzregentenstraße', '3', '86150', 'Augsburg'], ['Hotel Seeblick', 'Rezeption', 'Seestraße', '23', '82319', 'Starnberg'],
  ['Emma Krüger', '', 'Lange Straße', '14', '01067', 'Dresden'], ['Autohaus Sommer GmbH', 'Teiledienst', 'Rudolf-Diesel-Straße', '1', '85221', 'Dachau'],
  ['Noah Schmid', '', 'Breite Straße', '33', '40213', 'Düsseldorf'], ['Mia Richter', '', 'Grüner Weg', '5', '30159', 'Hannover'],
  ['Gärtnerei Blumenhof', '', 'Feldweg', '20', '85354', 'Freising'], ['Paul Neumann', '', 'Weinstraße', '11', '97070', 'Würzburg'],
  ['Hannah Schwarz', '', 'Ludwigstraße', '27', '94315', 'Straubing'], ['Kanzlei Vogel & Partner', 'Empfang', 'Maximilianstraße', '35', '80539', 'München'],
  ['Ben Hartmann', '', 'Am Rathaus', '2', '84130', 'Dingolfing'], ['Lea Wolf', '', 'Kirchplatz', '6', '84489', 'Burghausen'],
];
const INT = [['Lisa Gruber', '', 'Mariahilfer Straße', '45', '1060', 'Wien', 'AT'], ['Bram de Vries', '', 'Keizersgracht', '210', '1016 DX', 'Amsterdam', 'NL'], ['Chloé Martin', '', 'Rue de Rivoli', '80', '75004', 'Paris', 'FR']];
const mail = (n) => `${n.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')}@example.org`;
await call('POST', '/addresses', { items: P.slice(0, 14).map(p => ({ name1: p[0], name2: p[1], street: p[2], house_no: p[3], postal_code: p[4], city: p[5], country: 'DE', email: mail(p[0]), client_id: clientId })) });

const weight = () => Math.round((chance(0.12) ? 10 + rnd() * 14 : 0.4 + rnd() * rnd() * 9) * 100) / 100;
let refNo = 104200;
function shipmentInput(dayIdx) {
  const intl = chance(0.07);
  const p = intl ? pick(INT) : pick(P);
  const consignee = { name1: p[0], name2: p[1] || undefined, street: p[2], houseNo: p[3], postalCode: p[4], city: p[5], country: p[6] || 'DE', email: chance(0.8) ? mail(p[0]) : undefined, phone: chance(0.3) ? `0171 ${String(1000000 + Math.floor(rnd() * 8999999))}` : undefined };
  const count = chance(0.12) ? 2 + Math.floor(rnd() * 2) : 1;
  const parcels = Array.from({ length: count }, () => ({ weight: weight() }));
  let carrierAccountId, product, services = {};
  const r = rnd();
  if (intl) { carrierAccountId = chance(0.5) ? dhlAcc : glsAcc; product = carrierAccountId === dhlAcc ? 'V53WPAK' : 'PARCEL'; }
  else if (r < 0.5) {
    carrierAccountId = dhlAcc;
    const light = parcels.every(x => x.weight <= 1) && count === 1;
    product = light && chance(0.7) ? 'V62KP' : 'V01PAK';
    if (chance(0.2)) services.preferredNeighbour = pick(['Nachbar Müller, Hausnr. 5', 'Familie Lang (EG)', 'Kiosk nebenan']);
    if (chance(0.12)) services.goGreenPlus = true;
    if (chance(0.04)) services.cashOnDelivery = { amount: 49.9 + Math.round(rnd() * 200) };
  } else if (r < 0.8) {
    carrierAccountId = glsAcc; product = chance(0.9) ? 'PARCEL' : 'EXPRESS';
    if (product === 'PARCEL' && consignee.email && chance(0.3)) services.flexdelivery = true;
    if (product === 'EXPRESS') { parcels.forEach(x => { x.weight = Math.min(x.weight, 25); }); }
  } else {
    carrierAccountId = dpdAcc; product = consignee.email && chance(0.6) ? 'HOME' : 'CL';
    parcels.forEach(x => { x.weight = Math.min(x.weight, 31); });
  }
  return { clientId, carrierAccountId, product, reference: `LS-2026-${refNo++}`, reference2: chance(0.3) ? `Auftrag ${700000 + Math.floor(rnd() * 99999)}` : undefined, consignee, parcels, services, print: false,
    labelFormat: carrierAccountId === dpdAcc ? 'PDF' : 'ZPL', stationId: dayIdx % 3 === 0 ? st2 : st1, contentDescription: undefined };
}

// --- 30 Tage Versand mit Tagesabschluss ----------------------------------------------
const dayStr = (d) => d.toLocaleDateString('sv-SE');
const days = [];
for (let i = 34; i >= 1; i--) { const d = new Date(Date.now() - i * 86400_000); if (d.getDay() !== 0 && d.getDay() !== 6) days.push(dayStr(d)); }
const created = [];
const users = ['lena.huber', 'tobias.berger', 'admin'];
for (const [di, day] of days.entries()) {
  const n = 4 + Math.floor(rnd() * 6) + (di > days.length - 8 ? 3 : 0);
  for (let i = 0; i < n; i++) {
    const input = shipmentInput(di);
    let res;
    try { res = await call('POST', '/shipments', input); } catch (e) { continue; }
    const hh = 7 + Math.floor(rnd() * 9), mm = Math.floor(rnd() * 60);
    const ts = new Date(`${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`);
    q.run('UPDATE shipments SET ship_date = ?, created_at = ?, created_by = ? WHERE id = ?', day, ts.toISOString().replace('T', ' ').slice(0, 19), pick(users), res.shipment.id);
    created.push(res.shipment.id);
    if (chance(0.03)) await call('POST', `/shipments/${res.shipment.id}/cancel`).catch(() => {});
  }
  for (const acc of [dhlAcc, glsAcc, dpdAcc]) {
    const before = q.get('SELECT MAX(id) AS m FROM day_closes').m || 0;
    await call('POST', '/dayclose', { accountIds: [acc], date: day, print: false }, { ok: false });
    const closeTs = `${day} ${String(15 + (acc % 2)).padStart(2, '0')}:${String(30 + acc * 7 % 25).padStart(2, '0')}:00`;
    q.run('UPDATE day_closes SET created_at = ?, close_date = ?, automatic = ? WHERE id > ?', closeTs, day, acc === glsAcc ? 1 : 0, before);
    q.run('UPDATE shipments SET closed_at = ? WHERE day_close_id > ?', closeTs, before);
    q.run('UPDATE transfers SET created_at = ?, sent_at = ? WHERE day_close_id > ?', closeTs, closeTs, before);
  }
}

// Sendungsstatus (Simulation läuft nach Alter der Sendung) und ein paar Zustellprobleme
for (const id of created) await call('POST', `/shipments/${id}/tracking`, {}, { ok: false });
const exc = q.all("SELECT id FROM shipments WHERE delivery_status = 'transit' ORDER BY id DESC LIMIT 2");
for (const r of exc) {
  q.run("UPDATE shipments SET delivery_status = 'exception', last_event = 'Empfänger nicht angetroffen – Benachrichtigung im Briefkasten' WHERE id = ?", r.id);
  q.run("INSERT INTO tracking_events (shipment_id, tracking_number, ts, code, status, text, location) SELECT id, substr(tracking_numbers, 1, instr(tracking_numbers || ',', ',') - 1), ?, 'NOT_DELIVERED', 'exception', 'Empfänger nicht angetroffen – Benachrichtigung im Briefkasten', 'Zustellbasis' FROM shipments WHERE id = ?", new Date(Date.now() - 3 * 3600_000).toISOString(), r.id);
}
const ret = q.get("SELECT id FROM shipments WHERE delivery_status = 'delivered' ORDER BY id LIMIT 1 OFFSET 3");
if (ret) q.run("UPDATE shipments SET delivery_status = 'returned', last_event = 'Annahme verweigert – Rücksendung an den Absender' WHERE id = ?", ret.id);

// --- Heute: offene Sendungen, Notbetrieb, Storno ---------------------------------------
const todays = [];
for (let i = 0; i < 11; i++) {
  const input = shipmentInput(i);
  try {
    const r = await call('POST', '/shipments', input);
    const hh = 7 + Math.min(i, 9);
    q.run('UPDATE shipments SET created_at = ?, created_by = ? WHERE id = ?', new Date(new Date().setHours(hh, (i * 13) % 60, 0)).toISOString().replace('T', ' ').slice(0, 19), pick(users), r.shipment.id);
    todays.push(r.shipment);
  } catch { /* weiter */ }
}
const queued = await call('POST', '/shipments', { ...shipmentInput(1), carrierAccountId: glsTest, product: 'PARCEL', reference: 'LS-2026-109001', labelFormat: 'ZPL' }, { ok: false });
await call('POST', '/shipments/validate', { ...shipmentInput(2), carrierAccountId: glsTest, product: 'PARCEL', remote: true }, { ok: false });

// Aufträge für den Scan an der Versandmaske
await call('POST', '/orders', { items: P.slice(4, 12).map((p, i) => ({ reference: `LS-2026-${110100 + i}`, consignee: { name1: p[0], name2: p[1], street: p[2], houseNo: p[3], postalCode: p[4], city: p[5], country: 'DE', email: mail(p[0]) }, parcels: [{ weight: 1 + i * 0.8 }], expectedWeight: 1 + i * 0.8, carrier: i % 3 === 0 ? 'gls' : 'dhl' })) });

// Verladung: Tour mit gescannten GLS-Paketen
const glsToday = todays.filter(s => s.carrier === 'gls');
const load = await call('POST', '/loads', { name: 'Tour 14:30 – GLS Abholung', carrier: 'gls', plate: 'LA-GL 4711', clientId });
for (const s of glsToday.slice(0, Math.max(1, glsToday.length - 1))) await call('POST', `/loads/${load.id}/scan`, { code: s.trackingNumbers[0] }, { ok: false });

// Rechnungsprüfung (FCC): GLS mit Abweichungen, DHL sauber
const month = q.all("SELECT * FROM shipments WHERE carrier = 'gls' AND status IN ('closed','cancelled') AND carrier_account_id = ? ORDER BY ship_date", glsAcc);
const eur = (n) => n.toFixed(2).replace('.', ',');
const glsLines = ['Paketnummer;Leistung;Versanddatum;Gewicht;Betrag netto'];
month.forEach((s, i) => {
  const tn = s.tracking_numbers.split(',')[0];
  const d = s.ship_date.split('-').reverse().join('.');
  let amt = s.cost ?? 5;
  if (i % 9 === 4) amt += 1.85;                       // Abweichung
  glsLines.push(`${tn};${s.product === 'EXPRESS' ? 'Express' : 'Business Parcel'};${d};${String(s.total_weight).replace('.', ',')};${eur(amt - (i % 6 === 0 ? 0.6 : 0))}`);
  if (i % 6 === 0) glsLines.push(`${tn};Kraftstoffzuschlag;${d};;0,60`);
});
glsLines.push('27600000000;Business Parcel;02.12.2026;3,1;5,95', ';Rechnungsgebühr;;;2,50');
await call('POST', '/fcc/invoices', { carrier: 'gls', accountId: glsAcc, invoiceNo: 'GLS-RE-2026-11873', invoiceDate: dayStr(new Date()), filename: 'GLS_Rechnung_11873.csv', csv: glsLines.join('\n') });
const dhlMonth = q.all("SELECT * FROM shipments WHERE carrier = 'dhl' AND status = 'closed' AND carrier_account_id = ? ORDER BY ship_date LIMIT 60", dhlAcc);
await call('POST', '/fcc/invoices', { carrier: 'dhl', accountId: dhlAcc, invoiceNo: '9001834471', invoiceDate: dayStr(new Date(Date.now() - 5 * 86400_000)), filename: 'DHL_Entgeltabrechnung_11-2026.csv',
  csv: ['Sendungsnummer;Produkt;Datum;Nettobetrag', ...dhlMonth.map(s => `${s.tracking_numbers.split(',')[0]};${s.product};${s.ship_date};${eur(s.cost ?? 4.9)}`)].join('\n') });
const inv = await call('GET', '/fcc/invoices');
await call('PUT', `/fcc/invoices/${inv.find(i => i.carrier === 'dhl').id}`, { status: 'approved' });

// Schnittstellen: Datenbank (einmal echt mit SQLite ausgeführt) und Hotfolder
const erpFile = path.join(dir, 'erp.db');
const erp = new DatabaseSync(erpFile);
const ifc = await import('../server/services/interfaces.js');
erp.exec(ifc.tableTemplate('sqlite'));
const ins = erp.prepare('INSERT INTO vz_versandauftraege (referenz, frachtfuehrer, name1, strasse, hausnummer, plz, ort, land, gewicht, anzahl, email) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
ins.run('LS-2026-120001', 'dhl', 'Werkzeug Kraus e.K.', 'Industriestraße', '7', '90765', 'Fürth', 'DE', 4.2, 1, 'einkauf@example.org');
ins.run('LS-2026-120002', 'gls', 'Hotel Seeblick', 'Seestraße', '23', '82319', 'Starnberg', 'DE', 7.5, 2, null);
ins.run('LS-2026-120003', 'dhl', 'Paul Neumann', 'Weinstraße', '11', '', 'Würzburg', 'DE', 1.1, 1, null);
erp.close();
const dbIf = ifc.saveInterface({ kind: 'database', name: 'Warenwirtschaft (SQL Server)', config: { driver: 'sqlite', file: erpFile, clientId, stationId: st1, print: false, intervalSec: 30, labelFormat: 'ZPL' } }, null, { username: 'admin' });
await ifc.runInterface(dbIf.id, { force: true });
q.run('UPDATE interfaces SET config = ? WHERE id = ?', JSON.stringify({ ...ifc.getInterface(dbIf.id).config, driver: 'mssql', file: '', host: 'sql01.mustermann.local', port: 1433, database: 'WAWI', user: 'vz_versand', encrypt: true, trustServerCertificate: true }), dbIf.id);
q.run("UPDATE interfaces SET secrets = (SELECT secrets FROM carrier_accounts WHERE id = ?) WHERE id = ?", glsTest, dbIf.id);
const hfDir = path.join(dir, 'hotfolder');
fs.mkdirSync(path.join(hfDir, 'in'), { recursive: true });
fs.writeFileSync(path.join(hfDir, 'in', 'shop_20261209_0815.csv'), 'Referenz;Frachtführer;Name;Straße;Hausnummer;PLZ;Ort;Land;Gewicht;E-Mail\nSHOP-88231;dpd;Mia Richter;Grüner Weg;5;30159;Hannover;DE;2,4;mia.richter@example.org\nSHOP-88232;dhl;Lea Wolf;Kirchplatz;6;84489;Burghausen;DE;0,8;\n');
const old = new Date(Date.now() - 60_000); fs.utimesSync(path.join(hfDir, 'in', 'shop_20261209_0815.csv'), old, old);
const hf = ifc.saveInterface({ kind: 'hotfolder', name: 'Onlineshop (CSV)', config: { directory: hfDir, clientId, stationId: st2, print: false, encoding: 'utf8', writeLabels: true, intervalSec: 10 } }, null, { username: 'admin' });
await ifc.runInterface(hf.id, { force: true });
q.run('UPDATE interfaces SET config = ? WHERE id = ?', JSON.stringify({ ...ifc.getInterface(hf.id).config, directory: 'D:\\Versand\\Hotfolder\\Shop' }), hf.id);
q.run("UPDATE transfers SET message = NULL WHERE status = 'sent'");
q.run("UPDATE carrier_accounts SET config = json_set(config, '$.transferDirectory', '/srv/versand/dpd-out') WHERE id = ?", dpdAcc);
// DPD: Übertragung per SFTP an das Depot (Zugangsdaten sind Beispiele), Fingerabdruck bestätigt
{
  const a = md.loadAccount(dpdAcc);
  md.saveAccount({ ...a, config: { ...a.config, transferMode: 'sftp', sftpHost: 'edi.depot0163.example', sftpPort: '22', sftpUser: 'mustermann01', sftpPassword: 'Beispiel-Passwort', sftpDirectory: '/in', sftpHostKey: 'SHA256:3m8k1pQ7cJ2wXv0bN4sTq9yE6hR5uL1aZgD8fK2oVcI', sftpTempName: true } }, dpdAcc);
  const last = q.get("SELECT id, filename FROM transfers WHERE carrier_account_id = ? ORDER BY id DESC LIMIT 1", dpdAcc);
  if (last) {
    q.run("UPDATE transfers SET status = 'error', attempts = 3, sent_at = NULL, next_attempt_at = datetime('now', '+8 minutes'), message = ? WHERE id = ?", 'Keine Verbindung zu edi.depot0163.example:22 innerhalb von 20 s – vermutlich blockiert die Firewall ausgehend Port 22 (oder Servername/Port falsch)', last.id);
    alertsSvc.raiseAlert(`transfer:${dpdAcc}`, { level: 'error', title: 'Datenübertragung an DPD fehlgeschlagen (DPD Offline (Simulation))', message: `${last.filename}: Keine Verbindung zu edi.depot0163.example:22 innerhalb von 20 s – vermutlich blockiert die Firewall ausgehend Port 22 (oder Servername/Port falsch). Neuer Versuch in 8 Minuten (Versuch 3 von 10). Ohne Übertragung fehlen dem Frachtführer die Sendungsdaten.`, link: '#/admin/offline' });
  }
  q.run('UPDATE number_ranges SET range_end = next_value + 1499, warn_remaining = 2000 WHERE carrier_account_id = ?', dpdAcc);
  // Routendatenbank: so, als hätte die tägliche Prüfung heute früh schon stattgefunden
  const ri = db.getSetting('dpd_routing', {});
  db.setSetting('dpd_routing', { ...ri, distVersion: '26120701', source: 'automatisch', sourceUrl: 'esolutions.dpd.com' });
  const t530 = new Date(); t530.setHours(5, 30, 4, 0);
  db.setSetting('dpdRoutingAutoState', { lastCheck: t530.toISOString(), reason: 'zeitgesteuert', status: 'current', latest: '26120701', installed: '26120701' });
  (await import('../server/services/alerts-checks.js')).checkRangeAlerts();
  await call('PUT', '/admin/settings', { alerts: { mailTo: 'versandleitung@mustermann-versand.example, it@mustermann-versand.example', mailLevel: 'warn', remindHours: 24 } });
}

// =====================================================================================
// Schnappschuss der API
// =====================================================================================
const snap = { routes: {}, images: {}, templates: {}, createdAt: new Date().toISOString() };
const put = (method, p, value) => { snap.routes[`${method} ${p}`] = value; };
async function grab(p) { const r = await call('GET', p, undefined, { ok: false }); put('GET', p, r); return r; }

meta = await grab('/meta');
await grab('/me');
await grab('/carriers');
const list = await grab('/shipments?limit=1000');
snap.templates.shipmentsList = list;
for (const s of (list.rows || list)) {
  const d = await grab(`/shipments/${s.id}`);
  await grab(`/shipments/${s.id}/tracking`);
  for (const doc of d.documents || []) {
    if (doc.format === 'ZPL') { const r = await call('GET', `/documents/${doc.id}/content`, undefined, { raw: true }); put('GET', `/documents/${doc.id}/content`, { __text: await r.text(), __type: 'text/plain' }); }
  }
}
// Bilder für PDF-Dokumente (DPD-Etiketten, Listen, Zustellnachweise)
const tmpPdf = path.join(dir, 'x.pdf');
async function pdfToPng(buf, pages = 1, dpi = 96, colours = 4) {
  fs.writeFileSync(tmpPdf, buf);
  execFileSync('pdftoppm', ['-r', String(dpi), '-gray', '-png', '-f', '1', '-l', String(pages), tmpPdf, path.join(dir, 'pg')]);
  const files = fs.readdirSync(dir).filter(f => /^pg-\d+\.png$/.test(f)).sort();
  const out = [];
  for (const f of files) {
    let png = fs.readFileSync(path.join(dir, f));
    if (sharp) png = await sharp(png).png({ palette: true, colours, compressionLevel: 9 }).toBuffer();
    out.push(`data:image/png;base64,${png.toString('base64')}`);
    fs.unlinkSync(path.join(dir, f));
  }
  return out;
}
const dpdDocs = q.all("SELECT d.id, d.data FROM documents d JOIN shipments s ON s.id = d.shipment_id WHERE s.carrier = 'dpd' AND d.kind = 'label' AND d.format = 'PDF' ORDER BY d.id DESC LIMIT 40");
for (const d of dpdDocs) snap.images[`doc:${d.id}`] = (await pdfToPng(Buffer.from(d.data), 1, 110))[0];
const closes = await grab('/dayclose/history?limit=60');
await grab('/dayclose');
for (const c of (closes.rows || closes).slice(0, 60)) {
  const cd = await grab(`/dayclose/${c.id}`);
  if ((closes.rows || closes).indexOf(c) < 6) for (const doc of cd.documents || []) if (doc.format === 'PDF') snap.images[`url:/api/v1/documents/${doc.id}/content`] = await pdfToPng(Buffer.from(q.get('SELECT data FROM documents WHERE id = ?', doc.id).data), 2, 90, 8);
}
for (const a of meta.accounts) await grab(`/dayclose/open/${a.id}`);
const deliv = q.all("SELECT id FROM shipments WHERE delivery_status = 'delivered' ORDER BY id DESC LIMIT 12");
for (const r of deliv) { const res = await call('GET', `/shipments/${r.id}/pod`, undefined, { raw: true }); if (res.ok) snap.images[`url:/api/v1/shipments/${r.id}/pod`] = await pdfToPng(Buffer.from(await res.arrayBuffer()), 1, 90, 8); }
const loads = await grab('/loads');
for (const l of loads) { await grab(`/loads/${l.id}`); const res = await call('GET', `/loads/${l.id}/pdf`, undefined, { raw: true }); snap.images[`url:/api/v1/loads/${l.id}/pdf`] = await pdfToPng(Buffer.from(await res.arrayBuffer()), 1, 90, 8); }
const orders = await grab('/orders');
for (const o of (orders.rows || orders)) await grab(`/orders/lookup?reference=${encodeURIComponent(o.reference)}`);
await grab('/addresses');
const today = dayStr(new Date());
for (const days_ of [6, 29, 89, 364]) {
  const from = dayStr(new Date(Date.now() - days_ * 86400_000));
  await grab(`/stats?from=${from}&to=${today}`);
  await grab(`/tracking/transit-times?from=${from}&to=${today}`);
  await grab(`/fcc/summary?from=${from}&to=${today}`);
  await grab(`/fcc/optimize?from=${from}&to=${today}`);
}
const invs = await grab('/fcc/invoices');
for (const i of invs) await grab(`/fcc/invoices/${i.id}`);
const comm = await grab('/logs/comm');
for (const c of comm.slice(0, 30)) await grab(`/logs/comm/${c.id}`);
await grab('/logs/app'); await grab('/logs/audit');
for (const p of ['/admin/clients', '/admin/accounts', '/admin/printers', '/admin/stations', '/admin/users', '/admin/apikeys', '/admin/agents', '/admin/rates', '/admin/settings', '/admin/system',
  '/admin/interfaces', '/admin/number-ranges', '/admin/dpd/routing', '/admin/transfers?limit=50']) await grab(p);
await grab('/admin/setup');
await grab('/admin/mcp');
for (const hp of await grab('/help')) await grab(`/help/${hp.name}`);
for (const pr of await call('GET', '/admin/printers')) if (pr.driver === 'file') await grab(`/admin/printers/${pr.id}/output`);
for (const i of (await call('GET', '/admin/interfaces')).list) await grab(`/admin/interfaces/${i.id}/log`);
for (const t of await grab('/fcc/rates')) await grab(`/fcc/rates/${t.id}`);
await grab('/fcc/fuel'); await grab('/alerts');
for (const a of await call('GET', '/admin/accounts')) await grab(`/admin/number-ranges?accountId=${a.id}`);
for (const dr of ['sqlite', 'postgres', 'mysql', 'mssql']) await grab(`/admin/interfaces/template?driver=${dr}&table=vz_versandauftraege`);

// Vorlagen für Aktionen in der Demo: echte Antworten je Konto (Neuanlage, Prüfung, Preisvergleich)
const demoConsignee = { name1: 'Erika Mustermann', street: 'Lindwurmstraße', houseNo: '12', postalCode: '80337', city: 'München', country: 'DE', email: 'erika.mustermann@example.org' };
snap.templates.quote = await call('POST', '/rates/quote', { clientId, consignee: demoConsignee, parcels: [{ weight: 2.5 }], services: {} });
snap.templates.validate = await call('POST', '/shipments/validate', { clientId, carrierAccountId: dhlAcc, product: 'V01PAK', consignee: demoConsignee, parcels: [{ weight: 2.5 }] }, { ok: false });
snap.templates.create = {};
const templateIds = [];
for (const [acc, product, fmt] of [[dhlAcc, 'V01PAK', 'ZPL'], [glsAcc, 'PARCEL', 'ZPL'], [dpdAcc, 'HOME', 'PDF']]) {
  const r = await call('POST', '/shipments', { clientId, carrierAccountId: acc, product, reference: 'DEMO', consignee: demoConsignee, parcels: [{ weight: 2.5 }], print: false, labelFormat: fmt });
  snap.templates.create[acc] = { response: r, detail: await call('GET', `/shipments/${r.shipment.id}`) };
  templateIds.push(r.shipment.id);
}
for (const id of templateIds) q.run('DELETE FROM shipments WHERE id = ?', id);   // Vorlagen nicht in Liste/Statistik zeigen
// Routendaten für DPD-Etiketten, die die Demo im Browser selbst zeichnet
snap.templates.dpd = { routes: q.all('SELECT * FROM dpd_routes'), depots: q.all('SELECT * FROM dpd_depots'), services: q.all('SELECT * FROM dpd_services'), routing: q.get("SELECT value FROM settings WHERE key = 'dpd_routing'")?.value, account: { id: dpdAcc, config: md.loadAccount(dpdAcc).config } };
snap.templates.accounts = { dhl: dhlAcc, gls: glsAcc, dpd: dpdAcc };
// Liste/Statistik ohne die Vorlagen neu holen
await grab('/shipments?limit=1000');
snap.templates.shipmentsList = snap.routes['GET /shipments?limit=1000'];

// nicht mehr benötigte Einträge der gelöschten Vorlagen entfernen
for (const id of templateIds) { delete snap.routes[`GET /shipments/${id}`]; delete snap.routes[`GET /shipments/${id}/tracking`]; }
const outFile = path.join(OUT, 'demo-data.json');
fs.writeFileSync(outFile, JSON.stringify(snap));
console.log(`Demo-Daten: ${Object.keys(snap.routes).length} Antworten, ${Object.keys(snap.images).length} Bilder, ${(fs.statSync(outFile).size / 1024 / 1024).toFixed(1)} MB → ${outFile}`);
(await import('../server/services/scheduler.js')).stopScheduler();
server.close(); down.close(); db.close();
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
