// Frachtkostenrechner: Preistabellen je Frachtführer/Produkt mit Zonen, Gewichtsstaffeln und Zuschlägen
import { q, json, getSetting } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { listAccounts } from './masterdata.js';

export function rateRow(r) {
  return { id: r.id, carrier: r.carrier, product: r.product, name: r.name, zones: json(r.zones, []), prices: json(r.prices, []), surcharges: json(r.surcharges, {}), currency: r.currency, active: !!r.active };
}

export function listRates() { return q.all('SELECT * FROM rate_tables ORDER BY carrier, product').map(rateRow); }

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

function zoneFor(table, country, postalCode) {
  for (const z of table.zones) {
    const list = (Array.isArray(z.countries) ? z.countries : String(z.countries || '').split(/[\s,;]+/)).map(c => c.trim().toUpperCase()).filter(Boolean);
    if (!(list.includes(country) || list.includes('*'))) continue;
    if (z.postalCodes && !postalMatch(z.postalCodes, postalCode)) continue;
    return z.name;
  }
  return null;
}

/** Kraftstoffzuschlag: Monatswert aus der Tabelle (Einstellungen → Frachtkosten), sonst Wert der Preistabelle */
export function fuelPercent(carrier, date, fallback) {
  const list = getSetting('fuelSurcharges', {})[carrier] || [];
  const month = String(date || new Date().toISOString()).slice(0, 7);
  const hit = list.filter(x => x.from <= month).sort((a, b) => b.from.localeCompare(a.from))[0];
  return hit ? Number(hit.percent) : Number(fallback || 0);
}

const r2 = (n) => Math.round(n * 100) / 100;

/**
 * Frachtkosten mit Aufschlüsselung. null = nach dieser Tabelle nicht möglich.
 * @returns {{ total:number, zone:string, lines:{label:string, amount:number}[] }}
 */
export function calcCost(table, { country, postalCode, parcels, services = {}, shipDate }) {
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
  const fuel = fuelPercent(table.carrier, shipDate, sc.dieselPercent);
  if (fuel) { const f = r2(total * fuel / 100); lines.push({ label: `Kraftstoffzuschlag ${String(fuel).replace('.', ',')} %`, amount: f }); total += f; }
  return { total: r2(total), zone, lines, currency: table.currency || 'EUR', table: table.name };
}

/** Preis eines Packstücks/einer Sendung nach Tabelle; null = nicht möglich */
export function priceFor(table, input) {
  return calcCost(table, input)?.total ?? null;
}

export function tableFor(carrier, product) {
  return listRates().find(r => r.active && r.carrier === carrier && r.product === product) || null;
}

/**
 * Angebote für eine Sendung über alle aktiven Konten des Mandanten.
 * Liefert sortierte Liste [{ accountId, carrier, product, price, currency, ... }]
 */
export function quote({ clientId, consignee, parcels, services = {}, onlyCarrier, shipDate }) {
  const tables = listRates().filter(t => t.active);
  const country = String(consignee?.country || 'DE').toUpperCase();
  const out = [];
  for (const acc of listAccounts({ clientId, activeOnly: true })) {
    if (onlyCarrier && acc.carrier !== onlyCarrier) continue;
    const carrier = getCarrier(acc.carrier);
    for (const prod of carrier.products) {
      if (!carrier.productAllowed(prod.code, country, acc)) continue;
      if (parcels.some(p => Number(p.weight) > prod.maxWeight)) continue;
      if (consignee?.type && consignee.type !== 'address' && !carrier.consigneeTypes.includes(consignee.type)) continue;
      // nur Produkte, die alle gewünschten Services können
      const svcOk = Object.keys(services).every(code => carrier.services.find(s => s.code === code)?.products.includes(prod.code));
      if (!svcOk) continue;
      const t = tables.find(x => x.carrier === acc.carrier && x.product === prod.code);
      const price = t ? priceFor(t, { country, postalCode: consignee?.postalCode, parcels, services, shipDate }) : null;
      out.push({ accountId: acc.id, accountName: acc.name, carrier: acc.carrier, carrierName: carrier.name, product: prod.code, productName: prod.name, price, currency: t?.currency || 'EUR', mode: acc.mode });
    }
  }
  return out.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
}

