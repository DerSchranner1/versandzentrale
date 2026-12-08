// DPD offline (eigene Etiketten + MPSEXPDATA) und online (SOAP-Mock)
// Die Routendaten hier sind ein synthetisches Testbeispiel – keine echten DPD-Routen.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-dpd-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';

const FIX = {
  ROUTES: '#Version: 20991231\n#Expiration: 20991231\n#Fields: DestinationCountry|BeginPostCode|EndPostCode|ServiceCodes|RoutingPlaces|SendingDate|O-Sort|D-Depot|GroupingPriority|D-Sort|BarcodeID|\nDE|80000|89999|||||0182|||37|\nDE|90000|99999|S101,S327||||0190||D1|37|\nDE|90000|99999|||||0191||D2|37|\nAT|1000|9999|||||0622|||37|\n',
  SERVICE: '#Version: 20991231\n#Fields: ServiceCode|ServiceText|ServiceMark|ServiceElements|\n101|D||001|\n327|D-PREDICT|P|001,013|\n109|D-COD|N|001,010|\n136|KP||001|\n',
  COUNTRY: '#Fields: ISO-NumCountryCode|ISO-Alpha2CountryCode|ISO-Alpha3CountryCode|DestinationLanguages|FlagPostCodeNo|PostCodePattern|\n276|DE|DEU|DE||\n040|AT|AUT|DE||\n',
  DEPOTS: '#Fields: GeoPostDepotNumber|IATALikeCode|GroupID|Name1|Name2|Address1|Address2|PostCode|CityName|ISO-Alpha2CountryCode|Phone|Fax|Mail|WEB|\n0163|NUE||Testdepot Mitte||Teststr. 1||90000|Teststadt|DE|0911 000||||\n0182|MUC||Testdepot Süd|||||Testort|DE|||||\n0190|NUE||Ziel 0190|||||X|DE|||||\n0191|NUE||Ziel 0191|||||X|DE|||||\n0622|VIE||Ziel AT|||||X|AT|||||\n',
};

let db, ship, dayclose, accounts, numbers, routing, mps, client, user, server;

before(async () => {
  const main = await import('../server/main.js');
  server = main.start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  db = await import('../server/db.js');
  ship = await import('../server/services/shipments.js');
  dayclose = await import('../server/services/dayclose.js');
  accounts = await import('../server/services/masterdata.js');
  numbers = await import('../server/services/numbers.js');
  routing = await import('../server/carriers/dpd/routing.js');
  mps = await import('../server/carriers/dpd/mpsexp.js');
  client = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1');
  db.q.run('UPDATE clients SET sender = ? WHERE id = ?', JSON.stringify({ name1: 'Absender GmbH', street: 'Hauptstr.', houseNo: '1', postalCode: '85368', city: 'Wang', country: 'DE', phone: '08761 0' }), client.id);
  user = { username: 'test', role: 'admin' };
});

