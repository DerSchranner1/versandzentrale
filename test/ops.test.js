// Notbetrieb (Puffern bei Ausfall), DHL-Offline-Schalter, Waagen (TCP und über den Druckagenten)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-ops-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';

let server, mock, mockBase, db, ship, md, scale, clientId;
let glsDown = true;
const user = { username: 'test', role: 'admin' };

before(async () => {
  mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      if (glsDown) { res.writeHead(503); return res.end('Service Unavailable'); }
      const b = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/glsVersion1+json' });
      res.end(JSON.stringify({ CreatedShipment: { ParcelData: b.Shipment.ShipmentUnit.map((u, i) => ({ TrackID: `Q${i}`, ParcelNumber: `5550000000${i}` })), PrintData: b.Shipment.ShipmentUnit.map(() => ({ Data: Buffer.from('%PDF-1.4 x').toString('base64'), LabelFormat: 'PDF' })) } }));
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  mockBase = `http://127.0.0.1:${mock.address().port}`;
  const main = await import('../server/main.js');
  server = main.start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  db = await import('../server/db.js');
  ship = await import('../server/services/shipments.js');
  md = await import('../server/services/masterdata.js');
  scale = await import('../server/services/scale.js');
  clientId = db.q.get('SELECT id FROM clients ORDER BY id LIMIT 1').id;
  db.q.run('UPDATE clients SET sender = ? WHERE id = ?', JSON.stringify({ name1: 'Absender GmbH', street: 'Hauptstr.', houseNo: '1', postalCode: '85368', city: 'Wang', country: 'DE' }), clientId);
});

after(async () => {
  (await import('../server/services/scheduler.js')).stopScheduler();
  server.close(); mock.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const consignee = { name1: 'Max Muster', street: 'Ring', houseNo: '3', postalCode: '80331', city: 'München', country: 'DE' };

test('Notbetrieb: Ausfall → gepuffert, danach automatisch übertragen', async () => {
  const accId = md.saveAccount({ clientId, carrier: 'gls', name: 'GLS Notbetrieb', mode: 'sandbox', config: { endpoint: `${mockBase}/gls`, user: 'u', password: 'p', contactId: 'c', queueOnFailure: true } });
  const r = await ship.createShipment({ clientId, carrierAccountId: accId, reference: 'NB-1', consignee, parcels: [{ weight: 2 }], print: false }, user);
  assert.equal(r.queued, true);
  assert.equal(r.shipment.status, 'queued');
  assert.match(r.warnings.at(-1).message, /automatisch übertragen/);
  // noch nicht fällig → nichts passiert
  assert.equal((await ship.processQueue()).length, 0);
  // Frachtführer wieder da
  glsDown = false;
  const out = await ship.processQueue({ force: true });
  assert.deepEqual(out.map(o => o.ok), [true]);
  const d = ship.shipmentDetail(r.shipment.id);
  assert.equal(d.status, 'created');
  assert.deepEqual(d.trackingNumbers, ['55500000000']);
  assert.ok(d.documents.some(x => x.kind === 'label'));
  // ohne Notbetrieb wird ein Ausfall als Fehler gemeldet
  glsDown = true;
  const acc2 = md.saveAccount({ clientId, carrier: 'gls', name: 'GLS ohne', mode: 'sandbox', config: { endpoint: `${mockBase}/gls`, user: 'u', password: 'p', contactId: 'c' } });
  await assert.rejects(ship.createShipment({ clientId, carrierAccountId: acc2, consignee, parcels: [{ weight: 2 }], print: false }, user), /GLS/);
  glsDown = false;
});

test('DHL-Schalter „offline“ meldet fehlende Freigabe verständlich', async () => {
  const accId = md.saveAccount({ clientId, carrier: 'dhl', name: 'DHL offline', mode: 'simulation', config: { connection: 'offline' } });
  await assert.rejects(ship.createShipment({ clientId, carrierAccountId: accId, consignee, parcels: [{ weight: 1 }], print: false }, user), /Pflichtenheft/);
  const { nextPieceNumber } = await import('../server/carriers/dhl/offline.js');
  const { saveRange } = await import('../server/services/numbers.js');
  saveRange({ accountId: accId, name: 'DHL Sendungsnummern', prefix: '', rangeStart: 34000000000, rangeEnd: 34000000999, digits: 11 });
  const n = nextPieceNumber(accId);
  assert.match(n, /^34000000000\d$/);
});

test('Waage im Netzwerk (TCP) mit Abfragebefehl', async () => {
  const srv = net.createServer(sock => sock.on('data', d => { if (d.toString() === 'W\r\n') sock.write('ST,GS,+  12.345kg\r\n'); }));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const sid = db.q.insert('stations', { name: 'Waage TCP', settings: { scale: { mode: 'tcp', host: '127.0.0.1', tcpPort: srv.address().port, command: 'W\\r\\n' } }, active: 1 });
  const r = await scale.readScale(sid);
  srv.close();
  assert.equal(r.weight, 12.345);
  assert.equal(scale.parseWeight('  2,50 kg'), 2.5);
  assert.equal(scale.parseWeight('N   1250 g', { pattern: '(\\d+)\\s*g', unit: 'g' }), 1.25);
});

test('Waage am COM-Port des Druckagenten (Weiterleitung über Long-Poll)', async () => {
  const agentId = db.q.insert('print_agents', { name: 'PC1', prefix: 'pa_test', token_hash: 'x' });
  const sid = db.q.insert('stations', { name: 'Waage COM', settings: { scale: { mode: 'agent', agentId, port: 'COM3', baudRate: 9600 } }, active: 1 });
  let woke = false;
  const off = scale.onAgentWork(agentId, () => { woke = true; });
  const p = scale.readScale(sid);
  off();
  assert.ok(woke, 'wartender Long-Poll wird geweckt');
  const [req] = scale.agentScaleRequests(agentId);
  assert.equal(req.port, 'COM3');
  assert.equal(req.baudRate, 9600);
  assert.equal(scale.agentScaleRequests(agentId).length, 0, 'Anfrage nur einmal ausgeliefert');
  assert.equal(scale.agentScaleResult(agentId + 1, req.id, { ok: true, raw: '1 kg' }), false, 'fremder Agent wird abgewiesen');
  scale.agentScaleResult(agentId, req.id, { ok: true, raw: 'ST,NT,+   3,75 kg\r\n' });
  assert.equal((await p).weight, 3.75);
});
