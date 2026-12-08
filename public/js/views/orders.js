// Aufträge (aus ERP, CSV oder API) – werden in der Versandmaske per Scan geladen
import { h, clear, toast, dt, statusTag, confirmDlg, modal, debounce } from '../dom.js';
import { get, post, del, qs } from '../api.js';
import { state, can } from '../state.js';

export async function render(root) {
  let status = 'open', q = '';
  const tbody = h('tbody');
  const load = async () => {
    const rows = await get(`/orders${qs({ status, q, clientId: state.meta.clients.length > 1 ? state.clientId : '' })}`);
    clear(tbody, rows.length ? rows.map(o => h('tr',
      h('td.mono', o.reference), h('td', statusTag(o.status)), h('td', o.data.consignee?.name1 || ''), h('td', `${o.data.consignee?.postalCode || ''} ${o.data.consignee?.city || ''}`), h('td', o.data.consignee?.country || ''),
      h('td.small', o.data.carrier || h('span.muted', 'auto')), h('td.small.muted', o.source || ''), h('td.small.muted', dt(o.createdAt)),
      h('td.nowrap',
        o.shipmentId ? h('a.btn.sm', { href: `#/sendungen/${o.shipmentId}` }, 'Sendung') : null,
        o.status === 'open' && can('versand') ? [h('a.btn.sm.primary', { href: '#/versand', onclick: () => sessionStorage.setItem('vz.scan', o.reference) }, 'Versenden'), ' ',
          h('button.btn.sm.ghost', { onclick: async () => { if (await confirmDlg(`Auftrag ${o.reference} löschen?`, { ok: 'Löschen', danger: true })) { await del(`/orders/${o.id}`); load(); } } }, '✕')] : null)))
      : h('tr', h('td.empty', { colspan: 9 }, 'Keine Aufträge')));
  };
  const imp = () => {
    const ta = h('textarea', { rows: 12, placeholder: 'Referenz;Name;Strasse;PLZ;Ort;Land;Gewicht\nA-1001;Firma Alpha GmbH;Industriestr. 5;90402;Nürnberg;DE;3,2' });
    const file = h('input', { type: 'file', accept: '.csv,.txt', onchange: async () => { ta.value = await file.files[0].text(); } });
    modal('Aufträge importieren (CSV)', h('div.stack',
      h('div.small.muted', 'Spaltennamen werden automatisch erkannt (z. B. Referenz, Name, Strasse, Hausnummer, PLZ, Ort, Land, E-Mail, Telefon, Gewicht, Anzahl, Frachtfuehrer, Produkt, Nachnahme). Trennzeichen ; , oder Tab.'),
      file, ta), { wide: true, buttons: [{ label: 'Abbrechen', onClick: c => c() }, { label: 'Importieren', cls: 'primary', onClick: async (c) => {
      try { const r = await post('/orders', { csv: ta.value, clientId: state.clientId }); c(); toast(`${r.created} neu, ${r.updated} aktualisiert${r.errors.length ? `, ${r.errors.length} Fehler` : ''}`, r.errors.length ? 'warn' : 'ok', 6000); if (r.errors.length) modal('Importfehler', h('div.msgs', r.errors.map(e => h('div.msg.err', `Zeile ${e.row}: ${e.message}`)))); load(); }
      catch (e) { toast(e.message, 'err'); }
    } }] });
  };
  clear(root, h('div.page', h('div.panel',
    h('div.panel-h.row.wrap',
      h('div.seg', [['open', 'Offen'], ['shipped', 'Versendet'], ['', 'Alle']].map(([v, l]) => h(`button${status === v ? '.on' : ''}`, { onclick: (e) => { status = v; e.target.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.target)); load(); } }, l))),
      h('input', { type: 'search', placeholder: 'Suche …', style: { width: '260px' }, oninput: debounce((e) => { q = e.target.value.trim(); load(); }, 300) }),
      h('div.actions', can('versand') ? h('button.btn', { onclick: imp }, 'CSV importieren') : null)),
    h('div.panel-b.tight', h('table.list', h('thead', h('tr', ['Referenz', 'Status', 'Empfänger', 'PLZ / Ort', 'Land', 'Frachtführer', 'Quelle', 'Eingang', ''].map(t => h('th', t)))), tbody)),
    h('div.panel-b.small.muted', 'Aufträge kommen per CSV, Hotfolder oder REST-API (POST /api/v1/orders) und werden in der Versandmaske durch Scannen der Referenz geladen.'))));
  await load();
}
