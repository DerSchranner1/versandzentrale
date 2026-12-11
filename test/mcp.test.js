// KI-Zugang (MCP): Anmeldung, Rechte, Werkzeuge
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-mcp-'));
process.env.VZ_DATA_DIR = dir;
process.env.VZ_SILENT = 'true';

let server, base, db, mcp;
const admin = { username: 'test', role: 'admin' };

const rpc = async (token, method, params = {}, { viaPath = false, id = 1 } = {}) => {
  const res = await fetch(`${base}/mcp${viaPath ? `/${token}` : ''}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(viaPath ? {} : { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { status: res.status, body: res.status === 202 ? null : await res.json(), session: res.headers.get('mcp-session-id') };
};
const call = async (token, name, args) => (await rpc(token, 'tools/call', { name, arguments: args })).body.result;

before(async () => {
  const main = await import('../server/main.js');
  server = main.start({ port: 0, host: '127.0.0.1' });
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = await import('../server/db.js');
  mcp = await import('../server/mcp.js');
});
after(async () => {
  (await import('../server/services/scheduler.js')).stopScheduler();
  server.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ausgeschaltet: 404', async () => {
  const r = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
  assert.equal(r.status, 404);
});

test('Anmeldung, Werkzeuge je Recht, Sendung anlegen und finden', async () => {
  db.setSetting('mcp', { enabled: true });
  const reader = mcp.createMcpClient({ name: 'Leser', permissions: ['lesen'] }, admin);
  const writer = mcp.createMcpClient({ name: 'Versand', permissions: ['lesen', 'versenden', 'stornieren', 'diagnose'] }, admin);
  assert.match(reader.token, /^mcp_/);

  assert.equal((await rpc('mcp_falsch', 'tools/list')).status, 401);
  const init = await rpc(reader.token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.ok(init.session);
  assert.equal((await rpc(reader.token, 'notifications/initialized', {}, { id: null })).status, 202);

  const readerTools = (await rpc(reader.token, 'tools/list', {}, { viaPath: true })).body.result.tools.map(t => t.name);
  assert.ok(readerTools.includes('sendungen_suchen'));
  assert.ok(!readerTools.includes('sendung_anlegen'));
  const denied = await call(reader.token, 'sendung_anlegen', { empfaenger: { name1: 'x', postalCode: '10115', city: 'Berlin' }, pakete: [{ weight: 1 }] });
  assert.equal(denied.isError, true);

  const adr = { name1: 'KI Testkunde', street: 'Lindenweg 4', postalCode: '10115', city: 'Berlin', country: 'DE' };
  const check = await call(writer.token, 'sendung_anlegen', { empfaenger: adr, pakete: [{ weight: 1.5 }], frachtfuehrer: 'dhl', nurPruefen: true });
  assert.equal(check.structuredContent.ok, true, JSON.stringify(check));
  const made = await call(writer.token, 'sendung_anlegen', { empfaenger: adr, pakete: [{ weight: 1.5 }], frachtfuehrer: 'dhl', referenz: 'KI-1' });
  assert.equal(made.isError, undefined, JSON.stringify(made));
  const id = made.structuredContent.shipment.id;
  assert.equal(db.q.get('SELECT source FROM shipments WHERE id = ?', id).source, 'ki');

  const found = await call(reader.token, 'sendungen_suchen', { suche: 'KI Testkunde' });
  assert.equal(found.structuredContent.total, 1);
  const det = await call(reader.token, 'sendung_details', { referenz: 'KI-1' });
  assert.equal(det.structuredContent.id, id);
  assert.equal(det.structuredContent.pod.available, false);
  const st = await call(writer.token, 'systemstatus', {});
  assert.ok(Array.isArray(st.structuredContent.alerts));
  const cancelled = await call(writer.token, 'sendung_stornieren', { id });
  assert.equal(cancelled.structuredContent.status, 'cancelled');

  const row = db.q.get('SELECT calls, last_tool FROM mcp_clients WHERE id = ?', writer.id);
  assert.ok(row.calls >= 4);
  assert.ok(db.q.get("SELECT 1 FROM audit_log WHERE action = 'ki.sendung_anlegen'"));
});

test('IP-Freigabe, Sperre und Ablauf', async () => {
  const c = mcp.createMcpClient({ name: 'Netz', permissions: ['lesen'], allowIps: '10.0.0.0/8' }, admin);
  assert.equal((await rpc(c.token, 'tools/list')).status, 403);
  mcp.updateMcpClient(c.id, { allowIps: '127.0.0.1' }, admin);
  assert.equal((await rpc(c.token, 'tools/list')).status, 200);
  mcp.updateMcpClient(c.id, { active: false }, admin);
  assert.equal((await rpc(c.token, 'tools/list')).status, 401);
  mcp.updateMcpClient(c.id, { active: true, expiresAt: '2020-01-01' }, admin);
  assert.equal((await rpc(c.token, 'tools/list')).status, 401);
  const renewed = mcp.renewMcpToken(c.id, admin);
  mcp.updateMcpClient(c.id, { expiresAt: '' }, admin);
  assert.equal((await rpc(c.token, 'tools/list')).status, 401, 'altes Token ungültig');
  assert.equal((await rpc(renewed.token, 'tools/list')).status, 200);
});
