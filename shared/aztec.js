// Aztec-Code-Encoder (ISO/IEC 24778) – für Etiketten, die einen Aztec-Code brauchen (z. B. DPD).
// Kodierung: Upper-Modus mit Binary-Shift (Byte-Modus) – einfach und für beliebige Bytes gültig.
// Aufbau, Reed-Solomon und Layout folgen der Referenzimplementierung von ZXing (Apache-2.0).

const WORD_SIZE = [4, 6, 6, 8, 8, 8, 8, 8, 8, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12];
const PRIMITIVE = { 4: 0x13, 6: 0x43, 8: 0x12D, 10: 0x409, 12: 0x1069 };

class Bits {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  get(i) { return this.a[i] === 1; }
  push(value, n) { for (let i = n - 1; i >= 0; i--) this.a.push((value >> i) & 1); }
}

const gfCache = {};
function gf(wordSize) {
  if (gfCache[wordSize]) return gfCache[wordSize];
  const size = 1 << wordSize, prim = PRIMITIVE[wordSize];
  const exp = new Array(size), log = new Array(size).fill(0);
  let x = 1;
  for (let i = 0; i < size; i++) { exp[i] = x; x <<= 1; if (x >= size) { x ^= prim; x &= size - 1; } }
  for (let i = 0; i < size - 1; i++) log[exp[i]] = i;
  const mul = (a, b) => (a === 0 || b === 0 ? 0 : exp[(log[a] + log[b]) % (size - 1)]);
  return (gfCache[wordSize] = { size, exp, log, mul });
}

/** Reed-Solomon: hängt ecCount Prüfwörter an (Generatorbasis 1 wie bei Aztec) */
export function rsEncode(words, dataCount, ecCount, wordSize) {
  const F = gf(wordSize);
  // Generatorpolynom (höchster Grad zuerst)
  let g = [1];
  for (let i = 0; i < ecCount; i++) {
    const root = F.exp[(i + 1) % (F.size - 1)];
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= F.mul(g[j], root); }
    g = next;
  }
  const rem = new Array(ecCount).fill(0);
  for (let i = 0; i < dataCount; i++) {
    const factor = words[i] ^ rem[0];
    rem.shift(); rem.push(0);
    if (factor !== 0) for (let j = 0; j < ecCount; j++) rem[j] ^= F.mul(g[j + 1], factor);
  }
  for (let i = 0; i < ecCount; i++) words[dataCount + i] = rem[i];
  return words;
}

/** Byte-Daten → Bitstrom (Upper-Modus, Binary Shift) */
function highLevel(bytes) {
  const b = new Bits();
  let i = 0;
  while (i < bytes.length) {
    const n = Math.min(bytes.length - i, 2047 + 31);
    b.push(31, 5); // B/S
    if (n <= 31) b.push(n, 5);
    else { b.push(0, 5); b.push(n - 31, 11); }
    for (let k = 0; k < n; k++) b.push(bytes[i + k], 8);
    i += n;
  }
  return b;
}

function stuffBits(bits, wordSize) {
  const out = new Bits();
  const n = bits.size, mask = (1 << wordSize) - 2;
  for (let i = 0; i < n; i += wordSize) {
    let word = 0;
    for (let j = 0; j < wordSize; j++) if (i + j >= n || bits.get(i + j)) word |= 1 << (wordSize - 1 - j);
    if ((word & mask) === mask) { out.push(word & mask, wordSize); i--; }
    else if ((word & mask) === 0) { out.push(word | 1, wordSize); i--; }
    else out.push(word, wordSize);
  }
  return out;
}

function toWords(bits, wordSize, totalWords) {
  const w = new Array(totalWords).fill(0);
  const n = bits.size / wordSize;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let j = 0; j < wordSize; j++) v |= (bits.get(i * wordSize + j) ? 1 : 0) << (wordSize - 1 - j);
    w[i] = v;
  }
  return w;
}

function checkWords(bits, totalBits, wordSize) {
  const dataWords = bits.size / wordSize;
  const totalWords = Math.floor(totalBits / wordSize);
  const words = rsEncode(toWords(bits, wordSize, totalWords), dataWords, totalWords - dataWords, wordSize);
  const out = new Bits();
  out.push(0, totalBits % wordSize);
  for (const w of words) out.push(w, wordSize);
  return out;
}

const bitsInLayers = (layers, compact) => ((compact ? 88 : 112) + 16 * layers) * layers;

/**
 * Erzeugt die Aztec-Matrix.
 * @param {string|Uint8Array} data  Text wird als ISO-8859-1 kodiert
 * @param {number} eccPercent  Fehlerkorrektur in % (Standard 23)
 * @returns {{ size:number, compact:boolean, layers:number, get(x:number,y:number):boolean, rows:boolean[][] }}
 */
