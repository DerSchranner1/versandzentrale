// VORLAGE für einen neuen Frachtführer (wird nicht geladen).
// 1. Kopieren nach server/carriers/<id>/index.js
// 2. In server/carriers/index.js importieren und in CARRIERS eintragen
// 3. Tests mit nachgebauter Schnittstelle ergänzen (siehe test/carriers.test.js)
// Ausführlich: docs/FRACHTFUEHRER.md
import { carrierFetch, CarrierError } from '../http.js';
import { cut } from '../../../shared/address.js';

export const PRODUCTS = [
  // zone: 'domestic' (nur DE), 'international' (nur Ausland), 'europe', 'all'
  { code: 'STANDARD', name: 'Musterpaket', maxWeight: 31.5, zone: 'all' },
];

export const SERVICES = [
  // type: flag | text | date | select | amount | group (mit fields)
  { code: 'signature', label: 'Unterschrift', type: 'flag', products: ['STANDARD'] },
];

export const ACCOUNT_FIELDS = [
  { key: 'endpoint', label: 'API-URL', type: 'text', required: ['sandbox', 'production'] },
  { key: 'apiKey', label: 'API-Schlüssel', type: 'password', secret: true, required: ['sandbox', 'production'] },
];

function cfg(account) { return { ...(account.config || {}), ...(account.secrets || {}) }; }

export function validate(s /* normalisierte Sendung */, account) {
  const errors = [], warnings = [];
  for (const [i, p] of s.parcels.entries()) if (p.weight > 31.5) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: max. 31,5 kg` });
  return { errors, warnings };
}

export function buildRequest(s, account, labelSpec) {
  return {
    reference: s.reference,
    receiver: { name: cut(s.consignee.name1, 35), street: s.consignee.street, number: s.consignee.houseNo, zip: s.consignee.postalCode, city: s.consignee.city, country: s.consignee.country },
    parcels: s.parcels.map(p => ({ weightKg: p.weight })),
    labelFormat: labelSpec?.type === 'ZPL' ? 'ZPL' : 'PDF',
  };
}

/** Muss { parcels: [{ trackingNumber }], documents: [{ kind, format, data: Buffer, parcelIndex }] } liefern */
export async function createShipment(ctx, s, { labelSpec }) {
  const k = cfg(ctx.account);
  const r = await carrierFetch(ctx, 'createShipment', { method: 'POST', url: `${k.endpoint}/shipments`, headers: { Authorization: `Bearer ${k.apiKey}` }, json: buildRequest(s, ctx.account, labelSpec) });
  if (!r.ok) throw new CarrierError(`Muster: ${r.json?.message || r.status}`, { status: r.status });
  return {
    parcels: r.json.parcels.map(p => ({ trackingNumber: p.trackingNumber })),
    documents: r.json.parcels.map((p, i) => ({ kind: 'label', format: labelSpec?.type === 'ZPL' ? 'ZPL' : 'PDF', data: Buffer.from(p.label, 'base64'), parcelIndex: i })),
    warnings: [],
  };
}

export async function cancelShipment(ctx, shipment) { return { ok: true }; }
export async function reprint(ctx, shipment, { labelSpec }) { throw new CarrierError('Nachdruck beim Frachtführer nicht unterstützt'); }
export async function closeDay(ctx, shipments, { date }) { return { ok: true, results: shipments.map(s => ({ trackingNumber: s.trackingNumbers[0], ok: true })), documents: [], message: 'Keine Tagesabschluss-Meldung nötig' }; }
export async function testConnection(ctx) { return { ok: true, message: 'OK' }; }

export default {
  id: 'muster', name: 'Musterpaketdienst', color: '#444444',
  products: PRODUCTS, services: SERVICES, accountFields: ACCOUNT_FIELDS,
  consigneeTypes: ['address'], supportsMultiParcel: true, customsFields: null,
  productAllowed: () => true, defaultProduct: () => 'STANDARD',
  trackingUrl: (n) => `https://example.com/tracking/${encodeURIComponent(n)}`,
  validate, createShipment, cancelShipment, reprint, closeDay, testConnection, buildRequest,
};
