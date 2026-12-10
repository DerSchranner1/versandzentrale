// Druck: Drucker, Druckaufträge und Treiber
//   raw-tcp              Etikettendrucker im Netzwerk (Port 9100, ZPL oder PDF-Direktdruck)
//   command              Befehl auf dem Server (z. B. CUPS: lp -d zebra -o raw {file})
//   file                 Datei in ein Verzeichnis schreiben (für andere Drucksysteme)
//   agent                lokaler Druckagent am Packplatz (agent/print-agent.js)
//   browser              Druck über den Browser-Dialog (PDF)
//   zebra-browser-print  ZPL direkt aus dem Browser an Zebra Browser Print
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exec } from 'node:child_process';
import { q, json } from '../db.js';
import { log } from '../log.js';
import { pdfToZpl, testLabelZpl } from '../docs/zpl.js';
import { HttpError } from '../http.js';

const CLIENT_DRIVERS = new Set(['browser', 'zebra-browser-print']);

export function getPrinter(id) {
  const p = q.get('SELECT * FROM printers WHERE id = ?', id);
  if (!p) return null;
  return { ...p, config: json(p.config, {}) };
}

/** Welches Etikettenformat soll beim Frachtführer bestellt werden? */
export function labelSpecForPrinter(printer) {
  if (!printer) return { type: 'PDF', dpi: 203 };
  const c = printer.config || {};
  return { type: printer.language, dpi: printer.dpi, size: c.labelWidth && c.labelHeight ? { w: +c.labelWidth, h: +c.labelHeight } : undefined };
}

function rawTcp(host, port, data, timeout = 10000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err) => { if (done) return; done = true; err ? reject(err) : resolve(); };
    const sock = net.createConnection({ host, port: Number(port) || 9100 });
    sock.setTimeout(timeout, () => { sock.destroy(); finish(new Error(`Zeitüberschreitung bei ${host}:${port}`)); });
    sock.on('connect', () => sock.end(data, () => { finish(); setTimeout(() => sock.destroy(), 2000).unref(); }));
    sock.on('error', (e) => finish(new Error(`${host}:${port} – ${e.code === 'ECONNREFUSED' ? 'Verbindung abgelehnt' : e.code === 'EHOSTUNREACH' ? 'nicht erreichbar' : e.message}`)));
  });
}

function runCommand(template, file, printer, copies) {
  const cmd = template
    .replaceAll('{file}', JSON.stringify(file))
    .replaceAll('{printer}', JSON.stringify(printer.config.queue || printer.name))
    .replaceAll('{copies}', String(copies));
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 30000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`Befehl fehlgeschlagen: ${(stderr || err.message).trim().slice(0, 300)}`));
      else resolve(stdout);
    });
  });
}

const EXT = { ZPL: 'zpl', PDF: 'pdf', PNG: 'png' };

/** Bringt ein Dokument in das Format des Druckers */
async function prepare(doc, printer) {
  if (printer.language === 'ZPL') {
    if (doc.format === 'ZPL') return { data: Buffer.from(doc.data), format: 'ZPL' };
    if (doc.format === 'PDF') return { data: await pdfToZpl(Buffer.from(doc.data), printer.dpi), format: 'ZPL' };
    throw new Error(`${doc.format}-Dokument kann nicht auf einem ZPL-Drucker gedruckt werden`);
  }
  if (doc.format === 'ZPL') throw new Error('ZPL-Etikett kann nicht auf einem PDF-/Laserdrucker gedruckt werden – Etikettendrucker zuordnen oder PDF-Format wählen');
  return { data: Buffer.from(doc.data), format: doc.format };
}

