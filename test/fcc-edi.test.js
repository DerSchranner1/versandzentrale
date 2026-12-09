// Preislisten (FCC), CSV-Spalten des Stapeldrucks, SFTP-Übertragung mit Verbindungstest, Warnungen (Glocke + E-Mail)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import * as F from '../shared/freight.js';
import { fieldFor, addressType, csvTemplate, CSV_EXAMPLES } from '../shared/csv-columns.js';
import { parseCsv } from '../shared/csv.js';
import { startSshServer } from './helpers/ssh-server.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-fcc-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';
process.env.VZ_ADMIN_PASSWORD = 'admin-test-123';

let server, base, cookie = '', db, md, transfers, alerts, imp, smtp, mails = [];
const H = { 'X-Requested-With': 'versandzentrale', 'Content-Type': 'application/json' };
const user = { username: 'test', role: 'admin' };
async function call(method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { ...H, Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text() };
}

before(async () => {
  // Mini-SMTP-Server für die Warnungs-Mails
  smtp = net.createServer((s) => {
    let data = false, buf = '';
    s.write('220 test\r\n');
    s.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; s.write('250 ok\r\n'); } else mails.at(-1).body += `${line}\n`; continue; }
        if (/^EHLO/.test(line)) s.write('250 test\r\n');
        else if (/^MAIL/.test(line)) { mails.push({ to: [], body: '' }); s.write('250 ok\r\n'); }
        else if (/^RCPT/.test(line)) { mails.at(-1).to.push(line.match(/<(.+)>/)[1]); s.write('250 ok\r\n'); }
        else if (line === 'DATA') { data = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.end('221 bye\r\n'); }
        else s.write('250 ok\r\n');
      }
    });
  });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));
  const { start } = await import('../server/main.js');
  server = start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = await import('../server/db.js');
  md = await import('../server/services/masterdata.js');
  transfers = await import('../server/services/transfers.js');
  alerts = await import('../server/services/alerts.js');
  imp = await import('../server/services/importer.js');
  (await import('../server/services/scheduler.js')).stopScheduler();
  await call('POST', '/auth/login', { username: 'admin', password: 'admin-test-123' });
});
after(async () => {
  (await import('../server/services/scheduler.js')).stopScheduler();
  server.close(); smtp.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Preis-Engine: Abrechnungsgewicht, Aufpreis je kg, Zuschlagsregeln, Mindestpreis, Kraftstoff', () => {
  const t = {
    name: 'Vertrag', zones: [{ name: 'Insel', countries: 'DE', postalCodes: '18565 25849' }, { name: 'DE', countries: 'DE' }, { name: 'EU', countries: 'AT NL' }],
    prices: [{ zone: 'DE', maxWeight: 5, price: 4 }, { zone: 'DE', maxWeight: 31.5, price: 6, perKg: 0.3 }, { zone: 'Insel', maxWeight: 31.5, price: 12 }, { zone: 'EU', maxWeight: 20, price: 10 }],
    options: { roundUp: 0.5, volumetricDivisor: 5000, minPrice: 0, fuelPercent: 10 },
    rules: [
      { label: 'Maut', calc: 'kg', amount: 0.02, when: 'always', countries: 'DE' },
      { label: 'Nachnahme', calc: 'shipment', amount: 2.5, when: 'service', value: 'cod', fuel: false },
      { label: 'Nachnahme Wert', calc: 'pctValue', amount: 1, min: 1, when: 'service', value: 'cod', fuel: false },
      { label: 'Versicherung bis 2500', calc: 'shipment', amount: 6, when: 'service', value: 'ins', vMax: 2500 },
      { label: 'Versicherung über 2500', calc: 'shipment', amount: 18, when: 'service', value: 'ins', vMin: 2500 },
      { label: 'Sperrgut', calc: 'parcel', amount: 20, when: 'length', value: 120 },
      { label: 'Ausland', calc: 'pctFreight', amount: 5, when: 'zone', value: ['EU'] },
      { label: 'PaketShop', calc: 'shipment', amount: -0.3, when: 'consignee', value: 'parcelshop' },
    ],
  };
  // 9 kg, 60×40×40 cm → Volumen 19,2 kg → Abrechnung 19,5 kg; Stufe 31,5: 6 + 0,3 × ceil(19,5 − 5) = 6 + 4,5 = 10,5
  const a = F.calcCost(t, { country: 'DE', postalCode: '80331', parcels: [{ weight: 9, length: 60, width: 40, height: 40 }], services: {} });
  assert.equal(a.zone, 'DE');
  assert.equal(a.billableWeight, 19.5);
  assert.equal(a.lines[0].amount, 10.5);
  assert.match(a.lines[0].label, /abgerechnet 19,5 kg/);
  // Maut 0,02 × 19,5 = 0,39; Summe 10,89 → +10 % = 1,09 → 11,98
  assert.equal(a.total, 11.98);
  // Nachnahme 120 €: 2,50 + 1 % (= 1,20) ohne Kraftstoff; Versicherung 3000 → nur Staffel über 2500
  const b = F.calcCost(t, { country: 'DE', postalCode: '80331', parcels: [{ weight: 2 }], services: { cod: { amount: 120 }, ins: 3000 } });
  const labels = b.lines.map(l => l.label);
  assert.ok(labels.includes('Versicherung über 2500') && !labels.includes('Versicherung bis 2500'));
  assert.equal(b.lines.find(l => l.label === 'Nachnahme Wert').amount, 1.2);
  // Fracht 4 + Maut 0,04 + Vers. 18 = 22,04 → Kraftstoff 2,20; + Nachnahme 3,70 = 27,94
  assert.equal(b.total, 27.94);
  // Nachnahme 50 € → 1 % = 0,50, aber mindestens 1 €
  assert.equal(F.calcCost(t, { country: 'DE', parcels: [{ weight: 1 }], services: { cod: { amount: 50 } } }).lines.find(l => l.label === 'Nachnahme Wert').amount, 1);
  // Insel-PLZ vor DE, Überlänge je Packstück, Zone-Regel nur in EU, Rabatt PaketShop
  const c = F.calcCost(t, { country: 'DE', postalCode: '25849', parcels: [{ weight: 3, length: 130, width: 20, height: 20 }, { weight: 3 }], consigneeType: 'parcelshop' });
  assert.equal(c.zone, 'Insel');
  assert.equal(c.lines.find(l => l.label === 'Sperrgut').amount, 20);
  assert.equal(c.lines.find(l => l.label === 'PaketShop').amount, -0.3);
  assert.ok(!c.lines.some(l => l.label === 'Ausland'));
  const d = F.calcCost(t, { country: 'AT', postalCode: '1010', parcels: [{ weight: 2 }] });
  assert.equal(d.lines.find(l => l.label === 'Ausland').amount, 0.5);
  assert.ok(!d.lines.some(l => l.label === 'Maut'), 'Maut nur DE');
  assert.equal(F.calcCost(t, { country: 'AT', parcels: [{ weight: 25 }] }), null, 'über höchster Stufe → nicht möglich');
  assert.equal(F.calcCost(t, { country: 'CH', parcels: [{ weight: 1 }] }), null, 'keine Zone');
});

