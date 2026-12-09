// Frachtkostenrechner: Preistabellen je Frachtführer/Produkt mit Zonen, Gewichtsstaffeln und Zuschlägen
import { q, json, tx, getSetting } from '../db.js';
import { HttpError } from '../http.js';
import { str, today } from '../util.js';
import { getCarrier } from '../carriers/index.js';
import { listAccounts } from './masterdata.js';
import * as freight from '../../shared/freight.js';

export function rateRow(r) {
  const t = freight.normalizeTable({
    id: r.id, carrier: r.carrier, product: r.product, name: r.name, zones: json(r.zones, []), prices: json(r.prices, []),
    surcharges: json(r.surcharges, {}), options: json(r.options, null) || undefined, rules: json(r.rules, null) || undefined,
    currency: r.currency, active: !!r.active,
  });
  delete t.surcharges;
  return { ...t, accountId: r.account_id ?? null, clientId: r.client_id ?? null, validFrom: r.valid_from || null, validTo: r.valid_to || null,
    note: r.note || '', createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by || null };
}

export function listRates() { return q.all('SELECT * FROM rate_tables ORDER BY carrier, product, valid_from, id').map(rateRow); }

export function getRate(id) {
  const r = q.get('SELECT * FROM rate_tables WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Preisliste nicht gefunden');
  return rateRow(r);
}

export const postalMatch = freight.postalMatch;

/** Kraftstoffzuschlag in % für Frachtführer und Datum (Monatswerte aus den Einstellungen) */
export function fuelPercent(carrier, date, fallback) {
  return freight.fuelPercent(getSetting('fuelSurcharges', {})[carrier] || [], date, fallback);
}

const serviceLabeler = (carrier) => {
  let list = [];
  try { list = getCarrier(carrier).services; } catch { /* unbekannt */ }
  return (code) => list.find(s => s.code === code)?.label.replace(/\s*\(.*\)$/, '') || `Service ${code}`;
};

/** Frachtkosten mit Aufschlüsselung (siehe shared/freight.js); null = nach dieser Liste nicht möglich */
export function calcCost(table, input) {
  return freight.calcCost(table, input, getSetting('fuelSurcharges', {})[table.carrier] || [], { serviceLabel: serviceLabeler(table.carrier) });
}

/** Preis einer Sendung nach Liste; null = nicht möglich */
export function priceFor(table, input) {
  return calcCost(table, input)?.total ?? null;
}

/** Gültige Preisliste für Frachtführer/Produkt – optional für ein Konto, einen Mandanten und ein Versanddatum */
export function tableFor(carrier, product, { accountId, clientId, date } = {}) {
  return freight.pickTable(listRates(), { carrier, product, accountId, clientId, date: date || today() });
}

/**
 * Angebote für eine Sendung über alle aktiven Konten des Mandanten.
 * Liefert sortierte Liste [{ accountId, carrier, product, price, currency, ... }]
 */
export function quote({ clientId, consignee, parcels, services = {}, onlyCarrier, shipDate }) {
  const tables = listRates();
  const country = String(consignee?.country || 'DE').toUpperCase();
  const date = shipDate || today();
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
      const t = freight.pickTable(tables, { carrier: acc.carrier, product: prod.code, accountId: acc.id, clientId, date });
      const price = t ? priceFor(t, { country, postalCode: consignee?.postalCode, parcels, services, shipDate: date, consigneeType: consignee?.type }) : null;
      out.push({ accountId: acc.id, accountName: acc.name, carrier: acc.carrier, carrierName: carrier.name, product: prod.code, productName: prod.name, price, currency: t?.currency || 'EUR', mode: acc.mode, rateTable: t?.name || null });
    }
  }
  return out.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
}

// --- Pflege -----------------------------------------------------------------------------------

const dateOrNull = (v) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, `Datum „${s}“ bitte als JJJJ-MM-TT`);
  return s;
};
const n2 = (v) => { if (v === '' || v == null) return undefined; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : undefined; };