after(async () => { (await import('../server/services/scheduler.js')).stopScheduler(); server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('Prüfziffer und Barcode nach DPD-Spezifikation', async () => {
  const { barcodeData } = await import('../server/carriers/dpd/label.js');
  const b = barcodeData({ barcodeId: 37, postalCode: '90411', parcelNo: '01630000000001', serviceCode: '101', countryNum: '276' });
  assert.equal(b.data.length, 28);
  assert.equal(b.data[0], '%');
  assert.equal(b.body, '009041101630000000001101276');
  assert.match(b.check, /^[0-9A-Z]$/);
});

test('DPD offline: Route, Etikett (PDF + ZPL), Nummernkreis, MPSEXPDATA', async () => {
  const info = routing.importRouting(Object.fromEntries(Object.entries(FIX).map(([k, v]) => [`${k}.txt`, Buffer.from(v, 'latin1')])));
  assert.equal(info.routes, 4);
  const r = routing.route({ sendingDepot: '0163', serviceCode: '327', country: 'DE', postalCode: '90411' });
  assert.equal(r.dDepot, '0190');
  assert.equal(r.serviceMark, 'P');
  assert.equal(routing.route({ sendingDepot: '0163', serviceCode: '136', country: 'DE', postalCode: '90411' }).dDepot, '0191');

  const accId = accounts.saveAccount({ carrier: 'dpd', name: 'DPD offline', clientId: client.id, mode: 'simulation', active: true,
    config: { connection: 'offline', delisId: 'testuser', sendingDepot: '0163', customerNumber: '123456', codIban: 'DE02120300000000202051', codAccountHolder: 'Absender GmbH' } });
  numbers.saveRange({ accountId: accId, name: 'DPD Paketnummern', prefix: '0163', rangeStart: 1, rangeEnd: 9999999999, digits: 10 });
  const res = await ship.createShipment({ clientId: client.id, carrierAccountId: accId, product: 'HOME', reference: 'A-4711', print: false,
    consignee: { name1: 'Erika Mustermann', street: 'Testweg', houseNo: '5', postalCode: '90411', city: 'Nürnberg', country: 'DE', email: 'erika@example.org' },
    parcels: [{ weight: 2.345 }, { weight: 1 }] }, user);
  const sh = res.shipment;
  assert.deepEqual(sh.trackingNumbers, ['01630000000001', '01630000000002']);
  const detail = ship.shipmentDetail(sh.id);
  assert.equal(detail.carrierData.connection, 'offline');
  assert.equal(detail.carrierData.route.dDepot, '0190');
  assert.equal(detail.carrierData.serviceCode, '327');
  const pdf = db.q.get("SELECT data FROM documents WHERE shipment_id = ? AND kind = 'label' ORDER BY id LIMIT 1", sh.id).data;
  assert.ok(Buffer.from(pdf).subarray(0, 5).toString() === '%PDF-');

  const { renderZpl, labelModel } = await import('../server/carriers/dpd/label.js');
  const acc = accounts.loadAccount(accId);
  const m = labelModel({ s: { ...detail, coverAddress: null }, account: acc, route: { ...detail.carrierData.route, sendingDepotInfo: {} }, parcel: detail.parcels[0], index: 1, count: 2, parcelNo: sh.trackingNumbers[0], serviceCode: '327', origin: 'x', test: true });
  const zpl = renderZpl([m]).toString();
  assert.match(zpl, /\^B0N,\d+,N,23\^FH\\\^FD\[\)>\\1E01\\1D02/);
  assert.match(zpl, /\^BCN,200,N,N,N,A\^FD%009041101630000000001327276/);
  assert.match(zpl, /TESTETIKETT/);

  // Nachnahme mit Classic
  const cod = await ship.createShipment({ clientId: client.id, carrierAccountId: accId, product: 'CL', reference: 'A-4712', print: false,
    consignee: { name1: 'Firma X', street: 'Ring', houseNo: '2', postalCode: '80331', city: 'München', country: 'DE' }, parcels: [{ weight: 5 }], services: { cod: { amount: 123.45 } } }, user);
  assert.equal(ship.shipmentDetail(cod.shipment.id).carrierData.serviceCode, '109');

  // Tagesabschluss → MPSEXPDATA
  const close = await dayclose.closeDay(accId, { user, print: false });
  assert.equal(close.close.shipment_count, 2);
  assert.equal(close.close.transfers.length, 1);
  const t = db.q.get('SELECT * FROM transfers WHERE id = ?', close.close.transfers[0].id);
  assert.match(t.filename, /^MPSEXPDATA_testuser_CUST_0163_D\d{8}T\d{6}$/);
  assert.equal(t.status, 'sent'); // Simulation: als gesendet markiert
  const parsed = mps.parseFile(Buffer.from(t.content));
  assert.equal(parsed.head.ENCODING, 'ISO-8859-1');
  assert.equal(parsed.head.INTERFACEVERSION, '1.30');
  const headers = parsed.records.filter(x => x.type === 'HEADER');
  assert.equal(headers.length, 2);
  const h1 = headers.find(x => x.MPSCREF1 === 'A-4711');
  assert.equal(h1.MPSID, `MPS01630000000001${detail.shipDate.replace(/-/g, '')}`);
  assert.equal(h1.MPSCOUNT, '2');
  assert.equal(h1.MPSWEIGHT, '3350');
  assert.equal(h1.RCOUNTRYN, '276');
  assert.equal(h1.RDEPOT, '0190');
  assert.equal(h1.RCITY, 'Nürnberg');
  assert.equal(h1.HARDWARE, 'K');
  const parcels = parsed.records.filter(x => x.type === 'PARCEL' && x.MPSID === h1.MPSID);
  assert.deepEqual(parcels.map(p => p.WEIGHT), ['2350', '1000']);
  const codRec = parsed.records.find(x => x.type === 'COD');
  assert.equal(codRec.NAMOUNT, '12345');
  const msg = parsed.records.find(x => x.type === 'MSG');
  assert.equal(msg.MSGVALUE1, 'erika@example.org');
  assert.ok(Buffer.from(t.content).includes(Buffer.from('N\xfcrnberg', 'latin1')));
});

test('DPD online: SOAP-Anmeldung und storeOrders gegen Mock', async () => {
  const seen = [];
  const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      seen.push({ url: req.url, body });
      res.setHeader('Content-Type', 'text/xml');
      if (req.url.includes('LoginService')) return res.end(`<soap:Envelope xmlns:soap="x"><soap:Body><ns2:getAuthResponse xmlns:ns2="y"><return><delisId>u</delisId><authToken>TOKEN123</authToken><depot>0163</depot><authTokenExpires>2099-01-01T00:00:00</authTokenExpires></return></ns2:getAuthResponse></soap:Body></soap:Envelope>`);
      res.end(`<soap:Envelope xmlns:soap="x"><soap:Body><ns2:storeOrdersResponse xmlns:ns2="y"><orderResult><shipmentResponses><identificationNumber>B-1</identificationNumber><mpsId>MPS123</mpsId><parcelInformation><parcelLabelNumber>09445440012345</parcelLabelNumber><output><format>PDF</format><content>${pdf}</content></output></parcelInformation></shipmentResponses></orderResult></ns2:storeOrdersResponse></soap:Body></soap:Envelope>`);
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const accId = accounts.saveAccount({ carrier: 'dpd', name: 'DPD online', clientId: client.id, mode: 'sandbox', active: true,
    config: { connection: 'online', delisId: 'u', password: 'p', sendingDepot: '0163', endpoint: `http://127.0.0.1:${srv.address().port}` } });
  const res = await ship.createShipment({ clientId: client.id, carrierAccountId: accId, product: 'HOME', reference: 'B-1', print: false,
    consignee: { name1: 'Max & Moritz', street: 'Testweg', houseNo: '5', postalCode: '90411', city: 'Nürnberg', country: 'DE', phone: '0171 1234567' }, parcels: [{ weight: 3 }] }, user);
  srv.close();
  assert.deepEqual(res.shipment.trackingNumbers, ['09445440012345']);
  const order = seen.find(s => s.url.includes('ShipmentService')).body;
  assert.match(order, /<authToken>TOKEN123<\/authToken>/);
  assert.match(order, /<product>CL<\/product>/);
  assert.match(order, /<weight>300<\/weight>/);
  assert.match(order, /<predict><channel>3<\/channel><value>0171 1234567<\/value>/);
  assert.match(order, /<name1>Max &amp; Moritz<\/name1>/);
  // Nachnahme online wird abgelehnt
  await assert.rejects(ship.createShipment({ clientId: client.id, carrierAccountId: accId, product: 'CL', print: false,
    consignee: { name1: 'X', street: 'Y', houseNo: '1', postalCode: '90411', city: 'Z', country: 'DE' }, parcels: [{ weight: 1 }], services: { cod: { amount: 10 } } }, user), /Nachnahme/);
});
