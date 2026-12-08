// DPD-Paketschein für den Offline-Betrieb nach „DPD Parcel Label Specification“ (A6, Barcode Code 128, Aztec-2D-Code).
// Die Feldinhalte und Mindestgrößen folgen der Spezifikation; Lage der Felder und Logo sind vor dem Echtbetrieb mit DPD abzustimmen (Zertifizierung).
import { PdfDoc } from '../../docs/pdf.js';
import { fd, fdHex, dotsPerMm } from '../../docs/zpl.js';
import { aztec } from '../../../shared/aztec.js';
import { bars } from '../../../shared/code128.js';
import { mod3736 } from '../../services/numbers.js';
import { countryName } from '../../../shared/countries.js';

const W = 105, H = 148;
const slash = (s) => String(s ?? '').replace(/0/g, 'Ø');           // durchgestrichene Null in Routing- und Barcodefeldern
const ascii = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^\x20-\x7E]/g, '?');

/** Barcode-Inhalt (28 Zeichen inkl. Kennung) und Prüfzeichen */
export function barcodeData({ barcodeId = 37, postalCode, parcelNo, serviceCode, countryNum }) {
  const pc = String(postalCode || '').toUpperCase().replace(/[\s-]/g, '').padStart(7, '0').slice(-7);
  const body = `${pc}${parcelNo}${String(serviceCode).padStart(3, '0')}${String(countryNum).padStart(3, '0')}`;
  if (body.length !== 27) throw new Error(`DPD-Barcode hat ${body.length} statt 27 Zeichen`);
  const check = mod3736(body);
  const plain = `${pc.slice(0, 4)} ${pc.slice(4)} ${parcelNo.slice(0, 4)} ${parcelNo.slice(4, 8)} ${parcelNo.slice(8, 12)} ${parcelNo.slice(12)} ${body.slice(21, 24)} ${body.slice(24)} ${check}`;
  return { data: String.fromCharCode(barcodeId) + body, body, check, plain };
}

/** 2D-Inhalt nach ISO/IEC 15434, Format 01 (Transportation), Version 02 */
export function message2d(m) {
  const RS = '\x1e', GS = '\x1d', EOT = '\x04';
  const d = new Date(`${m.shipDate}T12:00:00`);
  const julian = String(Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000)).padStart(3, '0');
  const fields = [
    `02${ascii(m.postalCode).replace(/\s/g, '')}`, m.countryNum, m.serviceCode, m.parcelNo, 'GEOP', ascii(m.customerNo || ''), julian,
    ascii(m.reference || '').slice(0, 30), `${m.index}/${m.count}`, String(Math.max(1, Math.round(m.weight))), 'N',
    ascii(`${m.consignee.street || ''} ${m.consignee.houseNo || ''}`.trim()).slice(0, 35), ascii(m.consignee.city).slice(0, 35), ascii(m.consignee.state || ''),
  ];
  return `[)>${RS}01${GS}${fields.join(GS)}${RS}${EOT}`;
}

