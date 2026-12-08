// Code-128-Encoder (Zeichensätze B und C) – liefert Strichbreiten in Modulen
const P = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');

const START_B = 104, START_C = 105, CODE_B = 100, CODE_C = 99, STOP = 106;

function digitRun(s, i) {
  let n = 0;
  while (i + n < s.length && s.charCodeAt(i + n) >= 48 && s.charCodeAt(i + n) <= 57) n++;
  return n;
}

/** Wandelt Text in Code-128-Symbolwerte um (inkl. Start, Prüfziffer, Stopp) */
export function encodeValues(text) {
  const s = String(text);
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Zeichen nicht in Code 128B darstellbar: ${JSON.stringify(ch)}`);
  }
  const values = [];
  let set;
  let i = 0;
  const first = digitRun(s, 0);
  if (first >= 4 && (first % 2 === 0 || first === s.length || first >= 6)) { set = 'C'; values.push(START_C); }
  else { set = 'B'; values.push(START_B); }
  while (i < s.length) {
    const run = digitRun(s, i);
    if (set === 'C') {
      if (run >= 2) { values.push(Number(s.substr(i, 2))); i += 2; continue; }
      values.push(CODE_B); set = 'B';
      continue;
    }
    // Satz B: bei langen Ziffernfolgen nach C wechseln
    const atEnd = i + run === s.length;
    if (run >= 6 || (run >= 4 && atEnd)) {
      if (run % 2 === 1) { values.push(s.charCodeAt(i) - 32); i++; }
      values.push(CODE_C); set = 'C';
      continue;
    }
    values.push(s.charCodeAt(i) - 32); i++;
  }
  let sum = values[0];
  for (let k = 1; k < values.length; k++) sum += values[k] * k;
  values.push(sum % 103, STOP);
  return values;
}

/** Strich/Lücke-Breiten (abwechselnd, beginnend mit Strich) inkl. Ruhezone-freiem Muster */
export function encodeWidths(text) {
  const widths = [];
  for (const v of encodeValues(text)) for (const w of P[v]) widths.push(Number(w));
  return widths;
}

/** Rechtecke (x, Breite) in Modulen für die Striche */
export function bars(text) {
  const out = [];
  let x = 0, bar = true;
  for (const w of encodeWidths(text)) {
    if (bar) out.push([x, w]);
    x += w; bar = !bar;
  }
  return { bars: out, modules: x };
}

export const PATTERNS = P;
