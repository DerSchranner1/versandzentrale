// FCC – Preislisten: verhandelte Vertragspreise je Frachtführer/Produkt pflegen (Zonen, Gewichtsstaffel, Zuschläge, Gültigkeit)
import { h, clear, toast, nf, eur, dt, today, modal, confirmDlg, parseNum, copy, carTag } from '../dom.js';
import { get, post, put, del } from '../api.js';
import { state } from '../state.js';
import * as F from '/shared/freight.js';

const STATE_TAG = { active: ['gültig', 'ok'], future: ['geplant', 'info'], expired: ['abgelaufen', ''], inactive: ['inaktiv', ''] };
const de = (n) => n === undefined || n === null || n === '' ? '' : String(n).replace('.', ',');
// Beträge mit mindestens 2, höchstens 4 Nachkommastellen (z. B. Maut 0,012 €/kg)
const money = (n) => n === undefined || n === null || n === '' ? '' : Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const num = (v) => parseNum(v);
const carrierOf = (id) => state.meta.carriers.find(c => c.id === id);
const productName = (car, code) => carrierOf(car)?.products.find(p => p.code === code)?.name || code;
const svcLabel = (car) => (code) => carrierOf(car)?.services.find(s => s.code === code)?.label.replace(/\s*\(.*\)$/, '') || code;
const go = (path) => { location.hash = `#/frachtkosten/preise${path ? '/' + path : ''}`; };
const fmtDate = (d) => d ? dt(d, false) : '';

export async function render(box, params = []) {
  if (params[0]) return editor(box, params[0]);
  return overview(box);
}

// --- Übersicht ------------------------------------------------------------------------------
async function overview(box) {
  let list, fuel, accs;
  try { [list, fuel, accs] = await Promise.all([get('/fcc/rates'), get('/fcc/fuel'), get('/admin/accounts')]); }
  catch (e) { box.append(h('div.msg.err', e.message)); return; }
  const d = today();
  const accName = (id) => accs.find(a => a.id === id)?.name || `Konto ${id}`;
  const cliName = (id) => state.meta.clients.find(c => c.id === id)?.name || `Mandant ${id}`;
  // Abdeckung: welche Produkte aktiver Konten haben heute keine gültige Liste?
  const missing = [];
  for (const a of accs.filter(x => x.active)) {
    const car = carrierOf(a.carrier);
    for (const p of car?.products || []) {
      if (!F.pickTable(list, { carrier: a.carrier, product: p.code, accountId: a.id, clientId: a.clientId, date: d })) missing.push(`${p.name} – Konto ${a.name}`);
    }
  }
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, onchange: async () => {
    const f = fileIn.files[0]; if (!f) return;
    try { const r = await post('/fcc/rates/import', JSON.parse(await f.text())); toast(`${r.imported} Preislisten importiert`, 'ok'); overview(clear(box)); }
    catch (e) { toast(e.message, 'err', 8000); }
  } });
  const rows = list.map(t => {
    const st = F.tableState(t, d);
    const scope = [t.accountId ? `Konto ${accName(t.accountId)}` : null, t.clientId ? cliName(t.clientId) : null].filter(Boolean).join(' · ') || 'alle Konten';
    return h('tr.click', { onclick: () => go(t.id) },
      h('td', carTag(t.carrier, carrierOf(t.carrier)?.name)), h('td', h('b', t.name), h('div.small.muted', productName(t.carrier, t.product))),
      h('td.small', scope), h('td.small.nowrap', t.validFrom || t.validTo ? `${fmtDate(t.validFrom) || 'offen'} – ${fmtDate(t.validTo) || 'offen'}` : 'unbegrenzt'),
      h('td.num', t.zones.length), h('td.num', new Set(t.prices.map(p => p.maxWeight)).size), h('td.num', t.rules.length),
      h('td.small', t.updatedAt ? dt(t.updatedAt) : '', t.updatedBy ? h('div.muted', t.updatedBy) : null),
      h('td', h(`span.tag${STATE_TAG[st][1] ? '.' + STATE_TAG[st][1] : ''}`, STATE_TAG[st][0])));
  });
  clear(box,
    h('div.panel', h('div.panel-h', h('h2', 'Preislisten'), h('div.actions',
      h('button.btn', { onclick: () => fileIn.click() }, 'Importieren'), fileIn,
      h('a.btn', { href: '/api/v1/fcc/rates/export' }, 'Exportieren'),
      h('button.btn.primary', { onclick: () => go('neu') }, '+ Neue Preisliste'))),
    h('div.panel-b.tight', list.length ? h('table.list', h('thead', h('tr', ['Frachtführer', 'Preisliste / Produkt', 'Gilt für', 'Zeitraum', 'Zonen', 'Stufen', 'Zuschläge', 'Geändert', 'Status'].map(x => h('th', x)))), h('tbody', rows))
      : h('div.msg.info', 'Noch keine Preislisten. „+ Neue Preisliste“ anlegen oder eine Liste importieren.')),
    h('div.panel-b.small.muted', 'Hier pflegt ihr eure verhandelten Preise: Zonen, Gewichtsstaffel, Zuschläge und Services, jeweils mit Gültigkeit. Daraus rechnet versandzentrale die Frachtkosten jeder Sendung, prüft Rechnungen und wählt in der Versandmaske den günstigsten Frachtführer. Gilt eine Liste nur für ein bestimmtes Konto (Kundennummer) oder einen Mandanten, hat sie Vorrang vor der allgemeinen.')),
    missing.length ? h('div.msg.warn', h('div', h('b', 'Ohne gültige Preisliste: '), missing.slice(0, 12).join(' · '), missing.length > 12 ? ` und ${missing.length - 12} weitere` : '', '. Sendungen mit diesen Produkten bekommen keine Frachtkosten.')) : null,
    fuelPanel(fuel),
    recalcPanel());
}