test('Preislisten: Auswahl nach Konto/Mandant/Gültigkeit, Matrix aus Excel, Kopie mit Preiserhöhung, Prüfung', () => {
  const base = { carrier: 'dhl', product: 'V01PAK', active: true };
  const list = [
    { ...base, id: 1, name: 'allgemein 2026', validFrom: '2026-01-01', validTo: '2026-12-31' },
    { ...base, id: 2, name: 'allgemein 2027', validFrom: '2027-01-01' },
    { ...base, id: 3, name: 'Konto 7', accountId: 7 },
    { ...base, id: 4, name: 'inaktiv', accountId: 8, active: false },
  ];
  assert.equal(F.pickTable(list, { carrier: 'dhl', product: 'V01PAK', accountId: 1, date: '2026-12-09' }).name, 'allgemein 2026');
  assert.equal(F.pickTable(list, { carrier: 'dhl', product: 'V01PAK', accountId: 1, date: '2027-01-02' }).name, 'allgemein 2027');
  assert.equal(F.pickTable(list, { carrier: 'dhl', product: 'V01PAK', accountId: 7, date: '2026-12-09' }).name, 'Konto 7');
  assert.equal(F.pickTable(list, { carrier: 'dhl', product: 'V01PAK', accountId: 8, date: '2026-12-09' }).name, 'allgemein 2026');
  assert.equal(F.tableState(list[1], '2026-12-09'), 'future');

  const m = F.parseMatrix('bis kg\tDE\tZone 1\tZone 1 je kg\n2\t4,10\t9,90\t\n5\t4,60\t11,20\t\n31,5\t1.009,90 €\t19,00\t0,45\n');
  assert.deepEqual(m.zones, ['DE', 'Zone 1']);
  assert.equal(m.prices.find(p => p.zone === 'DE' && p.maxWeight === 31.5).price, 1009.9);
  assert.equal(m.prices.find(p => p.zone === 'Zone 1' && p.maxWeight === 31.5).perKg, 0.45);
  assert.deepEqual(F.parseMatrix(F.formatMatrix({ zones: [{ name: 'DE' }, { name: 'Zone 1' }], prices: m.prices })).prices.sort((a, b) => a.maxWeight - b.maxWeight || a.zone.localeCompare(b.zone)),
    m.prices.sort((a, b) => a.maxWeight - b.maxWeight || a.zone.localeCompare(b.zone)));

  const s = F.scaleTable({ zones: [], prices: [{ zone: 'DE', maxWeight: 5, price: 4.1 }], rules: [{ calc: 'shipment', amount: 2.5, when: 'always' }, { calc: 'pctFreight', amount: 5, when: 'always' }], options: { minPrice: 4 } }, 3.9);
  assert.equal(s.prices[0].price, 4.26);
  assert.equal(s.rules[0].amount, 2.6);
  assert.equal(s.rules[1].amount, 5, 'Prozent-Zuschläge bleiben');
  assert.equal(s.options.minPrice, 4.16);

  const chk = F.checkTable({ zones: [{ name: 'DE', countries: 'DE' }, { name: 'DE', countries: '' }], prices: [{ zone: 'XX', maxWeight: 1, price: 1 }], rules: [{ when: 'service' }], validFrom: '2027-01-01', validTo: '2026-01-01' });
  assert.ok(chk.errors.some(e => /doppelt/.test(e)) && chk.errors.some(e => /unbekannte Zone/.test(e)) && chk.errors.some(e => /gültig ab/i.test(e)) && chk.errors.some(e => /Wert für/.test(e)));

  // ältere Listen mit festen Zuschlagsfeldern rechnen unverändert
  const legacy = F.normalizeTable({ zones: [], prices: [], surcharges: { shipmentFee: 0.5, services: { cod: 2 }, islandPostalCodes: '25849', islandFee: 15, minPrice: 6, dieselPercent: 3 } });
  assert.deepEqual(legacy.rules.map(r => r.when), ['always', 'service', 'postal']);
  assert.equal(legacy.options.minPrice, 6);
  assert.equal(legacy.options.fuelPercent, 3);
});

