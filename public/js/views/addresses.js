// Adressbuch (Kundenstamm) und Deckadressen
import { h, clear, toast, form, modal, confirmDlg, debounce } from '../dom.js';
import { get, post, put, del, qs } from '../api.js';
import { state, can } from '../state.js';
import { countryList } from '/shared/countries.js';
import { parseCsv } from '/shared/csv.js';

const FIELDS = [
  { key: 'name1', label: 'Name / Firma', required: true, span: 'sall' }, { key: 'name2', label: 'Name 2' }, { key: 'name3', label: 'Name 3' },
  { key: 'street', label: 'Straße' }, { key: 'house_no', label: 'Hausnummer' }, { key: 'address_extra', label: 'Adresszusatz', span: 'sall' },
  { key: 'postal_code', label: 'PLZ' }, { key: 'city', label: 'Ort' },
  { key: 'country', label: 'Land', type: 'select', options: countryList().map(c => [c.code, `${c.code} – ${c.name}`]), default: 'DE' }, { key: 'state', label: 'Region' },
  { key: 'contact', label: 'Ansprechpartner' }, { key: 'phone', label: 'Telefon' }, { key: 'email', label: 'E-Mail' }, { key: 'customer_no', label: 'Kunden-Nr.' },
  { key: 'notes', label: 'Notiz', span: 'sall' },
];

export async function render(root) {
  let type = 'customer', q = '';
  const tbody = h('tbody');
  const load = async () => {
    const rows = await get(`/addresses${qs({ q, type, limit: 300 })}`);
    clear(tbody, rows.length ? rows.map(a => h('tr.click', { onclick: () => edit(a) }, h('td.mono.small', a.customer_no || ''), h('td', h('b', a.name1), a.name2 ? h('div.small.muted', a.name2) : null), h('td', [a.street, a.house_no].filter(Boolean).join(' ')), h('td', `${a.postal_code || ''} ${a.city || ''}`), h('td', a.country), h('td.small', [a.phone, a.email].filter(Boolean).join(' · '))))
      : h('tr', h('td.empty', { colspan: 6 }, 'Keine Adressen')));
  };
  const edit = (a) => {
    const f = form(FIELDS, a || { country: 'DE' });
    modal(a ? 'Adresse bearbeiten' : (type === 'cover' ? 'Neue Deckadresse' : 'Neue Adresse'), f.el, { wide: true, buttons: [
      ...(a && can('versand') ? [{ label: 'Löschen', cls: 'danger', onClick: async (c) => { if (await confirmDlg('Adresse löschen?', { danger: true, ok: 'Löschen' })) { await del(`/addresses/${a.id}`); c(); load(); } } }] : []),
      { label: 'Abbrechen', onClick: c => c() },
      ...(can('versand') ? [{ label: 'Speichern', cls: 'primary', onClick: async (c) => {
        try { const body = { ...f.get(), type, client_id: state.meta.clients.length > 1 ? state.clientId : null }; a ? await put(`/addresses/${a.id}`, body) : await post('/addresses', body); c(); load(); toast('Gespeichert', 'ok'); }
        catch (e) { toast(e.message, 'err'); }
      } }] : []),
    ] });
  };
  const importCsv = () => {
    const ta = h('textarea', { rows: 10, placeholder: 'Kundennummer;Name;Strasse;Hausnummer;PLZ;Ort;Land;Telefon;E-Mail' });
    const file = h('input', { type: 'file', accept: '.csv,.txt', onchange: async () => { ta.value = await file.files[0].text(); } });
    modal('Adressen importieren', h('div.stack', file, ta), { wide: true, buttons: [{ label: 'Abbrechen', onClick: c => c() }, { label: 'Importieren', cls: 'primary', onClick: async (c) => {
      const map = { kundennummer: 'customer_no', name: 'name1', name1: 'name1', firma: 'name1', name2: 'name2', name3: 'name3', strasse: 'street', straße: 'street', hausnummer: 'house_no', plz: 'postal_code', ort: 'city', land: 'country', telefon: 'phone', email: 'email', 'e-mail': 'email', ansprechpartner: 'contact' };
      const items = parseCsv(ta.value).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [map[k.toLowerCase()] || k, v]))).filter(r => r.name1).map(r => ({ ...r, type }));
      try { const r = await post('/addresses', { items }); c(); toast(`${r.ids.length} Adressen importiert`, 'ok'); load(); } catch (e) { toast(e.message, 'err'); }
    } }] });
  };
  clear(root, h('div.page', h('div.panel',
    h('div.panel-h.row.wrap',
      h('div.seg', [['customer', 'Kunden'], ['cover', 'Deckadressen']].map(([v, l]) => h(`button${type === v ? '.on' : ''}`, { onclick: (e) => { type = v; e.target.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.target)); load(); } }, l))),
      h('input', { type: 'search', placeholder: 'Name, Kunden-Nr., Ort, PLZ …', style: { width: '280px' }, oninput: debounce((e) => { q = e.target.value.trim(); load(); }, 250) }),
      h('div.actions', can('versand') ? [h('button.btn', { onclick: importCsv }, 'CSV importieren'), h('button.btn.primary', { onclick: () => edit(null) }, '+ Neu')] : null)),
    h('div.panel-b.tight', h('table.list', h('thead', h('tr', ['Kd.-Nr.', 'Name', 'Straße', 'PLZ / Ort', 'Land', 'Kontakt'].map(t => h('th', t)))), tbody)),
    h('div.panel-b.small.muted', 'Deckadressen erscheinen in der Versandmaske als abweichender Absender (Neutralversand / Streckengeschäft).'))));
  await load();
}
