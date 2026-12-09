// FCC – Frachtkosten: Auswertung, Rechnungsprüfung (Frachtführer-Rechnungen gegen berechnete Kosten), Einsparpotenzial
import { h, clear, toast, nf, eur, dt, today, modal, confirmDlg } from '../dom.js';
import { get, post, put, del, qs } from '../api.js';
import { state, can } from '../state.js';
import { columnChart, chartPanel, simpleTable } from '../charts.js';

const DAY = 86400_000;
const dfmt = (d) => d.toLocaleDateString('sv-SE');
const TABS = [['auswertung', 'Auswertung'], ['rechnungen', 'Rechnungsprüfung'], ['optimierung', 'Einsparpotenzial'], ['preise', 'Preislisten']];
const ADMIN_TABS = ['rechnungen', 'preise'];
const RESULT = { ok: ['OK', 'ok'], deviation: ['Abweichung', 'warn'], unknown: ['unbekannt', 'err'], duplicate: ['doppelt berechnet', 'err'], cancelled: ['storniert berechnet', 'err'], info: ['Info', ''] };
const INV_STATUS = { open: ['offen', 'info'], checked: ['geprüft', 'info'], approved: ['freigegeben', 'ok'], disputed: ['reklamiert', 'err'] };
const tag = (map, k) => { const [t, c] = map[k] || [k, '']; return h(`span.tag${c ? '.' + c : ''}`, t); };
const signed = (n) => (n > 0 ? '+' : '') + eur(n);

export async function render(root, params = []) {
  const tab = TABS.find(t => t[0] === params[0])?.[0] || 'auswertung';
  const box = h('div.stack');
  clear(root, h('div.page',
    h('div.panel', h('div.tabs', TABS.filter(([k]) => !ADMIN_TABS.includes(k) || can('admin')).map(([k, l]) => h(`button${k === tab ? '.on' : ''}`, { onclick: () => { location.hash = `#/frachtkosten/${k}`; } }, l)))),
    box));
  if (tab === 'rechnungen') return invoices(box);
  if (tab === 'preise') return (await import('./rates.js')).render(box, params.slice(1));
  if (tab === 'optimierung') return optimizer(box);
  return summary(box);
}

function periodBar(onChange, days = 29) {
  let from = dfmt(new Date(Date.now() - days * DAY)), to = today();
  const fromIn = h('input', { type: 'date', value: from, style: { width: '140px' }, onchange: (e) => { from = e.target.value; onChange(from, to); } });
  const toIn = h('input', { type: 'date', value: to, style: { width: '140px' }, onchange: (e) => { to = e.target.value; onChange(from, to); } });
  const seg = h('div.seg', [['30 Tage', 29], ['90 Tage', 89], ['Jahr', 364]].map(([l, d]) => h(`button${d === days ? '.on' : ''}`, { onclick: (e) => {
    from = dfmt(new Date(Date.now() - d * DAY)); to = today(); fromIn.value = from; toIn.value = to;
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.target)); onChange(from, to);
  } }, l)));
  return { el: h('div.panel', h('div.panel-h.row.wrap', seg, h('span.muted', 'von'), fromIn, h('span.muted', 'bis'), toIn)), get: () => ({ from, to }) };
}

