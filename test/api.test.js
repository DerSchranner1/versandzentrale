// End-to-End-Tests der REST-API im Simulationsmodus
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-api-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';
process.env.VZ_ADMIN_PASSWORD = 'admin-test-123';

let server, base, cookie = '';
const H = { 'X-Requested-With': 'versandzentrale', 'Content-Type': 'application/json' };

async function call(method, p, body, headers = {}) {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { ...H, Cookie: cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
}

before(async () => {
  const { start } = await import('../server/main.js');
  server = start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  const { stopScheduler } = await import('../server/services/scheduler.js');
  stopScheduler();
  server.close();
  (await import('../server/db.js')).close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Anmeldung, Schutz und Rollen', async () => {
  assert.equal((await call('GET', '/shipments')).status, 401);
  assert.equal((await call('POST', '/auth/login', { username: 'admin', password: 'falsch' })).status, 401);
  const r = await call('POST', '/auth/login', { username: 'admin', password: 'admin-test-123' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'admin');
  // ohne CSRF-Header werden ändernde Anfragen abgelehnt
  const noCsrf = await fetch(`${base}/api/v1/shipments`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noCsrf.status, 403);
  // Benutzer mit Rolle "leser" darf nicht versenden
  assert.equal((await call('POST', '/admin/users', { username: 'leser1', password: 'lesen12345', role: 'leser', mustChangePassword: false })).status, 200);
  const adminCookie = cookie;
  cookie = '';
  await call('POST', '/auth/login', { username: 'leser1', password: 'lesen12345' });
  assert.equal((await call('POST', '/shipments', { consignee: {} })).status, 403);
  assert.equal((await call('GET', '/shipments')).status, 200);
  assert.equal((await call('GET', '/admin/accounts')).status, 403);
  cookie = adminCookie;
});

test('Versand im Simulationsmodus: anlegen, Etikett, Nachdruck, Storno, Tagesabschluss', async () => {
  const meta = (await call('GET', '/meta')).body;
  assert.equal(meta.carriers.length, 3);
  assert.ok(meta.accounts.every(a => a.mode === 'simulation'));
  const r = await call('POST', '/shipments', { carrier: 'dhl', reference: 'TEST-000001', consignee: { name1: 'Anna Test', street: 'Weg 1', postalCode: '10115', city: 'Berlin', country: 'DE' }, parcels: [{ weight: '1,5' }], stationId: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = r.body.shipment;
  assert.match(s.trackingNumbers[0], /^SIMD/);
  assert.equal(r.body.print[0].status, 'client', 'Browser-Druck am Standard-Packplatz');
  const doc = await call('GET', `/documents/${s.documents[0].id}/content`);
  assert.equal(Buffer.from(doc.body).subarray(0, 5).toString(), '%PDF-');
  assert.equal((await call('POST', `/shipments/${s.id}/reprint`, {})).status, 200);
  const r2 = await call('POST', '/shipments', { carrier: 'gls', consignee: { name1: 'Bernd Test', street: 'Allee 2', postalCode: '20095', city: 'Hamburg', country: 'DE' }, parcels: [{ weight: 2, count: 3 }] });
  assert.equal(r2.body.shipment.parcelCount, 3);
  assert.equal((await call('POST', `/shipments/${r2.body.shipment.id}/cancel`, {})).body.status, 'cancelled');
  const dc = await call('POST', '/dayclose', { accountIds: [s.carrierAccountId], print: false });
  assert.ok(dc.body.results[0].ok, JSON.stringify(dc.body));
  assert.equal(dc.body.results[0].close.shipment_count, 1);
  // abgeschlossene Sendung kann nicht mehr storniert werden
  assert.equal((await call('POST', `/shipments/${s.id}/cancel`, {})).status, 409);
});

test('Prüfung liefert verständliche Fehler', async () => {
  const r = await call('POST', '/shipments/validate', { carrier: 'dhl', consignee: { name1: 'X', postalCode: '1234', city: 'Y', country: 'DE' }, parcels: [{ weight: 50 }] });
  assert.equal(r.body.ok, false);
  const msgs = r.body.errors.map(e => e.message).join(' | ');
  assert.match(msgs, /PLZ/);
  assert.match(msgs, /Straße fehlt/);
  assert.match(msgs, /max\. 31,5 kg/);
});

test('API-Schlüssel (Black Box) und Auftragsimport', async () => {
  const k = (await call('POST', '/admin/apikeys', { name: 'ERP', role: 'versand' })).body;
  const imp = await call('POST', '/orders', { csv: 'Referenz;Name;Strasse;PLZ;Ort;Land;Gewicht\nA-1;Kunde A;Ring 1;80331;München;DE;2,5' }, { 'X-API-Key': k.key, Cookie: '' });
  assert.equal(imp.body.created, 1);
  const lookup = await call('GET', '/orders/lookup?reference=A-1');
  assert.equal(lookup.body.order.data.consignee.city, 'München');
  const r = await call('POST', '/shipments', { orderId: lookup.body.order.id, ...lookup.body.order.data, returnLabels: true }, { 'X-API-Key': k.key, Cookie: '' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.shipment.source, 'api');
  assert.ok(r.body.labels[0].data.length > 100);
  assert.equal((await call('GET', '/orders/lookup?reference=A-1')).body.order.status, 'shipped');
});

test('Frachtkosten: automatische Wahl des günstigsten Angebots', async () => {
  const q = (await call('POST', '/rates/quote', { consignee: { country: 'AT' }, parcels: [{ weight: 3 }] })).body;
  assert.ok(q.length >= 2);
  assert.ok(q[0].price <= q[1].price);
  const r = await call('POST', '/shipments', { consignee: { name1: 'Auto Wahl', street: 'Gasse 3', postalCode: '1010', city: 'Wien', country: 'AT' }, parcels: [{ weight: 3 }] });
  assert.equal(r.body.shipment.carrier, q[0].carrier);
});
