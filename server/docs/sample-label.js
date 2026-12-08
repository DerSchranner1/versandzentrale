// Etiketten für den Simulationsmodus. Bewusst neutral gestaltet und deutlich als MUSTER gekennzeichnet –
// sie dürfen nicht mit echten Frachtführer-Etiketten verwechselt werden.
import { PdfDoc } from './pdf.js';
import { fd, dotsPerMm } from './zpl.js';
import { countryName } from '../../shared/countries.js';

function addrLines(a = {}) {
  const lines = [a.name1, a.name2, a.name3];
  if (a.type === 'locker') lines.push(`Packstation ${a.lockerId}`, `Postnummer ${a.postNumber}`);
  else if (a.type === 'postoffice') lines.push(`Postfiliale ${a.retailId}`, a.postNumber ? `Postnummer ${a.postNumber}` : null);
  else if (a.type === 'parcelshop') lines.push(`PaketShop ${a.parcelShopId}`);
  else lines.push([a.street, a.houseNo].filter(Boolean).join(' '), a.addressExtra);
  lines.push([a.postalCode, a.city].filter(Boolean).join(' '));
  if (a.country && a.country !== 'DE') lines.push(countryName(a.country).toUpperCase());
  return lines.filter(Boolean);
}

/**
 * @param {object} p  { carrierName, productName, trackingNumber, shipper, consignee, weight, parcelNo, parcelCount, reference, services[], shipDate }
 */
export function sampleLabelPdf(p, size = { w: 103, h: 150 }) {
  const doc = new PdfDoc({ title: `Muster ${p.trackingNumber}` });
  const pg = doc.addPage(size.w, size.h);
  const W = size.w;
  pg.rect(3, 3, W - 6, size.h - 6, { lw: 0.6 });
  pg.rect(3, 3, W - 6, 11, { fill: true, stroke: false, gray: 0 });
  pg.text(W / 2, 10.5, 'MUSTER · SIMULATION · NICHT VERSENDEN', { size: 9, bold: true, align: 'center', color: [1, 1, 1] });
  pg.text(6, 21, p.carrierName, { size: 16, bold: true });
  pg.text(W - 6, 21, p.productName, { size: 9, align: 'right', maxWidth: 45 });
  pg.line(3, 25, W - 3, 25);
  pg.text(6, 29.5, 'Absender', { size: 6 });
  let y = 33;
  for (const l of addrLines(p.shipper).slice(0, 4)) { pg.text(6, y, l, { size: 7, maxWidth: W - 12 }); y += 3.2; }
  pg.line(3, 47, W - 3, 47);
  pg.text(6, 52, 'Empfänger', { size: 6 });
  y = 58;
  addrLines(p.consignee).forEach((l, i) => { pg.text(10, y, l, { size: i === 0 ? 12 : 11, bold: i === 0 || /^\d{4,5} /.test(l), maxWidth: W - 16 }); y += 5.2; });
  pg.line(3, 92, W - 3, 92);
  pg.text(6, 97, `Datum: ${p.shipDate}`, { size: 7 });
  pg.text(W / 2, 97, `Gewicht: ${Number(p.weight).toLocaleString('de-DE')} kg`, { size: 7 });
  pg.text(W - 6, 97, `Packstück ${p.parcelNo}/${p.parcelCount}`, { size: 7, align: 'right' });
  if (p.reference) pg.text(6, 101, `Referenz: ${p.reference}`, { size: 7, maxWidth: W - 12 });
  if (p.services?.length) pg.text(6, 105, `Services: ${p.services.join(', ')}`, { size: 7, maxWidth: W - 12 });
  pg.line(3, 108, W - 3, 108);
  pg.code128(10, 112, 22, p.trackingNumber, { module: 0.33, textSize: 9 });
  pg.text(W / 2, size.h - 6, 'Dieses Etikett wurde im Simulationsmodus erzeugt.', { size: 6, align: 'center' });
  return doc.toBuffer();
}

export function sampleLabelZpl(p, dpi = 203, size = { w: 103, h: 150 }) {
  const d = dotsPerMm(dpi);
  const X = (mm) => Math.round(mm * d);
  const W = X(size.w), H = X(size.h);
  const font = (mm) => `^A0N,${X(mm)},${X(mm)}`;
  const out = [`^XA^CI28^PW${W}^LL${H}^LH0,0`];
  out.push(`^FO${X(3)},${X(3)}^GB${W - X(6)},${H - X(6)},${Math.max(2, X(0.5))}^FS`);
  out.push(`^FO${X(3)},${X(3)}^GB${W - X(6)},${X(11)},${X(11)}^FS`);
  out.push(`^FO${X(3)},${X(6)}^FB${W - X(6)},1,0,C^FR${font(4.5)}^FH\\^FDMUSTER - SIMULATION - NICHT VERSENDEN^FS`);
  out.push(`^FO${X(6)},${X(16)}${font(7)}^FH\\^FD${fd(p.carrierName)}^FS`);
  out.push(`^FO${X(50)},${X(18)}^FB${X(47)},1,0,R${font(3.5)}^FH\\^FD${fd(p.productName)}^FS`);
  out.push(`^FO${X(3)},${X(25)}^GB${W - X(6)},1,2^FS`);
  out.push(`^FO${X(6)},${X(27)}${font(2.5)}^FDAbsender^FS`);
  let y = 30.5;
  for (const l of addrLines(p.shipper).slice(0, 4)) { out.push(`^FO${X(6)},${X(y)}${font(2.8)}^FH\\^FD${fd(l)}^FS`); y += 3.3; }
  out.push(`^FO${X(3)},${X(47)}^GB${W - X(6)},1,2^FS`);
  out.push(`^FO${X(6)},${X(49)}${font(2.5)}^FDEmpfänger^FS`);
  y = 54;
  addrLines(p.consignee).forEach((l, i) => { out.push(`^FO${X(10)},${X(y)}${font(i === 0 ? 5 : 4.4)}^FH\\^FD${fd(l)}^FS`); y += 5.3; });
  out.push(`^FO${X(3)},${X(92)}^GB${W - X(6)},1,2^FS`);
  out.push(`^FO${X(6)},${X(94)}${font(2.8)}^FH\\^FDDatum: ${fd(p.shipDate)}   Gewicht: ${fd(Number(p.weight).toLocaleString('de-DE'))} kg   Packstück ${p.parcelNo}/${p.parcelCount}^FS`);
  if (p.reference) out.push(`^FO${X(6)},${X(98)}${font(2.8)}^FH\\^FDReferenz: ${fd(p.reference)}^FS`);
  if (p.services?.length) out.push(`^FO${X(6)},${X(102)}${font(2.8)}^FH\\^FDServices: ${fd(p.services.join(', ').slice(0, 70))}^FS`);
  out.push(`^FO${X(3)},${X(108)}^GB${W - X(6)},1,2^FS`);
  out.push(`^FO${X(10)},${X(112)}^BY${dpi >= 300 ? 4 : 3},3,${X(22)}^BCN,${X(22)},Y,N,N^FD${fd(p.trackingNumber)}^FS`);
  out.push(`^FO${X(3)},${H - X(8)}^FB${W - X(6)},1,0,C${font(2.4)}^FDDieses Etikett wurde im Simulationsmodus erzeugt.^FS`);
  out.push('^XZ');
  return Buffer.from(out.join('\n') + '\n', 'utf8');
}
