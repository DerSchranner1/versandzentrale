// Sendungen: Recherche, Details, Nachdruck, Storno
import { h, clear, toast, kg, eur, dt, today, carTag, statusTag, modeTag, confirmDlg, copy, debounce, modal } from '../dom.js';
import { get, post, qs } from '../api.js';
import { state, can, carrier } from '../state.js';
import { countryName } from '/shared/countries.js';
import { handlePrintResults } from '../print-client.js';
import { renderZpl } from '../zpl-render.js';

export function render(root, params) {
  if (params[0]) return detail(root, Number(params[0]));
  return list(root);
}

const DELIVERY = { 'pre-transit': ['Daten übermittelt', ''], transit: ['unterwegs', 'info'], 'out-for-delivery': ['in Zustellung', 'info'], delivered: ['zugestellt', 'ok'], exception: ['Problem', 'err'], returned: ['Rücksendung', 'warn'], unknown: ['unbekannt', ''] };
const dlvTag = (st) => { if (!st) return h('span.muted.small', '–'); const [t, c] = DELIVERY[st] || [st, '']; return h(`span.tag${c ? '.' + c : ''}`, t); };

function list(root) {
  const f = { q: '', from: new Date(Date.now() - 6 * 86400_000).toLocaleDateString('sv-SE'), to: today(), carrier: '', status: '', delivery: '' };
  let offset = 0, rows = [], total = 0;
  const tbody = h('tbody');
  const info = h('span.muted');
  const more = h('button.btn', { onclick: () => load(true) }, 'Weitere laden');
  const qIn = h('input', { type: 'search', placeholder: 'Referenz, Name, Ort, PLZ, Sendungsnummer …', style: { width: '320px' }, oninput: debounce(() => { f.q = qIn.value.trim(); load(); }, 300) });
  const sel = (key, opts) => h('select', { style: { width: 'auto' }, onchange: (e) => { f[key] = e.target.value; load(); } }, opts.map(([v, l]) => h('option', { value: v, selected: f[key] === v }, l)));
  const date = (key) => h('input', { type: 'date', value: f[key], style: { width: '140px' }, onchange: (e) => { f[key] = e.target.value; load(); } });

  async function load(append = false) {
    offset = append ? offset + 100 : 0;
    const r = await get(`/shipments${qs({ ...f, limit: 100, offset, clientId: state.meta.clients.length > 1 ? state.clientId : '' })}`);
    total = r.total;
    rows = append ? rows.concat(r.rows) : r.rows;
    clear(tbody, rows.length ? rows.map(s => h('tr.click', { onclick: () => { location.hash = `#/sendungen/${s.id}`; } },
      h('td.mono', s.id), h('td.nowrap', dt(s.ship_date, false)), h('td', statusTag(s.status), ' ', modeTag(s.mode)),
      h('td.nowrap', carTag(s.carrier, s.carrierName), ' ', h('span.small', s.product)),
      h('td', s.reference || ''), h('td', s.name1), h('td.nowrap', `${s.postal_code || ''} ${s.city || ''}`), h('td', s.country),
      h('td.num', s.parcel_count), h('td.num.nowrap', kg(s.total_weight)), h('td.num.nowrap', s.cost != null ? eur(s.cost) : ''), h('td.nowrap', dlvTag(s.delivery_status)),
      h('td.mono.small', s.trackingNumbers.slice(0, 2).join(', '), s.trackingNumbers.length > 2 ? ` +${s.trackingNumbers.length - 2}` : ''),
      h('td.small.muted', s.created_by || ''))) : h('tr', h('td.empty', { colspan: 14 }, 'Keine Sendungen im gewählten Zeitraum')));
    info.textContent = `${rows.length} von ${total}`;
    more.classList.toggle('hidden', rows.length >= total);
  }

  clear(root, h('div.page',
    h('div.panel', h('div.panel-h.row.wrap',
      qIn, h('span.muted', 'von'), date('from'), h('span.muted', 'bis'), date('to'),
      sel('carrier', [['', 'Alle Frachtführer'], ...state.meta.carriers.map(c => [c.id, c.name])]),
      sel('status', [['', 'Alle Status'], ['created', 'offen'], ['queued', 'wartet (Notbetrieb)'], ['closed', 'abgeschlossen'], ['cancelled', 'storniert'], ['error', 'Fehler']]),
      sel('delivery', [['', 'Zustellung: alle'], ['open', 'noch nicht zugestellt'], ['delivered', 'zugestellt'], ['exception', 'Problem'], ['returned', 'Rücksendung']]),
      h('div.actions', info, h('a.btn', { href: '#', onclick: (e) => { e.preventDefault(); location.href = `/api/v1/stats/export${qs(f)}`; } }, 'CSV-Export'))),
    h('div.scroll', { style: { maxHeight: 'calc(100vh - 190px)' } }, h('table.list', h('thead', h('tr', ['Nr.', 'Datum', 'Status', 'Frachtführer', 'Referenz', 'Empfänger', 'PLZ / Ort', 'Land', 'Pak.', 'Gewicht', 'Kosten', 'Zustellung', 'Sendungsnummer', 'Benutzer'].map(t => h('th', { class: ['Pak.', 'Gewicht', 'Kosten'].includes(t) ? 'num' : '' }, t)))), tbody)),
    h('div.panel-b.row.end', more))));
  load().catch(e => toast(e.message, 'err'));
  setTimeout(() => qIn.focus(), 30);
}

