// Stapeldruck: CSV einlesen, prüfen, alle Etiketten in einem Lauf erzeugen
import { h, clear, toast, kg, parseNum, confirmDlg, copy, carTag } from '../dom.js';
import { post } from '../api.js';
import { state } from '../state.js';
import { handlePrintResults } from '../print-client.js';
import { CSV_FIELDS, CSV_EXAMPLES, fieldFor, csvTemplate, colName, normKey } from '/shared/csv-columns.js';
import { parseCsv } from '/shared/csv.js';

const TYPE_LABEL = { address: 'Adresse', locker: 'Packstation', postoffice: 'Postfiliale', parcelshop: 'PaketShop' };

export function render(root) {
  let rows = [];
  const ta = h('textarea', { rows: 10, spellcheck: false, style: { fontFamily: 'var(--mono)', fontSize: '13px' }, placeholder: 'CSV hier einfügen – oder unten ein Beispiel laden.\nReferenz;Name;Strasse;PLZ;Ort;Land;Gewicht;Frachtfuehrer\nLS-1001;Musterfirma GmbH;Lindenweg 4;10115;Berlin;DE;1,5;dhl' });
  const file = h('input', { type: 'file', accept: '.csv,.txt', onchange: async () => { ta.value = await file.files[0].text(); preview(); } });
  const cols = h('div');
  const out = h('div');
  const result = h('div');

  // Spaltenerkennung sofort beim Tippen/Einfügen anzeigen (ohne Server)
  const showColumns = () => {
    const first = ta.value.split(/\r?\n/)[0] || '';
    if (!first.trim()) { clear(cols); return; }
    const hs = Object.keys(parseCsv(`${first}\nx`)[0] || {});
    const known = hs.map(hd => ({ hd, f: fieldFor(hd) }));
    const unknown = known.filter(x => !x.f && x.hd);
    const missing = CSV_FIELDS.filter(f => f.required === true && !known.some(x => x.f?.key === f.key));
    clear(cols, h('div.colmap', known.map(({ hd, f }) => h(`span.tag${f ? '.ok' : '.warn'}`, { title: f ? (f.service ? `Service ${f.service}` : CSV_FIELDS.find(x => x.key === f.key)?.label) : 'unbekannt – wird ignoriert' },
      hd || '(leer)', f ? (() => { const l = f.service ? `Service ${f.service}` : CSV_FIELDS.find(x => x.key === f.key)?.label; return normKey(l) === normKey(hd) ? ' ✓' : ` → ${l}`; })() : ' ?'))),
    unknown.length ? h('div.small.muted', `Nicht erkannte Spalten werden ignoriert: ${unknown.map(x => x.hd).join(', ')}. Namen siehe „Aufbau der Datei“.`) : null,
    missing.length ? h('div.small', { style: { color: 'var(--err)' } }, `Es fehlt: ${missing.map(f => f.label).join(', ')}`) : null);
  };
  ta.addEventListener('input', showColumns);

  async function preview() {
    showColumns();
    try {
      const r = await post('/batch/preview', { csv: ta.value });
      rows = r.rows;
      clear(out, h('div.panel', h('div.panel-h', h('h2', `Vorschau: ${rows.length} Datensätze`), h('div.actions', h('button.btn.go', { onclick: run }, `${rows.length} Etiketten erzeugen`))),
        h('div.panel-b.tight.scroll', { style: { maxHeight: '50vh' } }, h('table.list.compact', h('thead', h('tr', ['#', 'Referenz', 'Empfänger', 'Straße / Ziel', 'PLZ / Ort', 'Land', 'Gewicht', 'Anz.', 'Frachtführer', 'Produkt', 'Services'].map(t => h('th', t)))),
          h('tbody', rows.map((x, i) => {
            const c = x.input.consignee; const w = parseNum(x.input.parcels[0].weight);
            const type = c.type && c.type !== 'address' ? `${TYPE_LABEL[c.type] || c.type} ${c.lockerId || c.retailId || c.parcelShopId || ''}` : [c.street, c.houseNo].filter(Boolean).join(' ');
            const svc = Object.keys(x.input.services || {});
            return h('tr', h('td', i + 1), h('td', x.input.reference || ''), h('td', c.name1 || h('span.tag.err', 'fehlt')), h('td', type || h('span.tag.err', 'fehlt')),
              h('td', c.postalCode && c.city ? `${c.postalCode} ${c.city}` : h('span.tag.err', 'fehlt')), h('td', c.country || 'DE'), h('td.num', w ? kg(w) : h('span.tag.err', 'fehlt')),
              h('td.num', x.input.parcels[0].count), h('td', x.input.carrier ? carTag(x.input.carrier, state.meta.carriers.find(k => k.id === x.input.carrier)?.name || x.input.carrier) : h('span.muted', 'günstigster')),
              h('td.mono', x.input.product || ''), h('td.small', svc.join(', ')));
          }))))));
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
          h('td.mono.small', x.ok ? h('a', { href: `#/sendungen/${x.shipmentId}` }, x.trackingNumbers.join(', ')) : ''), h('td.small.wrap', x.error || (x.warnings || []).filter(w => !/Simulation/.test(w)).join(' · ')))))))));
      for (const x of ok) await handlePrintResults(x.print);
    } catch (e) { clear(result, h('div.msg.err', e.message)); }
  }

  const exNote = h('div.small.muted');
  const examples = h('div.row.wrap', CSV_EXAMPLES.map(ex => h('button.btn.sm', { onclick: () => { ta.value = ex.csv; clear(exNote, h('b', `${ex.label}: `), ex.note); preview(); } }, ex.label)));
  const downloadTemplate = () => {
    const blob = new Blob(['﻿' + csvTemplate()], { type: 'text/csv;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'stapeldruck-vorlage.csv' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  clear(root, h('div.page',
    h('div.panel', h('div.panel-h', h('h2', 'Stapeldruck aus CSV'), h('div.actions',
      h('button.btn.sm', { onclick: downloadTemplate }, 'Vorlage herunterladen'), h('button.btn.sm', { onclick: () => copy(csvTemplate()) }, 'Vorlage kopieren'))),
    h('div.panel-b.stack',
      h('div.small.muted', 'Jede Zeile wird eine Sendung. Erste Zeile = Spaltennamen, Trennzeichen Semikolon, Tab oder Komma (aus Excel einfach markieren, kopieren und einfügen). Ohne Spalte „Frachtfuehrer“ wird je Sendung der günstigste aus den Preislisten gewählt.'),
      h('div', h('div.small', { style: { marginBottom: '4px' } }, 'Beispiel laden:'), examples, exNote),
      h('div.row', file), ta, cols, h('div.row', h('button.btn.primary', { onclick: preview }, 'Prüfen & Vorschau')))),
    out, result, help()));
}

