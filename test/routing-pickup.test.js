// Automatische Aktualisierung der DPD-Routendatenbank und Erkennung von Packstation/Filiale/PaketShop
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { detectPickupPoint, applyPickupPoint } from '../shared/address.js';
import { rowToInput } from '../shared/csv-columns.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-rt-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';
process.env.VZ_ADMIN_PASSWORD = 'admin-test-123';

/** kleine ZIP-Datei (Deflate) für den Test */
function zip(files) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'latin1');
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name);
    const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, comp); centrals.push(ch, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const routingZip = (version, depot) => zip({
  'ROUTES.txt': `#Version: ${version}\n#Expiration: 20991231\n#Fields: DestinationCountry|BeginPostCode|EndPostCode|ServiceCodes|RoutingPlaces|SendingDate|O-Sort|D-Depot|GroupingPriority|D-Sort|BarcodeID|\nDE|80000|87999||||14|${depot}||H52|37|\n`,
  'SERVICE.txt': '#Fields: ServiceCode|ServiceText|ServiceMark|ServiceElements|\n101|D||001|\n',
  'COUNTRY.txt': '#Fields: ISO-NumCountryCode|ISO-Alpha2CountryCode|ISO-Alpha3CountryCode|DestinationLanguages|FlagPostCodeNo|PostCodePattern|\n276|DE|DEU|DE||\n',
  'DEPOTS.txt': `#Fields: GeoPostDepotNumber|IATALikeCode|GroupID|Name1|Name2|Address1|Address2|PostCode|CityName|ISO-Alpha2CountryCode|Phone|Fax|Mail|WEB|\n0163|NUE||Depot||||||DE|||||\n${depot}|MUC||Depot||||||DE|||||\n`,
});

let srv, server, db, upd, alerts, routing;
const dpd = { version: '26120701', fail: false, downloads: 0 };
before(async () => {
  srv = http.createServer((req, res) => {
    if (dpd.fail) { res.writeHead(503); res.end('wartung'); return; }
    const v = new URL(req.url, 'http://x').searchParams.get('version');
    if (!v) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ version: dpd.version })); return; }
    dpd.downloads++;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(routingZip(v, v === '26120701' ? '0182' : '0183'));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  process.env.VZ_DPD_ROUTING_URL = `http://127.0.0.1:${srv.address().port}/partnerloesungen/rdbdistributionservice.aspx`;
  const { start } = await import('../server/main.js');
  server = start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  db = await import('../server/db.js');
  upd = await import('../server/carriers/dpd/routing-update.js');
  alerts = await import('../server/services/alerts.js');
  routing = await import('../server/carriers/dpd/routing.js');
  (await import('../server/services/scheduler.js')).stopScheduler();
});
after(async () => {
  (await import('../server/services/scheduler.js')).stopScheduler();
  server.close(); srv.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('DPD-Routendatenbank: neue Version laden, aktuelle erkennen, Fehler warnen, alte Version bleibt aktiv', async () => {
  const a = await upd.checkRoutingUpdate();
  assert.equal(a.status, 'updated');
  assert.equal(routing.routingInfo().distVersion, '26120701');
  assert.equal(routing.routingInfo().source, 'automatisch');
  assert.equal(routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '80331' }).dDepot, '0182');
  const b = await upd.checkRoutingUpdate();
  assert.equal(b.status, 'current');
  assert.equal(dpd.downloads, 1, 'gleiche Version nicht erneut laden');

  dpd.fail = true;
  await assert.rejects(upd.checkRoutingUpdate(), /HTTP 503/);
  const al = alerts.listAlerts().find(x => x.key === 'dpd-routing-update');
  assert.equal(al.level, 'warn');
  assert.match(al.message, /Weiter aktiv ist Version/);
  assert.equal(routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '80331' }).dDepot, '0182', 'alte Daten bleiben');

  dpd.fail = false; dpd.version = '26120901';
  const c = await upd.checkRoutingUpdate();
  assert.equal(c.status, 'updated');
  assert.equal(c.previous, '26120701');
  assert.equal(routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '80331' }).dDepot, '0183');
  assert.ok(!alerts.listAlerts().some(x => x.key === 'dpd-routing-update'), 'Warnung erledigt');

  // Zeitplan: nur bei DPD offline, einmal am Tag ab der eingestellten Uhrzeit
  const md = await import('../server/services/masterdata.js');
  const clientId = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1').id;
  dpd.version = '26121001';
  await upd.scheduledRoutingCheck('23:59', '2099-01-01');
  assert.equal(routing.routingInfo().distVersion, '26120901', 'ohne DPD-offline-Konto keine Prüfung');
  md.saveAccount({ carrier: 'dpd', name: 'DPD offline', clientId, mode: 'simulation', active: true, config: { connection: 'offline', sendingDepot: '0163' } });
  upd.saveAutoSettings({ enabled: true, time: '05:30' });
  await upd.scheduledRoutingCheck('05:00', '2099-01-01');
  assert.equal(routing.routingInfo().distVersion, '26120901', 'vor der Uhrzeit nicht');
  await upd.scheduledRoutingCheck('05:31', '2099-01-01');
  assert.equal(routing.routingInfo().distVersion, '26121001');
  assert.throws(() => upd.saveAutoSettings({ url: 'http://unsicher.example' }), /https/);
});

