// ZPL-Vorschau im Browser (Teilmenge: Text, Rahmen, Grafiken ^GF, Code 128, 2/5 interleaved, DataMatrix ^BX,
// gespeicherte Formate ^DF/^XF; andere 2D-Codes als Platzhalter). Für die Kontrolle am Packplatz – maßgeblich ist der Ausdruck.
import { bars } from '/shared/code128.js';
import { encode as dataMatrix } from '/shared/datamatrix.js';

// Standardgrößen der Bitmap-Schriften A–H bei 203 dpi (Höhe, Breite in Punkten)
const BITMAP_FONTS = { A: [9, 5], B: [11, 7], C: [18, 10], D: [18, 10], E: [28, 15], F: [26, 13], G: [60, 40], H: [21, 13] };

/** ^DF-Formate auflösen: Formatblöcke merken, ^XF-Aufrufe mit den ^FN-Werten füllen, leere Blöcke weglassen */
function expandFormats(zpl) {
  const blocks = String(zpl).split(/\^XZ/i).filter(b => /\^XA/i.test(b));
  const formats = {};
  const out = [];
  for (const b of blocks) {
    const df = /\^DF([^,^]+?)\^FS/i.exec(b);
    if (df) { formats[df[1].replace(/^[A-Z]:/i, '').toUpperCase()] = b.slice(df.index + df[0].length); continue; }
    const xf = /\^XF([^,^]+?)\^FS/i.exec(b);
    if (xf) {
      const fmt = formats[xf[1].replace(/^[A-Z]:/i, '').toUpperCase()];
      if (fmt !== undefined) {
        const values = {};
        for (const m of b.matchAll(/\^FN(\d+)\s*\^FD([\s\S]*?)\^FS/gi)) values[m[1]] = m[2];
        const head = b.slice(0, xf.index).replace(/\^XA/i, '');
        out.push(`^XA${head}${fmt.replace(/\^FN(\d+)(\^FD[^^]*)?/gi, (m, n, def) => (values[n] !== undefined ? `^FD${values[n]}` : (def || '^FD')))}`);
        continue;
      }
    }
    out.push(b);
  }
  // Blöcke ohne druckbaren Inhalt (nur Einstellungen wie ^CI, ^MM, ~JS …) ergeben keine Seite
  return out.filter(b => /\^(FD|FV|GB|GF|GC|GD|GE|XG)/i.test(b));
}

function tokenize(zpl) {
  const out = [];
  let i = 0;
  while (i < zpl.length) {
    const c = zpl[i];
    if (c !== '^' && c !== '~') { i++; continue; }
    let code = zpl.substr(i + 1, 2).toUpperCase();
    let j = i + 3;
    if (code[0] === 'A' && code !== 'A@') { code = 'A'; j = i + 2; }
    if (code === 'FD' || code === 'FV') {
      const end = zpl.indexOf('^FS', j);
      const stop = end < 0 ? zpl.length : end;
      out.push({ code: 'FD', arg: zpl.slice(j, stop) });
      i = stop; continue;
    }
    if (code === 'GF') {
      // Grafikdaten können Kommas/Doppelpunkte enthalten – bis zum nächsten ^ lesen
      const end = zpl.indexOf('^', j);
      out.push({ code, arg: zpl.slice(j, end < 0 ? zpl.length : end) });
      i = end < 0 ? zpl.length : end; continue;
    }
    let end = j;
    while (end < zpl.length && zpl[end] !== '^' && zpl[end] !== '~') end++;
    out.push({ code: (c === '~' ? '~' : '') + code, arg: zpl.slice(j, end).replace(/[\r\n]+/g, '') });
    i = end;
  }
  return out;
}

const HEXV = (ch) => parseInt(ch, 16);