export function aztec(data, eccPercent = 23) {
  const bytes = typeof data === 'string' ? Uint8Array.from([...data].map(c => { const k = c.charCodeAt(0); return k < 256 ? k : 63; })) : data;
  const bits = highLevel(bytes);
  const eccBits = Math.floor(bits.size * eccPercent / 100) + 11;
  const totalSize = bits.size + eccBits;
  let compact, layers, totalBits, wordSize, stuffed;
  for (let i = 0; ; i++) {
    if (i > 32) throw new Error('Daten zu lang für einen Aztec-Code');
    compact = i <= 3;
    layers = compact ? i + 1 : i;
    totalBits = bitsInLayers(layers, compact);
    if (totalSize > totalBits) continue;
    if (!stuffed || wordSize !== WORD_SIZE[layers]) { wordSize = WORD_SIZE[layers]; stuffed = stuffBits(bits, wordSize); }
    const usable = totalBits - (totalBits % wordSize);
    if (compact && stuffed.size > wordSize * 64) continue;
    if (stuffed.size + eccBits <= usable) break;
  }
  const message = checkWords(stuffed, totalBits, wordSize);
  const dataWords = stuffed.size / wordSize;
  const mode = new Bits();
  if (compact) { mode.push(layers - 1, 2); mode.push(dataWords - 1, 6); }
  else { mode.push(layers - 1, 5); mode.push(dataWords - 1, 11); }
  const modeMsg = checkWords(mode, compact ? 28 : 40, 4);

  const base = (compact ? 11 : 14) + layers * 4;
  const align = new Array(base);
  let size;
  if (compact) { size = base; for (let i = 0; i < base; i++) align[i] = i; }
  else {
    size = base + 1 + 2 * Math.floor((Math.floor(base / 2) - 1) / 15);
    const oc = Math.floor(base / 2), c = Math.floor(size / 2);
    for (let i = 0; i < oc; i++) {
      const off = i + Math.floor(i / 15);
      align[oc - i - 1] = c - off - 1;
      align[oc + i] = c + off + 1;
    }
  }
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y) => { m[y][x] = true; };
  for (let i = 0, rowOff = 0; i < layers; i++) {
    const rowSize = (layers - i) * 4 + (compact ? 9 : 12);
    for (let j = 0; j < rowSize; j++) {
      const colOff = j * 2;
      for (let k = 0; k < 2; k++) {
        if (message.get(rowOff + colOff + k)) set(align[i * 2 + k], align[i * 2 + j]);
        if (message.get(rowOff + rowSize * 2 + colOff + k)) set(align[i * 2 + j], align[base - 1 - i * 2 - k]);
        if (message.get(rowOff + rowSize * 4 + colOff + k)) set(align[base - 1 - i * 2 - k], align[base - 1 - i * 2 - j]);
        if (message.get(rowOff + rowSize * 6 + colOff + k)) set(align[base - 1 - i * 2 - j], align[i * 2 + k]);
      }
    }
    rowOff += rowSize * 8;
  }
  // Modusnachricht
  const c = Math.floor(size / 2);
  if (compact) {
    for (let i = 0; i < 7; i++) {
      const off = c - 3 + i;
      if (modeMsg.get(i)) set(off, c - 5);
      if (modeMsg.get(i + 7)) set(c + 5, off);
      if (modeMsg.get(20 - i)) set(off, c + 5);
      if (modeMsg.get(27 - i)) set(c - 5, off);
    }
  } else {
    for (let i = 0; i < 10; i++) {
      const off = c - 5 + i + Math.floor(i / 5);
      if (modeMsg.get(i)) set(off, c - 7);
      if (modeMsg.get(i + 10)) set(c + 7, off);
      if (modeMsg.get(29 - i)) set(off, c + 7);
      if (modeMsg.get(39 - i)) set(c - 7, off);
    }
  }
  // Zielscheibe (Bullseye) und Orientierungsmarken
  const eye = compact ? 5 : 7;
  for (let i = 0; i < eye; i += 2) {
    for (let j = c - i; j <= c + i; j++) { set(j, c - i); set(j, c + i); set(c - i, j); set(c + i, j); }
  }
  set(c - eye, c - eye); set(c - eye + 1, c - eye); set(c - eye, c - eye + 1);
  set(c + eye, c - eye); set(c + eye, c - eye + 1); set(c + eye, c + eye - 1);
  // Referenzgitter (nur Vollformat)
  if (!compact) {
    for (let i = 0, j = 0; i < Math.floor(base / 2) - 1; i += 15, j += 16) {
      for (let k = c & 1; k < size; k += 2) { set(c - j, k); set(c + j, k); set(k, c - j); set(k, c + j); }
    }
  }
  return { size, compact, layers, dataWords, get: (x, y) => m[y][x], rows: m, modeBits: modeMsg.a.slice(), messageBits: message.a.slice() };
}