/** Eingabe aus Oberfläche/Import prüfen und in Spalten umsetzen */
export function rateData(b) {
  getCarrier(b.carrier);
  if (!str(b.product) || !str(b.name)) throw new HttpError(400, 'Produkt und Bezeichnung sind Pflicht');
  const zones = (b.zones || []).filter(z => str(z.name)).map(z => ({ name: str(z.name, 40), countries: Array.isArray(z.countries) ? z.countries.join(' ') : (str(z.countries, 2000) || '').toUpperCase(), ...(str(z.postalCodes) ? { postalCodes: str(z.postalCodes, 4000) } : {}) }));
  const prices = (b.prices || []).filter(p => p.zone && Number(p.maxWeight) > 0)
    .map(p => ({ zone: String(p.zone), maxWeight: Number(p.maxWeight), price: n2(p.price) ?? 0, ...(n2(p.perKg) ? { perKg: n2(p.perKg) } : {}) }));
  const o = b.options || {};
  const options = Object.fromEntries(Object.entries({ roundUp: n2(o.roundUp), volumetricDivisor: n2(o.volumetricDivisor), minWeight: n2(o.minWeight), minPrice: n2(o.minPrice), fuelPercent: n2(o.fuelPercent) }).filter(([, v]) => v !== undefined && v !== 0));
  const rules = (b.rules || []).map(r => {
    const out = { label: str(r.label, 80), calc: freight.RULE_CALCS.some(c => c[0] === r.calc) ? r.calc : 'shipment', amount: n2(r.amount) ?? 0, when: freight.RULE_WHENS.some(w => w.id === r.when) ? r.when : 'always', fuel: r.fuel !== false };
    if (r.when === 'zone') out.value = freight.zoneList(r.value);
    else if (r.value !== undefined && r.value !== '') out.value = ['girth', 'length', 'weight'].includes(r.when) ? n2(r.value) : str(r.value, 4000);
    for (const k of ['value2']) if (str(r[k])) out[k] = str(r[k], 10);
    for (const k of ['vMin', 'vMax', 'min', 'max']) if (n2(r[k]) !== undefined) out[k] = n2(r[k]);
    if (str(r.countries)) out.countries = (str(r.countries, 400) || '').toUpperCase();
    return out;
  });
  const data = { carrier: b.carrier, product: str(b.product), name: str(b.name, 100), zones, prices, surcharges: {}, options, rules, currency: (str(b.currency, 3) || 'EUR').toUpperCase(), active: b.active !== false,
    account_id: b.accountId ? Number(b.accountId) : null, client_id: b.clientId ? Number(b.clientId) : null, valid_from: dateOrNull(b.validFrom), valid_to: dateOrNull(b.validTo), note: str(b.note, 2000) || null };
  const check = freight.checkTable({ ...data, validFrom: data.valid_from, validTo: data.valid_to });
  if (check.errors.length) throw new HttpError(400, check.errors.slice(0, 5).join(' · '));
  if (data.account_id) {
    const acc = q.get('SELECT carrier FROM carrier_accounts WHERE id = ?', data.account_id);
    if (!acc || acc.carrier !== data.carrier) throw new HttpError(400, 'Das gewählte Konto gehört zu einem anderen Frachtführer');
  }
  return { data, warnings: check.warnings };
}

/** Andere aktive Listen mit gleichem Geltungsbereich und überschneidender Gültigkeit */
export function overlaps(t, id = null) {
  const a0 = t.valid_from ?? t.validFrom ?? '0000-00-00', a1 = t.valid_to ?? t.validTo ?? '9999-12-31';
  return listRates().filter(x => x.id !== id && x.active && x.carrier === t.carrier && x.product === t.product
    && (x.accountId ?? null) === (t.account_id ?? t.accountId ?? null) && (x.clientId ?? null) === (t.client_id ?? t.clientId ?? null)
    && (x.validFrom || '0000-00-00') <= a1 && (x.validTo || '9999-12-31') >= a0);
}

export function saveRate(body, user, id = null) {
  const { data, warnings } = rateData(body);
  const stamp = { updated_by: user?.username || null, updated_at: new Date().toISOString().replace('T', ' ').slice(0, 19) };
  if (id) { getRate(id); q.update('rate_tables', id, { ...data, ...stamp }); }
  else id = q.insert('rate_tables', { ...data, ...stamp });
  const ov = data.active ? overlaps(data, id) : [];
  if (ov.length) warnings.push(`Überschneidet sich zeitlich mit „${ov.map(x => x.name).join('“, „')}“ – es gilt die Liste mit dem späteren „gültig ab“`);
  return { ...getRate(id), warnings };
}

