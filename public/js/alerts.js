// Warnungen: Glocke im Kopf (mit Zähler), Liste als Dialog, Hinweisbanner auf einzelnen Seiten
import { h, clear, modal, dt, toast } from './dom.js';
import { get, post } from './api.js';
import { can } from './state.js';

let alerts = [];
const listeners = new Set();
const LEVEL = { error: ['Fehler', 'err'], warn: ['Warnung', 'warn'], info: ['Info', 'info'] };

export async function refreshAlerts() {
  try { alerts = await get('/alerts'); } catch { return alerts; }
  for (const fn of listeners) fn(alerts);
  return alerts;
}

const BELL = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';

function alertItem(a, close) {
  const [l, c] = LEVEL[a.level] || LEVEL.info;
  return h(`div.alert-item.${c}`,
    h('div.row.wrap', h(`span.tag.${c}`, l), h('b', a.title), a.count > 1 ? h('span.small.muted', `${a.count}×`) : null, h('span.small.muted', { style: { marginLeft: 'auto' } }, dt(a.updatedAt))),
    a.message ? h('div.small', { style: { marginTop: '4px' } }, a.message) : null,
    h('div.row', { style: { marginTop: '6px' } },
      a.link ? h('a.btn.sm', { href: a.link, onclick: () => close?.() }, 'Öffnen') : null,
      can('admin') ? h('button.btn.sm.ghost', { onclick: async () => { await post(`/alerts/${a.id}/resolve`); toast('Als erledigt markiert', 'ok'); await refreshAlerts(); close?.(); } }, 'Erledigt') : null));
}

export function openAlerts() {
  const body = h('div.stack');
  const draw = () => clear(body, alerts.length ? alerts.map(a => alertItem(a, () => m.close())) : h('div.msg.ok', 'Keine offenen Warnungen.'),
    h('div.small.muted', 'Warnungen verschwinden von selbst, sobald die Ursache behoben ist (z. B. Übertragung wieder erfolgreich). Per E-Mail benachrichtigen: Einstellungen → Einstellungen → Warnungen.'));
  draw();
  const m = modal('Warnungen', body, { onClose: () => listeners.delete(draw) });
  listeners.add(draw);
  refreshAlerts();
}

/** Glocke für den Seitenkopf */
export function bellButton() {
  const badge = h('span.badge');
  const btn = h('button.btn.ghost.bell', { type: 'button', title: 'Warnungen', 'aria-label': 'Warnungen', onclick: openAlerts, html: BELL });
  btn.append(badge);
  const draw = (list) => {
    badge.textContent = list.length ? String(list.length) : '';
    badge.className = `badge${list.length ? '' : ' empty'}${list.some(a => a.level === 'error') ? ' err' : list.length ? ' warn' : ''}`;
    btn.title = list.length ? `${list.length} Warnung(en)` : 'Keine Warnungen';
  };
  listeners.add(draw);
  draw(alerts);
  refreshAlerts();
  setInterval(refreshAlerts, 60_000);
  return btn;
}

/** Banner für eine Seite, z. B. nur Übertragungsfehler: alertBanner(a => a.key.startsWith('transfer:')) */
export function alertBanner(filter = () => true) {
  const box = h('div.stack');
  const draw = (list) => { const l = list.filter(filter); clear(box, l.map(a => alertItem(a))); };
  listeners.add(draw);
  draw(alerts);
  refreshAlerts();
  return box;
}
