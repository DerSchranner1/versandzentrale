// Prüfziffern für Sendungs- und Paketnummern (Server und Browser)
/** ISO/IEC 7064 MOD 37,36 (DPD-Paketnummer, DPD-Barcode) */
export function mod3736(str) {
  const mod = 36;
  let cd = mod;
  for (const ch of String(str).toUpperCase()) {
    const val = ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 55;
    if (val < 0 || val > 35) throw new Error(`Ungültiges Zeichen für MOD 37,36: ${ch}`);
    cd += val;
    if (cd > mod) cd -= mod;
    cd *= 2;
    if (cd > mod) cd -= mod + 1;
  }
  cd = mod + 1 - cd;
  if (cd === mod) cd = 0;
  return cd < 10 ? String(cd) : String.fromCharCode(55 + cd);
}

/** Gewichtete Modulo-10-Prüfziffer (z. B. Gewichte [4, 9] für 12-stellige DHL-Paketnummern, [3, 1] für GS1/SSCC) */
export function mod10(digits, weights) {
  let sum = 0;
  [...String(digits)].forEach((d, i) => { sum += Number(d) * weights[i % weights.length]; });
  return String((10 - (sum % 10)) % 10);
}