function fuelPanel(fuel) {
  const data = JSON.parse(JSON.stringify(fuel || {}));
  const body = h('div');
  const draw = () => clear(body, h('table.list.grid-input', h('thead', h('tr', h('th', 'Frachtführer'), h('th', 'gültig ab Monat'), h('th', 'Zuschlag %'), h('th'))),
    h('tbody', Object.entries(data).flatMap(([car, list]) => list.map((x, i) => h('tr', h('td', carTag(car, carrierOf(car)?.name)),
      h('td', h('input', { type: 'month', value: x.from, onchange: (e) => { x.from = e.target.value; } })),
      h('td', h('input.num', { type: 'text', inputmode: 'decimal', value: de(x.percent), style: { width: '80px' }, onchange: (e) => { x.percent = num(e.target.value) ?? 0; } })),
      h('td', h('button.btn.ghost.sm', { onclick: () => { list.splice(i, 1); draw(); } }, '✕'))))))),
    h('div.row.wrap', { style: { marginTop: '8px' } }, state.meta.carriers.map(c => h('button.btn.sm', { onclick: () => { (data[c.id] ||= []).push({ from: today().slice(0, 7), percent: 0 }); draw(); } }, `+ ${c.name}`))));
  draw();
  return h('div.panel', h('div.panel-h', h('h2', 'Kraftstoff-/Dieselzuschlag je Monat'), h('div.actions', h('button.btn.primary', { onclick: async () => { try { await put('/fcc/fuel', data); toast('Gespeichert', 'ok'); } catch (e) { toast(e.message, 'err'); } } }, 'Speichern'))),
    h('div.panel-b.stack', body, h('div.small.muted', 'Die Frachtführer veröffentlichen den Zuschlag monatlich. Ein Eintrag gilt ab dem Monat bis zum nächsten und ersetzt den Wert der Preisliste. Zuschläge mit „Kraftstoff: nein“ bleiben davon unberührt.')));
}

function recalcPanel() {
  const from = h('input', { type: 'date', value: `${today().slice(0, 7)}-01` });
  const to = h('input', { type: 'date', value: today() });
  const car = h('select', h('option', { value: '' }, 'alle Frachtführer'), state.meta.carriers.map(c => h('option', { value: c.id }, c.name)));
  const out = h('div');
  const run = async (dryRun) => {
    try {
      const r = await post('/fcc/recalculate', { from: from.value, to: to.value, carrier: car.value || null, dryRun });
      clear(out, h(`div.msg.${r.changed ? 'info' : 'ok'}`, `${nf(r.checked, 0)} Sendungen geprüft, ${nf(r.changed, 0)} mit anderem Ergebnis: bisher ${eur(r.before)}, neu ${eur(r.after)} (${r.difference > 0 ? '+' : ''}${eur(r.difference)})`,
        r.withoutRate ? `; ${nf(r.withoutRate, 0)} ohne passende Preisliste` : '', '.',
        dryRun && r.changed ? h('div', { style: { marginTop: '8px' } }, h('button.btn.go', { onclick: () => run(false) }, `${nf(r.changed, 0)} Sendungen neu berechnen`)) : null,
        !dryRun ? h('div.small', 'Übernommen. Bereits importierte Rechnungen bitte bei Bedarf neu einlesen, damit die Prüfung die neuen Werte nutzt.') : null));
    } catch (e) { toast(e.message, 'err'); }
  };
  return h('div.panel', h('div.panel-h', h('h2', 'Frachtkosten neu berechnen')), h('div.panel-b.stack',
    h('div.small.muted', 'Wenn Vertragspreise nachträglich eingetragen oder korrigiert werden: Kosten bereits erzeugter Sendungen mit den heute hinterlegten Listen neu rechnen. Erst Vorschau, dann übernehmen.'),
    h('div.row.wrap', h('span.muted', 'von'), from, h('span.muted', 'bis'), to, car, h('button.btn', { onclick: () => run(true) }, 'Vorschau')), out));
}

// --- Editor -------------------------------------------------------------------------------
const PRESETS = [
  ['Inselzuschlag', { label: 'Inselzuschlag', calc: 'shipment', amount: 0, when: 'postal', value: '18565 25849 25859 25863 25869 25938 25946 25980 25992 25996 25997 25999 26465 26474 26486 26548 26571 26579 26757 27498' }],
  ['Sperrgut', { label: 'Sperrgut', calc: 'parcel', amount: 0, when: 'girth', value: 300 }],
  ['Überlänge', { label: 'Überlänge', calc: 'parcel', amount: 0, when: 'length', value: 120 }],
  ['Maut', { label: 'Maut', calc: 'parcel', amount: 0, when: 'always' }],
  ['Energiezuschlag %', { label: 'Energiezuschlag', calc: 'pctFreight', amount: 0, when: 'always' }],
  ['Saisonzuschlag', { label: 'Saisonzuschlag (Peak)', calc: 'parcel', amount: 0, when: 'season', value: '11-15', value2: '12-31' }],
  ['Packstation/PaketShop', { label: 'Zustellung Packstation/PaketShop', calc: 'shipment', amount: 0, when: 'consignee', value: 'locker' }],
];