test('Packstation, Postfiliale und PaketShop im Freitext erkennen', () => {
  const t = (c) => { const h = detectPickupPoint(c); return h && [h.type, h.lockerId || h.retailId || h.parcelShopId || '', h.postNumber || ''].join(':'); };
  assert.equal(t({ street: 'Packstation 123' }), 'locker:123:');
  assert.equal(t({ street: 'Packstation', houseNo: '123', name2: '12345678' }), 'locker:123:12345678');
  assert.equal(t({ street: 'DHL Packstation Nr. 207', addressExtra: 'Postnummer: 987654321' }), 'locker:207:987654321');
  assert.equal(t({ street: 'Postfiliale 502' }), 'postoffice:502:');
  assert.equal(t({ street: 'DHL Paketshop 512' }), 'postoffice:512:');
  assert.equal(t({ street: 'GLS PaketShop', houseNo: '2760123456' }), 'parcelshop:2760123456:');
  assert.equal(t({ street: 'Packstationstraße 5' }), null);
  assert.equal(t({ street: 'Hotel Filiale am See' }), null);
  assert.equal(t({ street: 'Hauptstraße 12' }), null);
  assert.equal(t({ street: 'Packstation 123', type: 'locker' }), null, 'nur bei Hausadresse');
  const c = applyPickupPoint({ name1: 'Jonas', street: 'Packstation', houseNo: '123', name2: 'Postnummer 12345678', postalCode: '60311' }, detectPickupPoint({ street: 'Packstation', houseNo: '123', name2: 'Postnummer 12345678' }));
  assert.deepEqual([c.type, c.lockerId, c.postNumber, c.street, c.houseNo, c.name2], ['locker', '123', '12345678', '', '', '']);
  // CSV-Import erkennt es ebenso
  const r = rowToInput({ Name: 'Jonas', Strasse: 'Packstation 123', Name2: '12345678', PLZ: '60311', Ort: 'Frankfurt', Gewicht: '1' });
  assert.equal(r.consignee.type, 'locker');
  assert.equal(r.consignee.postNumber, '12345678');
});

test('Routendatenbank als eine Datei („customerfile“ wie vom DPD-Verteiler) mit #Filename-Abschnitten', () => {
  const one = (name, body) => `#Filename: ${name}\n#Version: 26121001\n#Expiration: 20991231\n${body}`;
  const file = [
    one('DEPOTS', '#Fields: GeoPostDepotNumber|IATALikeCode|GroupID|Name1|Name2|Address1|Address2|PostCode|CityName|ISO-Alpha2CountryCode|Phone|Fax|Mail|WEB|\n0163|NUE||Depot Nürnberg||||||DE|||||\n0184|MUC||Depot||||||DE|||||\n'),
    one('COUNTRY', '#Fields: ISO-NumCountryCode|ISO-Alpha2CountryCode|ISO-Alpha3CountryCode|DestinationLanguages|FlagPostCodeNo|PostCodePattern|\n276|DE|DEU|DE||\n'),
    one('SERVICEINFO', '#Fields: ServiceCode|Info|\n101|x|\n'),
    one('SERVICE', '#Fields: ServiceCode|ServiceText|ServiceMark|ServiceElements|\n101|D||001|\n'),
    one('ROUTES', '#Fields: DestinationCountry|BeginPostCode|EndPostCode|ServiceCodes|RoutingPlaces|SendingDate|O-Sort|D-Depot|GroupingPriority|D-Sort|BarcodeID|\nDE|80000|87999||||14|0184||H52|37|\n'),
  ].join('');
  const info = routing.importRouting(zip({ bu_customerfile_26121001_B001_11324135224: Buffer.from(file, 'utf8').toString('latin1') }));
  assert.equal(info.routes, 1);
  assert.equal(info.version, '26121001');
  assert.equal(routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '80331' }).dDepot, '0184');
  assert.equal(db.q.get("SELECT name1 FROM dpd_depots WHERE depot = '0163'").name1, 'Depot Nürnberg');
  assert.throws(() => routing.importRouting(zip({ kaputt: 'irgendwas\nohne Tabellen\n' })), /Dateianfang/);
});

