// Schlanker PDF-Erzeuger (Text, Linien, Rechtecke, Code-128) ohne Abhängigkeiten.
// Koordinaten in Millimetern, Ursprung oben links.
import { bars } from '../../shared/code128.js';

const MM = 72 / 25.4;

const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELV_B = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

const CP1252 = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };

/** Unicode → WinAnsi-Bytes (nicht darstellbare Zeichen werden transliteriert) */
export function winAnsi(str) {
  const out = [];
  for (const ch of String(str ?? '')) {
    const c = ch.codePointAt(0);
    if ((c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF)) out.push(c);
    else if (CP1252[c]) out.push(CP1252[c]);
    else if (c === 0x09) out.push(0x20);
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      const b = base.codePointAt(0);
      if (base && b >= 0x20 && b <= 0x7E) out.push(b);
      else if (ch === '→') out.push(0x2D, 0x3E);
      else if (ch === 'ł') out.push(0x6C); else if (ch === 'Ł') out.push(0x4C);
      else if (ch === 'đ') out.push(0x64); else if (ch === 'Đ') out.push(0x44);
      else out.push(0x3F);
    }
  }
  return out;
}

function charWidth(code, font) {
  if (font === 'F3') return 600;
  const table = font === 'F2' ? HELV_B : HELV;
  if (code >= 32 && code <= 126) return table[code - 32];
  // Umlaute etc.: Breite des Grundbuchstabens
  const map = { 0xC4: 65, 0xD6: 79, 0xDC: 85, 0xE4: 97, 0xF6: 111, 0xFC: 117, 0xC9: 69, 0xE9: 101, 0xE8: 101, 0xE0: 97, 0xE1: 97, 0xF3: 111, 0xED: 105, 0xFA: 117, 0xE7: 99, 0xC7: 67, 0xF1: 110 };
  if (map[code]) return table[map[code] - 32];
  if (code === 0xDF) return 611;
  if (code === 0xD8) return 778; // Ø
  if (code === 0xF8) return 611; // ø
  if (code === 0x80) return 556;
  if (code === 0xB0) return 400;
  return 556;
}

export function textWidthMm(str, sizePt, font = 'F1') {
  let w = 0;
  for (const c of winAnsi(str)) w += charWidth(c, font);
  return (w / 1000) * sizePt / MM;
}

function esc(bytes) {
  let s = '';
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5C) s += '\\' + String.fromCharCode(b);
    else if (b < 0x20 || b > 0x7E) s += '\\' + b.toString(8).padStart(3, '0');
    else s += String.fromCharCode(b);
  }
  return s;
}

const f = (n) => (Math.round(n * 1000) / 1000).toString();

class Page {
  constructor(wMm, hMm) { this.w = wMm; this.h = hMm; this.ops = []; }
  _y(yMm) { return (this.h - yMm) * MM; }

  /** Text; y = Grundlinie in mm. opts: size, bold, mono, align (left|right|center), maxWidth (mm, kürzt mit …), color [r,g,b] */
  text(x, y, str, opts = {}) {
    const size = opts.size ?? 9;
    const font = opts.mono ? 'F3' : opts.bold ? 'F2' : 'F1';
    let s = String(str ?? '');
    if (opts.maxWidth && textWidthMm(s, size, font) > opts.maxWidth) {
      while (s.length > 1 && textWidthMm(s + '…', size, font) > opts.maxWidth) s = s.slice(0, -1);
      s += '…';
    }
    const w = textWidthMm(s, size, font);
    let xx = x;
    if (opts.align === 'right') xx = x - w; else if (opts.align === 'center') xx = x - w / 2;
    const col = opts.color ? `${opts.color.map(c => f(c)).join(' ')} rg ` : '';
    this.ops.push(`BT ${col}/${font} ${f(size)} Tf ${f(xx * MM)} ${f(this._y(y))} Td (${esc(winAnsi(s))}) Tj ET${opts.color ? ' 0 0 0 rg' : ''}`);
    return w;
  }

  /** Mehrzeiliger Text mit Umbruch; gibt die neue y-Position zurück */
  paragraph(x, y, str, width, opts = {}) {
    const size = opts.size ?? 9;
    const lh = opts.lineHeight ?? size * 0.45;
    const font = opts.bold ? 'F2' : 'F1';
    for (const para of String(str ?? '').split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const t = line ? line + ' ' + word : word;
        if (textWidthMm(t, size, font) > width && line) { this.text(x, y, line, opts); y += lh; line = word; }
        else line = t;
      }
      this.text(x, y, line, opts); y += lh;
    }
    return y;
  }

  line(x1, y1, x2, y2, lw = 0.3) {
    this.ops.push(`${f(lw * MM)} w ${f(x1 * MM)} ${f(this._y(y1))} m ${f(x2 * MM)} ${f(this._y(y2))} l S`);
  }

  rect(x, y, w, h, opts = {}) {
    const { fill = false, stroke = true, lw = 0.3, gray } = opts;
    const g = gray !== undefined ? `${f(gray)} g ` : '';
    const op = fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.ops.push(`${g}${f(lw * MM)} w ${f(x * MM)} ${f(this._y(y + h))} ${f(w * MM)} ${f(h * MM)} re ${op}${gray !== undefined ? ' 0 g' : ''}`);
  }

  /** Code-128-Barcode. module = Modulbreite in mm */
  code128(x, y, h, text, opts = {}) {
    const module = opts.module ?? 0.33;
    const { bars: b, modules } = bars(text);
    const parts = b.map(([bx, bw]) => `${f((x + bx * module) * MM)} ${f(this._y(y + h))} ${f(bw * module * MM)} ${f(h * MM)} re`);
    this.ops.push(`0 g ${parts.join(' ')} f`);
    if (opts.human !== false) this.text(x + (modules * module) / 2, y + h + (opts.textSize ?? 8) * 0.42, text, { size: opts.textSize ?? 8, align: 'center', mono: true });
    return modules * module;
  }
}

export class PdfDoc {
  constructor(info = {}) { this.pages = []; this.info = info; }
  addPage(wMm = 210, hMm = 297) { const p = new Page(wMm, hMm); this.pages.push(p); return p; }

  toBuffer() {
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    const catalogId = add(null);
    const pagesId = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const p of this.pages) {
      const content = Buffer.from(p.ops.join('\n'), 'latin1');
      const cId = add({ stream: content });
      const pId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(p.w * MM)} ${f(p.h * MM)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> >> /Contents ${cId} 0 R >>`);
      kids.push(pId);
    }
    objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const infoId = add(`<< /Producer (versandzentrale) /Title (${esc(winAnsi(this.info.title || 'Dokument'))}) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z) >>`);

    const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    let offset = chunks[0].length;
    const offsets = [];
    objs.forEach((o, i) => {
      offsets.push(offset);
      let buf;
      if (o && o.stream) {
        buf = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< /Length ${o.stream.length} >>\nstream\n`, 'latin1'), o.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
      } else buf = Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
      chunks.push(buf); offset += buf.length;
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${offset}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(chunks);
  }
}