/** Elemente des Etiketts (mm, y = Oberkante, h = Schrifthöhe in mm) */
export function layout(m) {
  const el = [];
  const T = (x, y, h, text, o = {}) => el.push({ t: 'text', x, y, h, text: String(text ?? ''), ...o });
  const L = (x1, y1, x2, y2, w = 0.3) => el.push({ t: 'line', x1, y1, x2, y2, w });
  // Kopf: Logo (DPD stellt die Grafik bereit) und Versanddepot
  if (m.logoZpl) el.push({ t: 'logo' });
  else T(3, 3, 6, 'DPD', { bold: true });
  const dep = m.depot || {};
  [dep.name1 || `DPD Depot ${m.sendingDepot}`, dep.address1, [dep.postcode, dep.city].filter(Boolean).join(' '), dep.phone ? `Tel. ${dep.phone}` : null]
    .filter(Boolean).forEach((l, i) => T(22, 3 + i * 2.1, 1.5, l, { max: 44 }));
  // Absender
  T(3, 14, 1.5, 'Absender', { bold: true });
  const sh = m.shipper;
  [sh.name1, sh.name2, `${sh.street || ''} ${sh.houseNo || ''}`.trim(), `${m.shipperCountryA2 || sh.country}-${sh.postalCode} ${sh.city}`, sh.phone ? `Tel. ${sh.phone}` : null]
    .filter(Boolean).forEach((l, i) => T(3, 16.5 + i * 2.2, 1.5, l, { max: 62 }));
  // Aztec-2D-Code oben rechts (max. 34 mm)
  el.push({ t: 'aztec', x: 69, y: 3, data: m.msg2d, module: 0.38 });
  L(2, 29, W - 2, 29);
  // Empfänger
  T(3, 30.5, 1.5, 'Empfänger', { bold: true });
  if (m.test) T(66, 30.5, 2.5, 'TESTETIKETT', { bold: true });
  const c = m.consignee;
  let y = 33;
  const R = (text, h = 2.5, bold = true) => { if (!text) return; T(3, y, h, text, { bold, max: 98 }); y += h + 1.4; };
  R(c.name1); R(c.name2); R(c.name3, 2.5, false);
  if (c.contact) R(c.contact, 2, false);
  R(`${c.street || ''} ${c.houseNo || ''}`.trim());
  if (c.addressExtra) R(c.addressExtra, 2, false);
  R(`${m.countryA2}-${c.postalCode} ${c.city}`);
  if (c.phone) R(`Tel. ${c.phone}`, 2, false);
  L(2, 58, W - 2, 58);
  // Referenzen, Paketangaben, Servicefeld
  if (m.reference) T(3, 59.5, 2, `Ref. 1: ${m.reference}`, { max: 62 });
  if (m.reference2) T(3, 62.5, 2, `Ref. 2: ${m.reference2}`, { max: 62 });
  T(70, 59.5, 2.5, `Paket ${m.index}/${m.count}`, { bold: true });
  T(70, 63, 2.5, `${m.weight.toFixed(2).replace('.', ',')} kg`, { bold: true });
  if (m.serviceInfo) T(3, 66.5, 3, m.serviceInfo, { bold: true, max: 98 });
  L(2, 71, W - 2, 71, 0.5);
  // Routing-Zone
  T(3, 73, 1.5, 'Ziel', {});
  T(3, 75, 11, slash(m.dText), { bold: true });
  T(72, 73, 1.5, 'O-Sort');
  T(72, 75, 7, slash(m.oSort), { bold: true });
  T(72, 84.5, 1.5, 'D-Sort');
  T(72, 86.5, 7, slash(m.dSort), { bold: true });

  // Sendungsnummer 6 / 4 / 2 mm
  el.push({ t: 'tracking', x: 3, y: 89, depot: slash(m.parcelNo.slice(0, 4)), rest: slash(`${m.parcelNo.slice(4, 8)} ${m.parcelNo.slice(8, 12)} ${m.parcelNo.slice(12)}`), check: m.parcelCheck });
  // Servicekennzeichen (Box), Servicetext, Code/Land/PLZ
  if (m.serviceMark) el.push({ t: 'box', x: 72, y: 96, w: 6, h: 6 }), T(73.4, 97, 4, m.serviceMark, { bold: true });
  T(m.serviceMark ? 80 : 72, 97.8, 2.5, m.serviceText || '', { bold: true, max: 25 });
  T(3, 98, 2, `${m.serviceCode}-${m.countryNum}-${String(c.postalCode || '').replace(/\s/g, '')}`);
  if (m.lot) T(42, 96.5, 4, slash(m.lot), { bold: true });
  T(3, 102, 1.5, m.origin, { max: 99 });
  L(2, 104.5, W - 2, 104.5, 0.5);
  // Barcode: Balken 0,5 mm darüber, mind. 25 mm hoch, 5 mm Ruhezone, Klartext 2 mm
  el.push({ t: 'barcode', y: 107, h: 25, data: m.barcode.data, plain: slash(m.barcode.plain), module: 0.375 });
  return el;
}

// --- Ausgabe ---------------------------------------------------------------------

export function renderPdf(models) {
  const doc = new PdfDoc({ title: 'DPD Paketschein' });
  const PT = 72 / 25.4;
  for (const m of models) {
    const pg = doc.addPage(W, H);
    for (const e of layout(m)) {
      if (e.t === 'text') {
        const size = (e.h / 0.718) * PT;
        pg.text(e.x, e.y + e.h, e.text, { size, bold: e.bold, maxWidth: e.max });
      } else if (e.t === 'line') pg.line(e.x1, e.y1, e.x2, e.y2, e.w);
      else if (e.t === 'box') pg.rect(e.x, e.y, e.w, e.h, { lw: 0.4 });
      else if (e.t === 'tracking') {
        let x = e.x;
        x += pg.text(x, e.y + 6, e.depot, { size: (6 / 0.718) * PT, bold: true }) + 1.5;
        x += pg.text(x, e.y + 6, e.rest, { size: (3.6 / 0.718) * PT, bold: true }) + 1.2;
        pg.text(x, e.y + 6, e.check, { size: (2 / 0.718) * PT, bold: true });
      } else if (e.t === 'aztec') {
        const a = aztec(e.data, 23);
        const mod = Math.min(e.module, 34 / a.size);
        for (let yy = 0; yy < a.size; yy++) for (let xx = 0; xx < a.size; xx++) if (a.get(xx, yy)) pg.rect(e.x + xx * mod, e.y + yy * mod, mod, mod, { fill: true, stroke: false, gray: 0 });
      } else if (e.t === 'barcode') {
        const { modules } = bars(e.data);
        const width = modules * e.module;
        const x = (W - width) / 2;
        pg.rect(x, e.y - 1.5, width, 0.5, { fill: true, stroke: false, gray: 0 });
        pg.code128(x, e.y, e.h, e.data, { module: e.module, human: false });
        pg.text(W / 2, e.y + e.h + 4, e.plain, { size: (2 / 0.718) * PT, align: 'center', mono: true });
      }
    }
  }
  return doc.toBuffer();
}

