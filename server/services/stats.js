// Statistiken für das Dashboard
import { q } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { today } from '../util.js';

export function stats({ from, to, clientId } = {}, user) {
  to = to || today();
  from = from || new Date(Date.now() - 29 * 86400_000).toLocaleDateString('sv-SE');
  const p = { from, to, client: user?.clientId || (clientId ? Number(clientId) : null) };
  const base = `FROM shipments WHERE ship_date BETWEEN :from AND :to AND (:client IS NULL OR client_id = :client)`;
  const live = `${base} AND status != 'cancelled'`;
  const totals = q.get(`SELECT COUNT(*) AS shipments, COALESCE(SUM(parcel_count),0) AS parcels, COALESCE(SUM(total_weight),0) AS weight,
                               COALESCE(SUM(cost),0) AS cost, COALESCE(AVG(total_weight),0) AS avgWeight, COALESCE(AVG(parcel_count),0) AS avgParcels,
                               SUM(CASE WHEN mode = 'simulation' THEN 1 ELSE 0 END) AS simulated ${live}`, p);
  totals.cancelled = q.get(`SELECT COUNT(*) AS n ${base} AND status = 'cancelled'`, p).n;
  const name = (c) => { try { return getCarrier(c).name; } catch { return c; } };
  const byDay = q.all(`SELECT ship_date AS day, carrier, COUNT(*) AS n, SUM(parcel_count) AS parcels ${live} GROUP BY ship_date, carrier ORDER BY ship_date`, p);
  const byProduct = q.all(`SELECT carrier, product, COUNT(*) AS n, SUM(parcel_count) AS parcels, SUM(total_weight) AS weight, SUM(cost) AS cost ${live} GROUP BY carrier, product ORDER BY n DESC`, p)
    .map(r => ({ ...r, carrierName: name(r.carrier), productName: (() => { try { return getCarrier(r.carrier).products.find(x => x.code === r.product)?.name || r.product; } catch { return r.product; } })() }));
  const byCountry = q.all(`SELECT country, COUNT(*) AS n, SUM(parcel_count) AS parcels ${live} GROUP BY country ORDER BY n DESC LIMIT 15`, p);
  const byPostalRegion = q.all(`SELECT substr(postal_code,1,1) AS region, COUNT(*) AS n ${live} AND country = 'DE' GROUP BY region ORDER BY region`, p);
  const weightBands = q.all(`SELECT CASE WHEN w <= 1 THEN '≤ 1 kg' WHEN w <= 2 THEN '1–2 kg' WHEN w <= 5 THEN '2–5 kg' WHEN w <= 10 THEN '5–10 kg' WHEN w <= 20 THEN '10–20 kg' ELSE '> 20 kg' END AS band,
                                    MIN(w) AS sortkey, COUNT(*) AS n
                             FROM (SELECT p.weight AS w FROM parcels p JOIN shipments s ON s.id = p.shipment_id
                                   WHERE s.ship_date BETWEEN :from AND :to AND (:client IS NULL OR s.client_id = :client) AND s.status != 'cancelled')
                             GROUP BY band ORDER BY sortkey`, p);
  const byHour = q.all(`SELECT CAST(strftime('%H', created_at, 'localtime') AS INTEGER) AS hour, COUNT(*) AS n ${live} GROUP BY hour ORDER BY hour`, p);
  const byUser = q.all(`SELECT COALESCE(created_by, '–') AS user, COUNT(*) AS n, SUM(parcel_count) AS parcels ${live} GROUP BY created_by ORDER BY n DESC LIMIT 10`, p);
  const bySource = q.all(`SELECT source, COUNT(*) AS n ${live} GROUP BY source ORDER BY n DESC`, p);
  const services = {};
  for (const r of q.all(`SELECT carrier, services ${live}`, p)) {
    for (const k of Object.keys(JSON.parse(r.services || '{}'))) {
      const def = getCarrier(r.carrier).services.find(s => s.code === k);
      const key = `${name(r.carrier)}: ${def?.label?.replace(/\s*\(.*\)$/, '') || k}`;
      services[key] = (services[key] || 0) + 1;
    }
  }
  const api = q.all(`SELECT carrier, COUNT(*) AS calls, SUM(CASE WHEN status >= 400 OR error IS NOT NULL THEN 1 ELSE 0 END) AS errors, CAST(AVG(duration_ms) AS INTEGER) AS avgMs
                     FROM comm_log WHERE date(ts) BETWEEN :from AND :to GROUP BY carrier`, { from, to });
  return {
    from, to, totals, byDay, byProduct, byCountry, byPostalRegion, weightBands, byHour, byUser, bySource,
    services: Object.entries(services).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, 12),
    api: api.map(a => ({ ...a, carrierName: name(a.carrier) })),
  };
}