function addrBlock(a = {}) {
  if (!a) return h('span.muted', '–');
  const lines = [a.name1, a.name2, a.name3,
    a.type === 'locker' ? `Packstation ${a.lockerId} · Postnr. ${a.postNumber}` : a.type === 'postoffice' ? `Postfiliale ${a.retailId}${a.postNumber ? ` · Postnr. ${a.postNumber}` : ''}` : a.type === 'parcelshop' ? `PaketShop ${a.parcelShopId}` : [a.street, a.houseNo].filter(Boolean).join(' '),
    a.addressExtra, `${a.postalCode || ''} ${a.city || ''}`, countryName(a.country)];
  return h('div', lines.filter(Boolean).map((l, i) => h(i === 0 ? 'b' : 'div', l)), a.contact || a.phone || a.email ? h('div.small.muted', { style: { marginTop: '4px' } }, [a.contact, a.phone, a.email].filter(Boolean).join(' · ')) : null);
}

function serviceText(s) {
  const c = carrier(s.carrier);
  const entries = Object.entries(s.services || {});
  if (!entries.length) return h('span.muted', 'keine');
  return h('div', entries.map(([k, v]) => {
    const def = c?.services.find(x => x.code === k);
    let val = '';
    if (def?.type === 'select') val = def.options.find(o => o[0] === v)?.[1] || v;
    else if (def?.type === 'group') val = Object.entries(v).map(([kk, vv]) => `${def.fields.find(f => f.code === kk)?.label || kk}: ${vv}`).join(', ');
    else if (v !== true) val = String(v);
    return h('div', '• ', def?.label || k, val ? h('span.muted', ` – ${val}`) : null);
  }));
}

