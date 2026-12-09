// Frachtkostenrechnung (rein rechnerisch, ohne Datenbank) – genutzt vom Server und von der Demo-Oberfläche
/** PLZ-Liste „01-19 20000-29999 80“ (Präfixe bzw. Bereiche gleicher Länge) */
export function postalMatch(list, postalCode) {
  const pc = String(postalCode || '').replace(/\s/g, '').toUpperCase();
  for (const tok of String(list || '').split(/[\s,;]+/).filter(Boolean)) {
    const [a, b] = tok.toUpperCase().split('-');
    if (!b) { if (pc.startsWith(a)) return true; continue; }
    const head = pc.slice(0, a.length);
    if (head.length === a.length && head >= a && head <= b) return true;
  }
  return false;
}

export function zoneFor(table, country, postalCode) {
  for (const z of table.zones) {
    const list = (Array.isArray(z.countries) ? z.countries : String(z.countries || '').split(/[\s,;]+/)).map(c => c.trim().toUpperCase()).filter(Boolean);
    if (!(list.includes(country) || list.includes('*'))) continue;
    if (z.postalCodes && !postalMatch(z.postalCodes, postalCode)) continue;
    return z.name;
  }
  return null;
}

/** Kraftstoffzuschlag: Monatswert aus der Liste [{ from: 'JJJJ-MM', percent }], sonst Wert der Preistabelle */
export function fuelPercent(list = [], date, fallback) {
  const month = String(date || new Date().toISOString()).slice(0, 7);
  const hit = list.filter(x => x.from <= month).sort((a, b) => b.from.localeCompare(a.from))[0];
  return hit ? Number(hit.percent) : Number(fallback || 0);
}

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * Frachtkosten mit Aufschlüsselung. null = nach dieser Tabelle nicht möglich.
 * @returns {{ total:number, zone:string, lines:{label:string, amount:number}[] }}
 */
export function calcCost(table, { country, postalCode, parcels, services = {}, shipDate }, fuelList = []) {
  const zone = zoneFor(table, country, postalCode);
  if (!zone) return null;
  const sc = table.surcharges || {};
  const lines = [];
  const rows = table.prices.filter(r => r.zone === zone).sort((a, b) => a.maxWeight - b.maxWeight);
  parcels.forEach((p, i) => {
    const w = Number(p.weight) || 0;
    const row = rows.find(r => w <= r.maxWeight);
    if (!row) { lines.push(null); return; }
    let price = Number(row.price) + (row.perKg ? Number(row.perKg) * w : 0);
    lines.push({ label: `Packstück ${i + 1} (${zone}, bis ${String(row.maxWeight).replace('.', ',')} kg)`, amount: r2(price) });
    if (sc.oversizeGirth && p.length && p.width && p.height) {
      const d = [p.length, p.width, p.height].sort((a, b) => b - a);
      if (d[0] + 2 * (d[1] + d[2]) > Number(sc.oversizeGirth)) lines.push({ label: `Sperrgut Packstück ${i + 1}`, amount: Number(sc.oversizeFee || 0) });
    }
  });
  if (lines.includes(null)) return null;
  if (sc.shipmentFee) lines.push({ label: 'Grundgebühr je Sendung', amount: Number(sc.shipmentFee) });
  for (const [code, fee] of Object.entries(sc.services || {})) {
    if (services[code]) lines.push({ label: `Service ${code}`, amount: r2(Number(fee) * (sc.servicePerParcel ? parcels.length : 1)) });
  }
  if (sc.islandPostalCodes && postalCode && String(sc.islandPostalCodes).split(/[\s,;]+/).some(p => p && String(postalCode).startsWith(p))) lines.push({ label: 'Inselzuschlag', amount: Number(sc.islandFee || 0) });
  if (sc.tollPerParcel) lines.push({ label: 'Maut', amount: r2(Number(sc.tollPerParcel) * parcels.length) });
  if (sc.peakPerParcel && sc.peakFrom && sc.peakTo) {
    const md = String(shipDate || new Date().toISOString()).slice(5, 10);
    const inPeak = sc.peakFrom <= sc.peakTo ? md >= sc.peakFrom && md <= sc.peakTo : md >= sc.peakFrom || md <= sc.peakTo;
    if (inPeak) lines.push({ label: 'Saisonzuschlag', amount: r2(Number(sc.peakPerParcel) * parcels.length) });
  }
  let total = lines.reduce((a, l) => a + l.amount, 0);
  if (sc.minPrice && total < Number(sc.minPrice)) { lines.push({ label: 'Auffüllung Mindestpreis', amount: r2(Number(sc.minPrice) - total) }); total = Number(sc.minPrice); }
  const fuel = fuelPercent(fuelList, shipDate, sc.dieselPercent);
  if (fuel) { const f = r2(total * fuel / 100); lines.push({ label: `Kraftstoffzuschlag ${String(fuel).replace('.', ',')} %`, amount: f }); total += f; }
  return { total: r2(total), zone, lines, currency: table.currency || 'EUR', table: table.name };
}