async function decodeGraphic(arg) {
  const parts = arg.split(',');
  const totalBytes = +parts[1], bytesPerRow = +parts[3];
  let data = parts.slice(4).join(',');
  let bytes;
  const m = /^:(Z64|B64):([^:]+)/.exec(data);
  if (m) {
    const raw = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
    if (m[1] === 'B64') bytes = raw;
    else {
      const ds = new DecompressionStream('deflate');
      bytes = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(ds)).arrayBuffer());
    }
  } else {
    // ASCII-Hex mit ZPL-Komprimierung
    const rowHex = bytesPerRow * 2;
    const rows = [];
    let row = '', prev = '';
    const pushRow = () => { rows.push(row.padEnd(rowHex, '0').slice(0, rowHex)); prev = rows[rows.length - 1]; row = ''; };
    let count = 0;
    for (const ch of data.replace(/\s/g, '')) {
      if (ch >= 'G' && ch <= 'Y') { count += ch.charCodeAt(0) - 70; continue; }
      if (ch >= 'g' && ch <= 'z') { count += (ch.charCodeAt(0) - 102) * 20; continue; }
      if (ch === ',') { row = row.padEnd(rowHex, '0'); pushRow(); count = 0; continue; }
      if (ch === '!') { row = row.padEnd(rowHex, 'F'); pushRow(); count = 0; continue; }
      if (ch === ':') { if (row) pushRow(); rows.push(prev); count = 0; continue; }
      row += ch.repeat(count || 1); count = 0;
      if (row.length >= rowHex) pushRow();
    }
    if (row) pushRow();
    bytes = new Uint8Array(Math.max(totalBytes, rows.length * bytesPerRow));
    rows.forEach((r, y) => { for (let x = 0; x < bytesPerRow; x++) bytes[y * bytesPerRow + x] = (HEXV(r[x * 2]) << 4) | HEXV(r[x * 2 + 1]); });
  }
  const height = Math.floor(bytes.length / bytesPerRow);
  return { bytes, bytesPerRow, width: bytesPerRow * 8, height };
}

function itfBars(digits, narrow, ratio) {
  if (digits.length % 2) digits = '0' + digits;
  const P = ['nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw', 'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn'];
  const wide = narrow * ratio;
  const seq = [narrow, narrow, narrow, narrow];
  for (let i = 0; i < digits.length; i += 2) {
    const a = P[+digits[i]], b = P[+digits[i + 1]];
    for (let k = 0; k < 5; k++) { seq.push(a[k] === 'w' ? wide : narrow, b[k] === 'w' ? wide : narrow); }
  }
  seq.push(wide, narrow, narrow);
  return seq;
}

function decodeFH(text, ch) {
  if (!ch) return text;
  const bytes = [];
  const enc = new TextEncoder();
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ch && /^[0-9A-Fa-f]{2}$/.test(text.substr(i + 1, 2))) { bytes.push(parseInt(text.substr(i + 1, 2), 16)); i += 2; }
    else bytes.push(...enc.encode(text[i]));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/**
 * Rendert ZPL in Canvas-Elemente (eines je ^XA…^XZ).
 * opts: { dpmm: 8, widthMm: 103, heightMm: 199 }
 */
