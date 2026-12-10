// Auftragsabruf beim Scannen (HTTP und SQL), Hilfeseiten, geführte Einrichtung, Standardgeräte (DPD-Konto, ZPL-Testdrucker)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-setup-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';

let server, erp, erpBase, db, ifc, help, setup;
const user = { username: 'test', role: 'admin' };
const seen = [];

before(async () => {
  erp = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    const ref = decodeURIComponent(req.url.split('/').pop());
    if (req.headers.authorization !== 'Bearer geheim') { res.writeHead(401); return res.end(); }
    if (ref === 'LS-77') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: { Belegnr: 'LS-77', KundeName: 'ERP Kunde GmbH', Strasse: 'Ring 3', PLZ: '80331', Ort: 'München', Gewicht: '2,5', Frachtfuehrer: 'dhl' } })); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => erp.listen(0, '127.0.0.1', r));
  erpBase = `http://127.0.0.1:${erp.address().port}`;
  const main = await import('../server/main.js');
  server = main.start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  db = await import('../server/db.js');
  ifc = await import('../server/services/interfaces.js');
  help = await import('../server/services/help.js');
  setup = await import('../server/services/setup.js');
});

after(async () => {
  (await import('../server/services/scheduler.js')).stopScheduler();
  server.close(); erp.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Erststart: DPD-Konto und ZPL-Testdrucker (A6) sind angelegt', () => {
  assert.ok(db.q.get("SELECT 1 FROM carrier_accounts WHERE carrier = 'dpd'"));
  const p = db.q.get("SELECT * FROM printers WHERE driver = 'file' AND language = 'ZPL'");
  assert.ok(p);
  const cfg = JSON.parse(p.config);
  assert.equal(cfg.labelWidth, 105);
  assert.equal(cfg.labelHeight, 148);
});

test('Auftragsabruf per HTTP: Platzhalter, Token, Datenpfad, Zuordnung, Übernahme', async () => {
  const it = ifc.saveInterface({ kind: 'lookup', name: 'ERP', password: 'geheim', config: { source: 'http', url: `${erpBase}/auftrag/{reference}`, dataPath: 'data', mapping: { reference: 'Belegnr', 'consignee.name1': 'KundeName' } } }, null, user);
  const t = await ifc.testInterface(it.id, { reference: 'LS-77' });
  assert.equal(t.ok, true, t.message);
  assert.equal(t.input.consignee.name1, 'ERP Kunde GmbH');
  assert.equal(seen.at(-1).url, '/auftrag/LS-77');
  assert.equal(await ifc.lookupOrder('LS-unbekannt', null, user), null);
  assert.ok(await ifc.lookupOrder('LS-77', null, user));
  const o = db.q.get("SELECT * FROM orders WHERE reference = 'LS-77'");
  assert.equal(o.source, 'abruf');
  assert.equal(JSON.parse(o.data).consignee.city, 'München');
  ifc.deleteInterface(it.id, user);
});

test('Auftragsabruf per SQL mit :reference als Parameter', async () => {
  const file = path.join(dir, 'erp.db');
  const erpDb = new DatabaseSync(file);
  erpDb.exec("CREATE TABLE v_versand (Referenz TEXT, Name TEXT, Strasse TEXT, PLZ TEXT, Ort TEXT, Gewicht REAL); INSERT INTO v_versand VALUES ('A-1', 'SQL Kunde', 'Weg 1', '01067', 'Dresden', 1.2)");
  erpDb.close();
  assert.throws(() => ifc.saveInterface({ kind: 'lookup', name: 'x', config: { source: 'sql', driver: 'sqlite', file, query: 'DELETE FROM v_versand' } }, null, user), /SELECT/);
  const it = ifc.saveInterface({ kind: 'lookup', name: 'SQL', config: { source: 'sql', driver: 'sqlite', file, query: 'SELECT * FROM v_versand WHERE Referenz = :reference' } }, null, user);
  const t = await ifc.testInterface(it.id, { reference: 'A-1' });
  assert.equal(t.ok, true, t.message);
  assert.equal(t.input.consignee.postalCode, '01067');
  const inj = await ifc.testInterface(it.id, { reference: "x' OR '1'='1" });
  assert.equal(inj.ok, false);
});

test('Hilfe: Seiten lesbar, Links zwischen Dokumenten zeigen auf die Hilfe', () => {
  const idx = help.helpIndex({ role: 'admin' });
  assert.ok(idx.find(p => p.name === 'auftragsuebernahme'));
  assert.ok(idx.find(p => p.name === 'upgrade'));
  assert.ok(!help.helpIndex({ role: 'leser' }).find(p => p.name === 'upgrade'));
  const p = help.helpPage('schnittstellen', { role: 'leser' });
  assert.ok(!/\]\(docs\/[A-Z]+\.md\)/.test(p.markdown));
  assert.throws(() => help.helpPage('../package', { role: 'admin' }), /nicht gefunden/);
});

test('Einrichtung: Checkliste mit Status', () => {
  const s = setup.setupStatus();
  assert.ok(s.total >= 6);
  assert.equal(s.steps.find(x => x.id === 'absender').status, 'todo');
  assert.equal(s.steps.find(x => x.id === 'konten').status, 'todo');
  assert.ok(s.steps.find(x => x.id === 'konten').items.some(i => i.carrier === 'dpd'));
});