test('Preislisten-API: anlegen, Konto-Liste hat Vorrang, kopieren, Probe rechnen, Kosten neu berechnen', async () => {
  const clientId = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1').id;
  db.q.run('UPDATE clients SET sender = ? WHERE id = ?', JSON.stringify({ name1: 'Absender GmbH', street: 'Hauptstr.', houseNo: '1', postalCode: '85368', city: 'Wang', country: 'DE' }), clientId);
  const accId = md.saveAccount({ carrier: 'gls', name: 'GLS Vertrag', clientId, mode: 'simulation', active: true, config: {} });
  const ship = await import('../server/services/shipments.js');
  const mk = async (ref) => (await ship.createShipment({ clientId, carrierAccountId: accId, product: 'PARCEL', reference: ref, print: false,
    consignee: { name1: 'Kunde', street: 'Weg', houseNo: '1', postalCode: '80331', city: 'München', country: 'DE' }, parcels: [{ weight: 3 }] }, user)).shipment;
  const before = await mk('P-1');
  assert.ok(before.cost > 0, 'Beispielpreise greifen');

  const bad = await call('POST', '/fcc/rates', { carrier: 'gls', product: 'PARCEL', name: 'kaputt', zones: [{ name: 'DE', countries: '' }], prices: [] });
  assert.equal(bad.status, 400);
  const created = await call('POST', '/fcc/rates', { carrier: 'gls', product: 'PARCEL', name: 'GLS Vertrag 2026', accountId: accId, validFrom: '2020-01-01',
    zones: [{ name: 'DE', countries: 'DE' }], prices: [{ zone: 'DE', maxWeight: 31.5, price: '3,33' }], rules: [{ label: 'Maut', calc: 'parcel', amount: 0.17, when: 'always' }], options: {} });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.prices[0].price, 3.33);
  const after = await mk('P-2');
  assert.equal(after.cost, 3.5, 'Konto-Liste vor allgemeiner Liste');

  const copy = await call('POST', `/fcc/rates/${created.body.id}/copy`, { name: 'GLS Vertrag 2099', validFrom: '2099-01-01', percent: 10, endPrevious: true });
  assert.equal(copy.status, 200);
  assert.equal(copy.body.prices[0].price, 3.66);
  assert.equal(copy.body.rules[0].amount, 0.19);
  assert.equal((await call('GET', `/fcc/rates/${created.body.id}`)).body.validTo, '2098-12-31');

  const probe = await call('POST', '/fcc/rates/test', { table: copy.body, input: { country: 'DE', parcels: [{ weight: '2,5' }] } });
  assert.equal(probe.body.result.total, 3.85);

  // Altsendung P-1 neu berechnen (Vorschau, dann übernehmen)
  const d = before.shipDate;
  const dry = await call('POST', '/fcc/recalculate', { from: d, to: d, carrier: 'gls', dryRun: true });
  assert.equal(dry.body.changed, 1);
  assert.equal(db.q.get('SELECT cost FROM shipments WHERE id = ?', before.id).cost, before.cost);
  await call('POST', '/fcc/recalculate', { from: d, to: d, carrier: 'gls' });
  assert.equal(db.q.get('SELECT cost FROM shipments WHERE id = ?', before.id).cost, 3.5);

  const fuel = await call('PUT', '/fcc/fuel', { gls: [{ from: '2020-01', percent: '10' }] });
  assert.deepEqual(fuel.body.gls, [{ from: '2020-01', percent: 10 }]);
  assert.equal((await mk('P-3')).cost, 3.85);
  await call('PUT', '/fcc/fuel', {});

  const exp = await call('GET', `/fcc/rates/export?ids=${copy.body.id}`);
  const json = typeof exp.body === 'string' ? JSON.parse(exp.body) : exp.body;
  assert.equal(json.format, 'versandzentrale-preislisten');
  const im = await call('POST', '/fcc/rates/import', json);
  assert.equal(im.body.imported, 1);
});

