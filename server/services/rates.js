// Frachtkostenrechner: Preistabellen je Frachtführer/Produkt mit Zonen, Gewichtsstaffeln und Zuschlägen
import { q, json } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { listAccounts } from './masterdata.js';

export function rateRow(r) {
  return { id: r.id, carrier: r.carrier, product: r.product, name: r.name, zones: json(r.zones, []), prices: json(r.prices, []), surcharges: json(r.surcharges, {}), currency: r.currency, active: !!r.active };
}

export function listRates() { return q.all('SELECT * FROM rate_tables ORDER BY carrier, product').map(rateRow); }

function zoneFor(table, country) {
  for (const z of table.zones) {
    const list = (Array.isArray(z.countries) ? z.countries : String(z.countries || '').split(/[\s,;]+/)).map(c => c.trim().toUpperCase()).filter(Boolean);
    if (list.includes(country) || list.includes('*')) return z.name;
  }
  return null;
}

/** Preis eines Packstücks/einer Sendung nach Tabelle; null = nicht möglich */
export function priceFor(table, { country, postalCode, parcels, services = {} }) {
  const zone = zoneFor(table, country);
  if (!zone) return null;
  const sc = table.surcharges || {};
  let total = 0;
  for (const p of parcels) {
    const w = Number(p.weight) || 0;
    const rows = table.prices.filter(r => r.zone === zone).sort((a, b) => a.maxWeight - b.maxWeight);
    const row = rows.find(r => w <= r.maxWeight);
    if (!row) return null;
    let price = Number(row.price);
    // Sperrgut-/Übermaßzuschlag nach Gurtmaß
    if (sc.oversizeGirth && p.length && p.width && p.height) {
      const d = [p.length, p.width, p.height].sort((a, b) => b - a);
      if (d[0] + 2 * (d[1] + d[2]) > Number(sc.oversizeGirth)) price += Number(sc.oversizeFee || 0);
    }
    total += price;
  }
  for (const [code, fee] of Object.entries(sc.services || {})) if (services[code]) total += Number(fee) * (sc.servicePerParcel ? parcels.length : 1);
  if (sc.islandPostalCodes && postalCode && String(sc.islandPostalCodes).split(/[\s,;]+/).some(p => p && String(postalCode).startsWith(p))) total += Number(sc.islandFee || 0);
  if (sc.tollPerParcel) total += Number(sc.tollPerParcel) * parcels.length;
  if (sc.dieselPercent) total *= 1 + Number(sc.dieselPercent) / 100;
  return Math.round(total * 100) / 100;
}

/**
 * Angebote für eine Sendung über alle aktiven Konten des Mandanten.
 * Liefert sortierte Liste [{ accountId, carrier, product, price, currency, ... }]
 */
export function quote({ clientId, consignee, parcels, services = {}, onlyCarrier }) {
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
      const price = t ? priceFor(t, { country, postalCode: consignee?.postalCode, parcels, services }) : null;
      out.push({ accountId: acc.id, accountName: acc.name, carrier: acc.carrier, carrierName: carrier.name, product: prod.code, productName: prod.name, price, currency: t?.currency || 'EUR', mode: acc.mode });
    }
  }
  return out.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
}

/** Beispieltabellen beim ersten Start (Preise sind Platzhalter und müssen angepasst werden) */
export function seedRates() {
  if (q.get('SELECT COUNT(*) AS n FROM rate_tables').n) return;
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
