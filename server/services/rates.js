// Frachtkostenrechner: Preistabellen je Frachtführer/Produkt mit Zonen, Gewichtsstaffeln und Zuschlägen
import { q, json, getSetting } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { listAccounts } from './masterdata.js';
import * as freight from '../../shared/freight.js';

export function rateRow(r) {
  return { id: r.id, carrier: r.carrier, product: r.product, name: r.name, zones: json(r.zones, []), prices: json(r.prices, []), surcharges: json(r.surcharges, {}), currency: r.currency, active: !!r.active };
}

export function listRates() { return q.all('SELECT * FROM rate_tables ORDER BY carrier, product').map(rateRow); }

export const postalMatch = freight.postalMatch;

/** Kraftstoffzuschlag in % für Frachtführer und Datum (Monatswerte aus den Einstellungen) */
export function fuelPercent(carrier, date, fallback) {
  return freight.fuelPercent(getSetting('fuelSurcharges', {})[carrier] || [], date, fallback);
}

/** Frachtkosten mit Aufschlüsselung (siehe shared/freight.js); null = nach dieser Tabelle nicht möglich */
export function calcCost(table, input) {
  return freight.calcCost(table, input, getSetting('fuelSurcharges', {})[table.carrier] || []);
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
