// ZPL-Hilfen: Feldtexte, Grafiken (^GFA) und Umwandlung PDF → ZPL
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Feldtext für ^FH\ (UTF-8 via ^CI28) – maskiert ^, ~ und \ */
export function fd(text) {
  return String(text ?? '').replace(/[\\^~]/g, c => '\\' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

export const dotsPerMm = (dpi) => (dpi >= 600 ? 23.62 : dpi >= 300 ? 11.81 : 8);

/** 1-Bit-Bitmap (Zeilen, MSB zuerst, 1 = schwarz) als ^GFA-Befehl */
export function bitmapToGfa(bits, widthPx, heightPx) {
  const bytesPerRow = Math.ceil(widthPx / 8);
  let hex = '';
  for (let y = 0; y < heightPx; y++) {
    let row = '';
    for (let x = 0; x < bytesPerRow; x++) row += bits[y * bytesPerRow + x].toString(16).toUpperCase().padStart(2, '0');
    hex += row;
  }
  const total = bytesPerRow * heightPx;
  return `^GFA,${total},${total},${bytesPerRow},${hex}`;
}

/** PBM (P4, binär) parsen → { width, height, bits } */
export function parsePbm(buf) {
  let pos = 0;
  const tokens = [];
  while (tokens.length < 3) {
    while (pos < buf.length && /\s/.test(String.fromCharCode(buf[pos]))) pos++;
    if (buf[pos] === 0x23) { while (pos < buf.length && buf[pos] !== 0x0A) pos++; continue; }
    let t = '';
    while (pos < buf.length && !/\s/.test(String.fromCharCode(buf[pos]))) t += String.fromCharCode(buf[pos++]);
    tokens.push(t);
  }
  pos++;
  if (tokens[0] !== 'P4') throw new Error('Nur binäre PBM-Dateien (P4) werden unterstützt');
  const width = +tokens[1], height = +tokens[2];
  return { width, height, bits: buf.subarray(pos, pos + Math.ceil(width / 8) * height) };
}

let pdftoppmAvailable;
export async function hasPdftoppm() {
  if (pdftoppmAvailable !== undefined) return pdftoppmAvailable;
  pdftoppmAvailable = await new Promise(r => execFile('pdftoppm', ['-v'], (err) => r(!err || err.code !== 'ENOENT')));
  return pdftoppmAvailable;
}

/**
 * PDF → ZPL (je Seite ein Etikett als Grafik). Benötigt pdftoppm (poppler-utils) auf dem Server.
 */
export async function pdfToZpl(pdfBuf, dpi = 203) {
  if (!(await hasPdftoppm())) throw new Error('PDF→ZPL-Umwandlung braucht pdftoppm (Paket poppler-utils) auf dem Server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-pdf-'));
  try {
    const src = path.join(dir, 'in.pdf');
    fs.writeFileSync(src, pdfBuf);
    await new Promise((res, rej) => execFile('pdftoppm', ['-mono', '-r', String(dpi), src, path.join(dir, 'p')], (e) => e ? rej(e) : res()));
    const pages = fs.readdirSync(dir).filter(f => f.endsWith('.pbm')).sort();
    let out = '';
    for (const p of pages) {
      const { width, height, bits } = parsePbm(fs.readFileSync(path.join(dir, p)));
      out += `^XA^PW${width}^LL${height}^FO0,0${bitmapToGfa(bits, width, height)}^FS^XZ\n`;
    }
    return Buffer.from(out, 'ascii');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Testetikett für die Druckerprüfung */
export function testLabelZpl(printerName, dpi = 203) {
  const d = dotsPerMm(dpi);
  const w = Math.round(100 * d), m = Math.round(4 * d);
  return `^XA^CI28^PW${w}^LH0,0
^FO${m},${m}^GB${w - 2 * m},${Math.round(40 * d)},4^FS
^FO${m * 2},${m * 2}^A0N,${Math.round(8 * d)},${Math.round(8 * d)}^FH\\^FDTestdruck^FS
^FO${m * 2},${Math.round(16 * d)}^A0N,${Math.round(4 * d)},${Math.round(4 * d)}^FH\\^FD${fd(printerName)}^FS
^FO${m * 2},${Math.round(23 * d)}^A0N,${Math.round(4 * d)},${Math.round(4 * d)}^FH\\^FD${fd(new Date().toLocaleString('de-DE'))} - ${dpi} dpi^FS
^FO${m * 2},${Math.round(50 * d)}^BY3^BCN,${Math.round(15 * d)},Y,N,N^FD1234567890^FS
^XZ
`;
}

/** Feldtext mit Steuerzeichen (z. B. für 2D-Codes) – alles außer druckbarem ASCII als \XX für ^FH\ */
export function fdHex(text) {
  let out = '';
  for (const b of Buffer.from(String(text ?? ''), 'latin1')) {
    if (b < 32 || b > 126 || b === 0x5E || b === 0x7E || b === 0x5C) out += '\\' + b.toString(16).toUpperCase().padStart(2, '0');
    else out += String.fromCharCode(b);
  }
  return out;
}
