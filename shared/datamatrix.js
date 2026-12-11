// DataMatrix ECC200 (ISO/IEC 16022) – ASCII-Kodierung, quadratische Symbole 10×10 bis 144×144.
// Für die ZPL-Vorschau (^BX) und eigene Etiketten. encode(text|bytes) → { rows, cols, dark(r, c) }

// [Größe, Datenwörter, Fehlerwörter je Block, Blöcke, Regionen je Seite]
const SIZES = [
  [10, 3, 5, 1, 1], [12, 5, 7, 1, 1], [14, 8, 10, 1, 1], [16, 12, 12, 1, 1], [18, 18, 14, 1, 1], [20, 22, 18, 1, 1],
  [22, 30, 20, 1, 1], [24, 36, 24, 1, 1], [26, 44, 28, 1, 1], [32, 62, 36, 1, 2], [36, 86, 42, 1, 2], [40, 114, 48, 1, 2],
  [44, 144, 56, 1, 2], [48, 174, 68, 1, 2], [52, 204, 42, 2, 2], [64, 280, 56, 2, 4], [72, 368, 36, 4, 4], [80, 456, 48, 4, 4],
  [88, 576, 56, 4, 4], [96, 696, 68, 4, 4], [104, 816, 56, 6, 4], [120, 1050, 68, 6, 6], [132, 1304, 62, 8, 6], [144, 1558, 62, 10, 6],
];

// GF(256) mit Polynom 0x12D
const EXP = new Array(512), LOG = new Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x12d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

const genCache = {};
function generator(n) {
  if (genCache[n]) return genCache[n];
  let g = [1];
  for (let i = 1; i <= n; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); }
    g = next;
  }
  return (genCache[n] = g);
}

/** Reed-Solomon-Fehlerwörter für einen Block */
export function rsBlock(data, n) {
  const g = generator(n);
  const ecc = new Array(n).fill(0);
  for (const d of data) {
    const k = d ^ ecc[0];
    for (let j = 0; j < n - 1; j++) ecc[j] = ecc[j + 1] ^ mul(k, g[j + 1]);
    ecc[n - 1] = mul(k, g[n]);
  }
  return ecc;
}

/** ASCII-Kodierung: Ziffernpaare 130+nn, Zeichen+1, ab 128 mit Upper-Shift (235) */
export function asciiCodewords(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 48 && b <= 57 && i + 1 < bytes.length && bytes[i + 1] >= 48 && bytes[i + 1] <= 57) { out.push(130 + (b - 48) * 10 + (bytes[i + 1] - 48)); i++; }
    else if (b === 0x1d) out.push(232);           // FNC1/Gruppentrenner
    else if (b < 128) out.push(b + 1);
    else out.push(235, b - 127);
  }
  return out;
}

function place(nrow, ncol) {
  const arr = new Int32Array(nrow * ncol);
  const mod = (row, col, chr, bit) => {
    if (row < 0) { row += nrow; col += 4 - ((nrow + 4) % 8); }
    if (col < 0) { col += ncol; row += 4 - ((ncol + 4) % 8); }
    arr[row * ncol + col] = 10 * chr + bit;
  };
  const utah = (r, c, chr) => { mod(r - 2, c - 2, chr, 1); mod(r - 2, c - 1, chr, 2); mod(r - 1, c - 2, chr, 3); mod(r - 1, c - 1, chr, 4); mod(r - 1, c, chr, 5); mod(r, c - 2, chr, 6); mod(r, c - 1, chr, 7); mod(r, c, chr, 8); };
  const c1 = (chr) => { mod(nrow - 1, 0, chr, 1); mod(nrow - 1, 1, chr, 2); mod(nrow - 1, 2, chr, 3); mod(0, ncol - 2, chr, 4); mod(0, ncol - 1, chr, 5); mod(1, ncol - 1, chr, 6); mod(2, ncol - 1, chr, 7); mod(3, ncol - 1, chr, 8); };
  const c2 = (chr) => { mod(nrow - 3, 0, chr, 1); mod(nrow - 2, 0, chr, 2); mod(nrow - 1, 0, chr, 3); mod(0, ncol - 4, chr, 4); mod(0, ncol - 3, chr, 5); mod(0, ncol - 2, chr, 6); mod(0, ncol - 1, chr, 7); mod(1, ncol - 1, chr, 8); };
  const c3 = (chr) => { mod(nrow - 3, 0, chr, 1); mod(nrow - 2, 0, chr, 2); mod(nrow - 1, 0, chr, 3); mod(0, ncol - 2, chr, 4); mod(0, ncol - 1, chr, 5); mod(1, ncol - 1, chr, 6); mod(2, ncol - 1, chr, 7); mod(3, ncol - 1, chr, 8); };
  const c4 = (chr) => { mod(nrow - 1, 0, chr, 1); mod(nrow - 1, ncol - 1, chr, 2); mod(0, ncol - 3, chr, 3); mod(0, ncol - 2, chr, 4); mod(0, ncol - 1, chr, 5); mod(1, ncol - 3, chr, 6); mod(1, ncol - 2, chr, 7); mod(1, ncol - 1, chr, 8); };
  let chr = 1, row = 4, col = 0;
  do {
    if (row === nrow && col === 0) c1(chr++);
    if (row === nrow - 2 && col === 0 && ncol % 4) c2(chr++);
    if (row === nrow - 2 && col === 0 && ncol % 8 === 4) c3(chr++);
    if (row === nrow + 4 && col === 2 && !(ncol % 8)) c4(chr++);
    do { if (row < nrow && col >= 0 && !arr[row * ncol + col]) utah(row, col, chr++); row -= 2; col += 2; } while (row >= 0 && col < ncol);
    row += 1; col += 3;
    do { if (row >= 0 && col < ncol && !arr[row * ncol + col]) utah(row, col, chr++); row += 2; col -= 2; } while (row < nrow && col >= 0);
    row += 3; col += 1;
  } while (row < nrow || col < ncol);
  if (!arr[nrow * ncol - 1]) { arr[nrow * ncol - 1] = 1; arr[nrow * ncol - ncol - 2] = 1; }
  return arr;
}