export async function renderZpl(zpl, opts = {}) {
  const dpmm = opts.dpmm || 8;
  const labels = expandFormats(zpl);
  const canvases = [];
  for (const lab of labels) {
    const tokens = tokenize(lab);
    let pw = Math.round((opts.widthMm || 103) * dpmm), ll = Math.round((opts.heightMm || 199) * dpmm);
    let hasLL = false;
    for (const t of tokens) { if (t.code === 'PW') pw = +t.arg.split(',')[0] || pw; if (t.code === 'LL') { ll = +t.arg.split(',')[0] || ll; hasLL = true; } }
    let maxY = 0;
    const cv = document.createElement('canvas');
    cv.width = pw; cv.height = ll;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, pw, ll);
    ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';
    const st = { lh: [0, 0], fo: [0, 0], ft: false, font: { h: 30, w: 30, o: 'N' }, cf: { h: 30, w: 30 }, fw: 'N', by: { w: 2, r: 3, h: 50 }, fb: null, fr: false, fh: null, bc: null };
    const draw = (fn, w, h, o) => {
      ctx.save();
      const [x, y] = [st.lh[0] + st.fo[0], st.lh[1] + st.fo[1]];
      maxY = Math.max(maxY, (o === 'R' || o === 'B') ? y + w : (st.ft ? y : y + h));
      if (o === 'R') { ctx.translate(x + h, y); ctx.rotate(Math.PI / 2); }
      else if (o === 'I') { ctx.translate(x + w, y + h); ctx.rotate(Math.PI); }
      else if (o === 'B') { ctx.translate(x, y + w); ctx.rotate(-Math.PI / 2); }
      else ctx.translate(x, st.ft ? y - h : y);
      if (st.fr) { ctx.globalCompositeOperation = 'difference'; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#fff'; }
      fn();
      ctx.restore();
    };
    for (const t of tokens) {
      const a = t.arg.split(',');
      switch (t.code) {
        case 'LH': st.lh = [+a[0] || 0, +a[1] || 0]; break;
        case 'FO': st.fo = [+a[0] || 0, +a[1] || 0]; st.ft = false; break;
        case 'FT': st.fo = [+a[0] || 0, +a[1] || 0]; st.ft = true; break;
        case 'CF': { const hh = +a[1] || st.cf.h; st.cf = { h: hh, w: +a[2] || hh }; st.font = { ...st.cf, o: st.fw }; break; }
        case 'A': {
          const name = (a[0] || '0')[0].toUpperCase();
          const o = (a[0] || 'N').length > 1 ? a[0].slice(-1).toUpperCase() : st.fw;
          const bm = BITMAP_FONTS[name];
          const scale = dpmm >= 11 ? 1.5 : 1;
          const hh = +a[1] || (bm ? Math.round(bm[0] * scale) : st.cf.h);
          const ww = +a[2] || (bm ? Math.round(bm[1] * scale * (hh / Math.round(bm[0] * scale))) : hh);
          st.font = { h: hh, w: ww, o: 'NRIB'.includes(o) ? o : st.fw, bitmap: !!bm };
          break;
        }
        case 'FW': st.fw = (a[0] || 'N').toUpperCase(); break;
        case 'BY': st.by = { w: +a[0] || st.by.w, r: +a[1] || st.by.r, h: +a[2] || st.by.h }; break;
        case 'FB': st.fb = { w: +a[0] || 0, lines: +a[1] || 1, spacing: +a[2] || 0, j: (a[3] || 'L').toUpperCase() }; break;
        case 'FR': st.fr = true; break;
        case 'FH': st.fh = t.arg[0] || '_'; break;
        case 'BC': st.bc = { type: 'BC', o: (a[0] || st.fw).toUpperCase(), h: +a[1] || st.by.h, hr: (a[2] || 'Y').toUpperCase() !== 'N', above: (a[3] || 'N').toUpperCase() === 'Y' }; break;
        case 'B2': st.bc = { type: 'B2', o: (a[0] || st.fw).toUpperCase(), h: +a[1] || st.by.h, hr: (a[2] || 'Y').toUpperCase() !== 'N' }; break;
        case 'BX': st.bc = { type: 'BX', o: (a[0] || st.fw).toUpperCase(), mod: +a[1] || 4, cols: +a[3] || 0 }; break;
        case 'BQ': st.bc = { type: 'BQ', o: 'N', mag: +a[2] || 4 }; break;
        case 'B7': case 'BD': case 'B0': case 'BO': st.bc = { type: t.code, o: (a[0] || 'N').toUpperCase(), h: +a[1] || 4, mag: +a[1] || 4 }; break;
        case 'BE': case 'B3': case 'BU': st.bc = { type: t.code, o: (a[0] || 'N').toUpperCase(), h: +a[1] || st.by.h, hr: true }; break;
        case 'GB': {
          const th = +a[2] || 1, w = Math.max(+a[0] || th, th), hh = Math.max(+a[1] || th, th);
          const white = (a[3] || 'B').toUpperCase() === 'W';
          draw(() => {
            if (white && !st.fr) { ctx.fillStyle = '#fff'; ctx.strokeStyle = '#fff'; }
            if (th * 2 >= Math.min(w, hh)) ctx.fillRect(0, 0, w, hh);
            else { ctx.fillRect(0, 0, w, th); ctx.fillRect(0, hh - th, w, th); ctx.fillRect(0, th, th, hh - 2 * th); ctx.fillRect(w - th, th, th, hh - 2 * th); }
          }, w, hh, 'N');
          break;
        }
        case 'GF': {
          try {
            const g = await decodeGraphic(t.arg);
            const img = ctx.createImageData(g.width, g.height);
            for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) {
              const on = (g.bytes[y * g.bytesPerRow + (x >> 3)] >> (7 - (x & 7))) & 1;
              const k = (y * g.width + x) * 4;
              img.data[k] = img.data[k + 1] = img.data[k + 2] = on ? 0 : 255; img.data[k + 3] = on ? 255 : 0;
            }
            const tmp = document.createElement('canvas'); tmp.width = g.width; tmp.height = g.height;
            tmp.getContext('2d').putImageData(img, 0, 0);
            draw(() => ctx.drawImage(tmp, 0, 0), g.width, g.height, 'N');
          } catch { /* Grafik nicht darstellbar */ }
          break;
        }
        case 'FD': {
          let data = decodeFH(t.arg, st.fh);
          if (st.bc) {
            const b = st.bc;
            if (b.type === 'BC' || b.type === 'B2' || b.type === 'BE' || b.type === 'B3' || b.type === 'BU') {
              let seq;
              let human = data;
              if (b.type === 'BC') {
                human = data.replace(/>[0-9:;<=>A-Z]/g, m => (m === '>>' ? '>' : ''));
                try {
                  const bb = bars(human || ' ');
                  const drawn = bb.bars.map(([x, w]) => [x * st.by.w, w * st.by.w]);
                  const total = bb.modules * st.by.w;
                  draw(() => {
                    for (const [x, w] of drawn) ctx.fillRect(x, 0, w, b.h);
                    if (b.hr) { ctx.font = `${Math.round(st.by.w * 9)}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(human, total / 2, b.h + 4); }
                  }, total, b.h + (b.hr ? st.by.w * 11 : 0), b.o);
                } catch { /* ungültige Daten */ }
              } else if (b.type === 'B2') {
                seq = itfBars(data.replace(/\D/g, ''), st.by.w, st.by.r);
                const total = seq.reduce((x, y) => x + y, 0);
                draw(() => {
                  let x = 0; seq.forEach((w, i) => { if (i % 2 === 0) ctx.fillRect(x, 0, w, b.h); x += w; });
                  if (b.hr) { ctx.font = `${Math.round(st.by.w * 9)}px monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(data, total / 2, b.h + 4); }
                }, total, b.h, b.o);
              } else {
                const w = data.length * 11 * st.by.w;
                draw(() => { ctx.globalAlpha = .55; for (let x = 0; x < w; x += st.by.w * 2) ctx.fillRect(x, 0, st.by.w, b.h); ctx.globalAlpha = 1; }, w, b.h, b.o);
              }
            } else if (b.type === 'BX' && (() => {
              try {
                const sym = dataMatrix(new TextEncoder().encode(data), { minSize: b.cols });
                const m = b.mod;
                draw(() => { for (let r = 0; r < sym.rows; r++) for (let c = 0; c < sym.cols; c++) if (sym.dark(r, c)) ctx.fillRect(c * m, r * m, m, m); }, sym.cols * m, sym.rows * m, b.o);
                return true;
              } catch { return false; }
            })()) {
              // DataMatrix gezeichnet
            } else {
              // 2D-Code: Platzhalter in ungefährer Größe
              const size = Math.max(80, Math.round(Math.sqrt(data.length) * (b.mag || 4) * 5));
              draw(() => {
                ctx.fillRect(0, 0, size, 4); ctx.fillRect(0, 0, 4, size);
                ctx.globalAlpha = .35;
                for (let y = 6; y < size; y += 8) for (let x = 6; x < size; x += 8) if (((x * 7 + y * 13 + data.length) % 3) === 0) ctx.fillRect(x, y, 6, 6);
                ctx.globalAlpha = 1;
                ctx.font = '14px sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
                ctx.fillStyle = st.fr ? '#fff' : '#555';
                ctx.fillText({ BX: 'DataMatrix', BQ: 'QR', B7: 'PDF417', BD: 'MaxiCode', B0: 'Aztec', BO: 'Aztec' }[b.type] || '2D', size / 2, size / 2);
              }, size, size, b.o);
            }
          } else {
            const f = st.font;
            const px = f.h;
            ctx.save();
            ctx.font = `${px}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
            const sx = (f.w / f.h) * 0.92;
            const lines = [];
            if (st.fb && st.fb.w) {
              const maxW = st.fb.w / sx;
              for (const para of data.split(/\\&/)) {
                let line = '';
                for (const word of para.split(' ')) {
                  const tt = line ? line + ' ' + word : word;
                  if (ctx.measureText(tt).width > maxW && line) { lines.push(line); line = word; } else line = tt;
                }
                lines.push(line);
              }
              lines.splice(st.fb.lines);
            } else lines.push(data);
            ctx.restore();
            const lineH = px + (st.fb?.spacing || 0);
            const boxW = st.fb?.w || Math.max(...lines.map(l => { ctx.font = `${px}px "Arial Narrow", Arial, sans-serif`; return ctx.measureText(l).width * sx; }));
            draw(() => {
              ctx.font = `${px}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
              ctx.textBaseline = st.ft ? 'alphabetic' : 'top';
              ctx.scale(sx, 1);
              lines.forEach((l, i) => {
                let x = 0;
                if (st.fb) { const lw = ctx.measureText(l).width * sx; if (st.fb.j === 'C') x = (st.fb.w - lw) / 2; else if (st.fb.j === 'R') x = st.fb.w - lw; }
                ctx.fillText(l, x / sx, (st.ft ? px * 0.8 : 0) + i * lineH + (st.ft ? 0 : px * 0.08));
              });
            }, boxW, lineH * lines.length, f.o);
          }
          break;
        }
        case 'FS': st.bc = null; st.fb = null; st.fr = false; st.fh = null; st.font = { ...st.font, o: st.fw }; break;
        default: break;
      }
    }
    // ohne ^LL: auf den Inhalt kürzen (sonst bleibt unten eine leere halbe Seite)
    if (!hasLL && maxY > 0 && maxY + 2 * dpmm < cv.height) {
      const cut = document.createElement('canvas');
      cut.width = cv.width; cut.height = Math.ceil(maxY + 2 * dpmm);
      cut.getContext('2d').drawImage(cv, 0, 0);
      canvases.push(cut);
    } else canvases.push(cv);
  }
  return canvases;
}