test('Stapeldruck-CSV: Spaltennamen, Adresstyp im Klartext, deutsches Datum, Vorlage und Beispiele', () => {
  assert.deepEqual(fieldFor('Straße'), { key: 'consignee.street' });
  assert.deepEqual(fieldFor('Post-Leitzahl'), { key: 'consignee.postalCode' });
  assert.equal(fieldFor('Lieblingsfarbe'), null);
  assert.deepEqual(fieldFor('service:preferredNeighbour'), { service: 'preferredNeighbour' });
  assert.equal(addressType('PaketShop'), 'parcelshop');
  assert.equal(addressType('Packstation'), 'locker');
  const r = imp.rowToInput({ Name: 'Jonas', Adresstyp: 'Packstation', Packstation: '123', Postnummer: '12345678', PLZ: '60311', Ort: 'Frankfurt', Gewicht: '1,3', Versanddatum: '10.12.2026', Frachtfuehrer: ' DHL ' });
  assert.equal(r.consignee.type, 'locker');
  assert.equal(r.shipDate, '2026-12-10');
  assert.equal(r.carrier, 'dhl');
  assert.equal(imp.rowToInput({ Name: 'X', PaketShop: '2760123456' }).consignee.type, 'parcelshop');
  // Vorlage: alle Spalten werden wieder erkannt
  const tpl = parseCsv(csvTemplate());
  assert.equal(tpl.length, 1);
  for (const k of Object.keys(tpl[0])) assert.ok(fieldFor(k), `Spalte ${k} erkannt`);
  for (const ex of CSV_EXAMPLES) {
    const rows = parseCsv(ex.csv);
    assert.ok(rows.length >= 1, ex.id);
    for (const k of Object.keys(rows[0])) assert.ok(fieldFor(k), `${ex.id}: Spalte ${k}`);
    for (const row of rows) { const i = imp.rowToInput(row); assert.ok(i.consignee.name1 && i.parcels[0].weight > 0, `${ex.id}: ${JSON.stringify(row)}`); }
  }
});

