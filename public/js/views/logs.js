// Protokolle: Anwendung, Kommunikation mit Frachtführern, Audit
import { h, clear, dt, modal, debounce, carTag } from '../dom.js';
import { get, qs } from '../api.js';
import { state } from '../state.js';

function pretty(t) {
  if (!t) return '';
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; }
}

export async function render(root) {
  let tab = 'comm';
  const f = { level: '', category: '', q: '', carrier: '', errors: '' };
  const body = h('div');
  const filters = h('div.row.wrap');
  let rows = [];

  const LEVEL = { error: 'err', warn: 'warn', info: 'info', debug: '' };
  const showComm = async (id) => {
    const r = await get(`/logs/comm/${id}`);
    modal(`${r.carrier.toUpperCase()} · ${r.operation} · ${r.status ?? 'kein Status'}`, h('div.stack',
      h('div.mono.small', `${dt(r.ts)} · ${r.method} ${r.url} · ${r.duration_ms} ms`),
      r.shipment_id ? h('a', { href: `#/sendungen/${r.shipment_id}`, onclick: () => document.querySelector('.modal-bg')?.remove() }, `Sendung #${r.shipment_id}`) : null,
      r.error ? h('div.msg.err', r.error) : null,
      h('h3', 'Anfrage'), h('pre.code', pretty(r.request) || '–'), h('h3', 'Antwort'), h('pre.code', pretty(r.response) || '–')), { wide: true });
  };

  async function load(more = false) {
    const before = more && rows.length ? rows[rows.length - 1].id : '';
    let data;
    if (tab === 'app') data = await get(`/logs/app${qs({ level: f.level, category: f.category, q: f.q, before })}`);
    else if (tab === 'comm') data = await get(`/logs/comm${qs({ carrier: f.carrier, errors: f.errors, q: f.q, before })}`);
    else data = await get(`/logs/audit${qs({ q: f.q, before })}`);
    rows = more ? rows.concat(data) : data;
    let table;
    if (tab === 'app') table = h('table.list.compact', h('thead', h('tr', ['Zeit', 'Stufe', 'Bereich', 'Meldung', 'Benutzer'].map(t => h('th', t)))),
      h('tbody', rows.map(r => h('tr', { title: r.context || '' }, h('td.nowrap.small', dt(r.ts)), h('td', h(`span.tag.${LEVEL[r.level] || ''}`, r.level)), h('td.small', r.category), h('td', r.message, r.context ? h('div.small.muted.mono', r.context.slice(0, 200)) : null), h('td.small', r.username || '')))));
    else if (tab === 'comm') table = h('table.list.compact', h('thead', h('tr', ['Zeit', 'Frachtführer', 'Vorgang', 'HTTP', 'Dauer', 'Sendung', 'URL'].map(t => h('th', t)))),
      h('tbody', rows.map(r => h('tr.click', { onclick: () => showComm(r.id) }, h('td.nowrap.small', dt(r.ts)), h('td', carTag(r.carrier, state.meta.carriers.find(c => c.id === r.carrier)?.name)), h('td', r.operation),
        h('td', r.error ? h('span.tag.err', 'Netz') : h(`span.tag.${r.status < 300 ? 'ok' : r.status < 400 ? 'warn' : 'err'}`, r.status)), h('td.num.small', `${r.duration_ms} ms`), h('td', r.shipment_id || ''), h('td.mono.small', `${r.method} ${String(r.url).replace(/^https?:\/\/[^/]+/, '')}`.slice(0, 90))))));
    else table = h('table.list.compact', h('thead', h('tr', ['Zeit', 'Benutzer', 'Aktion', 'Objekt', 'Details', 'IP'].map(t => h('th', t)))),
      h('tbody', rows.map(r => h('tr', h('td.nowrap.small', dt(r.ts)), h('td', r.username || ''), h('td', r.action), h('td.small', [r.entity, r.entity_id].filter(Boolean).join(' #')), h('td.mono.small', (r.details || '').slice(0, 160)), h('td.small', r.ip || '')))));
    clear(body, rows.length ? table : h('div.empty', 'Keine Einträge'), rows.length >= 200 ? h('div.panel-b.row.end', h('button.btn', { onclick: () => load(true) }, 'Ältere laden')) : null);
  }

  function drawFilters() {
    const q = h('input', { type: 'search', placeholder: 'Suche im Inhalt …', value: f.q, style: { width: '260px' }, oninput: debounce((e) => { f.q = e.target.value.trim(); load(); }, 300) });
    const sel = (k, opts) => h('select', { style: { width: 'auto' }, onchange: (e) => { f[k] = e.target.value; load(); } }, opts.map(([v, l]) => h('option', { value: v, selected: f[k] === v }, l)));
    clear(filters,
      h('div.seg', [['comm', 'Kommunikation'], ['app', 'Anwendung'], ['audit', 'Audit']].map(([v, l]) => h(`button${tab === v ? '.on' : ''}`, { onclick: () => { tab = v; drawFilters(); load(); } }, l))),
      q,
      tab === 'app' ? [sel('level', [['', 'Alle Stufen'], ['error', 'Fehler'], ['warn', 'Warnung'], ['info', 'Info']]), sel('category', [['', 'Alle Bereiche'], ...['versand', 'druck', 'tagesabschluss', 'auth', 'mail', 'hotfolder', 'system', 'http'].map(c => [c, c])])] : null,
      tab === 'comm' ? [sel('carrier', [['', 'Alle Frachtführer'], ...state.meta.carriers.map(c => [c.id, c.name])]), sel('errors', [['', 'Alle'], ['1', 'Nur Fehler']])] : null);
  }

  drawFilters();
  clear(root, h('div.page', h('div.panel', h('div.panel-h', filters), h('div.panel-b.tight', body),
    h('div.panel-b.small.muted', 'Zugangsdaten werden vor dem Speichern maskiert, Etikettendaten gekürzt. Aufbewahrung unter Einstellungen → Allgemein.'))));
  await load();
}
