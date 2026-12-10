// POD (Sendungsstatus/Zustellnachweis), FCC (Frachtkosten/Rechnungsprüfung), Schnittstellen (Datenbank, Hotfolder, Label-API)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-mod-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';
process.env.VZ_ADMIN_PASSWORD = 'admin-test-123';
process.env.VZ_DHL_TRACK_GAP_MS = '0';

let server, base, mock, mockBase, db, ship, md, tracking, fcc, ifc, rates, clientId, cookie = '';
const user = { username: 'test', role: 'admin' };
const consignee = { name1: 'Erika Muster', street: 'Ring', houseNo: '3', postalCode: '80331', city: 'München', country: 'DE', email: 'e@example.org' };

before(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/track/shipments') {
        if (req.headers['dhl-api-key'] !== 'trackkey') { res.writeHead(401); return res.end('{}'); }
        const n = url.searchParams.get('trackingNumber');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ shipments: [{ id: n, status: { timestamp: '2026-12-02T10:15:00', statusCode: 'delivered', description: 'Die Sendung wurde erfolgreich zugestellt.' },
          details: { proofOfDelivery: { timestamp: '2026-12-02T10:15:00', documentUrl: `${mockBase}/pod/${n}.pdf`, signed: { name: 'Nachbar Huber' } } },
          events: [{ timestamp: '2026-12-01T18:00:00', statusCode: 'transit', description: 'Die Sendung wurde im Start-Paketzentrum bearbeitet.', location: { address: { addressLocality: 'Aschheim' } } },
            { timestamp: '2026-12-02T08:00:00', statusCode: 'transit', description: 'Die Sendung wurde in das Zustellfahrzeug geladen.' },
            { timestamp: '2026-12-02T10:15:00', statusCode: 'delivered', description: 'Die Sendung wurde erfolgreich zugestellt.' }] }] }));
      }
      if (url.pathname.startsWith('/pod/')) { res.writeHead(200, { 'Content-Type': 'application/pdf' }); return res.end(Buffer.from('%PDF-1.4 POD \xff\x00', 'latin1')); }
      if (url.pathname === '/gls/backend/rs/tracking/parceldetails') {
        res.writeHead(200, { 'Content-Type': 'application/glsVersion1+json' });
        return res.end(JSON.stringify({ UnitDetail: { TrackID: 'ABC', History: [{ Date: '2026-12-03T09:00:00+01:00', StatusCode: 'INTRANSIT', Description: 'Das Paket ist im Paketzentrum.', Location: 'Neuenstein' },
          { Date: '2026-12-03T07:00:00+01:00', StatusCode: 'PREADVICE', Description: 'Daten übermittelt' }] } }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  mockBase = `http://127.0.0.1:${mock.address().port}`;
  process.env.VZ_DHL_TRACK_URL = `${mockBase}/track/shipments`;
  const main = await import('../server/main.js');
  server = main.start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = await import('../server/db.js');
  ship = await import('../server/services/shipments.js');
  md = await import('../server/services/masterdata.js');
  tracking = await import('../server/services/tracking.js');
  fcc = await import('../server/services/fcc.js');
  ifc = await import('../server/services/interfaces.js');
  rates = await import('../server/services/rates.js');
  clientId = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1').id;
  db.q.run('UPDATE clients SET sender = ? WHERE id = ?', JSON.stringify({ name1: 'Absender GmbH', street: 'Hauptstr.', houseNo: '1', postalCode: '85368', city: 'Wang', country: 'DE' }), clientId);
});

after(async () => {
  (await import('../server/services/scheduler.js')).stopScheduler();
  server.close(); mock.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const simAccount = (carrier) => db.q.get("SELECT id FROM carrier_accounts WHERE carrier = ? AND mode = 'simulation' ORDER BY id LIMIT 1", carrier).id;

test('POD: simulierter Verlauf bis zur Zustellung, eigener Zustellnachweis', async () => {
  const r = await ship.createShipment({ clientId, carrierAccountId: simAccount('dhl'), reference: 'POD-1', consignee, parcels: [{ weight: 2 }, { weight: 3 }], print: false }, user);
  db.q.run("UPDATE shipments SET created_at = datetime('now', '-30 hours') WHERE id = ?", r.shipment.id);
  const t = await tracking.trackShipment(r.shipment.id);
  assert.equal(t.status, 'delivered');
  assert.equal(t.statusText, 'zugestellt');
  assert.ok(t.events.length >= 10); // 5 je Packstück
  assert.equal(t.nextCheckAt, null);
  const pod = tracking.podDocument(r.shipment.id);
  assert.equal(pod.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal(tracking.aggregate(['delivered', 'transit']), 'transit');
  assert.equal(tracking.aggregate(['delivered', 'delivered']), 'delivered');
  assert.equal(tracking.aggregate(['transit', 'exception']), 'exception');
  // Liste filtert nach Zustellstatus
  assert.ok(ship.searchShipments({ delivery: 'delivered' }).rows.some(x => x.id === r.shipment.id));
});

test('POD: DHL Shipment Tracking – Status, Empfänger und Nachweis-PDF', async () => {
  const accId = md.saveAccount({ clientId, carrier: 'dhl', name: 'DHL POD', mode: 'production', config: { apiKey: 'k', apiSecret: 's', gkpUser: 'u', gkpPassword: 'p', trackingApiKey: 'trackkey', ekp: '1234567890' } });
  const sid = db.q.insert('shipments', { client_id: clientId, carrier_account_id: accId, carrier: 'dhl', product: 'V01PAK', mode: 'production', status: 'closed', ship_date: '2026-12-01',
    consignee: consignee, shipper: {}, tracking_numbers: '00340434161094042557', parcel_count: 1, total_weight: 1, created_at: '2026-12-01 08:00:00' });
  db.q.insert('parcels', { shipment_id: sid, seq: 1, tracking_number: '00340434161094042557', weight: 1 });
  const t = await tracking.trackShipment(sid);
  assert.equal(t.status, 'delivered');
  assert.equal(t.deliveredTo, 'Nachbar Huber');
  assert.equal(t.events.length, 3);
  assert.ok(t.events.some(e => e.status === 'out-for-delivery'));
  assert.equal(t.pod.length, 1);
  const pod = tracking.podDocument(sid);
  assert.equal(pod.data.toString('latin1'), '%PDF-1.4 POD \xff\x00'); // binär unverändert
});

test('POD: GLS – Verlauf sortiert, Status unterwegs', async () => {
  const accId = md.saveAccount({ clientId, carrier: 'gls', name: 'GLS POD', mode: 'production', config: { endpoint: `${mockBase}/gls`, user: 'u', password: 'p', contactId: 'c' } });
  const sid = db.q.insert('shipments', { client_id: clientId, carrier_account_id: accId, carrier: 'gls', product: 'PARCEL', mode: 'production', status: 'created', ship_date: '2026-12-03',
    consignee: consignee, shipper: {}, tracking_numbers: '12345678901', parcel_count: 1, total_weight: 1, created_at: '2026-12-03 06:00:00' });
  db.q.insert('parcels', { shipment_id: sid, seq: 1, tracking_number: '12345678901', weight: 1, carrier_data: { trackId: 'ABC' } });
  const t = await tracking.trackShipment(sid);
  assert.equal(t.status, 'transit');
  assert.equal(t.events[0].text, 'Das Paket ist im Paketzentrum.'); // neuestes zuerst
  assert.ok(t.nextCheckAt);
});

test('FCC: Preisberechnung mit PLZ-Zonen, Kraftstoff je Monat, Mindestpreis', async () => {
  const table = { carrier: 'dhl', name: 'Test', currency: 'EUR', zones: [{ name: 'Süd', countries: 'DE', postalCodes: '80-87 90-97' }, { name: 'Rest', countries: 'DE' }],
    prices: [{ zone: 'Süd', maxWeight: 5, price: 4 }, { zone: 'Rest', maxWeight: 5, price: 5 }, { zone: 'Rest', maxWeight: 31.5, price: 2, perKg: 0.5 }],
    surcharges: { shipmentFee: 0.5, minPrice: 6, tollPerParcel: 0.1, peakFrom: '11-15', peakTo: '01-10', peakPerParcel: 0.4 } };
  db.setSetting('fuelSurcharges', { dhl: [{ from: '2026-01', percent: 10 }, { from: '2026-12', percent: 12 }] });
  const a = rates.calcCost(table, { country: 'DE', postalCode: '80331', parcels: [{ weight: 2 }], shipDate: '2026-06-10' });
  assert.equal(a.zone, 'Süd');
  // 4 + 0,5 + 0,1 = 4,6 → Mindestpreis 6 → +10 % = 6,6
  assert.equal(a.total, 6.6);
  const b = rates.calcCost(table, { country: 'DE', postalCode: '10115', parcels: [{ weight: 10 }], shipDate: '2026-12-20' });
  // Rest: 2 + 0,5 € je kg über der vorigen Stufe (10 − 5 kg) = 4,5 + 0,5 + 0,1 + Saison 0,4 = 5,5 → Mindestpreis 6 → +12 % = 6,72
  assert.equal(b.zone, 'Rest');
  assert.equal(b.total, 6.72);
  assert.ok(b.lines.some(l => /Saison/.test(l.label)));
  assert.equal(rates.postalMatch('01-19 80', '80331'), true);
  assert.equal(rates.postalMatch('01-19', '20095'), false);
  db.setSetting('fuelSurcharges', {});
});

test('FCC: Rechnungsprüfung (OK, Abweichung, unbekannt, doppelt, storniert) und Einsparpotenzial', async () => {
  const acc = simAccount('gls');
  const mk = async (ref, w) => (await ship.createShipment({ clientId, carrierAccountId: acc, product: 'PARCEL', reference: ref, consignee, parcels: [{ weight: w }], print: false }, user)).shipment;
  const s1 = await mk('F-1', 3), s2 = await mk('F-2', 8), s3 = await mk('F-3', 1);
  assert.ok(s1.cost > 0);
  assert.ok(ship.shipmentDetail(s1.id).costDetail.lines.length >= 1);
  await ship.cancelShipment(s3.id, user);
  const fmt = (n) => n.toFixed(2).replace('.', ',');
  const csv = ['Paketnummer;Leistung;Datum;Betrag',
    `${s1.trackingNumbers[0]};Paket;${s1.shipDate.split('-').reverse().join('.')};${fmt(s1.cost - 1)}`,
    `${s1.trackingNumbers[0]};Zuschlag;${s1.shipDate.split('-').reverse().join('.')};1,00`,
    `${s2.trackingNumbers[0]};Paket;;${fmt(s2.cost + 1.5)}`,
    `${s3.trackingNumbers[0]};Paket;;4,00`,
    '99999999999;Paket;;5,00',
    ';Rechnungsgebühr;;2,50'].join('\n');
  const inv = fcc.importInvoice({ carrier: 'gls', invoiceNo: 'R-2026-1', csv }, user);
  assert.equal(inv.line_count, 6);
  const by = (tn) => inv.lines.filter(l => l.tracking_number === tn);
  assert.equal(by(s1.trackingNumbers[0])[0].result, 'ok');
  assert.equal(by(s2.trackingNumbers[0])[0].result, 'deviation');
  assert.equal(by(s2.trackingNumbers[0])[0].difference, 1.5);
  assert.equal(by(s3.trackingNumbers[0])[0].result, 'cancelled');
  assert.equal(by('99999999999')[0].result, 'unknown');
  assert.equal(inv.unknown_count, 1);
  assert.equal(ship.shipmentDetail(s2.id).invoicedCost, Math.round((s2.cost + 1.5) * 100) / 100);
  assert.throws(() => fcc.importInvoice({ carrier: 'gls', invoiceNo: 'R-2026-1', csv }, user), /schon importiert/);
  const inv2 = fcc.importInvoice({ carrier: 'gls', invoiceNo: 'R-2026-2', csv: `Sendungsnummer;Netto\n${s1.trackingNumbers[0]};${fmt(s1.cost)}` }, user);
  assert.equal(inv2.lines[0].result, 'duplicate');
  const sum = fcc.costSummary({ from: '2000-01-01', to: '2999-12-31' });
  assert.ok(sum.totals.cost > 0);
  const opt = fcc.optimize({ from: '2000-01-01', to: '2999-12-31' });
  assert.ok(opt.shipments >= 2);
  assert.ok(opt.saving >= 0);
});

test('Datenbank-Schnittstelle (SQLite): Aufträge versenden und Ergebnis zurückschreiben', async () => {
  const file = path.join(dir, 'erp.db');
  const erp = new DatabaseSync(file);
  erp.exec(ifc.tableTemplate('sqlite'));
  erp.exec('ALTER TABLE vz_versandauftraege ADD COLUMN kunde_name TEXT');
  const ins = erp.prepare('INSERT INTO vz_versandauftraege (referenz, frachtfuehrer, name1, kunde_name, strasse, hausnummer, plz, ort, land, gewicht, anzahl) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  ins.run('LS-1', 'gls', 'egal', 'Firma Huber', 'Ring', '3', '80331', 'München', 'DE', 2.5, 2);
  ins.run('LS-2', 'dhl', 'Ohne Ort', null, 'Weg', '1', '', '', 'DE', 1, 1);
  erp.close();
  const iface = ifc.saveInterface({ kind: 'database', name: 'ERP', config: { driver: 'sqlite', file, clientId, print: false, mapping: { 'consignee.name1': 'kunde_name' } } }, null, user);
  const t = await ifc.testInterface(iface.id);
  assert.equal(t.ok, true, t.message);
  assert.match(t.message, /2 neue/);
  const r = await ifc.runInterface(iface.id, { force: true });
  assert.deepEqual(r, { found: 2, processed: 1, errors: 1 });
  const chk = new DatabaseSync(file);
  const rows = chk.prepare('SELECT * FROM vz_versandauftraege ORDER BY id').all();
  chk.close();
  assert.equal(rows[0].status, 'ERLEDIGT');
  assert.ok(rows[0].sendungsnummer);
  const sh = ship.shipmentDetail(rows[0].vz_sendung_id);
  assert.equal(sh.consignee.name1, 'Firma Huber');
  assert.equal(sh.parcels.length, 2);
  assert.equal(sh.source, 'datenbank');
  assert.equal(rows[1].status, 'FEHLER');
  assert.match(rows[1].fehlertext, /PLZ|Postleitzahl|Ort/i);
  assert.ok(ifc.interfaceLog(iface.id).length >= 2);
  // zweiter Lauf: nichts mehr zu tun
  assert.equal((await ifc.runInterface(iface.id, { force: true })).found, 0);
  assert.throws(() => ifc.saveInterface({ kind: 'database', name: 'X', config: { driver: 'sqlite', file, table: 'a; DROP TABLE x' } }), /Ungültiger/);
});

test('Hotfolder: CSV rein, Ergebnis-CSV und Etikettdateien raus', async () => {
  const hf = path.join(dir, 'hf');
  fs.mkdirSync(path.join(hf, 'in'), { recursive: true });
  const f = path.join(hf, 'in', 'auftrag.csv');
  fs.writeFileSync(f, Buffer.from('Referenz;Frachtführer;Name;Straße;Hausnummer;PLZ;Ort;Land;Gewicht\nH-1;dhl;Max Mayer;Weg;1;85368;Wang;DE;1,2\n', 'latin1'));
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(f, old, old);
  const iface = ifc.saveInterface({ kind: 'hotfolder', name: 'HF', config: { directory: hf, clientId, print: false, encoding: 'latin1', writeLabels: true } }, null, user);
  const r = await ifc.runInterface(iface.id, { force: true });
  assert.deepEqual(r, { files: 1, processed: 1, errors: 0 });
  const out = fs.readdirSync(path.join(hf, 'out'));
  assert.ok(out.includes('auftrag.result.csv'));
  assert.ok(out.some(x => /^auftrag_H-1_1\.(pdf|zpl)$/.test(x)));
  const res = fs.readFileSync(path.join(hf, 'out', 'auftrag.result.csv'), 'utf8');
  assert.match(res, /H-1;OK;SIM/);
  assert.equal(fs.readdirSync(path.join(hf, 'done')).length, 1);
});

test('Label-API: Etikett direkt als ZPL, CSV rein → Ergebnis-CSV raus', async () => {
  const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'versandzentrale' }, body: JSON.stringify({ username: 'admin', password: 'admin-test-123' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const H = { Cookie: cookie, 'X-Requested-With': 'versandzentrale' };
  const r = await fetch(`${base}/api/v1/labels?format=zpl`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ carrier: 'gls', reference: 'API-1', consignee, parcels: [{ weight: 1 }, { weight: 2 }] }) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/plain/);
  assert.ok(r.headers.get('x-tracking-numbers').split(',').length === 2);
  const zpl = await r.text();
  assert.equal((zpl.match(/\^XA/g) || []).length, 2);
  const j = await (await fetch(`${base}/api/v1/labels`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ carrier: 'dhl', consignee, parcels: [{ weight: 1 }] }) })).json();
  assert.equal(j.labels[0].format, 'PDF');
  assert.ok(Buffer.from(j.labels[0].data, 'base64').subarray(0, 5).toString() === '%PDF-');
  const csv = '﻿Referenz;Frachtführer;Name;Straße;Hausnummer;PLZ;Ort;Land;Gewicht\nC-1;gls;Eva;Weg;2;80331;München;DE;3\nC-2;gls;;Weg;2;80331;München;DE;3\n';
  const c = await fetch(`${base}/api/v1/labels/csv?print=false`, { method: 'POST', headers: { ...H, 'Content-Type': 'text/csv' }, body: csv });
  assert.equal(c.status, 200);
  const text = await c.text();
  assert.match(text, /C-1;OK;/);
  assert.match(text, /C-2;FEHLER;/);
});