/** Beispieltabellen beim ersten Start (Preise sind Platzhalter und müssen angepasst werden) */
export function seedRates() {
  seedDpd();
  if (q.get("SELECT COUNT(*) AS n FROM rate_tables WHERE carrier IN ('dhl','gls')").n) return;
  const dZones = [{ name: 'DE', countries: 'DE' }];
  const euZones = [{ name: 'Zone 1', countries: 'AT BE NL LU DK FR CZ PL' }, { name: 'Zone 2', countries: 'IT ES PT SE FI IE SK SI HU HR RO BG GR EE LV LT CY MT' }, { name: 'Zone 3', countries: 'CH NO GB LI' }, { name: 'Welt', countries: '*' }];
  const mk = (carrier, product, name, zones, prices, surcharges) => q.insert('rate_tables', { carrier, product, name, zones, prices, surcharges });
  const band = (zone, pairs) => pairs.map(([maxWeight, price]) => ({ zone, maxWeight, price }));
  mk('dhl', 'V01PAK', 'DHL Paket – Beispielpreise', dZones, band('DE', [[2, 4.2], [5, 4.9], [10, 6.2], [20, 8.4], [31.5, 11.9]]), { dieselPercent: 0, services: { additionalInsurance: 6, cashOnDelivery: 2.5, visualCheckOfAge: 1.2, identCheck: 2.1, bulkyGoods: 20, namedPersonOnly: 1.5 }, oversizeGirth: 300, oversizeFee: 20 });
  mk('dhl', 'V62KP', 'DHL Kleinpaket – Beispielpreise', dZones, band('DE', [[1, 3.1]]), {});
  mk('dhl', 'V53WPAK', 'DHL Paket International – Beispielpreise', euZones, [...band('Zone 1', [[5, 13.5], [10, 18], [31.5, 30]]), ...band('Zone 2', [[5, 16.5], [10, 22], [31.5, 38]]), ...band('Zone 3', [[5, 24], [10, 31], [31.5, 52]]), ...band('Welt', [[5, 38], [10, 55], [31.5, 90]])], { services: { premium: 6, additionalInsurance: 6 } });
  mk('gls', 'PARCEL', 'GLS Paket – Beispielpreise', [{ name: 'DE', countries: 'DE' }, ...euZones.slice(0, 3)], [...band('DE', [[2, 4.0], [5, 4.6], [10, 5.8], [20, 7.9], [31.5, 10.5], [40, 14]]), ...band('Zone 1', [[5, 9.5], [10, 12], [20, 16], [40, 24]]), ...band('Zone 2', [[5, 12], [10, 15], [20, 20], [40, 30]]), ...band('Zone 3', [[5, 19], [10, 24], [20, 32], [40, 45]])], { dieselPercent: 0, tollPerParcel: 0, services: { flexdelivery: 0, cash: 3, addonliability: 5, guaranteed24: 4.5 }, // Beispiel-Inselliste (Auszug) – gegen die aktuelle Liste des Frachtführers prüfen
    islandPostalCodes: '18565 25849 25938 25946 25980 25992 25996 25997 25999 26465 26474 26486 26548 26571 26579 26757 27498', islandFee: 15 });
  mk('gls', 'EXPRESS', 'GLS Express – Beispielpreise', [{ name: 'DE', countries: 'DE' }], band('DE', [[5, 19], [10, 24], [20, 31], [40, 45]]), { services: { expressTime: 12 } });
}

/** DPD-Beispielpreise einmalig ergänzen (auch bei bestehenden Installationen) */
function seedDpd() {
  if (getSetting('rates_seeded_dpd')) return;
  q.run("INSERT INTO settings (key, value) VALUES ('rates_seeded_dpd', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  if (q.get("SELECT 1 FROM rate_tables WHERE carrier = 'dpd'")) return;
  const band = (zone, pairs) => pairs.map(([maxWeight, price]) => ({ zone, maxWeight, price }));
  const de = [{ name: 'DE', countries: 'DE' }];
  const eu = [{ name: 'DE', countries: 'DE' }, { name: 'Zone 1', countries: 'AT BE NL LU DK FR CZ PL' }, { name: 'Zone 2', countries: 'IT ES PT SE FI IE SK SI HU HR RO BG GR EE LV LT' }];
  const mk = (product, name, zones, prices, surcharges = {}) => q.insert('rate_tables', { carrier: 'dpd', product, name, zones, prices, surcharges });
  mk('CL', 'DPD Classic – Beispielpreise', eu, [...band('DE', [[3, 4.1], [10, 5.6], [20, 7.6], [31.5, 10.4]]), ...band('Zone 1', [[5, 9.9], [10, 12.5], [31.5, 19]]), ...band('Zone 2', [[5, 12.5], [10, 15.5], [31.5, 24]])], { services: { cod: 3.5, higherInsurance: 5 } });
  mk('HOME', 'DPD Home (Predict) – Beispielpreise', de, band('DE', [[3, 4.4], [10, 5.9], [20, 7.9], [31.5, 10.9]]), { services: { cod: 3.5 } });
  mk('CL_KP', 'DPD Kleinpaket – Beispielpreise', de, band('DE', [[3, 3.6]]));
  mk('HOME_KP', 'DPD Kleinpaket Home – Beispielpreise', de, band('DE', [[3, 3.8]]));
  mk('E12', 'DPD Express 12:00 – Beispielpreise', de, band('DE', [[5, 19.5], [10, 23], [31.5, 32]]), { services: { saturdayDelivery: 12 } });
}
