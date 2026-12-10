// Einstieg: Anmeldung, Grundgerüst, Navigation
import { bellButton, refreshAlerts } from './alerts.js';
import { h, clear, toast, modal } from './dom.js';
import { get, post, setAuthHandler } from './api.js';
import { state, loadMeta, setStation, setClient, can } from './state.js';

const ROUTES = [
  { path: 'versand', title: 'Versandmaske', grp: 'Versand', role: 'versand', load: () => import('./views/ship.js') },
  { path: 'sendungen', title: 'Sendungen', grp: 'Versand', role: 'leser', load: () => import('./views/shipments.js') },
  { path: 'auftraege', title: 'Aufträge', grp: 'Versand', role: 'leser', load: () => import('./views/orders.js') },
  { path: 'stapel', title: 'Stapeldruck', grp: 'Versand', role: 'versand', load: () => import('./views/batch.js') },
  { path: 'tagesabschluss', title: 'Tagesabschluss', grp: 'Versand', role: 'leser', load: () => import('./views/dayclose.js') },
  { path: 'verladung', title: 'Verladekontrolle', grp: 'Versand', role: 'leser', load: () => import('./views/loading.js') },
  { path: 'adressen', title: 'Adressbuch', grp: 'Daten', role: 'leser', load: () => import('./views/addresses.js') },
  { path: 'statistik', title: 'Statistik', grp: 'Daten', role: 'leser', load: () => import('./views/stats.js') },
  { path: 'frachtkosten', title: 'Frachtkosten', grp: 'Daten', role: 'leser', load: () => import('./views/freight.js') },
  { path: 'protokoll', title: 'Protokolle', grp: 'Administration', role: 'admin', load: () => import('./views/logs.js') },
  { path: 'admin', title: 'Einstellungen', grp: 'Administration', role: 'admin', load: () => import('./views/admin.js') },
  { path: 'hilfe', title: 'Hilfe & Doku', grp: 'Hilfe', role: 'leser', load: () => import('./views/help.js') },
];

const LOGO = '<svg viewBox="0 0 32 32"><path d="M8 11l8-4 8 4v10l-8 4-8-4z" fill="none" stroke="#f4b740" stroke-width="2.2" stroke-linejoin="round"/><path d="M8 11l8 4 8-4M16 15v10" fill="none" stroke="#f4b740" stroke-width="2.2" stroke-linejoin="round"/></svg>';

let cleanup = null;
let shell = null;

function loginView(message) {
  const app = document.getElementById('app');
  const user = h('input', { type: 'text', autocomplete: 'username', autofocus: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password' });
  const err = h('div.msg.err.hidden');
  const submit = async (e) => {
    e.preventDefault();
    err.classList.add('hidden');
    try {
      const r = await post('/auth/login', { username: user.value.trim(), password: pw.value });
      state.user = r.user;
      await boot();
    } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); pw.select(); }
  };
  clear(app, h('div.login', h('form.box', { onsubmit: submit },
    h('div.logo', { html: LOGO.replace('<svg', '<svg width="26" height="26"') + '<span>versandzentrale</span>' }),
    h('div.stack',
      message ? h('div.msg.info', message) : null,
      h('label.field', h('span', 'Benutzer'), user),
      h('label.field', h('span', 'Passwort'), pw),
      err,
      h('button.btn.primary', { type: 'submit', style: { height: '36px', justifyContent: 'center' } }, 'Anmelden'),
      h('details.small.muted', h('summary', 'Passwort vergessen?'),
        h('div', { style: { marginTop: '6px' } }, 'Benutzer: den Administrator bitten, das Passwort unter Einstellungen → Benutzer neu zu setzen.'),
        h('div', { style: { marginTop: '6px' } }, 'Administrator: auf dem Server im Programmordner ', h('code', 'npm run reset-admin'), ' ausführen – das setzt ein neues Passwort für „admin“ und zeigt es an. Beim ersten Start steht das Erstpasswort in der Konsole.'))))));
  setTimeout(() => user.focus(), 20);
}

function passwordView(forced) {
  const old = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div.msg.err.hidden');
  const body = h('div.stack',
    forced ? h('div.msg.warn', 'Bitte vergib vor dem ersten Arbeiten ein eigenes Passwort (mind. 8 Zeichen).') : null,
    h('label.field', h('span', 'Bisheriges Passwort'), old),
    h('label.field', h('span', 'Neues Passwort'), n1),
    h('label.field', h('span', 'Neues Passwort wiederholen'), n2), err);
  const m = modal('Passwort ändern', body, { buttons: [
    ...(forced ? [] : [{ label: 'Abbrechen', onClick: (c) => c() }]),
    { label: 'Speichern', cls: 'primary', onClick: async (close) => {
      err.classList.add('hidden');
      if (n1.value !== n2.value) { err.textContent = 'Die neuen Passwörter stimmen nicht überein'; err.classList.remove('hidden'); return; }
      try { await post('/me/password', { oldPassword: old.value, newPassword: n1.value }); close(); toast('Passwort geändert', 'ok'); if (forced) { state.user.mustChangePassword = false; await boot(); } }
      catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
    } },
  ] });
  return m;
}