async function editor(box, id) {
  const isNew = id === 'neu';
  let t, fuel, accs;
  try { [t, fuel, accs] = await Promise.all([isNew ? null : get(`/fcc/rates/${id}`), get('/fcc/fuel'), get('/admin/accounts')]); }
  catch (e) { box.append(h('div.msg.err', e.message)); return; }
  const c0 = state.meta.carriers[0];
  t = t ? JSON.parse(JSON.stringify(t)) : { carrier: c0.id, product: c0.products[0].code, name: '', currency: 'EUR', active: true, zones: [{ name: 'DE', countries: 'DE' }], prices: [{ zone: 'DE', maxWeight: 5, price: 0 }, { zone: 'DE', maxWeight: 10, price: 0 }, { zone: 'DE', maxWeight: 31.5, price: 0 }], options: {}, rules: [], validFrom: `${new Date().getFullYear() + (new Date().getMonth() === 11 ? 1 : 0)}-01-01`, validTo: null, accountId: null, clientId: null, note: '' };
  t.options ||= {}; t.rules ||= [];
  let dirty = isNew;
  let showKg = t.prices.some(p => num(p.perKg));
  const mark = () => { dirty = true; dirtyTag.style.display = ''; check(); test(); };
  const dirtyTag = h('span.tag.warn', { style: { display: dirty ? '' : 'none' } }, 'nicht gespeichert');
  const msgs = h('div.stack');
  const check = () => {
    const c = F.checkTable(t);
    clear(msgs, c.errors.length ? h('div.msg.err', h('div', h('b', 'Bitte korrigieren: '), c.errors.join(' · '))) : null, c.warnings.length ? h('div.msg.warn.small', h('div', c.warnings.join(' · '))) : null);
  };

  // Allgemein
  const general = h('div');
  const drawGeneral = () => {
    const car = carrierOf(t.carrier);
    const accOpts = accs.filter(a => a.carrier === t.carrier);
    clear(general, h('div.grid.g4',
      h('label.field', h('span', 'Frachtführer'), h('select', { onchange: (e) => { t.carrier = e.target.value; t.product = carrierOf(t.carrier).products[0].code; t.accountId = null; drawGeneral(); drawRules(); mark(); } }, state.meta.carriers.map(c => h('option', { value: c.id, selected: c.id === t.carrier }, c.name)))),
      h('label.field', h('span', 'Produkt'), h('select', { onchange: (e) => { t.product = e.target.value; mark(); } }, car.products.map(p => h('option', { value: p.code, selected: p.code === t.product }, `${p.name} (${p.code})`)))),
      h('label.field.s2', h('span', 'Bezeichnung', h('b.req', '*')), h('input', { type: 'text', value: t.name, placeholder: 'z. B. DHL Paket – Vertrag 2027', oninput: (e) => { t.name = e.target.value; mark(); } })),
      h('label.field', h('span', 'Gültig ab'), h('input', { type: 'date', value: t.validFrom || '', onchange: (e) => { t.validFrom = e.target.value || null; mark(); } })),
      h('label.field', h('span', 'Gültig bis'), h('input', { type: 'date', value: t.validTo || '', onchange: (e) => { t.validTo = e.target.value || null; mark(); } })),
      h('label.field', h('span', 'Nur für Konto'), h('select', { onchange: (e) => { t.accountId = e.target.value ? +e.target.value : null; mark(); } }, h('option', { value: '' }, 'alle Konten'), accOpts.map(a => h('option', { value: a.id, selected: a.id === t.accountId }, a.name)))),
      state.meta.clients.length > 1 ? h('label.field', h('span', 'Nur für Mandant'), h('select', { onchange: (e) => { t.clientId = e.target.value ? +e.target.value : null; mark(); } }, h('option', { value: '' }, 'alle Mandanten'), state.meta.clients.map(c => h('option', { value: c.id, selected: c.id === t.clientId }, c.name)))) : null,
      h('label.field', h('span', 'Währung'), h('input', { type: 'text', value: t.currency || 'EUR', maxlength: 3, style: { textTransform: 'uppercase' }, onchange: (e) => { t.currency = e.target.value.toUpperCase(); mark(); } })),
      h('label.check', h('input', { type: 'checkbox', checked: t.active, onchange: (e) => { t.active = e.target.checked; mark(); } }), 'aktiv'),
      h('label.field.sall', h('span', 'Notiz (Vertrag, Ansprechpartner, Besonderheiten)'), h('textarea', { rows: 2, oninput: (e) => { t.note = e.target.value; mark(); } }, t.note || ''))));
  };

  // Zonen
  const zonesBox = h('div');
  const renameZone = (old, neu) => { t.prices.forEach(p => { if (p.zone === old) p.zone = neu; }); t.rules.forEach(r => { if (r.when === 'zone') r.value = F.zoneList(r.value).map(z => z === old ? neu : z); }); };
  const drawZones = () => clear(zonesBox,
    h('table.list.grid-input', h('thead', h('tr', h('th', 'Zone'), h('th', 'Länder (ISO, * = alle übrigen)'), h('th', 'nur PLZ (optional)'), h('th'))),
      h('tbody', t.zones.map((z, i) => h('tr',
        h('td', h('input', { type: 'text', value: z.name, style: { width: '110px' }, onchange: (e) => { const old = z.name; z.name = e.target.value.trim(); renameZone(old, z.name); drawPrices(); drawRules(); mark(); } })),
        h('td', h('input', { type: 'text', value: z.countries, style: { minWidth: '180px' }, onchange: (e) => { z.countries = e.target.value.toUpperCase(); mark(); } })),
        h('td', h('input', { type: 'text', value: z.postalCodes || '', placeholder: 'alle', style: { minWidth: '140px' }, onchange: (e) => { z.postalCodes = e.target.value.trim() || undefined; mark(); } })),
        h('td.nowrap', h('button.btn.ghost.sm', { title: 'nach oben', disabled: i === 0, onclick: () => { t.zones.splice(i - 1, 0, t.zones.splice(i, 1)[0]); drawZones(); drawPrices(); mark(); } }, '↑'),
          h('button.btn.ghost.sm', { title: 'entfernen', onclick: () => { t.zones.splice(i, 1); t.prices = t.prices.filter(p => p.zone !== z.name); drawZones(); drawPrices(); mark(); } }, '✕')))))),
    h('div.row.wrap', { style: { marginTop: '8px' } }, h('button.btn.sm', { onclick: () => { t.zones.push({ name: `Zone ${t.zones.length}`, countries: '' }); drawZones(); drawPrices(); mark(); } }, '+ Zone'),
      h('span.small.muted', 'Die erste passende Zone gilt – speziellere Zonen (z. B. Inseln über PLZ) nach oben. PLZ als Präfixe oder Bereiche: 01-19 80 26465-26486.')));

  // Preise (Gewichtsstaffel × Zonen)
  const pricesBox = h('div');
  const weights = () => [...new Set(t.prices.map(p => Number(p.maxWeight)))].sort((a, b) => a - b);
  const cellOf = (zone, w) => t.prices.find(p => p.zone === zone && Number(p.maxWeight) === w);
  const setCell = (zone, w, key, v) => {
    let p = cellOf(zone, w);
    if (!p) { p = { zone, maxWeight: w, price: 0 }; t.prices.push(p); }
    if (v === undefined) { if (key === 'price') t.prices = t.prices.filter(x => x !== p); else delete p[key]; } else p[key] = v;
    mark();
  };
  const drawPrices = () => {
    const ws = weights();
    clear(pricesBox,
      h('div.scroll', h('table.list.grid-input.matrix', h('thead', h('tr', h('th', 'bis kg'), t.zones.map(z => h('th.num', z.name)), h('th'))),
        h('tbody', ws.map((w, wi) => h('tr',
          h('td', h('input.num', { type: 'text', inputmode: 'decimal', value: de(w), style: { width: '64px', fontWeight: 600 }, onchange: (e) => { const n = num(e.target.value); if (n > 0) { t.prices.filter(p => Number(p.maxWeight) === w).forEach(p => { p.maxWeight = n; }); drawPrices(); mark(); } } })),
          t.zones.map(z => { const p = cellOf(z.name, w); return h('td',
            h('input.num', { type: 'text', inputmode: 'decimal', value: p ? money(p.price) : '', placeholder: '–', style: { width: '76px' }, onchange: (e) => setCell(z.name, w, 'price', num(e.target.value)) }),
            showKg ? h('div.kg', h('input.num', { type: 'text', inputmode: 'decimal', value: p?.perKg ? money(p.perKg) : '', placeholder: '+ €/kg', title: `Aufpreis je angefangenem kg über ${wi ? de(ws[wi - 1]) : 0} kg`, style: { width: '76px' }, onchange: (e) => setCell(z.name, w, 'perKg', num(e.target.value) || undefined) })) : null); }),
          h('td', h('button.btn.ghost.sm', { title: 'Stufe entfernen', onclick: () => { t.prices = t.prices.filter(p => Number(p.maxWeight) !== w); drawPrices(); mark(); } }, '✕'))))))),
      h('div.row.wrap', { style: { marginTop: '8px' } },
        h('button.btn.sm', { onclick: () => { const n = num(prompt2.value); if (n > 0 && !weights().includes(n)) { t.zones.forEach(z => t.prices.push({ zone: z.name, maxWeight: n, price: 0 })); prompt2.value = ''; drawPrices(); mark(); } else toast('Gewicht eingeben (noch nicht vorhanden)', 'warn'); } }, '+ Stufe'), prompt2,
        h('button.btn.sm', { onclick: pasteMatrix }, 'Aus Excel einfügen'),
        h('button.btn.sm', { onclick: () => copy(F.formatMatrix(t)) }, 'Als Tabelle kopieren'),
        h('button.btn.sm', { onclick: scaleDialog }, 'Preise ändern um %'),
        h('label.check', h('input', { type: 'checkbox', checked: showKg, onchange: (e) => { showKg = e.target.checked; drawPrices(); } }), 'Aufpreis je kg')),
      h('div.small.muted', 'Preis je Packstück bis zum Gewicht der Stufe. „Aufpreis je kg“: zusätzlich je angefangenem kg über der vorigen Stufe – z. B. „bis 31,5 kg: 9,90 € + 0,40 €/kg ab 10 kg“. Leere Zelle = Zone/Gewicht nicht möglich.'));
  };
  const prompt2 = h('input.num', { type: 'text', inputmode: 'decimal', placeholder: 'kg', style: { width: '70px' } });

  function pasteMatrix() {
    const ta = h('textarea', { rows: 10, placeholder: 'bis kg\tDE\tZone 1\tZone 2\n2\t4,10\t9,90\t12,50\n5\t4,60\t11,20\t14,90\n31,5\t9,90\t19,00\t24,00' });
    const prev = h('div');
    const parse = () => {
      const r = F.parseMatrix(ta.value);
      clear(prev, r.prices.length ? h('div.msg.info.small', `${r.zones.length} Zonen (${r.zones.join(', ')}) · ${new Set(r.prices.map(p => p.maxWeight)).size} Gewichtsstufen · ${r.prices.length} Preise${r.prices.some(p => p.perKg) ? ' inkl. Aufpreis je kg' : ''}`) : null,
        r.errors.length ? h('div.msg.err.small', r.errors.slice(0, 6).join(' · ')) : null);
      return r;
    };
    ta.addEventListener('input', parse);
    modal('Preise aus Excel einfügen', h('div.stack',
      h('div.small', 'In Excel den Bereich mit Kopfzeile markieren, kopieren und hier einfügen. Erste Spalte: Gewicht „bis kg“, danach eine Spalte je Zone. Spalten wie „Zone 1 je kg“ werden als Aufpreis je kg gelesen. Zonen, die es noch nicht gibt, werden angelegt (Länder danach eintragen).'),
      ta, prev), { wide: true, buttons: [
      { label: 'Abbrechen', onClick: c => c() },
      { label: 'Übernehmen (ersetzt die Preise dieser Zonen)', cls: 'primary', onClick: (c) => {
        const r = parse();
        if (!r.prices.length) { toast('Nichts erkannt – Kopfzeile mit Zonennamen mitkopieren', 'err'); return; }
        for (const z of r.zones) if (!t.zones.some(x => x.name === z)) t.zones.push({ name: z, countries: '' });
        t.prices = [...t.prices.filter(p => !r.zones.includes(p.zone)), ...r.prices];
        if (r.prices.some(p => p.perKg)) showKg = true;
        c(); drawZones(); drawPrices(); mark(); toast('Preise übernommen – noch speichern', 'ok');
      } }] });
  }

  function scaleDialog() {
    const pct = h('input.num', { type: 'text', inputmode: 'decimal', placeholder: 'z. B. 3,9', style: { width: '90px' } });
    const sur = h('input', { type: 'checkbox', checked: true });
    modal('Preise ändern', h('div.stack', h('div.small', 'Alle Preise dieser Liste um einen Prozentsatz ändern (negativ = senken). Prozent-Zuschläge bleiben unverändert.'),
      h('div.row.wrap', pct, h('span', '%'), h('label.check', sur, 'Zuschläge in € mit ändern'))), { buttons: [
      { label: 'Abbrechen', onClick: c => c() },
      { label: 'Anwenden', cls: 'primary', onClick: (c) => { const p = num(pct.value); if (!p) { toast('Prozentsatz eingeben', 'err'); return; } const s = F.scaleTable(t, p, { surcharges: sur.checked }); t.prices = s.prices; t.rules = s.rules; t.options = s.options; c(); drawPrices(); drawRules(); drawOptions(); mark(); } }] });
  }

  // Abrechnungsgewicht & Mindestpreis
  const optBox = h('div');
  const optField = (key, label, attrs = {}) => h('label.field', h('span', label), h('input.num', { type: 'text', inputmode: 'decimal', value: de(t.options[key]), ...attrs, onchange: (e) => { const v = num(e.target.value); if (v) t.options[key] = v; else delete t.options[key]; mark(); } }));
  const drawOptions = () => clear(optBox, h('div.grid.g4',
    h('label.field', h('span', 'Gewicht aufrunden auf'), h('select', { onchange: (e) => { const v = num(e.target.value); if (v) t.options.roundUp = v; else delete t.options.roundUp; mark(); } },
      [['', 'nicht runden'], ['0.1', '0,1 kg'], ['0.5', '0,5 kg'], ['1', 'volle kg']].map(([v, l]) => h('option', { value: v, selected: String(t.options.roundUp ?? '') === v }, l)))),
    h('label.field', h('span', 'Volumengewicht (L×B×H cm ÷ …)'), h('select', { onchange: (e) => { const v = num(e.target.value); if (v) t.options.volumetricDivisor = v; else delete t.options.volumetricDivisor; mark(); } },
      [['', 'nicht berechnen'], ['4000', '÷ 4000'], ['5000', '÷ 5000'], ['6000', '÷ 6000'], ['7000', '÷ 7000']].map(([v, l]) => h('option', { value: v, selected: String(t.options.volumetricDivisor ?? '') === v }, l)))),
    optField('minWeight', 'Mindestgewicht je Packstück kg'),
    optField('minPrice', 'Mindestpreis je Sendung €'),
    optField('fuelPercent', 'Kraftstoffzuschlag % (ohne Monatswerte)')),
  h('div.small.muted', 'Abrechnungsgewicht = höchster Wert aus tatsächlichem Gewicht, Volumengewicht und Mindestgewicht, danach gerundet. Monatswerte für den Kraftstoffzuschlag pflegt ihr in der Übersicht der Preislisten.'));

  // Zuschläge
  const rulesBox = h('div');
  const valueInput = (r) => {
    const def = F.RULE_WHENS.find(w => w.id === r.when);
    const car = carrierOf(t.carrier);
    const set = (k) => (e) => { r[k] = e.target.value; mark(); };
    switch (def?.value) {
      case 'service': return [h('label.field', h('span', 'Service'), h('select', { onchange: (e) => { r.value = e.target.value; if (!r.label) r.label = ''; mark(); drawRules(); } }, h('option', { value: '' }, '– wählen –'),
          car.services.map(s => h('option', { value: s.code, selected: s.code === r.value }, s.label.replace(/\s*\(.*\)$/, ''))))),
        h('label.field', h('span', 'nur bei Wert über / bis €'), h('div.row', h('input.num', { type: 'text', inputmode: 'decimal', value: de(r.vMin), placeholder: 'über', style: { width: '70px' }, onchange: (e) => { r.vMin = num(e.target.value); mark(); } }),
          h('input.num', { type: 'text', inputmode: 'decimal', value: de(r.vMax), placeholder: 'bis', style: { width: '70px' }, onchange: (e) => { r.vMax = num(e.target.value); mark(); } })))];
      case 'zones': return h('label.field.s2', h('span', 'Zonen'), h('div.row.wrap', t.zones.map(z => h('label.check', h('input', { type: 'checkbox', checked: F.zoneList(r.value).includes(z.name), onchange: (e) => { const l = F.zoneList(r.value).filter(x => x !== z.name); if (e.target.checked) l.push(z.name); r.value = l; mark(); } }), z.name))));
      case 'consignee': return h('label.field', h('span', 'Empfängerart'), h('select', { onchange: set('value') }, F.CONSIGNEE_TYPES.map(([v, l]) => h('option', { value: v, selected: v === (r.value || 'address') }, l))));
      case 'number': return h('label.field', h('span', def.label.replace(/^.*?(über|schwerer als)\s*/, 'über ').replace('…', '').trim() || 'Wert'), h('input.num', { type: 'text', inputmode: 'decimal', value: de(r.value), onchange: (e) => { r.value = num(e.target.value); mark(); } }));
      case 'range': return h('label.field', h('span', 'von – bis (MM-TT)'), h('div.row', h('input', { type: 'text', value: r.value || '', placeholder: '11-15', style: { width: '70px' }, onchange: set('value') }), h('input', { type: 'text', value: r.value2 || '', placeholder: '01-10', style: { width: '70px' }, onchange: set('value2') })));
      case 'text': return h('label.field.s2', h('span', def.hint || 'Wert'), h('input', { type: 'text', value: r.value || '', onchange: set('value') }));
      default: return null;
    }
  };
  const drawRules = () => clear(rulesBox,
    t.rules.length ? null : h('div.small.muted', 'Noch keine Zuschläge. Unten Services übernehmen oder typische Zuschläge hinzufügen.'),
    t.rules.map((r, i) => h('div.rule',
      h('div.grid.g6',
        h('label.field.s2', h('span', 'Bezeichnung'), h('input', { type: 'text', value: r.label || '', placeholder: r.when === 'service' ? svcLabel(t.carrier)(r.value) : 'z. B. Inselzuschlag', oninput: (e) => { r.label = e.target.value; mark(); } })),
        h('label.field', h('span', 'Bedingung'), h('select', { onchange: (e) => { r.when = e.target.value; delete r.value; delete r.value2; drawRules(); mark(); } }, F.RULE_WHENS.map(w => h('option', { value: w.id, selected: w.id === r.when }, w.label)))),
        valueInput(r),
        h('label.field', h('span', 'Betrag'), h('input.num', { type: 'text', inputmode: 'decimal', value: ['pctFreight', 'pctValue'].includes(r.calc) ? de(r.amount) : money(r.amount), onchange: (e) => { r.amount = num(e.target.value) ?? 0; mark(); } })),
        h('label.field', h('span', 'Berechnung'), h('select', { onchange: (e) => { r.calc = e.target.value; mark(); } }, F.RULE_CALCS.map(([v, l]) => h('option', { value: v, selected: v === r.calc }, l)))),
        h('label.field', h('span', 'min. / max. €'), h('div.row', h('input.num', { type: 'text', inputmode: 'decimal', value: de(r.min), placeholder: 'min', style: { width: '64px' }, onchange: (e) => { r.min = num(e.target.value); mark(); } }),
          h('input.num', { type: 'text', inputmode: 'decimal', value: de(r.max), placeholder: 'max', style: { width: '64px' }, onchange: (e) => { r.max = num(e.target.value); mark(); } }))),
        h('label.field', h('span', 'nur Länder'), h('input', { type: 'text', value: r.countries || '', placeholder: 'alle', onchange: (e) => { r.countries = e.target.value.toUpperCase(); mark(); } })),
        h('label.check', h('input', { type: 'checkbox', checked: r.fuel !== false, onchange: (e) => { r.fuel = e.target.checked; mark(); } }), 'mit Kraftstoffzuschlag')),
      h('div.rule-tools', h('button.btn.ghost.sm', { title: 'nach oben', disabled: i === 0, onclick: () => { t.rules.splice(i - 1, 0, t.rules.splice(i, 1)[0]); drawRules(); mark(); } }, '↑'),
        h('button.btn.ghost.sm', { title: 'kopieren', onclick: () => { t.rules.splice(i + 1, 0, JSON.parse(JSON.stringify(r))); drawRules(); mark(); } }, '⧉'),
        h('button.btn.ghost.sm', { title: 'entfernen', onclick: () => { t.rules.splice(i, 1); drawRules(); mark(); } }, '✕')))),
    h('div.row.wrap', { style: { marginTop: '10px' } },
      h('button.btn.sm.primary', { onclick: () => { t.rules.push({ label: '', calc: 'shipment', amount: 0, when: 'always', fuel: true }); drawRules(); mark(); } }, '+ Zuschlag'),
      h('button.btn.sm', { onclick: () => { const car = carrierOf(t.carrier); let n = 0; for (const s of car.services.filter(s => s.products.includes(t.product))) if (!t.rules.some(r => r.when === 'service' && r.value === s.code)) { t.rules.push({ label: '', calc: 'shipment', amount: 0, when: 'service', value: s.code, fuel: true }); n++; } drawRules(); mark(); toast(n ? `${n} Services übernommen – Preise eintragen` : 'Alle Services des Produkts sind schon da', n ? 'ok' : ''); } }, '+ Services des Produkts'),
      PRESETS.map(([l, r]) => h('button.btn.sm', { onclick: () => { t.rules.push({ fuel: true, ...JSON.parse(JSON.stringify(r)) }); drawRules(); mark(); } }, `+ ${l}`))),
    h('div.small.muted', { style: { marginTop: '6px' } }, 'Zuschläge werden von oben nach unten addiert. Bedingungen „Gurtmaß“, „Länge“ und „Packstück schwerer als“ gelten je Packstück; „% vom Wert“ nimmt den Nachnahmebetrag bzw. Versicherungswert des Services – z. B. Nachnahme: 2,50 € je Sendung plus eine zweite Regel 1 % vom Wert, min. 1 €. Staffeln nach Wert über „nur bei Wert über/bis“.'));

  // Probe rechnen
  const probe = { country: 'DE', postalCode: '', shipDate: today(), consigneeType: 'address', parcels: [{ weight: 2 }], services: {} };
  const testOut = h('div');
  const testBox = h('div');
  const test = () => {
    let r = null, err = null;
    try { r = F.calcCost(t, { ...probe, parcels: probe.parcels.map(p => ({ ...p, weight: num(p.weight) || 0, length: num(p.length), width: num(p.width), height: num(p.height) })) }, fuel[t.carrier] || [], { serviceLabel: svcLabel(t.carrier) }); }
    catch (e) { err = e.message; }
    clear(testOut, err ? h('div.msg.err', err) : !r ? h('div.msg.warn', 'Nach dieser Liste nicht berechenbar – keine passende Zone oder Gewicht über der höchsten Stufe.')
      : h('table.list.compact', h('tbody', r.lines.map(l => h('tr', h('td', l.label), h('td.num', eur(l.amount)))),
        h('tr', h('td', h('b', `Summe (Zone ${r.zone}, abgerechnet ${nf(r.billableWeight, r.billableWeight % 1 ? 2 : 0)} kg)`)), h('td.num', h('b', eur(r.total)))))));
  };
  const drawTest = () => {
    const car = carrierOf(t.carrier);
    const pIn = (p, k, ph, w = '62px') => h('input.num', { type: 'text', inputmode: 'decimal', value: de(p[k]), placeholder: ph, style: { width: w }, oninput: (e) => { p[k] = e.target.value; test(); } });
    clear(testBox, h('div.grid.g4',
      h('label.field', h('span', 'Land'), h('input', { type: 'text', value: probe.country, maxlength: 2, oninput: (e) => { probe.country = e.target.value.toUpperCase(); test(); } })),
      h('label.field', h('span', 'PLZ'), h('input', { type: 'text', value: probe.postalCode, oninput: (e) => { probe.postalCode = e.target.value; test(); } })),
      h('label.field', h('span', 'Versanddatum'), h('input', { type: 'date', value: probe.shipDate, onchange: (e) => { probe.shipDate = e.target.value; test(); } })),
      h('label.field', h('span', 'Empfängerart'), h('select', { onchange: (e) => { probe.consigneeType = e.target.value; test(); } }, F.CONSIGNEE_TYPES.map(([v, l]) => h('option', { value: v }, l))))),
    h('div.stack', { style: { marginTop: '6px' } }, probe.parcels.map((p, i) => h('div.row.wrap', h('span.small.muted', `Packstück ${i + 1}`), pIn(p, 'weight', 'kg'), pIn(p, 'length', 'L cm'), pIn(p, 'width', 'B cm'), pIn(p, 'height', 'H cm'),
      probe.parcels.length > 1 ? h('button.btn.ghost.sm', { onclick: () => { probe.parcels.splice(i, 1); drawTest(); test(); } }, '✕') : null)),
      h('div', h('button.btn.sm', { onclick: () => { probe.parcels.push({ weight: 2 }); drawTest(); test(); } }, '+ Packstück'))),
    h('div.row.wrap', { style: { marginTop: '6px' } }, car.services.filter(s => s.products.includes(t.product)).slice(0, 12).map(s => {
      const amount = s.type === 'amount' || s.code === 'cashOnDelivery' || s.code === 'cod' || s.code === 'cash';
      return h('label.check', h('input', { type: 'checkbox', checked: !!probe.services[s.code], onchange: (e) => { if (e.target.checked) probe.services[s.code] = amount ? { amount: 100 } : true; else delete probe.services[s.code]; drawTest(); test(); } }),
        s.label.replace(/\s*\(.*\)$/, ''), amount && probe.services[s.code] ? h('input.num', { type: 'text', inputmode: 'decimal', value: de(probe.services[s.code].amount), style: { width: '70px', marginLeft: '4px' }, oninput: (e) => { probe.services[s.code] = { amount: num(e.target.value) || 0 }; test(); } }) : null);
    })), testOut);
  };

  // Speichern & Aktionen
  const save = async () => {
    const c = F.checkTable(t);
    if (c.errors.length) { toast(c.errors[0], 'err', 6000); return; }
    try {
      const r = isNew ? await post('/fcc/rates', t) : await put(`/fcc/rates/${t.id}`, t);
      dirty = false;
      toast('Gespeichert', 'ok');
      if (r.warnings?.length) toast(r.warnings.join(' · '), 'warn', 9000);
      if (isNew) go(r.id); else { Object.assign(t, r); dirtyTag.style.display = 'none'; }
    } catch (e) { toast(e.message, 'err', 8000); }
  };
  const back = async () => { if (dirty && !await confirmDlg('Änderungen verwerfen?', { ok: 'Verwerfen', danger: true })) return; go(''); };
  const copyDialog = () => {
    const f = { name: h('input', { type: 'text', value: t.name.replace(/\d{4}/, (y) => String(+y + 1)) + (/\d{4}/.test(t.name) ? '' : ' (neu)') }), from: h('input', { type: 'date', value: `${new Date().getFullYear() + 1}-01-01` }), pct: h('input.num', { type: 'text', inputmode: 'decimal', placeholder: '0' }), sur: h('input', { type: 'checkbox', checked: true }), end: h('input', { type: 'checkbox', checked: true }) };
    modal('Kopieren – neue Preisrunde', h('div.stack', h('div.small', 'Legt eine Kopie an, z. B. für die Preiserhöhung zum Jahreswechsel. Die bisherige Liste kann automatisch zum Vortag enden.'),
      h('div.grid.g2', h('label.field.s2', h('span', 'Bezeichnung'), f.name), h('label.field', h('span', 'Gültig ab'), f.from), h('label.field', h('span', 'Preise ändern um %'), f.pct),
        h('label.check', f.sur, 'Zuschläge in € mit ändern'), h('label.check', f.end, 'bisherige Liste zum Vortag beenden'))), { buttons: [
      { label: 'Abbrechen', onClick: c => c() },
      { label: 'Kopie anlegen', cls: 'primary', onClick: async (c) => {
        if (dirty) { toast('Erst speichern', 'warn'); return; }
        try { const r = await post(`/fcc/rates/${t.id}/copy`, { name: f.name.value, validFrom: f.from.value || null, percent: num(f.pct.value) || 0, surcharges: f.sur.checked, endPrevious: f.end.checked }); c(); toast('Kopie angelegt', 'ok'); go(r.id); }
        catch (e) { toast(e.message, 'err'); }
      } }] });
  };
  const st = isNew ? null : F.tableState(t, today());

  drawGeneral(); drawZones(); drawPrices(); drawOptions(); drawRules(); drawTest(); check(); test();
  const panel = (title, body, note) => h('div.panel', h('div.panel-h', h('h2', title), note ? h('span.small.muted', note) : null), h('div.panel-b', body));
  clear(box,
    h('div.page-h', h('a', { href: '#/frachtkosten/preise', onclick: (e) => { e.preventDefault(); back(); } }, '← Preislisten'),
      h('h1', isNew ? 'Neue Preisliste' : t.name), st ? h(`span.tag${STATE_TAG[st][1] ? '.' + STATE_TAG[st][1] : ''}`, STATE_TAG[st][0]) : null, dirtyTag,
      h('div.actions',
        !isNew ? h('button.btn', { onclick: copyDialog }, 'Kopieren / neue Preisrunde') : null,
        !isNew ? h('a.btn', { href: `/api/v1/fcc/rates/export?ids=${t.id}` }, 'Exportieren') : null,
        !isNew ? h('button.btn.danger', { onclick: async () => { if (await confirmDlg(`Preisliste „${t.name}“ löschen? Bereits berechnete Sendungen behalten ihre Kosten.`, { danger: true, ok: 'Löschen' })) { await del(`/fcc/rates/${t.id}`); dirty = false; go(''); } } }, 'Löschen') : null,
        h('button.btn.primary', { onclick: save }, 'Speichern'))),
    !isNew && t.updatedAt ? h('div.small.muted', `Zuletzt geändert ${dt(t.updatedAt)}${t.updatedBy ? ` von ${t.updatedBy}` : ''}`) : null,
    msgs,
    panel('Allgemein', general),
    panel('Zonen', zonesBox),
    panel('Preise je Packstück', pricesBox),
    panel('Abrechnungsgewicht und Mindestpreis', optBox),
    panel('Zuschläge und Services', rulesBox),
    panel('Probe rechnen', testBox, 'rechnet live mit den Werten oben – auch ungespeichert'),
    h('div.row', { style: { justifyContent: 'flex-end' } }, h('button.btn.primary', { onclick: save }, 'Speichern')));
  return () => { /* nichts aufzuräumen */ };
}