test('SFTP: Verbindungstest, Fingerabdruck bestätigen, automatischer Upload mit Semaphor, Warnung bei Fehler (Glocke + E-Mail)', async () => {
  const root = path.join(dir, 'sftp-in');
  const sftp = await startSshServer({ root, user: 'dpdkunde', password: 'Geheim-1' });
  try {
    await call('PUT', '/admin/settings', { mail: { host: '127.0.0.1', port: smtp.address().port, security: 'none', from: 'versand@example.org' }, alerts: { mailTo: 'leitung@example.org, it@example.org', mailLevel: 'warn', remindHours: 24 } });
    const clientId = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1').id;
    const cfg = { connection: 'offline', delisId: 'kunde1', sendingDepot: '0163', transferMode: 'sftp', sftpHost: '127.0.0.1', sftpPort: String(sftp.port), sftpUser: 'dpdkunde', sftpPassword: 'Geheim-1', sftpDirectory: '' };
    const acc = await call('POST', '/admin/accounts', { carrier: 'dpd', name: 'DPD EDI', clientId, mode: 'sandbox', active: true, config: cfg });
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    const accId = acc.body.id;
    assert.ok(!JSON.stringify(acc.body).includes('Geheim-1'), 'Passwort wird nicht zurückgegeben');

    // 1. Test ohne bestätigten Fingerabdruck: alles grün, Fingerabdruck zum Übernehmen
    const t1 = await call('POST', `/admin/accounts/${accId}/transfer-test`, { writeTest: true });
    assert.equal(t1.body.ok, true, JSON.stringify(t1.body.steps));
    assert.deepEqual(t1.body.steps.map(s => s.id), ['dns', 'tcp', 'banner', 'kex', 'auth', 'sftp', 'dir', 'write', 'hostkey']);
    assert.equal(t1.body.hostKey.fingerprint, sftp.fingerprint);
    assert.equal(t1.body.hostKey.known, false);
    assert.deepEqual(fs.readdirSync(root), [], 'Testdatei wieder gelöscht');
    // falsches Passwort (ungespeichert aus dem Formular) → Schritt Anmeldung rot
    const t2 = await call('POST', `/admin/accounts/${accId}/transfer-test`, { config: { sftpPassword: 'falsch' } });
    assert.equal(t2.body.ok, false);
    assert.equal(t2.body.steps.at(-1).id, 'auth');
    assert.match(t2.body.steps.at(-1).text, /Anmeldung abgelehnt/);
    // geschlossener Port → Schritt Port/Firewall rot
    const t3 = await call('POST', '/admin/transfer-test', { config: { ...cfg, sftpPort: '1' } });
    assert.equal(t3.body.steps.at(-1).id, 'tcp');

    // 2. Übertragung ohne bestätigten Fingerabdruck → kein Upload, Warnung + Mail
    const content = Buffer.from('#FILE MPSEXPDATA\n', 'latin1');
    const id1 = transfers.createTransfer({ accountId: accId, carrier: 'dpd', filename: 'MPSEXPDATA_kunde1_CUST_0163_D20261209T170000', content, semaphore: true });
    const r1 = await transfers.sendTransfer(id1);
    assert.equal(r1.ok, false);
    assert.match(r1.error, /Fingerabdruck/);
    let open = (await call('GET', '/alerts')).body;
    assert.equal(open.length, 1);
    assert.equal(open[0].level, 'error');
    assert.match(open[0].title, /Datenübertragung an DPD fehlgeschlagen/);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ['leitung@example.org', 'it@example.org']);
    // Fingerabdruck übernehmen und speichern → fehlgeschlagene Übertragung wird sofort neu versucht
    const saved = await call('PUT', `/admin/accounts/${accId}`, { carrier: 'dpd', name: 'DPD EDI', clientId, mode: 'sandbox', active: true, config: { ...cfg, sftpPassword: '', sftpHostKey: sftp.fingerprint } });
    assert.equal(saved.status, 200);
    for (let i = 0; i < 50 && db.q.get('SELECT status FROM transfers WHERE id = ?', id1).status !== 'sent'; i++) await new Promise(r => setTimeout(r, 50));
    const t = db.q.get('SELECT * FROM transfers WHERE id = ?', id1);
    assert.equal(t.status, 'sent', t.message);
    assert.match(t.target, /^sftp:\/\/dpdkunde@127\.0\.0\.1:\d+\//);
    assert.deepEqual(fs.readdirSync(root).sort(), ['MPSEXPDATA_kunde1_CUST_0163_D20261209T170000', 'MPSEXPDATA_kunde1_CUST_0163_D20261209T170000.sem']);
    assert.deepEqual(fs.readFileSync(path.join(root, 'MPSEXPDATA_kunde1_CUST_0163_D20261209T170000')), content);
    open = (await call('GET', '/alerts')).body;
    assert.equal(open.length, 0, 'Warnung nach erfolgreicher Übertragung erledigt');

    // 3. Server weg → Fehler, Wiederholung geplant, gleiche Warnung zählt hoch, keine zweite Mail (Drosselung)
    await sftp.close();
    const id2 = transfers.createTransfer({ accountId: accId, carrier: 'dpd', filename: 'MPSEXPDATA_2', content, semaphore: true });
    await transfers.sendTransfer(id2);
    const t2row = db.q.get('SELECT * FROM transfers WHERE id = ?', id2);
    assert.equal(t2row.status, 'error');
    assert.ok(t2row.next_attempt_at, 'nächster Versuch geplant');
    open = (await call('GET', '/alerts')).body;
    assert.equal(open.length, 1);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(mails.length, 2, 'wieder geöffnete Warnung wird gemailt');
    await transfers.sendTransfer(id2);
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await call('GET', '/alerts')).body[0].count, 2);
    assert.equal(mails.length, 2, 'innerhalb der Erinnerungsfrist keine weitere Mail');
    assert.equal(db.q.get('SELECT attempts FROM transfers WHERE id = ?', id2).attempts, 2);
  } finally { await sftp.close().catch(() => {}); }
});