test('GeoRouting-Format (customerfile mit #DEF:GEOROUTING-Satzarten) importieren und routen', () => {
  const file = [
    '#FILE;bu_customerfile_26120701_B001_11324135224;',
    '#VERSION;26120701;',
    '#DEF:GEOROUTING:VERSION;VERSIONNUMBER;VALIDFROM;VALIDTO;BARCODEID;;',
    '#DEF:GEOROUTING:COUNT;SUBTYPE;COUNT;;',
    '#DEF:GEOROUTING:COUNTRY;COUNTRYCODE;ISONUMCOUNTRYCODE;ISOALPHA3COUNTRYCODE;DESTINATIONLANGUAGES;FLAGPOSTCODENO;POSTCODEPATTERN;;',
    '#DEF:GEOROUTING:SOCODE;SOCODE;SERVICETEXT;SERVICEMARK;ELEMENTCODES;ASCODENEEDED;;',
    '#DEF:GEOROUTING:CUSTOMERROUTE;BUCODE;DESTINATIONCOUNTRYCODE;TRADESTATUS;BEGINPOSTCODE;ENDPOSTCODE;SOCODES;SOASCODES;PRIORITY;DDEPOT;SSORT;PARTNERCODE;DSORT;;',
    '#DEF:GEOROUTING:CUSTOMERR3OSORT;ROUTINGPLACES;DESTINATIONCOUNTRYCODE;DDEPOT;BEGINPOSTCODE;ENDPOSTCODE;SOCODES;SOASCODES;PRIORITY;OSORT;;',
    '#DEF:GEOROUTING:DEPOTS;GEOPOSTDEPOTNUMBER;DEPOTSTR;IATALIKECODE;GROUPID;COMPANYNAME;COMPANYNAME2;STREET;PROPNUM;ADDRESS2;ADDRESS3;FLOOR;BUILDING;COUNTRYCODE;STATE;POSTCODE;CITYNAME;PHONE;FAX;MAIL;WEB;BUCODE;;',
    '#DEF:GEOROUTING:BUSINESSUNIT;BUALPHASTR;BUCODE;BUNAME;BUDEFAULTCOUNTRY;;',
    'VERSION;26120701;20261207;20261231;3;',
    'VERSION;26129901;20991231;20991231;4;',
    'COUNT;CUSTOMERROUTE;3;',
    'COUNTRY;DE;276;DEU;DE;0;NNNNN;',
    'COUNTRY;AT;040;AUT;DE;0;NNNN;',
    'SOCODE;101;CL;;;N;',
    'SOCODE;327;HOME;P;;N;',
    'CUSTOMERROUTE;001;DE;;80000;87999;101,327;;10;0182;A1;;R52;',
    'CUSTOMERROUTE;001;DE;;80331;80331;327;;20;0183;B2;;R07;',
    'CUSTOMERROUTE;001;DE;;;;;;0;0100;;;X;',
    'CUSTOMERR3OSORT;D0163;DE;0182;;;;;5;OS14;',
    'CUSTOMERR3OSORT;;DE;;;;;;1;OS99;',
    'DEPOTS;0163;163;NUE;;DPD Depot Nürnberg;;Hafenstr.;5;;;;;DE;;90451;Nürnberg;;;;;001;',
    'DEPOTS;0182;182;MUC;;DPD Depot Aschheim;;;;;;;;DE;;85609;Aschheim;;;;;001;',
    'DEPOTS;0183;183;MUC;;DPD Depot München;;;;;;;;DE;;80000;München;;;;;001;',
    'BUSINESSUNIT;DPD;001;DPD Deutschland;DE;',
    '#END;',
  ].join('\r\n') + '\r\n';
  const info = routing.importRouting(zip({ bu_customerfile_26120701_B001_11324135224: Buffer.from(file, 'utf8').toString('latin1') }));
  assert.equal(info.format, 'georouting');
  assert.equal(info.routes, 3);
  assert.equal(info.version, '26120701');
  const r = routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '80331', shipDate: '2026-12-10' });
  assert.equal(r.dDepot, '0182');
  assert.equal(r.dSort, 'R52');
  assert.equal(r.oSort, 'OS14');
  assert.equal(r.barcodeId, 3);
  assert.equal(r.countryNum, '276');
  assert.equal(r.serviceText, 'CL');
  const home = routing.route({ sendingDepot: '0163', serviceCode: '327', country: 'DE', postalCode: '80331', shipDate: '2026-12-10' });
  assert.equal(home.dDepot, '0183', 'höhere Priorität gewinnt');
  assert.equal(home.oSort, 'OS99', 'O-Sort-Regel ohne Routingort');
  assert.equal(routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '10115', shipDate: '2026-12-10' }).dDepot, '0100', 'Standardroute ohne PLZ-Bereich');
  assert.throws(() => routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'AT', postalCode: '1010', shipDate: '2026-12-10' }), /keine Route/);
  assert.equal(db.q.get("SELECT name1 FROM dpd_depots WHERE depot = '0163'").name1, 'DPD Depot Nürnberg');
});

