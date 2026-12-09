// Frachtkostenrechnung (rein rechnerisch, ohne Datenbank) – genutzt vom Server und von der Oberfläche
//
// Preisliste (rate table):
//   zones    [{ name, countries: 'DE AT' | '*', postalCodes?: '01-19 80' }]          – erste passende Zone gewinnt
//   prices   [{ zone, maxWeight, price, perKg? }]                                     – Gewichtsstaffel je Zone;
//            perKg = Aufpreis je angefangenem kg über der vorigen Stufe („bis 31,5 kg: 9,90 € + 0,40 €/kg ab 10 kg“)
//   options  { roundUp, volumetricDivisor, minWeight, minPrice, fuelPercent }         – Abrechnungsgewicht, Mindestpreis, Kraftstoff
//   rules    [{ label, calc, amount, min, max, when, value, value2, vMin, vMax, countries, fuel }] – Zuschläge
//   accountId/clientId/validFrom/validTo – für welches Konto/welchen Mandanten und wann die Liste gilt

/** Berechnungsarten eines Zuschlags */
export const RULE_CALCS = [
  ['shipment', '€ je Sendung'], ['parcel', '€ je Packstück'], ['kg', '€ je kg'],
  ['pctFreight', '% der Fracht'], ['pctValue', '% vom Wert (Nachnahme/Versicherung)'],
];
/** Bedingungen eines Zuschlags; parcel = wird je Packstück geprüft */
export const RULE_WHENS = [
  { id: 'always', label: 'immer' },
  { id: 'service', label: 'bei Service', value: 'service' },
  { id: 'zone', label: 'in Zone(n)', value: 'zones' },
  { id: 'country', label: 'in Land/Ländern', value: 'text', hint: 'ISO-Codes, z. B. CH NO GB' },
  { id: 'postal', label: 'bei PLZ', value: 'text', hint: 'Präfixe oder Bereiche, z. B. 18565 25849 26465-26486' },
  { id: 'consignee', label: 'Empfängerart', value: 'consignee' },
  { id: 'girth', label: 'Gurtmaß über … cm', value: 'number', parcel: true },
  { id: 'length', label: 'längste Seite über … cm', value: 'number', parcel: true },
  { id: 'weight', label: 'Packstück schwerer als … kg', value: 'number', parcel: true },
  { id: 'season', label: 'im Zeitraum (MM-TT bis MM-TT)', value: 'range' },
];
export const CONSIGNEE_TYPES = [['address', 'Hausadresse'], ['locker', 'Packstation'], ['postoffice', 'Postfiliale'], ['parcelshop', 'PaketShop']];

const r2 = (n) => Math.round(n * 100) / 100;
const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
/** Zonenliste einer Regel: Array oder Text mit ; bzw. , getrennt */
export const zoneList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[;,]/)).map(x => String(x).trim()).filter(Boolean);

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

const countryList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map(c => c.trim().toUpperCase()).filter(Boolean);

export function zoneFor(table, country, postalCode) {
  for (const z of table.zones || []) {
    const list = countryList(z.countries);
    if (!(list.includes(country) || list.includes('*'))) continue;
    if (z.postalCodes && !postalMatch(z.postalCodes, postalCode)) continue;
    return z.name;
  }
  return null;
}

/** Kraftstoffzuschlag: Monatswert aus der Liste [{ from: 'JJJJ-MM', percent }], sonst Wert der Preisliste */
export function fuelPercent(list = [], date, fallback) {
  const month = String(date || new Date().toISOString()).slice(0, 7);
  const hit = (list || []).filter(x => x.from <= month).sort((a, b) => b.from.localeCompare(a.from))[0];
  return hit ? Number(hit.percent) : Number(fallback || 0);
}

/**
 * Preisliste in die aktuelle Form bringen. Ältere Listen hatten feste Zuschlagsfelder (surcharges.*),
 * die hier in Regeln umgewandelt werden – gerechnet wird damit wie vorher.
 */