/** Kodiert Text (UTF-8/Latin-1-Bytes) als DataMatrix. minSize: gewünschte Mindestgröße (Zeilen) */
export function encode(input, { minSize = 0 } = {}) {
  const bytes = typeof input === 'string' ? Array.from(input, ch => ch.charCodeAt(0) & 0xff) : Array.from(input);
  const data = asciiCodewords(bytes);
  const spec = SIZES.find(s => s[1] >= data.length && s[0] >= minSize);
  if (!spec) throw new Error('Daten zu lang für DataMatrix');
  const [size, dataCap, eccPer, blocks, regions] = spec;
  // Auffüllen: erst 129, dann pseudozufällig
  if (data.length < dataCap) data.push(129);
  while (data.length < dataCap) { const p = data.length + 1; let v = 129 + ((149 * p) % 253) + 1; if (v > 254) v -= 254; data.push(v); }
  // Fehlerkorrektur je Block, verschachtelt
  const ecc = new Array(eccPer * blocks);
  for (let b = 0; b < blocks; b++) {
    const blockData = data.filter((_, i) => i % blocks === b);
    rsBlock(blockData, eccPer).forEach((v, i) => { ecc[i * blocks + b] = v; });
  }
  const cw = [...data, ...ecc];
  const reg = (size - 2 * regions) / regions;          // Datenmodule je Region
  const nrow = reg * regions, ncol = nrow;
  const map = place(nrow, ncol);
  const grid = Array.from({ length: size }, () => new Uint8Array(size));
  for (let r = 0; r < nrow; r++) for (let c = 0; c < ncol; c++) {
    const v = map[r * ncol + c];
    const on = v === 1 || (v >= 10 && (cw[Math.floor(v / 10) - 1] >> (8 - (v % 10))) & 1);
    const sr = Math.floor(r / reg) * (reg + 2) + 1 + (r % reg), sc = Math.floor(c / reg) * (reg + 2) + 1 + (c % reg);
    grid[sr][sc] = on ? 1 : 0;
  }
  // Suchmuster je Region: links und unten durchgehend, oben und rechts abwechselnd
  const R = reg + 2;
  for (let ry = 0; ry < regions; ry++) for (let rx = 0; rx < regions; rx++) {
    const y0 = ry * R, x0 = rx * R;
    for (let i = 0; i < R; i++) {
      grid[y0 + i][x0] = 1;                 // links
      grid[y0 + R - 1][x0 + i] = 1;         // unten
      grid[y0][x0 + i] = i % 2 === 0 ? 1 : 0;          // oben
      grid[y0 + i][x0 + R - 1] = i % 2 === 1 ? 1 : 0;  // rechts
    }
  }
  return { rows: size, cols: size, codewords: cw, dark: (r, c) => grid[r][c] === 1, grid };
}
