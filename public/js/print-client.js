// Druck im Browser: PDF über den Druckdialog, ZPL über Zebra Browser Print (lokaler Dienst)
import { post } from './api.js';
import { toast } from './dom.js';

const ZBP = ['http://127.0.0.1:9100', 'https://127.0.0.1:9101'];

async function zebraDevice(base, wanted) {
  if (wanted) {
    const r = await fetch(`${base}/available`);
    const list = (await r.json()).printer || [];
    const d = list.find(p => p.name === wanted || p.uid === wanted);
    if (d) return d;
  }
  const r = await fetch(`${base}/default?type=printer`);
  const text = await r.text();
  if (!text) throw new Error('Zebra Browser Print: kein Standarddrucker eingerichtet');
  return JSON.parse(text);
}

export async function zebraPrint(zpl, printerName) {
  let lastErr;
  for (const base of ZBP) {
    try {
      const device = await zebraDevice(base, printerName);
      const res = await fetch(`${base}/write`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ device, data: zpl }) });
      if (!res.ok) throw new Error(`Zebra Browser Print: HTTP ${res.status}`);
      return;
    } catch (e) { lastErr = e; }
  }
  throw new Error(`Zebra Browser Print nicht erreichbar – läuft der Dienst auf diesem PC? (${lastErr?.message})`);
}

/** PDF im verborgenen Frame drucken (öffnet den Druckdialog des Browsers) */
export async function browserPrint(url) {
  const blob = await (await fetch(url, { credentials: 'same-origin' })).blob();
  const src = URL.createObjectURL(blob);
  return new Promise((resolve) => {
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
    fr.src = src;
    fr.onload = () => {
      setTimeout(() => {
        try { fr.contentWindow.focus(); fr.contentWindow.print(); }
        catch { window.open(src, '_blank'); }
        resolve();
        setTimeout(() => { fr.remove(); URL.revokeObjectURL(src); }, 60_000);
      }, 250);
    };
    document.body.append(fr);
  });
}

/** Ergebnisse von printDocuments verarbeiten: Browser-Aufträge ausführen, Fehler melden */
export async function handlePrintResults(results = []) {
  let errors = 0;
  for (const r of results) {
    if (r.status === 'error') { errors++; toast(`Druckfehler: ${r.error}`, 'err', 8000); continue; }
    if (r.warning) toast(r.warning, 'warn', 6000);
    if (r.status !== 'client' || !r.client) continue;
    try {
      if (r.client.driver === 'zebra-browser-print') {
        const zpl = await (await fetch(r.client.url, { credentials: 'same-origin' })).text();
        for (let i = 0; i < (r.client.copies || 1); i++) await zebraPrint(zpl, r.client.printer?.zebraName);
      } else {
        await browserPrint(r.client.url);
      }
      post(`/print-jobs/${r.jobId}/done`, { ok: true }).catch(() => {});
    } catch (e) {
      errors++;
      toast(e.message, 'err', 8000);
      post(`/print-jobs/${r.jobId}/done`, { ok: false, error: e.message }).catch(() => {});
    }
  }
  return { errors };
}