/** Aufbau der Datei: alle Spalten mit erkannten Namen, Produkte und Service-Codes je Frachtführer */
function help() {
  const groups = [...new Set(CSV_FIELDS.map(f => f.group))];
  const fieldTable = (g) => h('div', h('h3', g), h('div.scroll', h('table.list.compact',
    h('thead', h('tr', ['Spalte', 'Pflicht', 'Bedeutung', 'Beispiel', 'auch erkannt als'].map(x => h('th', x)))),
    h('tbody', CSV_FIELDS.filter(f => f.group === g).map(f => h('tr',
      h('td.nowrap', h('b', colName(f))),
      h('td.small', f.required === true ? 'ja' : f.required || ''),
      h('td.small.wrap', f.label, f.desc ? h('div.muted', f.desc) : null),
      h('td.mono.small', f.example || ''),
      h('td.small.muted.wrap', f.aliases.slice(1).join(', '))))))));
  const svcKind = (s) => s.type === 'flag' ? '' : s.type === 'date' ? ' (Datum)' : s.type === 'amount' ? ' (Betrag)' : s.type === 'group' ? ' (über Spalte/JSON)' : ' (Text)';
  const carrierBlock = (c) => h('div', { style: { marginTop: '10px' } },
    h('div', carTag(c.id, c.name), h('span.small.muted', { style: { marginLeft: '6px' } }, `Frachtfuehrer = ${c.id}`)),
    h('div.scroll', h('table.list.compact', h('tbody',
      h('tr', h('td.nowrap', h('b', 'Produkte')), h('td.small.wrap', c.products.map(p => h('span.chip', h('span.mono', p.code), ` ${p.name}`)))),
      h('tr', h('td.nowrap', h('b', 'Services')), h('td.small.wrap', c.services.map(s => h('span.chip', h('span.mono', `service:${s.code}`), ` ${s.label.replace(/\s*\(.*\)$/, '')}${svcKind(s)}`))))))));
  return h('details.panel.help',
    h('summary.panel-h', h('h2', 'Aufbau der Datei – alle Spalten, Produkte und Services')),
    h('div.panel-b.stack',
      groups.map(fieldTable),
      h('div', h('h3', 'Produkte und Services je Frachtführer'),
        h('div.small.muted', 'Spalte „Produkt“ mit dem Code; Services als eigene Spalte „service:Code“ – „ja“, „x“ oder „1“ schaltet ein, Text- und Datumswerte werden übernommen (z. B. Wunschnachbar, Wunschtag JJJJ-MM-TT).'),
        state.meta.carriers.map(carrierBlock)),
      h('div.small.muted', 'Tipp: In Excel „Speichern unter → CSV UTF-8 (durch Trennzeichen getrennt)“ wählen, damit Umlaute erhalten bleiben. PLZ-Spalte als Text formatieren, sonst verschwinden führende Nullen.')));
}