// --- Auswertung -------------------------------------------------------------------------
async function summary(box) {
  const out = h('div.stack');
  const load = async (from, to) => {
    let d;
    try { d = await get(`/fcc/summary${qs({ from, to, clientId: state.meta.clients.length > 1 ? state.clientId : '' })}`); } catch (e) { toast(e.message, 'err'); return; }
    const t = d.totals;
    const months = [...new Set(d.byMonth.map(r => r.month))];
    const carriers = state.meta.carriers.filter(c => d.byMonth.some(r => r.carrier === c.id));
    const series = carriers.map((c, i) => ({ name: c.name, slot: i, values: months.map(m => d.byMonth.find(r => r.month === m && r.carrier === c.id)?.cost || 0) }));
    const tile = (l, v, s) => h('div.tile', h('div.l', l), h('div.v', v), s ? h('div.s', s) : null);
    const noRate = d.byCarrier.reduce((a, r) => a + r.withoutRate, 0);
    clear(out,
      h('div.tiles',
        tile('Frachtkosten (berechnet)', eur(t.cost || 0), t.parcels ? `Ø ${eur((t.cost || 0) / t.parcels)} je Packstück` : null),
        tile('Laut Rechnungen', t.invoiced != null ? eur(t.invoiced) : '–', t.invoiced != null ? `${nf(t.invoicedCount, 0)} Sendungen · Differenz ${signed((t.invoiced || 0) - (t.costInvoiced || 0))}` : 'noch keine Rechnung importiert'),
        tile('Sendungen', nf(t.shipments, 0), `${nf(t.parcels || 0, 0)} Packstücke`),
        tile('Ohne Preistabelle', nf(noRate, 0), noRate ? 'unter Frachtkosten → Preislisten ergänzen' : 'alle Produkte haben Preise')),
      months.length ? chartPanel('Frachtkosten je Monat', columnChart({ categories: months.map(m => `${m.slice(5)}/${m.slice(2, 4)}`), series, height: 220, width: 900, integer: false, format: (v) => `${Math.round(v).toLocaleString('de-DE')} €` }),
        simpleTable(['Monat', ...carriers.map(c => c.name), 'laut Rechnung'], months.map(m => [m, ...carriers.map(c => nf(d.byMonth.find(r => r.month === m && r.carrier === c.id)?.cost || 0)), nf(d.byMonth.filter(r => r.month === m).reduce((a, r) => a + (r.invoiced || 0), 0))]))) : null,
      h('div.panel', h('div.panel-h', h('h2', 'Je Frachtführer und Produkt')), h('div.panel-b.tight', d.byCarrier.length ? h('table.list', h('thead', h('tr', ['Produkt', 'Sendungen', 'Packstücke', 'Gewicht kg', 'Kosten', 'Ø je Packstück', 'laut Rechnung', 'Differenz'].map(x => h('th', x)))),
        h('tbody', d.byCarrier.map(r => h('tr', h('td', `${r.carrierName} – ${r.productName}`), h('td.num', nf(r.shipments, 0)), h('td.num', nf(r.parcels, 0)), h('td.num', nf(r.weight, 1)),
          h('td.num', r.cost != null ? eur(r.cost) : '–', r.withoutRate ? h('div.small.muted', `${r.withoutRate} ohne Preis`) : null), h('td.num', r.perParcel != null ? eur(r.perParcel) : '–'),
          h('td.num', r.invoiced != null ? eur(r.invoiced) : '–', r.invoicedCount ? h('div.small.muted', `${r.invoicedCount} Sendungen`) : null),
          h('td.num', r.invoiced != null ? signed(r.invoiced - (r.costInvoiced || 0)) : '')))))
        : h('div.empty', 'Keine Sendungen im Zeitraum'))),
      h('div.small.muted', 'Berechnete Kosten stammen aus den Preistabellen (Einstellungen → Frachtkosten) zum Zeitpunkt der Sendung, inklusive Zuschlägen und Kraftstoffzuschlag des Monats.'));
  };
  const p = periodBar(load);
  box.append(p.el, out);
  await load(p.get().from, p.get().to);
}

