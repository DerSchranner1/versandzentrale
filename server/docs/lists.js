// Listen als PDF: Tagesabschluss (Bruttosummenliste), Gefahrgut-1000-Punkte-Liste, Ladeliste
import { PdfDoc } from './pdf.js';
import { countryName } from '../../shared/countries.js';

const de = (n, d = 2) => Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const dt = (s) => s ? new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z')).toLocaleString('de-DE') : '';

/**
 * Generische Tabelle mit Seitenumbruch.
 * columns: [{ title, width, align, get(row) }]
 */
function table(doc, { title, subtitle, meta = [], columns, rows, footer, landscape = true, after }) {
  const W = landscape ? 297 : 210, H = landscape ? 210 : 297;
  const M = 12;
  let page, y, pageNo = 0;
  const pages = [];
  const header = () => {
    page = doc.addPage(W, H); pageNo++; pages.push(page);
    page.text(M, M + 5, title, { size: 15, bold: true });
    if (subtitle) page.text(M, M + 11, subtitle, { size: 9 });
    let mx = W - M;
    meta.slice().reverse().forEach((m, i) => page.text(mx, M + 4 + (meta.length - 1 - i) * 4, m, { size: 8, align: 'right' }));
    y = M + 18;
    page.rect(M, y, W - 2 * M, 6, { fill: true, stroke: false, gray: 0.88 });
    let x = M + 1.5;
    for (const c of columns) {
      page.text(c.align === 'right' ? x + c.width - 3 : x, y + 4.2, c.title, { size: 7.5, bold: true, align: c.align === 'right' ? 'right' : 'left' });
      x += c.width;
    }
    y += 6;
  };
  header();
  rows.forEach((r, i) => {
    const lines = Math.max(1, ...columns.map(c => (String(c.get(r) ?? '').split('\n').length)));
    const rh = 3.6 * lines + 1.6;
    if (y + rh > H - M - 14) header();
    if (i % 2 === 1) page.rect(M, y, W - 2 * M, rh, { fill: true, stroke: false, gray: 0.965 });
    let x = M + 1.5;
    for (const c of columns) {
      String(c.get(r) ?? '').split('\n').forEach((t, li) => {
        page.text(c.align === 'right' ? x + c.width - 3 : x, y + 3.5 + li * 3.6, t, { size: 7.5, maxWidth: c.width - 2.5, align: c.align === 'right' ? 'right' : 'left', mono: c.mono, bold: c.bold && li === 0 });
      });
      x += c.width;
    }
    y += rh;
  });
  page.line(M, y + 0.5, W - M, y + 0.5, 0.4);
  y += 2;
  if (footer) {
    if (y + footer.length * 5 > H - M - 14) header();
    for (const f of footer) { y += 5; page.text(M + 1.5, y, f, { size: 9, bold: true }); }
  }
  if (after) { if (y + 40 > H - M - 10) header(); y = after(page, y + 8, M, W); }
  const total = pages.length;
  pages.forEach((p, i) => p.text(W - M, H - 7, `Seite ${i + 1} von ${total}`, { size: 7, align: 'right' }));
  pages.forEach(p => p.text(M, H - 7, `Erstellt ${new Date().toLocaleString('de-DE')} · versandzentrale`, { size: 7 }));
  return pageNo;
}

/** Tagesabschluss-/Bruttosummenliste für einen Frachtführer-Account */
export function dayCloseListPdf({ close, account, client, shipments }) {
  const doc = new PdfDoc({ title: `Tagesabschluss ${account.carrierName} ${close.close_date}` });
  const totalWeight = shipments.reduce((s, x) => s + (x.total_weight || 0), 0);
  const totalParcels = shipments.reduce((s, x) => s + (x.parcel_count || 0), 0);
  const byProduct = {};
  for (const s of shipments) {
    const k = s.productName || s.product;
    byProduct[k] = byProduct[k] || { n: 0, p: 0, w: 0 };
    byProduct[k].n++; byProduct[k].p += s.parcel_count; byProduct[k].w += s.total_weight;
  }
  table(doc, {
    title: `Tagesabschluss ${account.carrierName}`,
    subtitle: `${client?.name || ''} · Konto: ${account.name}${account.mode !== 'production' ? ` (${account.mode === 'sandbox' ? 'Testumgebung' : 'Simulation'})` : ''}`,
    meta: [`Abschluss Nr. ${close.id}`, `Datum: ${new Date(close.close_date).toLocaleDateString('de-DE')}`, close.carrier_ref ? `Referenz FF: ${close.carrier_ref}` : ''].filter(Boolean),
    columns: [
      { title: '#', width: 9, get: (r) => r._i },
      { title: 'Sendungsnummer(n)', width: 48, mono: true, get: (r) => (r.tracking_numbers || '').split(',').join('\n') },
      { title: 'Referenz', width: 30, get: (r) => r.reference },
      { title: 'Empfänger', width: 58, get: (r) => r.name1 },
      { title: 'PLZ / Ort', width: 44, get: (r) => `${r.postal_code || ''} ${r.city || ''}` },
      { title: 'Land', width: 22, get: (r) => countryName(r.country) },
      { title: 'Produkt', width: 26, get: (r) => r.productName || r.product },
      { title: 'Pakete', width: 13, align: 'right', get: (r) => r.parcel_count },
      { title: 'Gewicht kg', width: 20, align: 'right', get: (r) => de(r.total_weight) },
    ],
    rows: shipments.map((s, i) => ({ ...s, _i: i + 1 })),
    footer: [
      `Sendungen: ${shipments.length}    Packstücke: ${totalParcels}    Gesamtgewicht: ${de(totalWeight)} kg`,
      ...Object.entries(byProduct).map(([k, v]) => `  ${k}: ${v.n} Sendungen, ${v.p} Packstücke, ${de(v.w)} kg`),
    ],
    after: (page, y, M) => {
      page.text(M, y, 'Übergabe an den Frachtführer', { size: 9, bold: true });
      y += 12;
      page.line(M, y, M + 70, y); page.line(M + 90, y, M + 160, y); page.line(M + 180, y, M + 250, y);
      page.text(M, y + 4, 'Datum / Uhrzeit', { size: 7 });
      page.text(M + 90, y + 4, 'Name Fahrer', { size: 7 });
      page.text(M + 180, y + 4, 'Unterschrift Fahrer', { size: 7 });
      return y + 6;
    },
  });
  return doc.toBuffer();
}