/** Liste kopieren, z. B. für die neue Preisrunde: optional Preise um percent % ändern, alte Liste zum Vortag beenden */
export function copyRate(id, { name, validFrom, validTo, percent = 0, surcharges = true, endPrevious = false }, user) {
  const src = getRate(id);
  const t = percent ? freight.scaleTable(src, percent, { surcharges }) : src;
  const copy = saveRate({ ...t, name: name || `${src.name} (Kopie)`, validFrom: validFrom ?? src.validFrom, validTo: validTo ?? null, active: true }, user);
  if (endPrevious && validFrom) {
    const prev = new Date(`${validFrom}T12:00:00Z`); prev.setUTCDate(prev.getUTCDate() - 1);
    const end = prev.toISOString().slice(0, 10);
    if (!src.validTo || src.validTo > end) q.run('UPDATE rate_tables SET valid_to = ?, updated_by = ?, updated_at = datetime(\'now\') WHERE id = ?', end, user?.username || null, id);
  }
  return copy;
}

/** Exportformat (JSON) für Sicherung und Übertragung in eine andere Installation */
export function exportRates(ids) {
  const list = listRates().filter(t => !ids?.length || ids.includes(t.id));
  return { format: 'versandzentrale-preislisten', version: 1, exportedAt: new Date().toISOString(),
    tables: list.map(({ id, createdAt, updatedAt, updatedBy, accountId, clientId, ...t }) => t) };
}

export function importRates(body, user) {
  const tables = Array.isArray(body) ? body : body?.tables;
  if (!Array.isArray(tables) || !tables.length) throw new HttpError(400, 'Keine Preislisten in der Datei (erwartet: Export aus versandzentrale)');
  const out = [];
  tx(() => { for (const t of tables) out.push(saveRate({ ...t, accountId: null, clientId: null, active: t.active !== false }, user)); });
  return { imported: out.length, tables: out.map(t => ({ id: t.id, name: t.name, warnings: t.warnings })) };
}

/** Kosten bereits erzeugter Sendungen mit den aktuellen Preislisten neu berechnen (z. B. nach Nachtrag von Vertragspreisen) */
export function recalcCosts({ from, to, carrier, dryRun = false }) {
  if (!from || !to) throw new HttpError(400, 'Zeitraum fehlt');
  const rows = q.all(`SELECT id, client_id, carrier_account_id, carrier, product, ship_date, consignee, services, cost FROM shipments
                      WHERE status != 'cancelled' AND ship_date BETWEEN :from AND :to AND (:c IS NULL OR carrier = :c) ORDER BY id`, { from, to, c: carrier || null });
  const tables = listRates();
  let changed = 0, before = 0, after = 0, without = 0;
  const upd = [];
  for (const r of rows) {
    const consignee = json(r.consignee, {});
    const parcels = q.all('SELECT weight, length, width, height FROM parcels WHERE shipment_id = ?', r.id);
    const t = freight.pickTable(tables, { carrier: r.carrier, product: r.product, accountId: r.carrier_account_id, clientId: r.client_id, date: r.ship_date });
    const c = t ? calcCost(t, { country: consignee.country, postalCode: consignee.postalCode, parcels, services: json(r.services, {}), shipDate: r.ship_date, consigneeType: consignee.type }) : null;
    before += r.cost || 0; after += c?.total || 0;
    if (!c) without++;
    if ((c?.total ?? null) !== (r.cost ?? null)) { changed++; upd.push([c?.total ?? null, c ? JSON.stringify(c) : null, r.id]); }
  }
  if (!dryRun) tx(() => { for (const u of upd) q.run('UPDATE shipments SET cost = ?, cost_detail = ? WHERE id = ?', ...u); });
  const round = (n) => Math.round(n * 100) / 100;
  return { checked: rows.length, changed, withoutRate: without, before: round(before), after: round(after), difference: round(after - before), dryRun: !!dryRun };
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