// --- Rechnungsprüfung -------------------------------------------------------------------
async function invoices(box) {
  const list = await get('/fcc/invoices');
  const importDlg = () => {
    let csv = '', filename = '';
    const carrierSel = h('select', state.meta.carriers.map(c => h('option', { value: c.id }, c.name)));
    const accSel = h('select', h('option', { value: '' }, 'alle Konten'));
    const fillAcc = () => clear(accSel, h('option', { value: '' }, 'alle Konten'), state.meta.accounts.filter(a => a.carrier === carrierSel.value).map(a => h('option', { value: a.id }, a.name)));
    carrierSel.addEventListener('change', fillAcc); fillAcc();
    const noIn = h('input', { type: 'text', placeholder: 'z. B. 9001234567' });
    const dateIn = h('input', { type: 'date' });
    const preview = h('div.small.muted', 'CSV-Export der Rechnung wählen (Spalten mit Sendungs-/Paketnummer und Betrag; weitere Positionen wie Zuschläge werden je Sendung summiert).');
    const mapping = {};
    const fileIn = h('input', { type: 'file', accept: '.csv,.txt', onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      filename = f.name;
      const buf = new Uint8Array(await f.arrayBuffer());
      // UTF-8, sonst (Excel-Export) Windows-1252
      let enc = 'utf-8';
      try { new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { enc = 'windows-1252'; }
      csv = new TextDecoder(enc).decode(buf);
      try {
        const r = await post('/fcc/invoices/columns', { csv });
        const sel = (field, label) => h('label.field', h('span', label), h('select', { onchange: (ev) => { mapping[field] = ev.target.value; } },
          h('option', { value: '' }, '–'), r.headers.map(x => h('option', { value: x, selected: r.detected[field] === x }, x))));
        Object.assign(mapping, r.detected);
        clear(preview, h('div.grid.g4', sel('tracking', 'Sendungsnummer'), sel('amount', 'Betrag (netto)'), sel('date', 'Datum'), sel('description', 'Leistung/Text')),
          h('div.small.muted', `${r.sample.length ? 'Beispielzeile: ' + JSON.stringify(r.sample[0]).slice(0, 200) : 'keine Datenzeilen'}`));
      } catch (er) { clear(preview, h('div.msg.err', er.message)); }
    } });
    modal('Frachtrechnung prüfen', h('div.stack', h('div.grid.g4', h('label.field', h('span', 'Frachtführer'), carrierSel), h('label.field', h('span', 'Konto'), accSel), h('label.field', h('span', 'Rechnungsnummer'), noIn), h('label.field', h('span', 'Rechnungsdatum'), dateIn)),
      fileIn, preview), { wide: true, buttons: [{ label: 'Abbrechen', onClick: c => c() }, { label: 'Importieren & prüfen', cls: 'primary', onClick: async (c) => {
      if (!csv) { toast('Datei wählen', 'err'); return; }
      try { const r = await post('/fcc/invoices', { carrier: carrierSel.value, accountId: Number(accSel.value) || null, invoiceNo: noIn.value.trim() || null, invoiceDate: dateIn.value || null, filename, csv, mapping }); c(); showInvoice(r.id); invoices(clear(box)); }
      catch (er) { toast(er.message, 'err', 8000); }
    } }] });
  };
  const showInvoice = async (id) => {
    const d = await get(`/fcc/invoices/${id}`);
    let filter = Object.keys(d.counts).find(k => ['deviation', 'unknown', 'duplicate', 'cancelled'].includes(k)) ? 'problems' : 'all';
    const body = h('div.stack');
    const draw = () => {
      const lines = d.lines.filter(l => filter === 'all' || (filter === 'problems' ? ['deviation', 'unknown', 'duplicate', 'cancelled'].includes(l.result) : l.result === filter));
      clear(body,
        h('div.tiles',
          h('div.tile', h('div.l', 'Rechnungsbetrag'), h('div.v', eur(d.total)), h('div.s', `${d.line_count} Positionen`)),
          h('div.tile', h('div.l', 'Berechnet (zugeordnet)'), h('div.v', eur(d.calculated)), h('div.s', `Differenz ${signed(d.difference)}`)),
          h('div.tile', h('div.l', 'Abweichungen'), h('div.v', nf(d.deviation_count, 0)), h('div.s', `${d.unknown_count} unbekannte Nummern`)),
          h('div.tile', h('div.l', 'Nicht berechnet'), h('div.v', nf(d.notBilled.length, 0)), h('div.s', 'Sendungen im Zeitraum ohne Position'))),
        h('div.seg', [['problems', 'Auffällig'], ['all', 'Alle'], ['ok', 'OK'], ['deviation', 'Abweichung'], ['unknown', 'unbekannt'], ['duplicate', 'doppelt'], ['cancelled', 'storniert']]
          .map(([k, l]) => h(`button${filter === k ? '.on' : ''}`, { onclick: () => { filter = k; draw(); } }, `${l}${d.counts[k] ? ` (${d.counts[k]})` : ''}`))),
        h('div', { style: { maxHeight: '420px', overflow: 'auto' } }, h('table.list.compact', h('thead', h('tr', ['Pos.', 'Sendungsnummer', 'Leistung', 'Empfänger', 'Betrag', 'Berechnet', 'Differenz', 'Ergebnis'].map(x => h('th', x)))),
          h('tbody', lines.map(l => h('tr', h('td.num', l.line_no), h('td.mono.small', l.shipment_id ? h('a', { href: `#/sendungen/${l.shipment_id}` }, l.tracking_number) : l.tracking_number || ''),
            h('td.small', l.description || ''), h('td.small', l.name1 ? `${l.name1}, ${l.postal_code} ${l.city}` : ''), h('td.num', eur(l.amount)), h('td.num', l.calculated != null ? eur(l.calculated) : ''),
            h('td.num', l.difference ? signed(l.difference) : ''), h('td', tag(RESULT, l.result), l.note ? h('div.small.muted', l.note) : null)))))),
        d.notBilled.length ? h('details', h('summary', `Sendungen im Zeitraum ohne Rechnungsposition (${d.notBilled.length}) – können auf der nächsten Rechnung kommen`),
          simpleTable(['Datum', 'Referenz', 'Empfänger', 'Sendungsnummer', 'Berechnet'], d.notBilled.map(s => [s.ship_date, s.reference || '', s.name1, s.tracking_numbers, s.cost != null ? nf(s.cost) : '']))) : null);
    };
    draw();
    const setStatus = (status) => async (c) => { await put(`/fcc/invoices/${id}`, { status }); c(); invoices(clear(box)); toast('Status gespeichert', 'ok'); };
    modal(`Rechnung ${d.invoice_no || d.filename || d.id} – ${d.carrierName}`, body, { wide: true, buttons: [
      { label: 'Löschen', cls: 'danger', onClick: async (c) => { if (await confirmDlg('Rechnungsprüfung löschen?', { danger: true, ok: 'Löschen' })) { await del(`/fcc/invoices/${id}`); c(); invoices(clear(box)); } } },
      { label: 'Reklamieren', onClick: setStatus('disputed') }, { label: 'Freigeben', cls: 'primary', onClick: setStatus('approved') }] });
  };
  box.append(h('div.panel', h('div.panel-h', h('h2', 'Frachtrechnungen'), h('div.actions', h('button.btn.primary', { onclick: importDlg }, 'Rechnung prüfen …'))),
    h('div.panel-b.tight', list.length ? h('table.list', h('thead', h('tr', ['Importiert', 'Frachtführer', 'Rechnung', 'Zeitraum', 'Positionen', 'Betrag', 'Berechnet', 'Differenz', 'Abweichungen', 'Status'].map(x => h('th', x)))),
      h('tbody', list.map(i => h('tr.click', { onclick: () => showInvoice(i.id) }, h('td.nowrap', dt(i.created_at)), h('td', i.carrierName), h('td', h('b', i.invoice_no || i.filename || `#${i.id}`), i.invoice_date ? h('div.small.muted', i.invoice_date) : null),
        h('td.small', i.period_from ? `${i.period_from} – ${i.period_to}` : ''), h('td.num', i.line_count), h('td.num', eur(i.total)), h('td.num', eur(i.calculated)), h('td.num', signed(i.difference)),
        h('td.num', i.deviation_count + i.unknown_count ? h('span.tag.warn', i.deviation_count + i.unknown_count) : h('span.tag.ok', '0')), h('td', tag(INV_STATUS, i.status))))))
      : h('div.empty', 'Noch keine Rechnung geprüft. CSV-Export der Frachtführer-Rechnung importieren – jede Position wird über die Sendungsnummer mit den berechneten Kosten verglichen.')),
    h('div.panel-b.small.muted', 'Toleranz und Kraftstoffzuschläge unter Einstellungen → Frachtkosten. Geprüft werden: Preisabweichungen, unbekannte Sendungsnummern, doppelte Berechnung und berechnete Stornos.')));
}