/** ADR 1.1.3.6: Punkte = Menge × Faktor (Beförderungskategorie 0: verboten, 1: ×50, 2: ×3, 3: ×1, 4: ×0) */
export const ADR_FACTORS = { 0: Infinity, 1: 50, 2: 3, 3: 1, 4: 0 };

export function dgPoints(items) {
  let total = 0;
  const rows = items.map(it => {
    const f = ADR_FACTORS[Number(it.category)] ?? 1;
    const pts = it.lq ? 0 : Number(it.quantity || 0) * f;
    total += pts;
    return { ...it, factor: it.lq ? 0 : f, points: pts };
  });
  return { rows, total };
}

export function dangerousGoodsListPdf({ title, date, items }) {
  const doc = new PdfDoc({ title: 'Gefahrgut 1000-Punkte-Liste' });
  const { rows, total } = dgPoints(items);
  table(doc, {
    title: 'Gefahrgut – Berechnung nach ADR 1.1.3.6 (1000-Punkte-Regel)',
    subtitle: title,
    meta: [`Datum: ${new Date(date).toLocaleDateString('de-DE')}`],
    columns: [
      { title: 'Sendungsnr.', width: 44, mono: true, get: r => r.trackingNumber },
      { title: 'UN-Nr.', width: 18, get: r => r.unNumber },
      { title: 'Benennung', width: 80, get: r => r.description },
      { title: 'VG', width: 12, get: r => r.packingGroup },
      { title: 'LQ', width: 10, get: r => r.lq ? 'ja' : '' },
      { title: 'Kat.', width: 12, get: r => r.category },
      { title: 'Menge (kg/l)', width: 24, align: 'right', get: r => de(r.quantity, 3) },
      { title: 'Faktor', width: 16, align: 'right', get: r => r.factor },
      { title: 'Punkte', width: 24, align: 'right', get: r => Number.isFinite(r.points) ? de(r.points, 1) : 'unzulässig' },
    ],
    rows,
    footer: [
      `Summe Punkte: ${Number.isFinite(total) ? de(total, 1) : 'unzulässig (Kategorie 0)'}`,
      total > 1000 ? 'ACHTUNG: Mehr als 1000 Punkte – die Freistellung nach ADR 1.1.3.6 gilt NICHT (Kennzeichnung, Ausrüstung, Schulung erforderlich).' : 'Höchstens 1000 Punkte – Freistellung nach ADR 1.1.3.6 möglich.',
    ],
  });
  return doc.toBuffer();
}

export function loadListPdf({ load, rows }) {
  const doc = new PdfDoc({ title: `Ladeliste ${load.name}` });
  const loaded = rows.filter(r => r.loaded_at).length;
  table(doc, {
    title: `Ladeliste: ${load.name}`,
    subtitle: `Frachtführer: ${load.carrierName}${load.plate ? ` · Kennzeichen: ${load.plate}` : ''}`,
    meta: [`Datum: ${new Date(load.load_date).toLocaleDateString('de-DE')}`, `Status: ${load.status === 'closed' ? 'abgeschlossen' : 'offen'}`],
    columns: [
      { title: 'Packstück', width: 50, mono: true, get: r => r.tracking_number },
      { title: 'Referenz', width: 35, get: r => r.reference },
      { title: 'Empfänger', width: 70, get: r => r.name1 },
      { title: 'PLZ / Ort', width: 55, get: r => `${r.postal_code || ''} ${r.city || ''}` },
      { title: 'Gewicht', width: 20, align: 'right', get: r => de(r.weight) },
      { title: 'Verladen', width: 40, get: r => r.loaded_at ? dt(r.loaded_at) : '— fehlt —' },
    ],
    rows,
    footer: [`Packstücke: ${rows.length} · verladen: ${loaded} · fehlend: ${rows.length - loaded}`],
  });
  return doc.toBuffer();
}