export function renderZpl(models, dpi = 203) {
  const d = dotsPerMm(dpi);
  const X = (mm) => Math.round(mm * d);
  const font = (mm, bold) => `^A0N,${X(mm / 0.72)},${X((mm / 0.72) * (bold ? 0.9 : 0.85))}`;
  const out = [];
  for (const m of models) {
    out.push(`^XA^CI28^PW${X(W)}^LL${X(H)}^LH0,0^PR4`);
    for (const e of layout(m)) {
      if (e.t === 'text') {
        const blk = e.max ? `^FB${X(e.max)},1,0,L,0` : '';
        out.push(`^FO${X(e.x)},${X(e.y)}${font(e.h, e.bold)}${blk}^FH\\^FD${fd(e.text)}^FS`);
      } else if (e.t === 'logo') out.push(`^FO${X(3)},${X(2)}${m.logoZpl}^FS`);
      else if (e.t === 'line') {
        const th = Math.max(1, X(e.w));
        if (e.y1 === e.y2) out.push(`^FO${X(e.x1)},${X(e.y1)}^GB${X(e.x2 - e.x1)},${th},${th}^FS`);
        else out.push(`^FO${X(e.x1)},${X(e.y1)}^GB${th},${X(e.y2 - e.y1)},${th}^FS`);
      } else if (e.t === 'box') out.push(`^FO${X(e.x)},${X(e.y)}^GB${X(e.w)},${X(e.h)},${Math.max(2, X(0.4))}^FS`);
      else if (e.t === 'tracking') {
        out.push(`^FO${X(e.x)},${X(e.y)}${font(6, true)}^FH\\^FD${fd(e.depot)}^FS`);
        out.push(`^FO${X(e.x + 21)},${X(e.y + 2.4)}${font(3.6, true)}^FH\\^FD${fd(e.rest)}^FS`);
        out.push(`^FO${X(e.x + 63)},${X(e.y + 4)}${font(2, true)}^FD${fd(e.check)}^FS`);
      } else if (e.t === 'aztec') {
        // Aztec nativ im Drucker: Vergrößerung = Modulbreite in Punkten, 23 % Fehlerkorrektur
        out.push(`^FO${X(e.x)},${X(e.y)}^B0N,${Math.max(2, Math.round(e.module * d))},N,23^FH\\^FD${fdHex(e.data)}^FS`);
      } else if (e.t === 'barcode') {
        const mod = Math.max(2, Math.round(e.module * d));
        const { modules } = bars(e.data);
        const width = modules * mod;
        const x = Math.round((X(W) - width) / 2);
        out.push(`^FO${x},${X(e.y - 1.5)}^GB${width},${Math.max(3, X(0.5))},${Math.max(3, X(0.5))}^FS`);
        out.push(`^FO${x},${X(e.y)}^BY${mod}^BCN,${X(e.h)},N,N,N,A^FD${fd(e.data)}^FS`);
        out.push(`^FO0,${X(e.y + e.h + 1.5)}^FB${X(W)},1,0,C,0${font(2, false)}^FH\\^FD${fd(e.plain)}^FS`);
      }
    }
    out.push('^XZ');
  }
  return Buffer.from(out.join('\n') + '\n', 'utf8');
}

/** Modell eines Paketscheins zusammensetzen */
export function labelModel({ s, account, route, parcel, index, count, parcelNo, serviceCode, origin, test }) {
  const c = s.consignee;
  const sh = s.coverAddress || s.shipper;
  const barcode = barcodeData({ barcodeId: route.barcodeId, postalCode: c.postalCode, parcelNo, serviceCode, countryNum: route.countryNum });
  const m = {
    test, origin, sendingDepot: account.config.sendingDepot, depot: route.sendingDepotInfo,
    shipper: sh, consignee: c, countryA2: route.countryA2, reference: s.reference, reference2: s.reference2,
    index, count, weight: Number(parcel.weight) || 0, parcelNo, parcelCheck: mod3736(parcelNo),
    serviceCode, serviceText: route.serviceText, serviceMark: route.serviceMark,
    dText: `${route.countryA2}-${route.dDepot}`, oSort: route.oSort, dSort: route.dSort, lot: route.lot,
    countryNum: route.countryNum, barcode, shipDate: s.shipDate, customerNo: account.config.customerNumber,
    postalCode: c.postalCode, logoZpl: account.config.logoZpl || null,
    serviceInfo: s.services?.cod ? `NACHNAHME ${Number(s.services.cod.amount).toFixed(2).replace('.', ',')} EUR` : s.services?.higherInsurance ? `Höherversicherung ${Number(s.services.higherInsurance).toFixed(2).replace('.', ',')} EUR` : '',
  };
  m.msg2d = message2d(m);
  return m;
}

export { countryName };