test('GeoRouting-Diagnose zeigt passende PLZ-Bereiche und Services', async () => {
  const { geoDiagnose } = await import('../server/carriers/dpd/georouting.js');
  const d = geoDiagnose({ country: 'DE', postalCode: '80331', serviceCode: '101', sendingDepot: '0163' });
  assert.equal(d.result.dDepot, '0182');
  assert.ok(d.matching.length >= 2);
  assert.ok(d.matching.some(r => r.serviceOk === false));
  assert.equal(d.service.code, '101');
});

test('GeoRouting wie bei DPD Deutschland: 4-stellige Servicecodes, 7-stellige Depots, eigene BU zuerst', () => {
  const file = [
    '#FILE;bu_customerfile_26120701_B001_1;', '#VERSION;26120701;',
    '#DEF:GEOROUTING:VERSION;VERSIONNUMBER;VALIDFROM;VALIDTO;BARCODEID;;',
    '#DEF:GEOROUTING:COUNTRY;COUNTRYCODE;ISONUMCOUNTRYCODE;ISOALPHA3COUNTRYCODE;DESTINATIONLANGUAGES;FLAGPOSTCODENO;POSTCODEPATTERN;;',
    '#DEF:GEOROUTING:SOCODE;SOCODE;SERVICETEXT;SERVICEMARK;ELEMENTCODES;ASCODENEEDED;;',
    '#DEF:GEOROUTING:CUSTOMERROUTE;BUCODE;DESTINATIONCOUNTRYCODE;TRADESTATUS;BEGINPOSTCODE;ENDPOSTCODE;SOCODES;SOASCODES;PRIORITY;DDEPOT;SSORT;PARTNERCODE;DSORT;;',
    '#DEF:GEOROUTING:DEPOTS;GEOPOSTDEPOTNUMBER;DEPOTSTR;IATALIKECODE;GROUPID;COMPANYNAME;COMPANYNAME2;STREET;PROPNUM;ADDRESS2;ADDRESS3;FLOOR;BUILDING;COUNTRYCODE;STATE;POSTCODE;CITYNAME;PHONE;FAX;MAIL;WEB;BUCODE;;',
    'VERSION;26120701;20261207;20261231;3;', 'COUNTRY;DE;276;DEU;DE;0;NNNNN;', 'SOCODE;101;D;;;N;', 'SOCODE;0340;HOME;;;N;',
    'CUSTOMERROUTE;037;DE;;;;0340,0101;;82;0370900;PWAY;;HOM;',
    'CUSTOMERROUTE;001;DE;;85360;85368;;0262AA02,0263AA02;39;0010193;;;M398;',
    'CUSTOMERROUTE;001;DE;;85360;85368;0101,0102,0105,0136,0340;;39;0010193;;;M398;',
    'CUSTOMERROUTE;001;DE;;85360;85368;0350,0351,0795;;48;0010992;;;;',
    'DEPOTS;0010163;0163;;;DPD Deutschland GmbH Aschaffenburg;;;;;;;;DE;;63741;Aschaffenburg;;;;;001;',
    'DEPOTS;0010193;0193;;;DPD Deutschland GmbH Eching;;;;;;;;DE;;85386;Eching;;;;;001;',
    '#END;',
  ].join('\r\n');
  routing.importRouting(zip({ bu_customerfile: Buffer.from(file, 'utf8').toString('latin1') }));
  const r = routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '85368', shipDate: '2026-12-11' });
  assert.equal(r.dDepot, '0010193');
  assert.equal(r.dDepotStr, '0193');
  assert.equal(r.dSort, 'M398');
  assert.equal(r.serviceText, 'D');
  assert.equal(routing.route({ sendingDepot: '0010163', serviceCode: '340', country: 'DE', postalCode: '85368', shipDate: '2026-12-11' }).dDepot, '0010193', 'eigene BU 001 vor BU 037');
});

test('GeoRouting: PLZ wird auch genutzt, wenn das Land das Kennzeichen FlagPostCodeNo trägt', () => {
  db.q.run("UPDATE dpd_countries SET no_postcode = 1 WHERE a2 = 'DE'");
  const r = routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '85368', shipDate: '2026-12-11' });
  assert.equal(r.dDepotStr, '0193');
});

test('GeoRouting: Servicecodes mit unsichtbaren/ungewöhnlichen Trennzeichen werden erkannt', () => {
  db.q.run("UPDATE dpd_geo_routes SET socodes = ? WHERE begin_pc = '85360' AND socodes LIKE '%0101%'", '​0102 , 0101​ ,0105');
  const r = routing.route({ sendingDepot: '0163', serviceCode: '101', country: 'DE', postalCode: '85368', shipDate: '2026-12-11' });
  assert.equal(r.dDepotStr, '0193');
});