function buildShell() {
  const nav = h('nav.nav');
  let grp = null;
  for (const r of ROUTES) {
    if (!can(r.role)) continue;
    if (r.grp !== grp) { grp = r.grp; nav.append(h('div.grp', grp)); }
    nav.append(h('a', { href: `#/${r.path}`, dataset: { path: r.path } }, r.title));
  }
  const stationSel = h('select', { title: 'Packplatz', onchange: async (e) => { await setStation(Number(e.target.value) || null); window.dispatchEvent(new Event('vz:context')); toast(`Packplatz: ${e.target.selectedOptions[0].text}`); } },
    h('option', { value: '' }, '– kein Packplatz –'),
    state.meta.stations.map(s => h('option', { value: s.id, selected: s.id === state.stationId }, s.name)));
  const clientSel = h('select', { title: 'Mandant', onchange: (e) => { setClient(Number(e.target.value)); window.dispatchEvent(new Event('vz:context')); } },
    state.meta.clients.map(c => h('option', { value: c.id, selected: c.id === state.clientId }, c.name)));
  const title = h('div.title');
  const userBtn = h('button.btn.ghost', { onclick: () => {
    const m = modal(`${state.user.name || state.user.username}`, h('div.stack',
      h('div', h('span.muted', 'Rolle: '), { admin: 'Administrator', versand: 'Versand', leser: 'Nur lesen' }[state.user.role]),
      h('div.row', h('button.btn', { onclick: () => { m.close(); passwordView(false); } }, 'Passwort ändern'),
        h('button.btn.danger', { onclick: async () => { await post('/auth/logout').catch(() => {}); location.hash = ''; location.reload(); } }, 'Abmelden'))));
  } }, `👤 ${state.user.username}`);
  const main = h('main.main');
  const closeNav = () => root.classList.remove('nav-open');
  const menuBtn = h('button.btn.ghost.menu-btn', { type: 'button', 'aria-label': 'Menü', onclick: () => root.classList.toggle('nav-open') }, '☰');
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) closeNav(); });
  const root = h('div.shell',
    h('aside.side', h('div.logo', { html: LOGO + '<span>versandzentrale</span>' }), nav, h('div.foot', `Version ${state.meta.version}`)),
    h('div.nav-backdrop', { onclick: closeNav }),
    h('header.top', menuBtn, title, h('div.ctx',
      state.meta.clients.length > 1 ? [h('label', 'Mandant'), clientSel] : null,
      h('label', 'Packplatz'), stationSel, bellButton(), userBtn)),
    main);
  return { root, main, nav, title };
}

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || (can('versand') ? 'versand' : 'sendungen');
  const [path, ...rest] = hash.split('/');
  const r = ROUTES.find(x => x.path === path && can(x.role)) || ROUTES.find(x => can(x.role));
  for (const a of shell.nav.querySelectorAll('a')) a.classList.toggle('on', a.dataset.path === r.path);
  shell.title.textContent = r.title;
  document.title = `${r.title} · versandzentrale`;
  if (cleanup) { try { cleanup(); } catch { /* */ } cleanup = null; }
  document.querySelectorAll('.modal-bg').forEach(m => m.remove());
  const view = await r.load();
  clear(shell.main);
  try { cleanup = await view.render(shell.main, rest.map(decodeURIComponent)) || null; }
  catch (e) { shell.main.append(h('div.msg.err', `Fehler beim Laden: ${e.message}`)); console.error(e); }
}

async function boot() {
  try {
    if (!state.user) state.user = (await get('/me')).user;
  } catch { return loginView(); }
  if (state.user.mustChangePassword) { clear(document.getElementById('app')); return passwordView(true); }
  await loadMeta();
  shell = buildShell();
  clear(document.getElementById('app'), shell.root);
  window.onhashchange = () => { route(); refreshAlerts(); };
  await route();
}

setAuthHandler((what) => {
  if (what === 'login') { state.user = null; loginView('Sitzung abgelaufen – bitte neu anmelden.'); }
  if (what === 'password') passwordView(true);
});

boot();

export function reloadMeta() { return loadMeta(); }
