// Tagesabschluss je Frachtführer-Konto
import { alertBanner } from '../alerts.js';
import { h, clear, toast, kg, dt, carTag, statusTag, modeTag, confirmDlg, modal } from '../dom.js';
import { get, post } from '../api.js';
import { state, can } from '../state.js';
import { handlePrintResults } from '../print-client.js';

const DOCNAME = { list: 'Bruttosummenliste', manifest: 'Einlieferungsliste FF', dg_list: '1000-Punkte-Liste' };

export async function render(root) {
  const ovBody = h('tbody');
  const histBody = h('tbody');
  const selected = new Set();

  async function load() {
    const [ov, hist] = await Promise.all([get('/dayclose'), get('/dayclose/history?limit=60')]);
    clear(ovBody, ov.length ? ov.map(a => {
      const cb = h('input', { type: 'checkbox', disabled: !a.open.n, checked: selected.has(a.accountId), onchange: (e) => { e.target.checked ? selected.add(a.accountId) : selected.delete(a.accountId); } });
      return h('tr',
        h('td', can('versand') ? cb : null),
        h('td', a.clientName), h('td', carTag(a.carrier, a.carrierName)), h('td', a.accountName, ' ', modeTag(a.mode)),
        h('td.num', a.open.n ? h('b', a.open.n) : h('span.muted', '0')), h('td.num', a.open.parcels), h('td.num.nowrap', kg(a.open.weight)),
        h('td.small', a.open.oldest && a.open.oldest < new Date().toLocaleDateString('sv-SE') ? h('span.tag.warn', `seit ${dt(a.open.oldest, false)}`) : a.futureCount ? h('span.muted', `${a.futureCount} vordatiert`) : ''),
        h('td.small', a.autoCloseTime ? `automatisch ${a.autoCloseTime} Uhr` : h('span.muted', 'manuell')),
        h('td.small', a.last ? [dt(a.last.created_at), ' ', statusTag(a.last.status)] : h('span.muted', '–')),
        h('td.nowrap',
          a.open.n ? h('button.btn.sm', { onclick: () => showOpen(a) }, 'Liste') : null, ' ',
          a.open.n && can('versand') ? h('button.btn.sm.primary', { onclick: () => run([a.accountId], `${a.carrierName} – ${a.accountName}: ${a.open.n} Sendung(en)`) }, 'Abschließen') : null));
    }) : h('tr', h('td.empty', { colspan: 11 }, 'Keine aktiven Frachtführer-Konten')));
    clear(histBody, hist.length ? hist.map(c => h('tr.click', { onclick: () => showClose(c.id) },
      h('td.mono', c.id), h('td.nowrap', dt(c.created_at)), h('td', carTag(c.carrier, c.carrierName)), h('td', c.account_name),
      h('td', statusTag(c.status), c.automatic ? h('span.tag', { style: { marginLeft: '4px' } }, 'auto') : null),
      h('td.num', c.shipment_count), h('td.num', c.parcel_count), h('td.num.nowrap', kg(c.total_weight)), h('td.small', c.created_by || ''), h('td.small', c.message || ''))) : h('tr', h('td.empty', { colspan: 10 }, 'Noch kein Tagesabschluss')));
  }

  async function showOpen(a) {
    const rows = await get(`/dayclose/open/${a.accountId}`);
    modal(`Offene Sendungen – ${a.carrierName} ${a.accountName}`, h('table.list.compact', h('thead', h('tr', ['Nr.', 'Datum', 'Sendungsnummer', 'Referenz', 'Empfänger', 'PLZ / Ort', 'Pak.', 'Gewicht'].map(t => h('th', t)))),
      h('tbody', rows.map(s => h('tr.click', { onclick: () => { location.hash = `#/sendungen/${s.id}`; document.querySelector('.modal-bg')?.remove(); } }, h('td', s.id), h('td', dt(s.ship_date, false)), h('td.mono.small', (s.tracking_numbers || '').replaceAll(',', ', ')), h('td', s.reference || ''), h('td', s.name1), h('td', `${s.postal_code} ${s.city}`), h('td.num', s.parcel_count), h('td.num', kg(s.total_weight)))))), { wide: true });
  }

  async function showClose(id) {
    const c = await get(`/dayclose/${id}`);
    modal(`Tagesabschluss Nr. ${c.id} – ${c.carrierName} ${c.account_name}`, h('div.stack',
      h('div.row.wrap', statusTag(c.status), h('span', `${c.shipment_count} Sendungen · ${c.parcel_count} Packstücke · ${kg(c.total_weight)}`), h('span.muted', dt(c.created_at))),
      c.message ? h('div.msg.info', c.message) : null,
      h('div.row.wrap', c.documents.map(d => h('a.btn.sm', { href: `/api/v1/documents/${d.id}/content`, target: '_blank' }, DOCNAME[d.kind] || d.kind, ` (${d.format})`))),
      c.transfers?.length ? h('div.stack', h('h3', 'Datenübertragung an den Frachtführer'), c.transfers.map(t => h('div.row.wrap',
        statusTag(t.status === 'sent' ? 'ok' : t.status === 'pending' ? 'queued' : 'error'), h('span.mono.small', t.filename), h('span.small.muted', t.message || (t.sent_at ? `gesendet ${dt(t.sent_at)}` : '')),
        can('admin') ? h('a.btn.sm', { href: `/api/v1/admin/transfers/${t.id}/content` }, 'Datei') : null,
        can('admin') && t.status !== 'sent' ? h('button.btn.sm', { onclick: async () => { const r = await post(`/admin/transfers/${t.id}/send`); toast(r.ok ? 'Übertragen' : r.error, r.ok ? 'ok' : 'err', 6000); } }, 'Erneut senden') : null))) : null,
      h('table.list.compact', h('thead', h('tr', ['Nr.', 'Sendungsnummer', 'Referenz', 'Empfänger', 'Ort', 'Pak.', 'Gewicht'].map(t => h('th', t)))),
        h('tbody', c.shipments.map(s => h('tr', h('td', s.id), h('td.mono.small', (s.tracking_numbers || '').replaceAll(',', ', ')), h('td', s.reference || ''), h('td', s.name1), h('td', `${s.postal_code} ${s.city}`), h('td.num', s.parcel_count), h('td.num', kg(s.total_weight)))))),
    ), { wide: true });
  }

  let busy = false;
  async function run(ids, text) {
    if (!ids.length) { toast('Bitte Konten markieren'); return; }
    if (busy) { toast('Tagesabschluss läuft noch …'); return; }
    if (!await confirmDlg(`Tagesabschluss durchführen?\n${text}\nDanach können diese Sendungen nicht mehr storniert werden.`, { ok: 'Abschließen' })) return;
    busy = true;
    const buttons = [...root.querySelectorAll('button')].filter(b => /abschließen/i.test(b.textContent));
    buttons.forEach(b => { b.disabled = true; b.dataset.label = b.textContent; b.textContent = 'Läuft …'; });
    try {
      const r = await post('/dayclose', { accountIds: ids, stationId: state.stationId, print: true });
      for (const x of r.results) {
        if (x.ok) { toast(`Abschluss Nr. ${x.close.id}: ${x.close.shipment_count} Sendung(en) – ${x.close.message || 'OK'}`, x.close.status === 'ok' ? 'ok' : 'warn', 6000); await handlePrintResults(x.print); }
        else toast(x.error, 'err', 10000);
      }
    } catch (e) {
      toast(`Tagesabschluss fehlgeschlagen: ${e.message}`, 'err', 10000);
    } finally {
      busy = false;
      buttons.forEach(b => { b.disabled = false; b.textContent = b.dataset.label; });
      selected.clear();
      load();
    }
  }

  clear(root, h('div.page',
    alertBanner(a => a.key.startsWith('transfer:')),
    h('div.panel',
      h('div.panel-h', h('h2', 'Offene Sendungen je Konto'), h('div.actions', can('versand') ? h('button.btn.primary', { onclick: () => run([...selected], `${selected.size} Konto/Konten`) }, 'Markierte abschließen') : null)),
      h('div.panel-b.tight', h('table.list', h('thead', h('tr', h('th'), ...['Mandant', 'Frachtführer', 'Konto', 'Sendungen', 'Pakete', 'Gewicht', '', 'Abschluss', 'Letzter Abschluss', ''].map(t => h('th', { class: ['Sendungen', 'Pakete', 'Gewicht'].includes(t) ? 'num' : '' }, t)))), ovBody))),
    h('div.panel',
      h('div.panel-h', h('h2', 'Bisherige Abschlüsse')),
      h('div.panel-b.tight', h('table.list', h('thead', h('tr', ['Nr.', 'Zeit', 'Frachtführer', 'Konto', 'Status', 'Sendungen', 'Pakete', 'Gewicht', 'von', 'Meldung'].map(t => h('th', { class: ['Sendungen', 'Pakete', 'Gewicht'].includes(t) ? 'num' : '' }, t)))), histBody)))));
  await load();
}