export function normalizeTable(t) {
  const sc = t.surcharges || {};
  const options = { ...t.options };
  if (options.minPrice == null && sc.minPrice) options.minPrice = Number(sc.minPrice);
  if (options.fuelPercent == null && sc.dieselPercent) options.fuelPercent = Number(sc.dieselPercent);
  let rules = Array.isArray(t.rules) ? t.rules : null;
  if (!rules) {
    rules = [];
    if (sc.oversizeGirth) rules.push({ label: 'Sperrgut', calc: 'parcel', amount: Number(sc.oversizeFee || 0), when: 'girth', value: Number(sc.oversizeGirth) });
    if (sc.shipmentFee) rules.push({ label: 'Grundgebühr je Sendung', calc: 'shipment', amount: Number(sc.shipmentFee), when: 'always' });
    for (const [code, fee] of Object.entries(sc.services || {})) rules.push({ label: '', calc: sc.servicePerParcel ? 'parcel' : 'shipment', amount: Number(fee), when: 'service', value: code });
    if (sc.islandPostalCodes) rules.push({ label: 'Inselzuschlag', calc: 'shipment', amount: Number(sc.islandFee || 0), when: 'postal', value: sc.islandPostalCodes });
    if (sc.tollPerParcel) rules.push({ label: 'Maut', calc: 'parcel', amount: Number(sc.tollPerParcel), when: 'always' });
    if (sc.peakPerParcel && sc.peakFrom && sc.peakTo) rules.push({ label: 'Saisonzuschlag', calc: 'parcel', amount: Number(sc.peakPerParcel), when: 'season', value: sc.peakFrom, value2: sc.peakTo });
  }
  return { ...t, zones: t.zones || [], prices: t.prices || [], options, rules: rules.map(r => ({ calc: 'shipment', when: 'always', fuel: true, ...r })) };
}

/** Abrechnungsgewicht eines Packstücks: max(tatsächlich, Volumengewicht, Mindestgewicht), aufgerundet */
export function billableWeight(p, options = {}) {
  let w = num(p.weight);
  const div = num(options.volumetricDivisor);
  if (div > 0 && num(p.length) && num(p.width) && num(p.height)) w = Math.max(w, num(p.length) * num(p.width) * num(p.height) / div);
  if (num(options.minWeight) > 0) w = Math.max(w, num(options.minWeight));
  const step = num(options.roundUp);
  if (step > 0) w = Math.ceil(w / step - 1e-9) * step;
  return Math.round(w * 1000) / 1000;
}

/** Wert eines Services (Nachnahmebetrag, Versicherungswert); true/Objekt ohne Betrag = 0 */
export function serviceValue(v) {
  if (v == null || v === false) return 0;
  if (typeof v === 'object') return num(v.amount ?? v.value ?? v.insuredValue ?? 0);
  if (v === true) return 0;
  return num(v);
}

const girthOf = (p) => { const d = [num(p.length), num(p.width), num(p.height)].sort((a, b) => b - a); return d[0] + 2 * (d[1] + d[2]); };
const longestOf = (p) => Math.max(num(p.length), num(p.width), num(p.height));

function inSeason(from, to, shipDate) {
  if (!from || !to) return false;
  const md = String(shipDate || new Date().toISOString()).slice(5, 10);
  return from <= to ? md >= from && md <= to : md >= from || md <= to;
}

/**
 * Frachtkosten mit Aufschlüsselung. null = nach dieser Liste nicht möglich (Zone/Gewicht nicht abgedeckt).
 * input: { country, postalCode, parcels[{weight,length,width,height,count}], services, shipDate, consigneeType }
 * @returns {{ total:number, zone:string, lines:{label:string, amount:number, kind:string}[], currency:string, table:string }}
 */
