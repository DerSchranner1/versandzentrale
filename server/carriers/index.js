// Frachtführer-Registry. Neue Frachtführer: Ordner anlegen (siehe docs/FRACHTFUEHRER.md) und hier eintragen.
import dhl from './dhl/index.js';
import gls from './gls/index.js';
import dpd from './dpd/index.js';
import { sampleLabelPdf, sampleLabelZpl } from '../docs/sample-label.js';
import { q, tx } from '../db.js';

const CARRIERS = [dhl, gls, dpd];

/** Einstellungen, die jedes Frachtführer-Konto hat */
export const COMMON_ACCOUNT_FIELDS = [
  { key: 'queueOnFailure', label: 'Notbetrieb: bei Ausfall der Schnittstelle Sendungen puffern und automatisch nachsenden', type: 'checkbox', default: false, group: 'Notbetrieb',
    help: 'Bei Zeitüberschreitung/Serverfehler wird die Sendung als „wartet“ gespeichert; das Etikett druckt automatisch, sobald der Frachtführer wieder antwortet.' },
];
for (const c of CARRIERS) c.accountFields = [...c.accountFields, ...COMMON_ACCOUNT_FIELDS];
const byId = new Map(CARRIERS.map(c => [c.id, c]));

export function getCarrier(id) {
  const c = byId.get(id);
  if (!c) throw new Error(`Unbekannter Frachtführer: ${id}`);
  return c;
}

export function allCarriers() { return CARRIERS; }

/** Metadaten für Oberfläche und API (ohne Funktionen) */
export function carrierInfo() {
  return CARRIERS.map(c => ({
    id: c.id, name: c.name, color: c.color,
    products: c.products, services: c.services,
    accountFields: c.accountFields.map(({ key, label, type, options, default: def, help, required, pattern, placeholder, group, secret, when }) => ({ key, label, type, options, default: def, help, required, pattern, placeholder, group, secret: !!secret, when })),
    transfer: c.accountFields.some(f => f.key === 'transferMode'),
    consigneeTypes: c.consigneeTypes, customsFields: c.customsFields,
  }));
}

// ---------------------------------------------------------------------------
// Simulationsmodus: gleiche Abläufe, aber ohne Frachtführer-Aufruf
// ---------------------------------------------------------------------------
function simNumber(carrierId) {
  return tx(() => {
    const r = q.get("SELECT value FROM settings WHERE key = 'sim_counter'");
    const n = (r ? Number(JSON.parse(r.value)) : 0) + 1;
    q.run("INSERT INTO settings (key, value) VALUES ('sim_counter', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(n));
    const d = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    return `SIM${carrierId.slice(0, 1).toUpperCase()}${d}${String(n).padStart(6, '0')}`;
  });
}

function serviceLabels(carrier, services) {
  return Object.keys(services || {}).map(code => {
    const def = carrier.services.find(s => s.code === code);
    const v = services[code];
    let label = def?.label?.replace(/\s*\(.*\)$/, '') || code;
    if (def?.type === 'select' && v) label += ` ${(def.options.find(o => o[0] === v) || [, v])[1]}`;
    return label;
  });
}

const simulator = {
  async createShipment(ctx, s, { labelSpec, trackingNumbers } = {}) {
    const carrier = getCarrier(ctx.carrier);
    const prod = carrier.products.find(p => p.code === s.product);
    const parcels = [], documents = [];
    const size = labelSpec?.size || { w: 103, h: 150 };
    s.parcels.forEach((pc, i) => {
      const tn = trackingNumbers?.[i] || simNumber(carrier.id);
      parcels.push({ trackingNumber: tn, routingCode: 'SIM' });
      const p = {
        carrierName: carrier.name, productName: prod?.name || s.product, trackingNumber: tn,
        shipper: s.coverAddress || s.shipper, consignee: s.consignee, weight: pc.weight,
        parcelNo: i + 1, parcelCount: s.parcels.length, reference: s.reference,
        services: serviceLabels(carrier, s.services), shipDate: s.shipDate,
      };
      documents.push(labelSpec?.type === 'ZPL'
        ? { kind: 'label', format: 'ZPL', data: sampleLabelZpl(p, labelSpec.dpi, size), parcelIndex: i }
        : { kind: 'label', format: 'PDF', data: sampleLabelPdf(p, size), parcelIndex: i });
    });
    let returnTrackingNumber;
    if (s.services?.dhlRetoure || s.services?.shopreturn) {
      returnTrackingNumber = simNumber(carrier.id);
      const p = { carrierName: `${carrier.name} Retoure`, productName: 'Retourenetikett', trackingNumber: returnTrackingNumber, shipper: s.consignee, consignee: s.returnAddress || s.shipper, weight: s.parcels[0].weight, parcelNo: 1, parcelCount: 1, reference: s.reference, services: [], shipDate: s.shipDate };
      documents.push(labelSpec?.type === 'ZPL'
        ? { kind: 'return_label', format: 'ZPL', data: sampleLabelZpl(p, labelSpec.dpi, size), parcelIndex: 0 }
        : { kind: 'return_label', format: 'PDF', data: sampleLabelPdf(p, size), parcelIndex: 0 });
    }
    return { parcels, documents, returnTrackingNumber, warnings: [{ message: 'Simulationsmodus: Es wurde nichts an den Frachtführer übertragen.', level: 'warning' }], carrierData: { simulated: true } };
  },
  async cancelShipment() { return { ok: true }; },
  async reprint() { return null; },
  async closeDay(ctx, shipments) {
    return { ok: true, results: shipments.map(s => ({ trackingNumber: s.trackingNumbers[0], ok: true })), documents: [], message: `Simulation: ${shipments.length} Sendung(en) abgeschlossen` };
  },
  async testConnection() { return { ok: true, message: 'Simulationsmodus – es wird keine Verbindung aufgebaut' }; },
};

/** Führt eine Frachtführer-Operation aus (im Simulationsmodus über den Simulator) */
export function impl(account) {
  const c = getCarrier(account.carrier);
  return account.mode === 'simulation' && !localLabels(account) ? simulator : c;
}

/** Frachtführer-Konto erzeugt Etiketten selbst (offline) – dann auch im Simulationsmodus echte Testetiketten */
export function localLabels(account) {
  return !!getCarrier(account.carrier).localLabels?.(account);
}
