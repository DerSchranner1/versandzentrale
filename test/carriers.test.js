// Tests der Frachtführer-Anbindungen gegen nachgebaute DHL- und GLS-Schnittstellen
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-test-'));
const seen = { dhl: [], gls: [] };
let mock, base;

function startMock() {
  return new Promise((resolve) => {
    mock = http.createServer(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      const url = new URL(req.url, 'http://x');
      const send = (status, obj, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
      // ---------------- DHL ----------------
      if (url.pathname === '/dhl/auth/token') {
        const f = new URLSearchParams(body);
        seen.dhl.push({ op: 'token', form: Object.fromEntries(f) });
        if (f.get('grant_type') !== 'password' || !f.get('client_id')) return send(400, { error: 'invalid_request' });
        return send(200, { access_token: 'tok-123', token_type: 'Bearer', expires_in: 1799 });
      }
      if (url.pathname.startsWith('/dhl/api')) {
        const p = url.pathname.slice(8);
        seen.dhl.push({ op: `${req.method} ${p}`, query: Object.fromEntries(url.searchParams), headers: req.headers, body: body ? JSON.parse(body) : null });
        if (req.headers['dhl-api-key'] !== 'key-abc' || req.headers.authorization !== 'Bearer tok-123') return send(401, { title: 'Unauthorized' });
        if (req.method === 'POST' && p === '/orders') {
          const b = JSON.parse(body);
          if (b.shipments.some(s => s.consignee.name1 === 'FEHLER')) {
            return send(400, { status: { title: 'Bad Request', statusCode: 400 }, items: b.shipments.map(() => ({ sstatus: { title: 'Bad Request', statusCode: 400 }, validationMessages: [{ property: 'consignee.addressStreet', validationMessage: 'Die Adresse ist nicht leitcodierbar.', validationState: 'Error' }] })) });
          }
          const zpl = url.searchParams.get('docFormat') === 'ZPL2';
          return send(200, { status: { title: 'OK', statusCode: 200 }, items: b.shipments.map((s, i) => ({
            shipmentNo: `00340434${String(1000 + i).padStart(12, '0')}`, sstatus: { title: 'OK', statusCode: 200 }, routingCode: '40327653113+99000933090010',
            label: zpl ? { zpl2: `^XA^FD${s.consignee.name1 || s.consignee.name}^FS^XZ`, fileFormat: 'ZPL2', printFormat: url.searchParams.get('printFormat') } : { b64: Buffer.from('%PDF-1.4 test').toString('base64'), fileFormat: 'PDF', printFormat: url.searchParams.get('printFormat') },
            validationMessages: [{ property: 'consignee', validationMessage: 'Hinweis aus dem Test', validationState: 'Warning' }],
          })) });
        }
        if (req.method === 'DELETE' && p === '/orders') return send(200, { status: { statusCode: 200 }, items: url.searchParams.getAll('shipment').map(n => ({ shipmentNo: n, sstatus: { statusCode: 200, title: 'OK' } })) });
        if (req.method === 'POST' && p === '/manifests') return send(200, { status: { statusCode: 200 }, items: JSON.parse(body).shipmentNumbers.map(n => ({ shipmentNo: n, sstatus: { statusCode: 200 } })) });
        if (req.method === 'GET' && p === '/manifests') return send(200, { status: { statusCode: 200 }, manifestDate: url.searchParams.get('date'), manifest: { b64: Buffer.from('%PDF-1.4 manifest').toString('base64'), fileFormat: 'PDF' } });
        return send(404, { title: 'not found' });
      }
      // ---------------- GLS ----------------
      if (url.pathname.startsWith('/gls/backend/rs')) {
        const p = url.pathname.slice('/gls/backend/rs'.length);
        seen.gls.push({ op: `${req.method} ${p}`, headers: req.headers, body: body ? JSON.parse(body) : null, query: Object.fromEntries(url.searchParams) });
        if (req.headers.authorization !== 'Basic ' + Buffer.from('gls-user:gls-pass').toString('base64')) return send(401, {}, { error: 'UNAUTHORIZED' });
        if (!String(req.headers['content-type']).includes('application/glsVersion1+json')) return send(415, {});
        if (p === '/shipments') {
          const b = JSON.parse(body);
          if (b.Shipment.Consignee.Address.Name1 === 'FEHLER') return send(400, {}, { error: 'SHIPMENT_VALIDATION_ERROR', message: 'ZIPCode invalid' });
          const zpl = b.PrintingOptions.ReturnLabels.LabelFormat === 'ZEBRA';
          return send(200, { CreatedShipment: {
            ShipmentReference: b.Shipment.ShipmentReference,
            ParcelData: b.Shipment.ShipmentUnit.map((u, i) => ({ TrackID: `ZTEST${i}`, ParcelNumber: `9876543210${i}`, RoutingInfo: { Tour: '1234', HubLocation: 'DE36', DepotNumber: '36' } })),
            PrintData: b.Shipment.ShipmentUnit.map(() => ({ Data: Buffer.from(zpl ? '^XA^FDGLS^FS^XZ' : '%PDF-1.4 gls').toString('base64'), LabelFormat: zpl ? 'ZEBRA' : 'PDF' })),
            CustomerID: '2764200001', PickupLocation: '276a',
          } }, { 'Content-Type': 'application/glsVersion1+json' });
        }
        if (p.startsWith('/shipments/cancel/')) return send(200, { TrackID: p.split('/').pop(), result: 'CANCELLED' });
        if (p === '/shipments/endofday') return send(200, { Shipments: [{ ShipmentReference: ['x'] }] });
        return send(404, {});
      }
      send(404, {});
    }).listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${mock.address().port}`; resolve(); });
  });
}

let ship, md, dc, db;
before(async () => {
  await startMock();
  process.env.VZ_DATA_DIR = dir;
  process.env.VZ_SILENT = 'true';
  process.env.VZ_DHL_BASE_URL = `${base}/dhl/api`;
  process.env.VZ_DHL_AUTH_URL = `${base}/dhl/auth/token`;
  db = await import('../server/db.js');
  db.open();
  md = await import('../server/services/masterdata.js');
  ship = await import('../server/services/shipments.js');
  dc = await import('../server/services/dayclose.js');
  const clientId = db.q.insert('clients', { code: 'T', name: 'Test GmbH', sender: { name1: 'Test GmbH', street: 'Werkstraße', houseNo: '1', postalCode: '85301', city: 'Schweitenkirchen', country: 'DE' }, return_address: {} });
  md.saveAccount({ clientId, carrier: 'dhl', name: 'DHL Test', mode: 'sandbox', config: { apiKey: 'key-abc', apiSecret: 'sec', retoureBillingNumber: '33333333330701', codAccountHolder: 'Test GmbH', codIban: 'DE02120300000000202051' } });
  md.saveAccount({ clientId, carrier: 'gls', name: 'GLS Test', mode: 'sandbox', config: { endpoint: `${base}/gls`, user: 'gls-user', password: 'gls-pass', contactId: '276a45fkqM' } });
  const zplPrinter = db.q.insert('printers', { name: 'Zebra', driver: 'file', language: 'ZPL', dpi: 203, config: { directory: path.join(dir, 'print') } });
  db.q.insert('stations', { name: 'PP1', client_id: clientId, label_printer_id: zplPrinter });
});

after(() => { mock.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const user = { username: 'test', role: 'admin' };
const consignee = { name1: 'Max Mustermann', street: 'Hauptstraße 12a', postalCode: '80331', city: 'München', country: 'DE', email: 'max@example.com' };

test('DHL: Sendung mit 2 Packstücken als ZPL (OAuth, Abrechnungsnummer, Services)', async () => {
  const r = await ship.createShipment({ carrier: 'dhl', stationId: 1, consignee, reference: 'LS-2026-00042', parcels: [{ weight: 2.5, count: 2, length: 30, width: 20, height: 10 }], services: { preferredNeighbour: 'Huber, Nr. 14', visualCheckOfAge: 'A18', dhlRetoure: true, cashOnDelivery: { amount: '49,90' } } }, user);
  assert.equal(r.shipment.trackingNumbers.length, 2);
  assert.equal(r.shipment.labelFormat, 'ZPL');
  const tok = seen.dhl.find(x => x.op === 'token');
  assert.equal(tok.form.username, 'user-valid', 'Sandbox-Standardbenutzer');
  assert.equal(tok.form.client_id, 'key-abc');
  const call = seen.dhl.find(x => x.op === 'POST /orders');
  assert.equal(call.query.docFormat, 'ZPL2');
  assert.equal(call.query.printFormat, '910-300-610');
  assert.equal(call.body.profile, 'STANDARD_GRUPPENPROFIL');
  const [s1, s2] = call.body.shipments;
  assert.equal(s1.product, 'V01PAK');
  assert.equal(s1.billingNumber, '33333333330101');
  assert.equal(s1.refNo, 'LS-2026-00042');
  assert.equal(s1.consignee.country, 'DEU');
  assert.equal(s1.consignee.addressStreet, 'Hauptstraße');
  assert.equal(s1.consignee.addressHouse, '12a');
  assert.deepEqual(s1.details.weight, { uom: 'kg', value: 2.5 });
  assert.deepEqual(s1.details.dim, { uom: 'cm', length: 30, width: 20, height: 10 });
  assert.equal(s1.services.visualCheckOfAge, 'A18');
  assert.equal(s1.services.cashOnDelivery.amount.value, 49.9);
  assert.equal(s1.services.cashOnDelivery.bankAccount.iban, 'DE02120300000000202051');
  assert.equal(s1.services.dhlRetoure.billingNumber, '33333333330701');
  assert.equal(s2.services.cashOnDelivery, undefined, 'Nachnahme nur am ersten Packstück');
  assert.ok(r.warnings.some(w => w.message === 'Hinweis aus dem Test'));
  const files = fs.readdirSync(path.join(dir, 'print'));
  assert.equal(files.length, 2, 'beide Etiketten an den Drucker');
  assert.match(fs.readFileSync(path.join(dir, 'print', files[0]), 'utf8'), /^\^XA/);
});

test('DHL: Validierungsfehler der API werden verständlich gemeldet', async () => {
  await assert.rejects(
    ship.createShipment({ carrier: 'dhl', stationId: 1, consignee: { ...consignee, name1: 'FEHLER' }, parcels: [{ weight: 1 }] }, user),
    (e) => e.status === 422 && /leitcodierbar/.test(e.message),
  );
});

test('DHL: Packstation-Adressierung und internationaler Versand mit Zoll', async () => {
  seen.dhl.length = 0;
  await ship.createShipment({ carrier: 'dhl', stationId: 1, consignee: { type: 'locker', name1: 'Erika Muster', lockerId: '123', postNumber: '12345678', postalCode: '53113', city: 'Bonn', country: 'DE' }, parcels: [{ weight: 1 }] }, user);
  let call = seen.dhl.find(x => x.op === 'POST /orders');
  assert.deepEqual(call.body.shipments[0].consignee, { name: 'Erika Muster', lockerID: 123, postNumber: '12345678', city: 'Bonn', postalCode: '53113', country: 'DEU' });
  seen.dhl.length = 0;
  await assert.rejects(ship.createShipment({ carrier: 'dhl', stationId: 1, consignee: { name1: 'Hans Meier', street: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH' }, parcels: [{ weight: 2 }] }, user), /Zollangaben/);
  const r = await ship.createShipment({ carrier: 'dhl', stationId: 1, consignee: { name1: 'Hans Meier', street: 'Bahnhofstrasse 1', postalCode: '8001', city: 'Zürich', country: 'CH' }, parcels: [{ weight: 2 }],
    customs: { exportType: 'COMMERCIAL_GOODS', invoiceNo: 'RE-1', items: [{ description: 'T-Shirt Baumwolle', quantity: 3, value: 19.9, weight: 0.6, hsCode: '6109.10', origin: 'PT' }] } }, user);
  call = seen.dhl.find(x => x.op === 'POST /orders');
  const s = call.body.shipments[0];
  assert.equal(r.shipment.product, 'V53WPAK');
  assert.equal(s.billingNumber, '33333333335301');
  assert.equal(s.customs.items[0].countryOfOrigin, 'PRT');
  assert.equal(s.customs.items[0].hsCode, '610910');
  assert.deepEqual(s.customs.postalCharges, { currency: 'EUR', value: 0 });
});

test('DHL: Storno und Tagesabschluss (Manifest + Einlieferungsliste)', async () => {
  const r = await ship.createShipment({ carrier: 'dhl', stationId: 1, consignee, parcels: [{ weight: 1 }] }, user);
  seen.dhl.length = 0;
  await ship.cancelShipment(r.shipment.id, user);
  const del = seen.dhl.find(x => x.op === 'DELETE /orders');
  assert.equal(del.query.profile, 'STANDARD_GRUPPENPROFIL');
  const accId = r.shipment.carrierAccountId;
  const res = await dc.closeDay(accId, { user, print: false });
  assert.equal(res.close.status, 'ok');
  assert.ok(seen.dhl.some(x => x.op === 'POST /manifests'));
  assert.ok(res.close.documents.some(d => d.kind === 'manifest'));
  assert.ok(res.close.documents.some(d => d.kind === 'list'));
  assert.ok(!res.close.shipments.some(s => s.id === r.shipment.id), 'stornierte Sendung nicht im Abschluss');
});

test('GLS: Sendung mit PaketShop, Nachnahme, FlexDelivery als ZPL', async () => {
  const r = await ship.createShipment({ carrier: 'gls', stationId: 1, reference: 'R-77', consignee: { type: 'parcelshop', parcelShopId: '2760012345', name1: 'Eva (Klein); Test', postalCode: '85049', city: 'Ingolstadt', country: 'DE', email: 'eva@example.com', phone: '0171 1234567' }, parcels: [{ weight: 0.05 }, { weight: 3 }], services: { flexdelivery: true, cash: { amount: 20, reason: 'RE 4711' } } }, user);
  assert.deepEqual(r.shipment.trackingNumbers, ['98765432100', '98765432101']);
  const call = seen.gls.find(x => x.op === 'POST /shipments');
  const b = call.body;
  assert.equal(b.Shipment.Product, 'PARCEL');
  assert.equal(b.Shipment.Shipper.ContactID, '276a45fkqM');
  assert.equal(b.Shipment.Consignee.Address.Name1, 'Eva Klein Test', 'unzulässige Zeichen entfernt');
  assert.equal(b.Shipment.Consignee.Address.MobilePhoneNumber, '0171 1234567');
  assert.equal(b.Shipment.ShipmentUnit[0].Weight, 0.11, 'Mindestgewicht');
  assert.deepEqual(b.Shipment.ShipmentUnit[0].Service[0], { Cash: { ServiceName: 'service_cash', Reason: 'RE 4711', Amount: 20, Currency: 'EUR' } });
  assert.equal(b.Shipment.ShipmentUnit[1].Service, undefined);
  assert.ok(b.Shipment.Service.some(s => s.Service?.ServiceName === 'service_flexdelivery'));
  assert.ok(b.Shipment.Service.some(s => s.ShopDelivery?.ParcelShopID === '2760012345'));
  assert.deepEqual(b.PrintingOptions, { ReturnLabels: { TemplateSet: 'ZPL_200', LabelFormat: 'ZEBRA' } });
  assert.match(call.headers.accept, /glsVersion1\+json/);
  // Storno nutzt die TrackID
  await ship.cancelShipment(r.shipment.id, user);
  assert.ok(seen.gls.some(x => x.op === 'POST /shipments/cancel/ZTEST0'));
});

test('GLS: Fehler aus Antwort-Headern und Tagesabschluss', async () => {
  await assert.rejects(ship.createShipment({ carrier: 'gls', stationId: 1, consignee: { ...consignee, name1: 'FEHLER' }, parcels: [{ weight: 1 }] }, user), /ZIPCode invalid/);
  const r = await ship.createShipment({ carrier: 'gls', stationId: 1, consignee, parcels: [{ weight: 1 }] }, user);
  const res = await dc.closeDay(r.shipment.carrierAccountId, { user, print: false });
  assert.equal(res.close.status, 'ok');
  assert.ok(seen.gls.some(x => x.op === 'POST /shipments/endofday' && x.query.date));
});

test('Kommunikationsprotokoll enthält keine Geheimnisse', () => {
  const rows = db.q.all('SELECT request, response, url FROM comm_log');
  assert.ok(rows.length > 5);
  const all = JSON.stringify(rows);
  assert.ok(!all.includes('gls-pass'));
  assert.ok(!all.includes('SandboxPasswort2023!'));
  assert.ok(!all.includes('tok-123'), 'Token nicht im Log');
});