export function calcCost(table, input, fuelList = [], { serviceLabel } = {}) {
  const t = normalizeTable(table);
  const { country: c0, postalCode, services = {}, shipDate, consigneeType } = input;
  const country = String(c0 || 'DE').toUpperCase();
  const zone = zoneFor(t, country, postalCode);
  if (!zone) return null;
  const parcels = (input.parcels?.length ? input.parcels : [{}]).flatMap(p => Array.from({ length: Math.max(1, Math.min(150, Math.round(num(p.count) || 1))) }, () => p));
  const rows = t.prices.filter(r => r.zone === zone).sort((a, b) => a.maxWeight - b.maxWeight);
  const lines = [];
  const per = [];
  for (const [i, p] of parcels.entries()) {
    const w = billableWeight(p, t.options);
    const idx = rows.findIndex(r => w <= Number(r.maxWeight) + 1e-9);
    if (idx < 0) return null;
    const row = rows[idx];
    let price = num(row.price);
    if (num(row.perKg)) price += num(row.perKg) * Math.max(0, Math.ceil(w - (idx > 0 ? Number(rows[idx - 1].maxWeight) : 0) - 1e-9));
    const actual = num(p.weight);
    const wTxt = String(w).replace('.', ',');
    const note = Math.abs(w - actual) > 0.0005 ? `, abgerechnet ${wTxt} kg` : '';
    lines.push({ label: `Packstück ${i + 1} (${zone}, bis ${String(row.maxWeight).replace('.', ',')} kg${note})`, amount: r2(price), kind: 'freight' });
    per.push({ p, w, freight: r2(price) });
  }
  const freight = r2(per.reduce((a, x) => a + x.freight, 0));
  const totalW = per.reduce((a, x) => a + x.w, 0);
  let fuelBase = freight;
  let sum = freight;
  for (const rule of t.rules) {
    const cs = countryList(rule.countries);
    if (cs.length && !cs.includes(country)) continue;
    const def = RULE_WHENS.find(x => x.id === rule.when) || RULE_WHENS[0];
    let hit = per;
    let svcVal = 0;
    if (def.parcel) {
      const lim = num(rule.value);
      hit = per.filter(x => rule.when === 'girth' ? (num(x.p.length) && num(x.p.width) && num(x.p.height) && girthOf(x.p) > lim)
        : rule.when === 'length' ? longestOf(x.p) > lim : num(x.p.weight) > lim);
      if (!hit.length) continue;
    } else {
      let ok = true;
      switch (rule.when) {
        case 'service': {
          const v = services[rule.value];
          ok = !!v;
          svcVal = serviceValue(v);
          if (ok && rule.vMin != null && rule.vMin !== '' && !(svcVal > num(rule.vMin))) ok = false;
          if (ok && rule.vMax != null && rule.vMax !== '' && !(svcVal <= num(rule.vMax))) ok = false;
          break;
        }
        case 'zone': ok = zoneList(rule.value).includes(zone); break;
        case 'country': ok = countryList(rule.value).includes(country); break;
        case 'postal': ok = !!postalCode && postalMatch(rule.value, postalCode); break;
        case 'consignee': ok = (consigneeType || 'address') === (rule.value || 'address'); break;
        case 'season': ok = inSeason(rule.value, rule.value2, shipDate); break;
        default: ok = true;
      }
      if (!ok) continue;
    }
    const a = num(rule.amount);
    let amount;
    switch (rule.calc) {
      case 'parcel': amount = a * hit.length; break;
      case 'kg': amount = a * (def.parcel ? hit.reduce((s, x) => s + x.w, 0) : totalW); break;
      case 'pctFreight': amount = a / 100 * (def.parcel ? hit.reduce((s, x) => s + x.freight, 0) : freight); break;
      case 'pctValue': amount = a / 100 * svcVal; break;
      default: amount = a;
    }
    if (rule.min !== undefined && rule.min !== null && rule.min !== '' && amount < num(rule.min)) amount = num(rule.min);
    if (rule.max !== undefined && rule.max !== null && rule.max !== '' && num(rule.max) > 0 && amount > num(rule.max)) amount = num(rule.max);
    amount = r2(amount);
    if (!amount) continue;
    const name = rule.label || (rule.when === 'service' ? (serviceLabel?.(rule.value) || `Service ${rule.value}`) : 'Zuschlag');
    lines.push({ label: def.parcel && rule.calc === 'parcel' && hit.length > 1 ? `${name} (${hit.length}×)` : name, amount, kind: 'surcharge' });
    sum += amount;
    if (rule.fuel !== false) fuelBase += amount;
  }
  const minPrice = num(t.options.minPrice);
  if (minPrice && sum < minPrice) {
    const fill = r2(minPrice - sum);
    lines.push({ label: 'Auffüllung Mindestpreis', amount: fill, kind: 'min' });
    sum += fill; fuelBase += fill;
  }
  const fuel = fuelPercent(fuelList, shipDate, t.options.fuelPercent);
  if (fuel) { const f = r2(fuelBase * fuel / 100); lines.push({ label: `Kraftstoffzuschlag ${String(fuel).replace('.', ',')} %`, amount: f, kind: 'fuel' }); sum += f; }
  return { total: r2(sum), zone, lines, currency: t.currency || 'EUR', table: t.name, tableId: t.id ?? null, billableWeight: Math.round(totalW * 1000) / 1000 };
}

