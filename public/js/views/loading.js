// Verladekontrolle: Ladung anlegen, Packstücke scannen, Vollständigkeit prüfen
import { h, clear, toast, kg, dt, today, carTag, statusTag, confirmDlg, modal, form } from '../dom.js';
import { get, post } from '../api.js';
import { state, can } from '../state.js';

function beep(ok) {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = ok ? 880 : 220; o.type = ok ? 'sine' : 'square';
    g.gain.value = 0.08; o.connect(g); g.connect(ac.destination);
    o.start(); o.stop(ac.currentTime + (ok ? 0.08 : 0.35));
  } catch { /* ohne Ton */ }
}

export async function render(root, params) {
  if (params[0]) return detail(root, Number(params[0]));
  const loads = await get('/loads');
  const create = () => {
    const f = form([
      { key: 'carrier', label: 'Frachtführer', type: 'select', options: state.meta.carriers.map(c => [c.id, c.name]) },
      { key: 'name', label: 'Bezeichnung', placeholder: 'z. B. Tour Nachmittag' },
      { key: 'loadDate', label: 'Versanddatum der Packstücke', type: 'date', default: today() },
      { key: 'plate', label: 'Kennzeichen (optional)' },
    ]);
    modal('Neue Ladung', f.el, { buttons: [{ label: 'Abbrechen', onClick: c => c() }, { label: 'Anlegen', cls: 'primary', onClick: async (c) => {
      try { const l = await post('/loads', { ...f.get(), clientId: state.meta.clients.length > 1 ? state.clientId : null }); c(); location.hash = `#/verladung/${l.id}`; } catch (e) { toast(e.message, 'err'); }
    } }] });
  };
  clear(root, h('div.page', h('div.panel',
    h('div.panel-h', h('h2', 'Ladungen'), h('div.actions', can('versand') ? h('button.btn.primary', { onclick: create }, '+ Neue Ladung') : null)),
    h('div.panel-b.tight', h('table.list', h('thead', h('tr', ['Nr.', 'Bezeichnung', 'Frachtführer', 'Datum', 'Kennzeichen', 'Verladen', 'Status', 'Angelegt'].map(t => h('th', t)))),
      h('tbody', loads.length ? loads.map(l => h('tr.click', { onclick: () => { location.hash = `#/verladung/${l.id}`; } }, h('td', l.id), h('td', h('b', l.name)), h('td', carTag(l.carrier, l.carrierName)), h('td', dt(l.load_date, false)), h('td', l.plate || ''), h('td.num', l.loaded), h('td', statusTag(l.status)), h('td.small.muted', `${dt(l.created_at)} ${l.created_by || ''}`))) : h('tr', h('td.empty', { colspan: 8 }, 'Noch keine Ladung angelegt'))))))));
}

async function detail(root, id) {
  let load = await get(`/loads/${id}`);
  const input = h('input', { type: 'text', placeholder: 'Packstück scannen …', autocomplete: 'off', style: { height: '44px', fontSize: '18px', fontFamily: 'var(--mono)' } });
  const fb = h('div');
  const prog = h('div');
  const table = h('div');
  const draw = () => {
    const { expected, loaded } = load.counts;
    const pct = expected ? Math.round(loaded / expected * 100) : 0;
    clear(prog, h('div.row.between', h('b', `${loaded} von ${expected} Packstücken verladen`), h('span.muted', `${pct} %`)), h('div.bar', h('div', { style: { width: `${pct}%` } })));
    clear(table, h('table.list.compact', h('thead', h('tr', ['Sendung', 'Referenz', 'Empfänger', 'Ort', 'Packstücke', ''].map(t => h('th', t)))),
      h('tbody', load.shipments.map(s => h('tr', h('td', h('a', { href: `#/sendungen/${s.shipmentId}` }, s.shipmentId)), h('td', s.reference || ''), h('td', s.name1), h('td', s.city), h('td.num', `${s.loaded}/${s.total}`),
        h('td', s.loaded === s.total ? h('span.tag.ok', 'vollständig') : s.loaded ? h('span.tag.warn', 'teilweise') : h('span.tag', 'fehlt')))))),
    h('details', { style: { marginTop: '10px' } }, h('summary.muted', 'Packstücke einzeln'), h('table.list.compact', h('tbody', load.parcels.map(p => h('tr', h('td.mono', p.tracking_number), h('td', p.name1), h('td.num', kg(p.weight)), h('td.small', p.loaded_at ? dt(p.loaded_at) : h('span.tag.warn', 'nicht verladen')),
      h('td', p.loaded_at && load.status === 'open' && can('versand') ? h('button.btn.ghost.sm', { onclick: async () => { load = await post(`/loads/${id}/unload`, { parcelId: p.id }); draw(); } }, 'entfernen') : null)))))));
  };
  input.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = input.value.trim();
    input.value = '';
    if (!code) return;
    try {
      const r = await post(`/loads/${id}/scan`, { code });
      load = r.load;
      clear(fb, h(`div.scanfb.${r.result.level}`, r.result.message));
      beep(r.result.ok);
      draw();
    } catch (ex) { clear(fb, h('div.scanfb.error', ex.message)); beep(false); }
  });
  const close = async () => {
    const missing = load.counts.expected - load.counts.loaded;
    if (!await confirmDlg(missing ? `Es fehlen noch ${missing} Packstück(e). Ladung trotzdem abschließen?` : 'Ladung abschließen?', { ok: 'Abschließen', danger: !!missing })) return;
    load = await post(`/loads/${id}/close`); render2();
  };
  const render2 = () => {
    clear(root, h('div.page',
      h('div.page-h', h('a.btn.ghost', { href: '#/verladung' }, '← Ladungen'), h('h1', load.name), carTag(load.carrier, load.carrierName), statusTag(load.status), h('span.muted', `${dt(load.load_date, false)}${load.plate ? ' · ' + load.plate : ''}`),
        h('div.actions', h('a.btn', { href: `/api/v1/loads/${id}/pdf`, target: '_blank' }, 'Ladeliste (PDF)'), load.status === 'open' && can('versand') ? h('button.btn.primary', { onclick: close }, 'Ladung abschließen') : null)),
      h('div.grid.g2',
        h('div.panel', h('div.panel-b.stack', load.status === 'open' && can('versand') ? input : h('div.msg.info', 'Ladung ist abgeschlossen'), fb, prog)),
        h('div.panel', h('div.panel-h', h('h2', 'Sendungen')), h('div.panel-b', table)))));
    draw();
    setTimeout(() => input.focus(), 30);
  };
  render2();
}
