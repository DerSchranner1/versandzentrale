// Stapeldruck: CSV einlesen, prüfen, alle Etiketten in einem Lauf erzeugen
import { h, clear, toast, kg, parseNum, confirmDlg } from '../dom.js';
import { post } from '../api.js';
import { state } from '../state.js';
import { handlePrintResults } from '../print-client.js';

export function render(root) {
  let rows = [];
  const ta = h('textarea', { rows: 10, placeholder: 'Referenz;Name;Strasse;PLZ;Ort;Land;Gewicht;Anzahl;Frachtfuehrer;Produkt\nB-1;Kunde Eins;Lindenweg 4;10115;Berlin;DE;1,5;1;dhl;V01PAK' });
  const file = h('input', { type: 'file', accept: '.csv,.txt', onchange: async () => { ta.value = await file.files[0].text(); preview(); } });
  const out = h('div');
  const result = h('div');

  async function preview() {
    try {
      const r = await post('/batch/preview', { csv: ta.value });
      rows = r.rows;
      clear(out, h('div.panel', h('div.panel-h', h('h2', `Vorschau: ${rows.length} Datensätze`), h('div.actions', h('button.btn.go', { onclick: run }, `${rows.length} Etiketten erzeugen`))),
        h('div.panel-b.tight.scroll', { style: { maxHeight: '50vh' } }, h('table.list.compact', h('thead', h('tr', ['#', 'Referenz', 'Empfänger', 'Straße', 'PLZ / Ort', 'Land', 'Gewicht', 'Anz.', 'Frachtführer', 'Produkt'].map(t => h('th', t)))),
          h('tbody', rows.map((x, i) => { const c = x.input.consignee; const w = parseNum(x.input.parcels[0].weight); return h('tr', h('td', i + 1), h('td', x.input.reference || ''), h('td', c.name1 || h('span.tag.err', 'fehlt')), h('td', [c.street, c.houseNo].filter(Boolean).join(' ')), h('td', `${c.postalCode || ''} ${c.city || ''}`), h('td', c.country || 'DE'), h('td.num', w ? kg(w) : h('span.tag.err', 'fehlt')), h('td.num', x.input.parcels[0].count), h('td', x.input.carrier || 'auto'), h('td', x.input.product || '')); }))))));
    } catch (e) { toast(e.message, 'err'); }
  }

  async function run() {
    if (!await confirmDlg(`${rows.length} Sendungen erzeugen und drucken?`, { ok: 'Starten' })) return;
    clear(result, h('div.msg.info', 'Läuft … bitte warten'));
    try {
      const r = await post('/batch/ship', { csv: ta.value, clientId: state.clientId, stationId: state.stationId, print: true });
      const ok = r.results.filter(x => x.ok);
      toast(`${ok.length} von ${r.results.length} Sendungen erstellt`, ok.length === r.results.length ? 'ok' : 'warn', 8000);
      clear(result, h('div.panel', h('div.panel-h', h('h2', 'Ergebnis'), h('span.tag.ok', `${ok.length} OK`), r.results.length - ok.length ? h('span.tag.err', `${r.results.length - ok.length} Fehler`) : null),
        h('div.panel-b.tight', h('table.list.compact', h('tbody', r.results.map(x => h('tr', h('td', x.row), h('td', x.reference || ''), h('td', x.ok ? h('span.tag.ok', 'OK') : h('span.tag.err', 'Fehler')),
          h('td.mono.small', x.ok ? h('a', { href: `#/sendungen/${x.shipmentId}` }, x.trackingNumbers.join(', ')) : ''), h('td.small', x.error || (x.warnings || []).filter(w => !/Simulation/.test(w)).join(' · ')))))))));
      for (const x of ok) await handlePrintResults(x.print);
    } catch (e) { clear(result, h('div.msg.err', e.message)); }
  }

  clear(root, h('div.page',
    h('div.panel', h('div.panel-h', h('h2', 'Stapeldruck aus CSV')), h('div.panel-b.stack',
      h('div.small.muted', 'Jede Zeile wird eine Sendung. Spalten wie beim Auftragsimport; zusätzlich Frachtfuehrer (dhl/gls), Produkt (z. B. V01PAK, PARCEL), Nachnahme, Versicherung und Services als Spalte „service:Code“ (z. B. service:preferredNeighbour). Ohne Frachtführer wird nach Frachtkosten gewählt.'),
      h('div.row', file), ta, h('div.row', h('button.btn.primary', { onclick: preview }, 'Prüfen & Vorschau')))),
    out, result));
}