/** Status einer Preisliste an einem Tag: active | future | expired | inactive */
export function tableState(t, date) {
  if (!t.active) return 'inactive';
  const d = String(date || new Date().toISOString()).slice(0, 10);
  if (t.validFrom && t.validFrom > d) return 'future';
  if (t.validTo && t.validTo < d) return 'expired';
  return 'active';
}

/**
 * Passende Preisliste: aktiv, gleicher Frachtführer/Produkt, gültig am Versanddatum.
 * Vorrang: eigene Liste des Kontos vor der des Mandanten vor der allgemeinen; bei Gleichstand die zuletzt gültig gewordene.
 */
export function pickTable(tables, { carrier, product, accountId, clientId, date }) {
  const d = String(date || new Date().toISOString()).slice(0, 10);
  const spec = (t) => (t.accountId ? 2 : 0) + (t.clientId ? 1 : 0);
  return tables.filter(t => t.carrier === carrier && t.product === product && tableState(t, d) === 'active'
      && (!t.accountId || t.accountId === accountId) && (!t.clientId || t.clientId === clientId))
    .sort((a, b) => spec(b) - spec(a) || String(b.validFrom || '').localeCompare(String(a.validFrom || '')) || (b.id || 0) - (a.id || 0))[0] || null;
}

/** Prüfung vor dem Speichern: Liste der Fehler (leer = ok) und Hinweise */
export function checkTable(table) {
  const t = normalizeTable(table);
  const errors = [], warnings = [];
  const names = t.zones.map(z => z.name);
  if (!t.zones.length) errors.push('Mindestens eine Zone anlegen');
  names.forEach((n, i) => { if (!n) errors.push(`Zone ${i + 1} hat keinen Namen`); else if (names.indexOf(n) !== i) errors.push(`Zone „${n}“ gibt es doppelt`); });
  t.zones.forEach(z => { if (!countryList(z.countries).length) errors.push(`Zone „${z.name}“: Länder fehlen (ISO-Codes oder * für alle übrigen)`); });
  for (const z of new Set(names)) {
    const rows = t.prices.filter(p => p.zone === z);
    if (!rows.length) warnings.push(`Zone „${z}“ hat keine Preise – Sendungen dorthin werden nicht berechnet`);
    const ws = rows.map(r => Number(r.maxWeight));
    if (new Set(ws).size !== ws.length) errors.push(`Zone „${z}“: Gewichtsstufe doppelt`);
  }
  t.prices.forEach(p => { if (!names.includes(p.zone)) errors.push(`Preis für unbekannte Zone „${p.zone}“`); if (!(Number(p.maxWeight) > 0)) errors.push('Gewichtsstufe muss größer 0 sein'); if (num(p.price) < 0) errors.push('Negativer Preis'); });
  if (t.validFrom && t.validTo && t.validFrom > t.validTo) errors.push('„Gültig ab“ liegt nach „gültig bis“');
  t.rules.forEach((r, i) => {
    const def = RULE_WHENS.find(x => x.id === r.when);
    if (!def) errors.push(`Zuschlag ${i + 1}: unbekannte Bedingung`);
    else if (def.value && def.value !== 'range' && (r.value === undefined || r.value === '' || (def.value === 'zones' && !zoneList(r.value).length))) errors.push(`Zuschlag ${i + 1} (${r.label || def.label}): Wert für „${def.label}“ fehlt`);
    if (r.when === 'season' && !(/^\d\d-\d\d$/.test(r.value || '') && /^\d\d-\d\d$/.test(r.value2 || ''))) errors.push(`Zuschlag ${i + 1}: Zeitraum als MM-TT angeben, z. B. 11-15 bis 01-10`);
    if (r.calc === 'pctValue' && r.when !== 'service') warnings.push(`Zuschlag ${i + 1}: „% vom Wert“ wirkt nur zusammen mit einem Service (Nachnahme/Versicherung)`);
  });
  return { errors, warnings };
}