async function detail(root, id) {
  let s;
  try { s = await get(`/shipments/${id}`); }
  catch (e) { clear(root, h('div.msg.err', e.message)); return; }
  const preview = h('div.preview', h('span.muted', 'Dokument anklicken für Vorschau'));
  const showDoc = async (d) => {
    const url = `/api/v1/documents/${d.id}/content`;
    const img = window.vzDemo?.docImage?.(d.id);   // Demo-Version: vorgerenderte Vorschau
    if (img) { clear(preview, h('img', { src: img, alt: 'Dokument', style: { maxWidth: '100%' } })); return; }
    if (d.format === 'PDF') { clear(preview, h('iframe', { src: url })); return; }
    if (d.format === 'PNG') { clear(preview, h('img', { src: url, style: { maxWidth: '100%' } })); return; }
    const zpl = await (await fetch(url)).text();
    const cs = await renderZpl(zpl);
    clear(preview, h('div.stack', cs.map(c => { c.style.width = '360px'; return c; }), h('details', h('summary.small.muted', 'ZPL-Quelltext'), h('pre.code', zpl))));
  };
  const reprint = async () => { try { const r = await post(`/shipments/${id}/reprint`, { stationId: state.stationId }); await handlePrintResults(r.print); toast('Nachdruck gesendet'); } catch (e) { toast(e.message, 'err'); } };
  const cancel = async () => {
    if (!await confirmDlg(`Sendung #${id} (${s.trackingNumbers.join(', ')}) beim Frachtführer stornieren?`, { ok: 'Stornieren', danger: true })) return;
    try { await post(`/shipments/${id}/cancel`); toast('Storniert', 'ok'); detail(root, id); } catch (e) { toast(e.message, 'err'); }
  };
  const notify = async () => { try { await post(`/shipments/${id}/notify`); toast('Versandavis gesendet', 'ok'); } catch (e) { toast(e.message, 'err'); } };
  const showLog = async () => {
    const rows = await get(`/logs/comm${qs({ shipmentId: id })}`);
    modal('Kommunikation mit dem Frachtführer', rows.length ? h('table.list.compact', h('thead', h('tr', ['Zeit', 'Vorgang', 'Status', 'Dauer'].map(t => h('th', t)))), h('tbody', rows.map(r => h('tr.click', { onclick: async () => { const full = await get(`/logs/comm/${r.id}`); modal(`${r.operation} ${r.status ?? ''}`, h('div.stack', h('div.mono.small', `${full.method} ${full.url}`), full.error ? h('div.msg.err', full.error) : null, h('h3', 'Anfrage'), h('pre.code', pretty(full.request)), h('h3', 'Antwort'), h('pre.code', pretty(full.response))), { wide: true }); } },
      h('td.nowrap', dt(r.ts)), h('td', r.operation), h('td', r.error ? h('span.tag.err', 'Fehler') : h(`span.tag.${r.status < 400 ? 'ok' : 'err'}`, r.status)), h('td.num', `${r.duration_ms} ms`))))) : h('div.empty', 'Keine Einträge (Simulation oder bereits bereinigt)'), { wide: true });
  };
  const active = s.status === 'created' || s.status === 'queued';
  // POD: Sendungsstatus und Zustellnachweis
  const podPanel = h('div.panel');
  const drawPod = (t) => clear(podPanel,
    h('div.panel-h', h('h2', 'Sendungsstatus'), dlvTag(t?.status), h('div.actions',
      ['created', 'closed'].includes(s.status) && can('versand') ? h('button.btn.sm', { onclick: async (e) => { e.target.disabled = true; try { drawPod(await post(`/shipments/${s.id}/tracking`)); } catch (er) { toast(er.message, 'err', 6000); } finally { e.target.disabled = false; } } }, 'Status abrufen') : null,
      t?.status === 'delivered' ? h('a.btn.sm', { href: `/api/v1/shipments/${s.id}/pod`, target: '_blank' }, t.pod.length ? 'Zustellnachweis (Frachtführer)' : 'Zustellnachweis') : null)),
    h('div.panel-b.stack',
      t?.status === 'delivered' ? h('div.msg.ok', h('div', h('b', 'Zugestellt '), t.deliveredAt ? dt(t.deliveredAt) : '', t.deliveredTo ? ` · übernommen von ${t.deliveredTo}` : '')) : null,
      t?.events?.length ? h('table.list.compact', h('tbody', t.events.map(e => h('tr', h('td.nowrap.small', dt(e.time)), h('td', dlvTag(e.status)), h('td.small', e.text || e.code, e.location ? h('span.muted', ` · ${e.location}`) : null), s.parcels.length > 1 ? h('td.mono.small', e.trackingNumber) : null))))
        : h('div.small.muted', ['created', 'closed'].includes(s.status) ? 'Noch kein Status abgerufen – wird automatisch regelmäßig aktualisiert.' : 'Kein Status (Sendung nicht beim Frachtführer).'),
      t?.checkedAt ? h('div.small.muted', `Zuletzt abgefragt ${dt(t.checkedAt)}${t.nextCheckAt ? ` · nächste Abfrage ${dt(t.nextCheckAt)}` : ''}`) : null));
  drawPod(null);
  get(`/shipments/${s.id}/tracking`).then(drawPod).catch(() => {});
  const retry = async () => { try { const r = await post(`/shipments/${s.id}/retry`); toast(r.ok ? 'Übertragen' : `Noch nicht möglich: ${r.error}`, r.ok ? 'ok' : 'err', 6000); detail(root, id); } catch (e) { toast(e.message, 'err'); } };
  clear(root, h('div.page',
    h('div.page-h', h('a.btn.ghost', { href: '#/sendungen' }, '← Liste'), h('h1', `Sendung #${s.id}`), statusTag(s.status), carTag(s.carrier, s.carrierName), modeTag(s.mode),
      h('div.actions',
        can('versand') && s.status !== 'cancelled' ? h('button.btn', { onclick: reprint }, 'Nachdruck') : null,
        can('versand') && s.consignee.email && s.status !== 'cancelled' ? h('button.btn', { onclick: notify }, 'Versandavis senden') : null,
        can('admin') ? h('button.btn', { onclick: showLog }, 'Kommunikation') : null,
        can('versand') && active ? h('button.btn.danger', { onclick: cancel }, 'Stornieren') : null)),
    s.status === 'queued' ? h('div.msg.warn', h('div', h('b', 'Notbetrieb: '), `${s.carrierName} war nicht erreichbar. Die Sendung wird automatisch übertragen (Versuch ${s.attempts}${s.nextAttempt ? `, nächster ${dt(s.nextAttempt)}` : ''}). Letzte Meldung: ${s.error || '–'}`),
      can('versand') ? h('button.btn.sm', { onclick: retry }, 'Jetzt übertragen') : null) : null,
    s.status === 'error' && s.error ? h('div.msg.err', h('b', 'Fehler: '), s.error) : null,
    h('div.grid.g3',
      h('div.panel', h('div.panel-h', h('h2', 'Empfänger')), h('div.panel-b', addrBlock(s.consignee))),
      h('div.panel', h('div.panel-h', h('h2', s.coverAddress ? 'Deckadresse (Absender auf Etikett)' : 'Absender')), h('div.panel-b', addrBlock(s.coverAddress || s.shipper))),
      h('div.panel', h('div.panel-h', h('h2', 'Sendung')), h('div.panel-b', h('table.list.compact', h('tbody',
        [['Produkt', s.productName], ['Konto', s.accountName], ['Mandant', s.clientName], ['Referenz', s.reference], ['Referenz 2', s.reference2], ['Versanddatum', dt(s.shipDate, false)],
          ['Gewicht', kg(s.totalWeight)], ['Frachtkosten', s.cost != null ? h('span', { title: (s.costDetail?.lines || []).map(l => `${l.label}: ${eur(l.amount)}`).join('\n') }, eur(s.cost), s.costDetail ? h('span.small.muted', ` · ${s.costDetail.table}, ${s.costDetail.zone}`) : null) : '–'],
          ['laut Rechnung', s.invoicedCost != null ? h(`span${Math.abs(s.invoicedCost - (s.cost || 0)) > 0.05 ? '.tag.warn' : ''}`, eur(s.invoicedCost)) : null], ['Retouren-Nr.', s.returnTrackingNumber], ['Erstellt', `${dt(s.createdAt)} · ${s.createdBy || ''} · ${s.source}`],
          ['Storniert', s.cancelledAt ? dt(s.cancelledAt) : null], ['Tagesabschluss', s.dayCloseId ? h('a', { href: '#/tagesabschluss' }, `Nr. ${s.dayCloseId} · ${dt(s.closedAt)}`) : null], ['Avis', s.notifiedAt ? dt(s.notifiedAt) : null]]
          .filter(([, v]) => v).map(([k, v]) => h('tr', h('td.muted', k), h('td', v))))))))),
    h('div.grid.g2',
      h('div.stack',
        h('div.panel', h('div.panel-h', h('h2', `Packstücke (${s.parcels.length})`)), h('div.panel-b.tight', h('table.list', h('thead', h('tr', ['#', 'Sendungsnummer', 'Gewicht', 'Maße', 'Verladen'].map(t => h('th', t)))),
          h('tbody', s.parcels.map(p => h('tr', h('td', p.seq), h('td.mono', p.trackingNumber, ' ', h('button.btn.ghost.sm', { onclick: () => copy(p.trackingNumber) }, '⧉'), p.trackingUrl ? h('a.small', { href: p.trackingUrl, target: '_blank', rel: 'noopener' }, 'Verfolgen') : null),
            h('td.nowrap', kg(p.weight)), h('td.small', p.length ? `${p.length}×${p.width}×${p.height} cm` : ''), h('td.small', p.loadedAt ? `${p.loadName} · ${dt(p.loadedAt)}` : ''))))))),
        podPanel,
        h('div.panel', h('div.panel-h', h('h2', 'Zusatzleistungen')), h('div.panel-b', serviceText(s))),
        s.customs ? h('div.panel', h('div.panel-h', h('h2', 'Zoll')), h('div.panel-b', h('div.small', `Art: ${s.customs.exportType} · Rechnung: ${s.customs.invoiceNo || '–'}`), h('table.list.compact', h('tbody', s.customs.items.map(i => h('tr', h('td', i.description), h('td.num', i.quantity), h('td.num', eur(i.value)), h('td.num', kg(i.weight)), h('td.mono', i.hsCode || ''), h('td', i.origin))))))) : null,
        s.dangerousGoods ? h('div.panel', h('div.panel-h', h('h2', 'Gefahrgut')), h('div.panel-b', s.dangerousGoods.map(d => h('div', `UN ${d.unNumber || '–'} ${d.description || ''} · Kat. ${d.category} · ${d.quantity} ${d.lq ? '· LQ' : ''}`)))) : null,
        h('div.panel', h('div.panel-h', h('h2', 'Druckaufträge')), h('div.panel-b.tight', s.printJobs.length ? h('table.list.compact', h('tbody', s.printJobs.map(j => h('tr', h('td.nowrap', dt(j.created_at)), h('td', j.printer || 'Browser'), h('td', statusTag(j.status)), h('td.small', j.error || ''),
          h('td', j.status === 'error' && can('versand') ? h('button.btn.sm', { onclick: async () => { const r = await post(`/print-jobs/${j.id}/retry`); await handlePrintResults(r.print); detail(root, id); } }, 'Wiederholen') : null))))) : h('div.empty', 'Keine')))),
      h('div.panel', h('div.panel-h', h('h2', 'Dokumente')), h('div.panel-b.stack',
        h('div.row.wrap', s.documents.map(d => h('div.row', h('button.btn.sm', { onclick: () => showDoc(d) }, `${{ label: 'Etikett', return_label: 'Retoure', customs: 'Zoll', cod: 'Nachnahme', test: 'Test' }[d.kind] || d.kind} ${d.format}`),
          h('a.btn.ghost.sm', { href: `/api/v1/documents/${d.id}/content?download=1`, title: 'Herunterladen' }, '⤓')))),
        preview))));
  const first = s.documents.find(d => d.kind === 'label');
  if (first) showDoc(first).catch(() => {});
}

function pretty(t) {
  if (!t) return '';
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; }
}
