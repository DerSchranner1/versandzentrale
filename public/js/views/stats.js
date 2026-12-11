// Statistik: Sendungsaufkommen, Frachtführer, Ziele, Gewichte, Kosten
import { h, clear, toast, nf, kg, eur, today } from '../dom.js';
import { get, qs } from '../api.js';
import { state } from '../state.js';
import { countryName } from '/shared/countries.js';
import { columnChart, barList, chartPanel, simpleTable } from '../charts.js';

const DAY = 86400_000;
const BANDS = ['≤ 1 kg', '1–2 kg', '2–5 kg', '5–10 kg', '10–20 kg', '> 20 kg'];
const dfmt = (d) => d.toLocaleDateString('sv-SE');

export async function render(root) {
  let from = dfmt(new Date(Date.now() - 29 * DAY)), to = today();
  const out = h('div.stack');
  const presets = [['Heute', 0], ['7 Tage', 6], ['30 Tage', 29], ['90 Tage', 89], ['Jahr', 364]];
  const fromIn = h('input', { type: 'date', value: from, style: { width: '140px' }, onchange: (e) => { from = e.target.value; load(); } });
  const toIn = h('input', { type: 'date', value: to, style: { width: '140px' }, onchange: (e) => { to = e.target.value; load(); } });
  const seg = h('div.seg', presets.map(([l, d]) => h(`button${d === 29 ? '.on' : ''}`, { onclick: (e) => {
    from = dfmt(new Date(Date.now() - d * DAY)); to = today(); fromIn.value = from; toIn.value = to;
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.target)); load();
  } }, l)));

  async function load() {
    let d, tt = [];
    try {
      [d, tt] = await Promise.all([get(`/stats${qs({ from, to, clientId: state.meta.clients.length > 1 ? state.clientId : '' })}`), get(`/tracking/transit-times${qs({ from, to })}`).catch(() => [])]);
    } catch (e) { toast(e.message, 'err'); return; }
    const carName = (id) => state.meta.carriers.find(c => c.id === id)?.name || id;
    const prodName = (c, p) => state.meta.carriers.find(x => x.id === c)?.products.find(x => x.code === p)?.name || p;
    const t = d.totals;
    // Tage lückenlos
    const days = [];
    for (let x = new Date(from + 'T12:00:00'); dfmt(x) <= to; x = new Date(x.getTime() + DAY)) days.push(dfmt(x));
    const carriers = state.meta.carriers;
    const series = carriers.map((c, i) => ({ name: c.name, slot: i, values: days.map(day => d.byDay.find(r => r.day === day && r.carrier === c.id)?.n || 0) })).filter(sr => sr.values.some(v => v));
    const dayLabels = days.map(x => new Date(x + 'T12:00:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }));
    const tile = (l, v, sub) => h('div.tile', h('div.l', l), h('div.v', v), sub ? h('div.s', sub) : null);
    const hours = Array.from({ length: 24 }, (_, i) => i).filter(i => i >= 5 && i <= 22);
    clear(out,
      h('div.tiles',
        tile('Sendungen', nf(t.shipments, 0), t.simulated ? `davon ${nf(t.simulated, 0)} Simulation` : null),
        tile('Packstücke', nf(t.parcels, 0), `Ø ${nf(t.avgParcels, 2)} je Sendung`),
        tile('Gesamtgewicht', kg(Math.round(t.weight)), `Ø ${kg(Math.round(t.avgWeight * 100) / 100)} je Sendung`),
        tile('Frachtkosten (kalk.)', eur(t.cost), t.shipments ? `Ø ${eur(t.cost / t.shipments)} je Sendung` : null),
        tile('Storniert', nf(t.cancelled, 0), t.shipments + t.cancelled ? `${nf(t.cancelled / (t.shipments + t.cancelled) * 100, 1)} %` : null)),
      t.shipments === 0 ? h('div.panel', h('div.empty', 'Keine Sendungen im Zeitraum')) : [
        chartPanel('Sendungen pro Tag', columnChart({ categories: dayLabels, series, width: 1240, height: 240 }),
          simpleTable(['Tag', ...series.map(s => s.name), 'Summe'], days.map((day, i) => [dayLabels[i], ...series.map(s => s.values[i]), series.reduce((a, s) => a + s.values[i], 0)]))),
        h('div.charts',
          chartPanel('Frachtführer & Produkte', barList({ items: d.byProduct.map(r => ({ label: `${r.carrierName} – ${r.productName}`, value: r.n, extra: `${r.parcels} Packstücke · ${kg(Math.round(r.weight))} · ${eur(r.cost)}` })), labelWidth: 230 }),
            simpleTable(['Produkt', 'Sendungen', 'Packstücke', 'Gewicht kg', 'Kosten €'], d.byProduct.map(r => [`${r.carrierName} – ${r.productName}`, r.n, r.parcels, nf(r.weight, 1), nf(r.cost)]))),
          chartPanel('Zielländer', barList({ items: d.byCountry.map(r => ({ label: countryName(r.country), value: r.n, extra: `${r.parcels} Packstücke` })) }),
            simpleTable(['Land', 'Sendungen', 'Packstücke'], d.byCountry.map(r => [countryName(r.country), r.n, r.parcels]))),
          chartPanel('Gewichtsklassen (Packstücke)', columnChart({ categories: BANDS, series: [{ name: 'Packstücke', values: BANDS.map(b => d.weightBands.find(r => r.band === b)?.n || 0) }], height: 200 }),
            simpleTable(['Gewicht', 'Packstücke'], d.weightBands.map(r => [r.band, r.n]))),
          chartPanel('Inland nach PLZ-Region', columnChart({ categories: Array.from({ length: 10 }, (_, i) => `${i}…`), series: [{ name: 'Sendungen', values: Array.from({ length: 10 }, (_, i) => d.byPostalRegion.find(r => r.region === String(i))?.n || 0) }], height: 200 }),
            simpleTable(['PLZ-Bereich', 'Sendungen'], d.byPostalRegion.map(r => [`${r.region}xxxx`, r.n]))),
          chartPanel('Uhrzeit der Erfassung', columnChart({ categories: hours.map(x => `${x}`), series: [{ name: 'Sendungen', values: hours.map(x => d.byHour.find(r => r.hour === x)?.n || 0) }], height: 200 }),
            simpleTable(['Stunde', 'Sendungen'], d.byHour.map(r => [`${r.hour}:00`, r.n]))),
          chartPanel('Zusatzleistungen', d.services.length ? barList({ items: d.services.map(r => ({ label: r.label, value: r.n })), labelWidth: 230 }) : h('div.empty', 'Keine'),
            simpleTable(['Service', 'Sendungen'], d.services.map(r => [r.label, r.n]))),
          h('div.panel', h('div.panel-h', h('h2', 'Laufzeiten (zugestellte Sendungen, Werktage)')), h('div.panel-b', tt.length
            ? simpleTable(['Produkt', 'Zugestellt', 'Ø Werktage', 'E+1', '1 Tag', '2 Tage', '3+ Tage'], tt.map(r => [`${carName(r.carrier)} – ${prodName(r.carrier, r.product)}`, r.n, nf(r.avgDays, 1), `${nf(r.nextDayRate, 1)} %`, r.dist[1] || 0, r.dist[2] || 0, (r.dist[3] || 0) + (r.dist[4] || 0) + (r.dist[5] || 0)]))
            : h('div.small.muted', 'Noch keine zugestellten Sendungen – der Zustellstatus wird automatisch abgefragt (Einstellungen → Sendungsstatus).'))),
          h('div.panel', h('div.panel-h', h('h2', 'Benutzer & Quellen')), h('div.panel-b.grid.g2',
            simpleTable(['Benutzer', 'Sendungen', 'Packstücke'], d.byUser.map(r => [r.user, r.n, r.parcels])),
            simpleTable(['Quelle', 'Sendungen'], d.bySource.map(r => [{ dialog: 'Versandmaske', api: 'REST-API', stapel: 'Stapeldruck', ki: 'KI (MCP)', hotfolder: 'Hotfolder', datenbank: 'Datenbank-Schnittstelle', import: 'Import' }[r.source] || r.source, r.n])))),
          h('div.panel', h('div.panel-h', h('h2', 'Schnittstellen zu den Frachtführern')), h('div.panel-b', d.api.length
            ? simpleTable(['Frachtführer', 'Aufrufe', 'Fehler', 'Fehlerquote', 'Ø Antwortzeit'], d.api.map(r => [r.carrierName, r.calls, r.errors, `${nf(r.errors / r.calls * 100, 1)} %`, `${r.avgMs} ms`]))
            : h('div.small.muted', 'Keine Aufrufe im Zeitraum (Simulationsmodus ruft keine Schnittstellen auf).')))),
      ]);
  }

  clear(root, h('div.page',
    h('div.panel', h('div.panel-h.row.wrap', seg, h('span.muted', 'von'), fromIn, h('span.muted', 'bis'), toIn,
      h('div.actions', h('a.btn', { href: '#', onclick: (e) => { e.preventDefault(); location.href = `/api/v1/stats/export${qs({ from, to })}`; } }, 'Sendungen als CSV')))),
    out));
  await load();
}