/** Preise einer Liste um percent % ändern (z. B. Preiserhöhung zum Jahreswechsel); Prozent-Zuschläge bleiben */
export function scaleTable(table, percent, { surcharges = true, step = 0.01 } = {}) {
  const t = normalizeTable(JSON.parse(JSON.stringify(table)));
  const f = 1 + num(percent) / 100;
  const rnd = (v) => Math.round(Math.round(v * f / step) * step * 100) / 100;
  t.prices = t.prices.map(p => ({ ...p, price: rnd(num(p.price)), ...(num(p.perKg) ? { perKg: rnd(num(p.perKg)) } : {}) }));
  if (surcharges) {
    t.rules = t.rules.map(r => ['pctFreight', 'pctValue'].includes(r.calc) ? r
      : { ...r, amount: rnd(num(r.amount)), ...(r.min ? { min: rnd(num(r.min)) } : {}), ...(r.max ? { max: rnd(num(r.max)) } : {}) });
    if (t.options.minPrice) t.options = { ...t.options, minPrice: rnd(num(t.options.minPrice)) };
  }
  return t;
}

// --- Preismatrix als Text (aus Excel einfügen / nach Excel kopieren) ---------------------

const parseAmount = (s) => {
  let v = String(s ?? '').replace(/[€\s]|EUR|kg/gi, '').replace(/^(bis|<=|≤)/i, '');
  if (v === '' || v === '-' || v === '–') return null;
  if (/,\d+$/.test(v)) v = v.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) v = v.replace(/,/g, '');
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Tabelle aus Excel/CSV: erste Zeile „bis kg | DE | Zone 1 | …“ (optional Spalten „Zone 1 je kg“),
 * jede weitere Zeile ein Gewicht und die Preise je Zone. Trennzeichen Tab oder Semikolon.
 */
export function parseMatrix(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return { zones: [], prices: [], errors: ['Mindestens Kopfzeile und eine Preiszeile einfügen'] };
  const delim = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
  const head = lines[0].split(delim).map(s => s.trim().replace(/^"|"$/g, ''));
  const cols = head.slice(1).map((hd, i) => {
    const m = hd.match(/^(.*?)\s*(?:je\s*kg|\/\s*kg|pro\s*kg|€\/kg)$/i);
    return m ? { zone: m[1].trim(), perKg: true, i: i + 1 } : { zone: hd, perKg: false, i: i + 1 };
  }).filter(c => c.zone);
  const zones = [...new Set(cols.map(c => c.zone))];
  const prices = [], errors = [];
  lines.slice(1).forEach((line, n) => {
    const cells = line.split(delim).map(s => s.trim().replace(/^"|"$/g, ''));
    const w = parseAmount(cells[0]);
    if (w == null) return;
    if (!(w > 0)) { errors.push(`Zeile ${n + 2}: Gewicht „${cells[0]}“ nicht lesbar`); return; }
    for (const c of cols) {
      const v = parseAmount(cells[c.i]);
      if (v == null) continue;
      if (!Number.isFinite(v)) { errors.push(`Zeile ${n + 2}, ${head[c.i]}: „${cells[c.i]}“ ist keine Zahl`); continue; }
      let row = prices.find(p => p.zone === c.zone && p.maxWeight === w);
      if (!row) { row = { zone: c.zone, maxWeight: w, price: 0 }; prices.push(row); }
      if (c.perKg) row.perKg = v; else row.price = v;
    }
  });
  return { zones, prices, errors };
}

/** Preismatrix als Tab-getrennter Text (Excel-tauglich, Dezimalkomma) */
export function formatMatrix(table) {
  const t = normalizeTable(table);
  const zones = t.zones.map(z => z.name);
  const withKg = zones.filter(z => t.prices.some(p => p.zone === z && num(p.perKg)));
  const ws = [...new Set(t.prices.map(p => Number(p.maxWeight)))].sort((a, b) => a - b);
  const de = (n) => n == null ? '' : String(n).replace('.', ',');
  const head = ['bis kg', ...zones, ...withKg.map(z => `${z} je kg`)];
  const rows = ws.map(w => [de(w), ...zones.map(z => de(t.prices.find(p => p.zone === z && Number(p.maxWeight) === w)?.price)),
    ...withKg.map(z => de(t.prices.find(p => p.zone === z && Number(p.maxWeight) === w)?.perKg))]);
  return [head, ...rows].map(r => r.join('\t')).join('\n');
}
