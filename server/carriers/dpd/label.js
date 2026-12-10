// DPD-Paketschein (GeoLabel, A6) für den Offline-Betrieb.
// Zonen von oben nach unten wie in der Geopost-GeoLabel-Spezifikation: Rechtshinweis + Logo, Versanddepot, Absender,
// Empfänger, Zustelldetails, Paketdetails (inkl. Schwergewicht-Kennzeichnung DE), Zusatzinfos, Routing, Barcode; Aztec-Code rechts oben.
// Schrifthöhen nach Spezifikation (Versalhöhe in mm); Lage der Felder und Logo sind mit DPD abzustimmen (Etikettenzertifizierung).
import { PdfDoc, textWidthMm } from '../../docs/pdf.js';
import { fd, fdHex, dotsPerMm } from '../../docs/zpl.js';
import { aztec } from '../../../shared/aztec.js';
import { bars } from '../../../shared/code128.js';
import { mod3736 } from '../../../shared/checkdigits.js';
import { countryName } from '../../../shared/countries.js';

const W = 105, H = 148;
const slash = (s) => String(s ?? '').replace(/0/g, 'Ø');           // durchgestrichene Null in Routing- und Barcodefeldern
const ascii = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^\x20-\x7E]/g, '?');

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

/** Herkunftszeile (max. 35 Zeichen): Erstellzeitpunkt JJMMTTHH, Routendatenbank, Programm */
export function labelOrigin({ date = new Date(), routeVersion = '', reprint = false } = {}) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${String(date.getFullYear()).slice(2)}${p(date.getMonth() + 1)}${p(date.getDate())}${p(date.getHours())}`;
  return `${stamp}-${routeVersion || 'ohne Route'}-versandzentrale${reprint ? '-N' : ''}`.slice(0, 35);
}

const PT = 72 / 25.4;
const CAP = 0.718;                                   // Versalhöhe Helvetica/Arial je Schriftgröße
const ptFor = (h) => (h / CAP) * PT;
/** Breite eines Textes in mm bei Versalhöhe h (Helvetica-Metrik, für PDF exakt, für ZPL Näherung) */
export const widthMm = (text, h, bold) => textWidthMm(String(text ?? ''), ptFor(h), bold ? 'F2' : 'F1');

/**
 * Elemente des Etiketts. Maße in mm, y = Oberkante der Versalien, h = Versalhöhe.
 * text: { x, y, h, text, bold, align: left|center|right, max (Breite), fit (verkleinern statt kürzen), invert }
 */
export function layout(m) {
  const el = [];
  const T = (x, y, h, text, o = {}) => { if (text !== undefined && text !== null && text !== '') el.push({ t: 'text', x, y, h, text: String(text), ...o }); };
  const L = (x1, y1, x2, y2, w = 0.25) => el.push({ t: 'line', x1, y1, x2, y2, w });
  const R = 102;                                     // rechter Rand (3 mm)
  const c = m.consignee, sh = m.shipper, dep = m.depot || {};

  // 1) Rechtshinweis und Logo
  T(3, 1.6, 1.4, 'Beförderung nach den AGB von DPD · Terms & Conditions of Services: www.dpd.com', { max: 99 });
  if (m.logoZpl) el.push({ t: 'logo', x: 3, y: 4.2 });
  else el.push({ t: 'wordmark', x: 3, y: 4.6, h: 6.4, text: 'DPD' });
  // Versanddepot (Origin BU)
  T(24, 4.8, 1.5, `Versanddepot ${m.sendingDepot}`, { bold: true });
  T(24, 7.1, 1.5, [dep.name1, dep.address1].filter(Boolean).join(', '), { max: 48 });
  T(24, 9.4, 1.5, [[dep.postcode, dep.city].filter(Boolean).join(' '), dep.phone ? `Tel. ${dep.phone}` : null].filter(Boolean).join(' · '), { max: 48 });

  // Aztec-Code rechts oben (X = 0,38 mm, max. 34 mm, ohne Ruhezone)
  const az = aztec(m.msg2d, 23);
  const azMm = Math.min(34, az.size * 0.38);
  const azX = R - azMm, azY = 4;
  el.push({ t: 'aztec', x: azX, y: azY, size: azMm, data: m.msg2d });
  const azBottom = azY + azMm;
  const leftMax = (y) => (y < azBottom + 1 ? azX - 5 : 99);   // nutzbare Breite links neben dem Aztec-Code
  L(2, 13.2, y2x(13.2), 13.2);
  function y2x(y) { return y < azBottom + 1 ? azX - 2 : 103; }

  // 2) Absender
  T(3, 14.6, 1.5, 'Absender', { bold: true });
  const sLines = [[sh.name1, sh.name2].filter(Boolean).join(', '), `${sh.street || ''} ${sh.houseNo || ''}`.trim(), `${m.shipperCountryA2 || sh.country || 'DE'}-${sh.postalCode || ''} ${sh.city || ''}`, sh.phone ? `Tel. ${sh.phone}` : null].filter(Boolean);
  sLines.forEach((l, i) => T(3, 17 + i * 2.3, 1.5, l, { max: leftMax(17 + i * 2.3) }));
  const sEnd = 17 + sLines.length * 2.3 + 0.4;
  L(2, sEnd, y2x(sEnd), sEnd);

  // 3) Empfänger – 2,5 mm fett
  let y = sEnd + 1.4;
  T(3, y, 1.5, 'Empfänger', { bold: true }); y += 2.8;
  const big = (text) => { if (!text) return; T(3, y, 2.5, text, { bold: true, max: leftMax(y), fit: true }); y += 3.7; };
  const small = (text) => { if (!text) return; T(3, y, 2, text, { max: leftMax(y) }); y += 3.1; };
  big(c.name1); big(c.name2); small(c.name3);
  big(`${c.street || ''} ${c.houseNo || ''}`.trim()); small(c.addressExtra);
  big(`${m.countryA2}-${String(c.postalCode || '').toUpperCase()} ${String(c.city || '').toUpperCase()}`);
  if (m.countryA2 !== 'DE') small(countryName(m.countryA2)?.toUpperCase());
  const rEnd = Math.max(y + 0.6, 54);
  L(2, rEnd, 103, rEnd);

  // 4) Zustelldetails (links) und Paketdetails (rechts)
  y = rEnd + 1.6;
  const det = [c.contact ? `Kontakt: ${c.contact}` : null, c.phone ? `Tel.: ${c.phone}` : null, m.predict ? `Predict: ${m.predict}` : c.email ? `E-Mail: ${c.email}` : null].filter(Boolean);
  det.slice(0, 3).forEach((l, i) => T(3, y + i * 2.9, 2, l, { max: 55 }));
  T(62, y, 1.5, 'Paket');
  T(62, y + 2.4, 2.5, `${m.index} / ${m.count}`, { bold: true });
  T(62, y + 6.2, 2.5, `${m.weight.toFixed(2).replace('.', ',')} kg`, { bold: true });
  // Schwergewicht-Kennzeichnung für Ziel Deutschland (über 10 kg / über 20 kg)
  if (m.countryA2 === 'DE' && m.weight > 10) el.push({ t: 'heavy', x: 84, y: y - 0.4, w: 18, h: 9.4, level: m.weight > 20 ? 20 : 10 });
  const dEnd = y + 10.6;
  L(2, dEnd, 103, dEnd);

  // 5) Zusatzinformationen: Referenzen, Serviceinfo, Testhinweis
  y = dEnd + 1.6;
  T(3, y, 2, m.reference ? `Ref. 1: ${m.reference}` : null, { max: 56 });
  T(3, y + 2.9, 2, m.reference2 ? `Ref. 2: ${m.reference2}` : null, { max: 56 });
  if (m.serviceInfo) T(R, y, 3, m.serviceInfo, { bold: true, align: 'right', max: 40, fit: true });
  if (m.test) el.push({ t: 'text', x: R, y: y + (m.serviceInfo ? 4 : 0.6), h: 2.4, text: ' TESTETIKETT – nicht versenden ', bold: true, align: 'right', invert: true });
  const zEnd = Math.max(y + 6.6, 78);

  // 6) Routing – dicke Linien oben und unten
  L(2, zEnd, 103, zEnd, 0.5);
  y = zEnd + 1.8;
  el.push({ t: 'tracking', x: 3, y, depot: slash(m.parcelNo.slice(0, 4)), rest: slash(`${m.parcelNo.slice(4, 8)} ${m.parcelNo.slice(8, 12)} ${m.parcelNo.slice(12)}`), check: m.parcelCheck });
  if (m.serviceMark) { el.push({ t: 'box', x: R - 7, y: y - 0.4, w: 7, h: 7 }); T(R - 3.5, y + 1.1, 4.4, m.serviceMark, { bold: true, align: 'center' }); }
  y += 8.8;
  const sideW = Math.max(widthMm(m.serviceText || '', 4, true), widthMm(m.lot || '', 4, true)) + 3;
  T(3, y, 11, slash(m.dText), { bold: true, max: 99 - sideW, fit: true });
  T(R, y, 4, m.serviceText, { bold: true, align: 'right' });
  T(R, y + 6, 4, slash(m.lot), { bold: true, align: 'right' });
  y += 13.4;
  T(3, y, 7, slash(m.oSort), { bold: true, max: 30, fit: true });
  T(R, y, 7, slash(m.dSort), { bold: true, align: 'right', max: 30, fit: true });
  T(52.5, y + 0.6, 2, `${m.serviceCode}-${m.countryNum}-${String(c.postalCode || '').replace(/\s/g, '').toUpperCase()}`, { align: 'center', max: 40 });
  T(52.5, y + 4.4, 1.5, m.origin, { align: 'center', max: 42 });
  const rtEnd = y + 9.2;
  L(2, rtEnd, 103, rtEnd, 0.5);

  // 7) Barcode: Balken 0,5 mm über dem Code, Code 25 mm hoch, Klartext 2 mm, Ruhezone 5 mm
  el.push({ t: 'barcode', y: rtEnd + 3.2, h: 25, data: m.barcode.data, plain: slash(m.barcode.plain), module: 0.375 });
  return el;
}

// --- Ausgabe ---------------------------------------------------------------------

function fitText(e) {
  if (!e.max) return { text: e.text, h: e.h };
  let h = e.h;
  if (e.fit) while (h > e.h * 0.7 && widthMm(e.text, h, e.bold) > e.max) h -= e.h * 0.05;
  return { text: e.text, h };
}

export function renderPdf(models) {
  const doc = new PdfDoc({ title: 'DPD Paketschein' });
  for (const m of models) {
    const pg = doc.addPage(W, H);
    for (const e of layout(m)) {
      if (e.t === 'text') {
        const { text, h } = fitText(e);
        const x = e.x;
        if (e.invert) {
          const w = widthMm(text, h, e.bold);
          const bx = e.align === 'right' ? x - w : e.align === 'center' ? x - w / 2 : x;
          pg.rect(bx, e.y - h * 0.35, w, h * 1.7, { fill: true, stroke: false, gray: 0 });
          pg.text(x, e.y + h, text, { size: ptFor(h), bold: e.bold, align: e.align, color: [1, 1, 1] });
        } else pg.text(x, e.y + h, text, { size: ptFor(h), bold: e.bold, align: e.align, maxWidth: e.max });
      } else if (e.t === 'wordmark') {
        pg.text(e.x, e.y + e.h, e.text, { size: ptFor(e.h), bold: true });
      } else if (e.t === 'line') pg.line(e.x1, e.y1, e.x2, e.y2, e.w);
      else if (e.t === 'box') pg.rect(e.x, e.y, e.w, e.h, { lw: 0.45 });
      else if (e.t === 'heavy') {
        const label = e.level === 20 ? 'über 20 kg' : 'über 10 kg';
        if (e.level === 20) pg.rect(e.x, e.y, e.w, e.h, { fill: true, stroke: false, gray: 0 });
        else pg.rect(e.x + 0.4, e.y + 0.4, e.w - 0.8, e.h - 0.8, { lw: 0.8 });
        const col = e.level === 20 ? [1, 1, 1] : undefined;
        pg.text(e.x + e.w / 2, e.y + 4.6, `${e.level}+`, { size: ptFor(4), bold: true, align: 'center', color: col });
        pg.text(e.x + e.w / 2, e.y + 7.6, label, { size: ptFor(1.6), bold: true, align: 'center', color: col });
      } else if (e.t === 'tracking') {
        let x = e.x;
        const base = e.y + 6;
        x += pg.text(x, base, e.depot, { size: ptFor(6), bold: true }) + 1.6;
        x += pg.text(x, base, e.rest, { size: ptFor(4), bold: true }) + 1.2;
        pg.text(x, base, e.check, { size: ptFor(2), bold: true });
      } else if (e.t === 'aztec') {
        const a = aztec(e.data, 23);
        const mod = e.size / a.size;
        for (let yy = 0; yy < a.size; yy++) {
          // zusammenhängende dunkle Module einer Zeile als ein Rechteck (kleinere PDF, keine Haarlinien)
          for (let xx = 0; xx < a.size; xx++) {
            if (!a.get(xx, yy)) continue;
            let run = 1;
            while (xx + run < a.size && a.get(xx + run, yy)) run++;
            pg.rect(e.x + xx * mod, e.y + yy * mod, run * mod, mod, { fill: true, stroke: false, gray: 0 });
            xx += run - 1;
          }
        }
      } else if (e.t === 'barcode') {
        const { modules } = bars(e.data);
        const width = modules * e.module;
        const x = (W - width) / 2;
        pg.rect(x, e.y - 1.5, width, 0.5, { fill: true, stroke: false, gray: 0 });
        pg.code128(x, e.y, e.h, e.data, { module: e.module, human: false });
        pg.text(W / 2, e.y + e.h + 3.2, e.plain, { size: ptFor(2), align: 'center', mono: true });
      }
    }
  }
  return doc.toBuffer();
}

export function renderZpl(models, dpi = 203) {
  const d = dotsPerMm(dpi);
  const X = (mm) => Math.round(mm * d);
  // ^A0 (skalierbare Schrift): Zellenhöhe ≈ Versalhöhe / 0,72; Oberkante der Versalien ≈ 0,1 Zellenhöhe unter ^FO
  const cell = (h) => h / 0.72;
  const font = (h) => `^A0N,${X(cell(h))},${X(cell(h) * 0.86)}`;
  const top = (e) => e.y - cell(e.h) * 0.1;
  const zw = (text, h, bold) => widthMm(text, h, bold) * 0.92;   // Breite in der Druckerschrift (Näherung)
  const out = [];
  for (const m of models) {
    out.push(`^XA^CI28^PW${X(W)}^LL${X(H)}^LH0,0^PR4^MD10`);
    for (const e of layout(m)) {
      if (e.t === 'text') {
        const { text, h } = fitText(e);
        const w = e.max || Math.min(99, zw(text, h, e.bold) + 2);
        const x0 = e.align === 'right' ? e.x - w : e.align === 'center' ? e.x - w / 2 : e.x;
        const just = e.align === 'right' ? 'R' : e.align === 'center' ? 'C' : 'L';
        if (e.invert) {
          const bw = zw(text, h, e.bold) + 1;
          const bx = e.align === 'right' ? e.x - bw : e.x;
          out.push(`^FO${X(bx)},${X(e.y - h * 0.35)}^GB${X(bw)},${X(h * 1.7)},${X(h * 1.7)}^FS`);
          out.push(`^FO${X(bx)},${X(top({ y: e.y, h }))}^FR${font(h)}^FB${X(bw)},1,0,C,0^FH\\^FD${fd(text)}^FS`);
        } else out.push(`^FO${X(x0)},${X(top({ y: e.y, h }))}${font(h)}^FB${X(w)},1,0,${just},0^FH\\^FD${fd(text)}^FS`);
      } else if (e.t === 'wordmark') out.push(`^FO${X(e.x)},${X(top(e))}${font(e.h)}^FD${e.text}^FS`);
      else if (e.t === 'logo') out.push(`^FO${X(e.x)},${X(e.y)}${m.logoZpl}^FS`);
      else if (e.t === 'line') {
        const th = Math.max(1, X(e.w));
        if (e.y1 === e.y2) out.push(`^FO${X(e.x1)},${X(e.y1 - e.w / 2)}^GB${X(e.x2 - e.x1)},${th},${th}^FS`);
        else out.push(`^FO${X(e.x1 - e.w / 2)},${X(e.y1)}^GB${th},${X(e.y2 - e.y1)},${th}^FS`);
      } else if (e.t === 'box') out.push(`^FO${X(e.x)},${X(e.y)}^GB${X(e.w)},${X(e.h)},${Math.max(2, X(0.45))}^FS`);
      else if (e.t === 'heavy') {
        const t20 = e.level === 20;
        out.push(`^FO${X(e.x)},${X(e.y)}^GB${X(e.w)},${X(e.h)},${t20 ? X(e.h) : Math.max(3, X(0.8))}^FS`);
        out.push(`^FO${X(e.x)},${X(e.y + 0.6)}${font(4)}^FB${X(e.w)},1,0,C,0${t20 ? '^FR' : ''}^FD${e.level}+^FS`);
        out.push(`^FO${X(e.x)},${X(e.y + 6)}${font(1.6)}^FB${X(e.w)},1,0,C,0${t20 ? '^FR' : ''}^FH\\^FD${fd(t20 ? 'über 20 kg' : 'über 10 kg')}^FS`);
      } else if (e.t === 'tracking') {
        const dW = zw(e.depot, 6, true), rW = zw(e.rest, 4, true);
        out.push(`^FO${X(e.x)},${X(top({ y: e.y, h: 6 }))}${font(6)}^FH\\^FD${fd(e.depot)}^FS`);
        out.push(`^FO${X(e.x + dW + 1.6)},${X(top({ y: e.y + 2, h: 4 }))}${font(4)}^FH\\^FD${fd(e.rest)}^FS`);
        out.push(`^FO${X(e.x + dW + 1.6 + rW + 1.2)},${X(top({ y: e.y + 4, h: 2 }))}${font(2)}^FD${fd(e.check)}^FS`);
      } else if (e.t === 'aztec') {
        // Aztec erzeugt der Drucker selbst: Modulbreite in Punkten (0,38 mm), 23 % Fehlerkorrektur
        out.push(`^FO${X(e.x)},${X(e.y)}^B0N,${Math.max(2, Math.round(0.38 * d))},N,23^FH\\^FD${fdHex(e.data)}^FS`);
      } else if (e.t === 'barcode') {
        // Modulbreite thermisch 0,375–0,4 mm: 3 Punkte bei 203 dpi, 5 Punkte bei 300 dpi
        const mod = Math.max(2, Math.ceil(e.module * d - 0.05));
        const { modules } = bars(e.data);
        const width = modules * mod;
        const x = Math.round((X(W) - width) / 2);
        out.push(`^FO${x},${X(e.y - 1.5)}^GB${width},${Math.max(3, X(0.5))},${Math.max(3, X(0.5))}^FS`);
        out.push(`^FO${x},${X(e.y)}^BY${mod}^BCN,${X(e.h)},N,N,N,A^FD${fd(e.data)}^FS`);
        out.push(`^FO0,${X(e.y + e.h + 1.2)}^FB${X(W)},1,0,C,0${font(2)}^FH\\^FD${fd(e.plain)}^FS`);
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
    dText: `${route.countryA2}-${route.dDepotStr || route.dDepot}`, oSort: route.oSort, dSort: route.dSort, lot: route.lot,
    countryNum: route.countryNum, barcode, shipDate: s.shipDate, customerNo: account.config.customerNumber,
    postalCode: c.postalCode, logoZpl: account.config.logoZpl || null,
    serviceInfo: s.services?.cod ? `NACHNAHME ${Number(s.services.cod.amount).toFixed(2).replace('.', ',')} EUR` : s.services?.higherInsurance ? `Höherversicherung ${Number(s.services.higherInsurance).toFixed(2).replace('.', ',')} EUR` : '',
    predict: route.serviceMark === 'P' || /PREDICT/i.test(route.serviceText || '') ? (c.email || c.phone || '') : '',
  };
  m.msg2d = message2d(m);
  return m;
}

export { countryName };