test('Warnungen: Nummernkreis fast verbraucht, erledigt nach neuem Kreis', async () => {
  const numbers = await import('../server/services/numbers.js');
  const checks = await import('../server/services/alerts-checks.js');
  const clientId = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1').id;
  const accId = md.saveAccount({ carrier: 'dpd', name: 'DPD Lager 2', clientId, mode: 'simulation', active: true, config: { connection: 'offline', sendingDepot: '0163' } });
  const rid = numbers.saveRange({ accountId: accId, name: 'DPD Paketnummern', prefix: '0163', rangeStart: 1, rangeEnd: 1000, nextValue: 950, digits: 10, warnRemaining: 100 });
  checks.checkRangeAlerts();
  let a = alerts.listAlerts().find(x => x.key === `range:${accId}:DPD Paketnummern`);
  assert.equal(a.level, 'warn');
  assert.match(a.message, /Noch 51 freie Nummern/);
  numbers.saveRange({ accountId: accId, name: 'DPD Paketnummern', prefix: '0163', rangeStart: 1001, rangeEnd: 100000, digits: 10, warnRemaining: 100 });
  checks.checkRangeAlerts();
  assert.ok(!alerts.listAlerts().some(x => x.key === `range:${accId}:DPD Paketnummern`));
  db.q.run('UPDATE number_ranges SET active = 0 WHERE id = ?', rid);
});