async function dispatch(job, printer, doc) {
  const c = printer.config || {};
  const prepared = await prepare(doc, printer);
  const copies = Math.max(1, job.copies || 1);
  switch (printer.driver) {
    case 'raw-tcp': {
      if (!c.host) throw new Error('Drucker ohne IP-Adresse/Hostname');
      for (let i = 0; i < copies; i++) await rawTcp(c.host, c.port || 9100, prepared.data, (c.timeout || 10) * 1000);
      return;
    }
    case 'command': {
      if (!c.command) throw new Error('Kein Druckbefehl hinterlegt');
      const file = path.join(os.tmpdir(), `vz-${job.id}.${EXT[prepared.format]}`);
      fs.writeFileSync(file, prepared.data);
      try { for (let i = 0; i < (c.command.includes('{copies}') ? 1 : copies); i++) await runCommand(c.command, file, printer, copies); }
      finally { fs.rmSync(file, { force: true }); }
      return;
    }
    case 'file': {
      if (!c.directory) throw new Error('Kein Zielverzeichnis hinterlegt');
      fs.mkdirSync(c.directory, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}_${doc.kind}_${doc.shipment_id || doc.day_close_id || 'x'}_${job.id}.${EXT[prepared.format]}`;
      fs.writeFileSync(path.join(c.directory, name), prepared.data);
      return;
    }
    default:
      throw new Error(`Treiber ${printer.driver} wird serverseitig nicht ausgeführt`);
  }
}

function setJob(id, status, error = null) {
  q.run("UPDATE print_jobs SET status = ?, error = ?, attempts = attempts + (CASE WHEN ? IN ('done','error') THEN 1 ELSE 0 END), updated_at = datetime('now') WHERE id = ?", status, error, status, id);
}

function setPrinterStatus(printerId, ok, error) {
  q.run("UPDATE printers SET last_status = ?, last_error = ?, last_used = datetime('now'), last_ok_at = CASE WHEN ? THEN datetime('now') ELSE last_ok_at END WHERE id = ?", ok ? 'ok' : 'error', error || null, ok ? 1 : 0, printerId);
}

/**
 * Druckt Dokumente. Ergebnis je Dokument: { jobId, documentId, status, error, client? }
 * client gesetzt → der Browser muss drucken (Treiber browser / zebra-browser-print).
 */
export async function printDocuments(documentIds, { printerId, copies = 1, user, stationId } = {}) {
  const results = [];
  if (!documentIds.length) return results;
  const printer = printerId ? getPrinter(printerId) : null;
  for (const docId of documentIds) {
    const doc = q.get('SELECT id, shipment_id, day_close_id, kind, format, data FROM documents WHERE id = ?', docId);
    if (!doc) continue;
    if (!printer) {
      // Kein Drucker zugeordnet → Browser-Druck als Rückfall
      const id = q.insert('print_jobs', { document_id: docId, printer_id: null, station_id: stationId ?? null, status: 'client', copies, created_by: user?.username });
      results.push({ jobId: id, documentId: docId, status: 'client', client: { driver: 'browser', format: doc.format, url: `/api/v1/documents/${docId}/content` } });
      continue;
    }
    if (!printer.active) throw new HttpError(400, `Drucker "${printer.name}" ist deaktiviert`);
    const jobId = q.insert('print_jobs', { document_id: docId, printer_id: printer.id, station_id: stationId ?? null, status: 'queued', copies, created_by: user?.username });
    if (CLIENT_DRIVERS.has(printer.driver)) {
      setJob(jobId, 'client');
      if (printer.language === 'ZPL' && doc.format !== 'ZPL') {
        // ZPL-Drucker über Browser: PDF serverseitig umwandeln, wenn möglich
        try {
          const z = await pdfToZpl(Buffer.from(doc.data), printer.dpi);
          const convId = q.insert('documents', { shipment_id: doc.shipment_id, day_close_id: doc.day_close_id, kind: doc.kind, format: 'ZPL', data: z, size: z.length, meta: { convertedFrom: docId } });
          results.push({ jobId, documentId: convId, status: 'client', client: { driver: printer.driver, format: 'ZPL', url: `/api/v1/documents/${convId}/content`, printer: printer.config, copies } });
          continue;
        } catch (e) {
          results.push({ jobId, documentId: docId, status: 'client', client: { driver: 'browser', format: doc.format, url: `/api/v1/documents/${docId}/content`, copies }, warning: e.message });
          continue;
        }
      }
      results.push({ jobId, documentId: docId, status: 'client', client: { driver: printer.driver === 'zebra-browser-print' && doc.format === 'ZPL' ? 'zebra-browser-print' : 'browser', format: doc.format, url: `/api/v1/documents/${docId}/content`, printer: printer.config, copies } });
      continue;
    }
    if (printer.driver === 'agent') {
      if (!printer.agent_id) { setJob(jobId, 'error', 'Kein Druckagent zugeordnet'); results.push({ jobId, documentId: docId, status: 'error', error: 'Kein Druckagent zugeordnet' }); continue; }
      results.push({ jobId, documentId: docId, status: 'queued' });
      continue;
    }
    setJob(jobId, 'sending');
    try {
      await dispatch({ id: jobId, copies }, printer, doc);
      setJob(jobId, 'done');
      setPrinterStatus(printer.id, true);
      results.push({ jobId, documentId: docId, status: 'done' });
    } catch (e) {
      setJob(jobId, 'error', e.message);
      setPrinterStatus(printer.id, false, e.message);
      log.warn('druck', `Druck auf "${printer.name}" fehlgeschlagen: ${e.message}`, { jobId, documentId: docId });
      results.push({ jobId, documentId: docId, status: 'error', error: e.message });
    }
  }
  return results;
}

export async function retryJob(jobId, user) {
  const job = q.get('SELECT * FROM print_jobs WHERE id = ?', jobId);
  if (!job) throw new HttpError(404, 'Druckauftrag nicht gefunden');
  return (await printDocuments([job.document_id], { printerId: job.printer_id, copies: job.copies, user, stationId: job.station_id }))[0];
}

export function completeClientJob(jobId, ok, error) {
  setJob(jobId, ok ? 'done' : 'error', ok ? null : String(error || 'Fehler im Browser').slice(0, 500));
}

// --- Druckagent ---------------------------------------------------------------
export function agentJobs(agentId, limit = 10) {
  const jobs = q.all(`SELECT j.id, j.copies, j.document_id, p.id AS printer_id, p.name AS printer_name, p.language, p.dpi, p.config
                      FROM print_jobs j JOIN printers p ON p.id = j.printer_id
                      WHERE j.status = 'queued' AND p.driver = 'agent' AND p.agent_id = ? ORDER BY j.id LIMIT ?`, agentId, limit);
  const out = [];
  for (const j of jobs) {
    const doc = q.get('SELECT id, kind, format, data FROM documents WHERE id = ?', j.document_id);
    const printer = { id: j.printer_id, name: j.printer_name, language: j.language, dpi: j.dpi, config: json(j.config, {}) };
    q.run("UPDATE print_jobs SET status = 'sending', updated_at = datetime('now') WHERE id = ?", j.id);
    if (printer.language === 'ZPL' && doc.format === 'PDF') {
      out.push({ id: j.id, copies: j.copies, printer, deferredConversion: true, doc });
      continue;
    }
    out.push({ id: j.id, copies: j.copies, printer, format: doc.format, kind: doc.kind, data: Buffer.from(doc.data).toString('base64') });
  }
  return out;
}

export async function agentJobsResolved(agentId, limit) {
  const jobs = agentJobs(agentId, limit);
  for (const j of jobs) {
    if (!j.deferredConversion) continue;
    try {
      j.data = (await pdfToZpl(Buffer.from(j.doc.data), j.printer.dpi)).toString('base64');
      j.format = 'ZPL'; j.kind = j.doc.kind;
    } catch (e) { setJob(j.id, 'error', e.message); j.skip = true; }
    delete j.doc; delete j.deferredConversion;
  }
  return jobs.filter(j => !j.skip);
}

export function agentResult(agentId, jobId, ok, error) {
  const job = q.get(`SELECT j.id, j.printer_id FROM print_jobs j JOIN printers p ON p.id = j.printer_id WHERE j.id = ? AND p.agent_id = ?`, jobId, agentId);
  if (!job) throw new HttpError(404, 'Druckauftrag gehört nicht zu diesem Agenten');
  setJob(jobId, ok ? 'done' : 'error', ok ? null : String(error || '').slice(0, 500));
  setPrinterStatus(job.printer_id, ok, error);
}

export async function testPrinter(printerId, user) {
  const printer = getPrinter(printerId);
  if (!printer) throw new HttpError(404, 'Drucker nicht gefunden');
  let data, format;
  if (printer.language === 'ZPL') { data = Buffer.from(testLabelZpl(printer.name, printer.dpi)); format = 'ZPL'; }
  else {
    const { PdfDoc } = await import('../docs/pdf.js');
    const d = new PdfDoc({ title: 'Testdruck' });
    const p = d.addPage(105, 148);
    p.text(10, 20, 'Testdruck', { size: 20, bold: true });
    p.text(10, 30, printer.name, { size: 11 });
    p.text(10, 37, new Date().toLocaleString('de-DE'), { size: 9 });
    p.code128(10, 50, 18, '1234567890', { module: 0.4 });
    data = d.toBuffer(); format = 'PDF';
  }
  const id = q.insert('documents', { kind: 'test', format, data, size: data.length });
  return (await printDocuments([id], { printerId, user }))[0];
}