// --- Einsparpotenzial ----------------------------------------------------------------------
async function optimizer(box) {
  const out = h('div.stack');
  const load = async (from, to) => {
    clear(out, h('div.panel', h('div.empty', 'Rechne alle Sendungen mit allen Preistabellen neu …')));
    let d;
    try { d = await get(`/fcc/optimize${qs({ from, to, clientId: state.meta.clients.length > 1 ? state.clientId : '' })}`); } catch (e) { toast(e.message, 'err'); return; }
    const tile = (l, v, s) => h('div.tile', h('div.l', l), h('div.v', v), s ? h('div.s', s) : null);
    clear(out,
      h('div.tiles', tile('Sendungen verglichen', nf(d.shipments, 0)), tile('Tatsächliche Kosten', eur(d.actual)), tile('Bei günstigster Wahl', eur(d.best)),
        tile('Einsparpotenzial', eur(d.saving), d.actual ? `${nf(d.saving / d.actual * 100, 1)} %` : null)),
      h('div.panel', h('div.panel-h', h('h2', 'Wo es günstiger gegangen wäre')), h('div.panel-b.tight', d.switches.length
        ? h('table.list', h('thead', h('tr', ['Statt', 'Günstiger mit', 'Sendungen', 'Ersparnis'].map(x => h('th', x)))), h('tbody', d.switches.map(s => h('tr', h('td', s.from), h('td', h('b', s.to)), h('td.num', s.count), h('td.num', eur(s.saving))))))
        : h('div.empty', 'Alle Sendungen liefen bereits über das günstigste Angebot.'))),
      h('div.small.muted', d.note, ' In der Versandmaske wählt „Frachtführer: automatisch“ immer das günstigste passende Angebot.'));
  };
  const p = periodBar(load);
  box.append(p.el, out);
  await load(p.get().from, p.get().to);
}

