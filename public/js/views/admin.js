// Administration: Mandanten, Frachtführer-Konten, Drucker, Packplätze, Benutzer, Frachtkosten, Schnittstellen, Einstellungen, System
import { h, clear, toast, form, modal, confirmDlg, dt, carTag, modeTag, statusTag, nf, kg, copy } from '../dom.js';
import { get, post, put, del, qs } from '../api.js';
import { state, loadMeta } from '../state.js';
import { countryList } from '/shared/countries.js';
import { handlePrintResults } from '../print-client.js';
import { alertBanner } from '../alerts.js';

const SECTIONS = [
  ['mandanten', 'Mandanten'], ['konten', 'Frachtführer-Konten'], ['drucker', 'Drucker'], ['packplaetze', 'Packplätze'], ['benutzer', 'Benutzer'],
  ['offline', 'Offline & EDI'], ['schnittstellen', 'Schnittstellen'], ['einstellungen', 'Einstellungen'], ['system', 'System'],
];
const COUNTRY_OPTS = countryList().map(c => [c.code, `${c.code} – ${c.name}`]);
const ADDR = (prefix, label) => [
  { type: 'section', label },
  { key: `${prefix}.name1`, label: 'Name / Firma', span: 's2' }, { key: `${prefix}.name2`, label: 'Name 2' }, { key: `${prefix}.name3`, label: 'Name 3' },
  { key: `${prefix}.street`, label: 'Straße' }, { key: `${prefix}.houseNo`, label: 'Hausnummer' }, { key: `${prefix}.postalCode`, label: 'PLZ' }, { key: `${prefix}.city`, label: 'Ort' },
  { key: `${prefix}.country`, label: 'Land', type: 'select', options: COUNTRY_OPTS, default: 'DE' }, { key: `${prefix}.contact`, label: 'Ansprechpartner' },
  { key: `${prefix}.phone`, label: 'Telefon' }, { key: `${prefix}.email`, label: 'E-Mail' },
];
const flat = (o, p = '') => Object.entries(o || {}).reduce((a, [k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.assign(a, flat(v, `${p}${k}.`)) : (a[`${p}${k}`] = v, a)), {});
const unflat = (o) => { const r = {}; for (const [k, v] of Object.entries(o)) { const ks = k.split('.'); let x = r; ks.slice(0, -1).forEach(kk => { x = x[kk] = x[kk] || {}; }); x[ks[ks.length - 1]] = v; } return r; };
const opt = (list, empty) => [...(empty ? [['', empty]] : []), ...list];
const yes = (b) => b ? h('span.tag.ok', 'aktiv') : h('span.tag', 'inaktiv');

async function refresh() { await loadMeta(); }

export async function render(root, params) {
  const sec = SECTIONS.find(s => s[0] === params[0])?.[0] || 'mandanten';
  const content = h('div.stack');
  clear(root, h('div.page',
    h('div.panel', h('div.tabs', SECTIONS.map(([k, l]) => h(`button${k === sec ? '.on' : ''}`, { onclick: () => { location.hash = `#/admin/${k}`; } }, l)))),
    content));
  const fn = { mandanten: clients, konten: accounts, drucker: printers, packplaetze: stations, benutzer: users, frachtkosten: rates, offline: offlineSection, schnittstellen: interfaces, einstellungen: settings, system }[sec];
  await fn(content);
}

function listPanel(title, head, rows, onNew, note) {
  return h('div.panel',
    h('div.panel-h', h('h2', title), h('div.actions', onNew ? h('button.btn.primary', { onclick: onNew }, '+ Neu') : null)),
    h('div.panel-b.tight', rows.length ? h('table.list', h('thead', h('tr', head.map(t => h('th', t)))), h('tbody', rows)) : h('div.empty', 'Noch keine Einträge')),
    note ? h('div.panel-b.small.muted', note) : null);
}

// --- Mandanten -----------------------------------------------------------------
async function clients(box) {
  const list = await get('/admin/clients');
  const edit = (c) => {
    const f = form([{ key: 'code', label: 'Kürzel', required: true }, { key: 'name', label: 'Name', required: true }, { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
      ...ADDR('sender', 'Absenderadresse (erscheint auf dem Etikett)'), ...ADDR('returnAddress', 'Abweichende Retourenadresse (optional)')], c ? { ...flat({ sender: c.sender, returnAddress: c.returnAddress }), code: c.code, name: c.name, active: c.active } : { 'sender.country': 'DE', 'returnAddress.country': 'DE', active: true }, { cols: 4 });
    modal(c ? `Mandant ${c.name}` : 'Neuer Mandant', f.el, { wide: true, buttons: [
      ...(c ? [{ label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (!await confirmDlg(`Mandant ${c.name} löschen? (mit Sendungen nur deaktivieren)`, { danger: true, ok: 'Löschen' })) return; await del(`/admin/clients/${c.id}`); cl(); refresh(); clients(clear(box)); } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = unflat(f.get());
        if (!v.returnAddress?.name1) v.returnAddress = {};
        try { c ? await put(`/admin/clients/${c.id}`, v) : await post('/admin/clients', v); cl(); toast('Gespeichert', 'ok'); await refresh(); clients(clear(box)); } catch (e) { toast(e.message, 'err'); }
      } }] });
  };
  box.append(listPanel('Mandanten', ['Kürzel', 'Name', 'Absender', 'Status'], list.map(c => h('tr.click', { onclick: () => edit(c) }, h('td.mono', c.code), h('td', h('b', c.name)), h('td', [c.sender.name1, c.sender.street && `${c.sender.street} ${c.sender.houseNo || ''}`, `${c.sender.postalCode || ''} ${c.sender.city || ''}`].filter(Boolean).join(', ')), h('td', yes(c.active)))), () => edit(null),
    'Mandanten = Firmen, Marken oder Standorte mit eigener Absenderadresse und eigenen Frachtführer-Verträgen.'));
}

// --- Frachtführer-Konten ---------------------------------------------------------
const CARRIER_HELP = {
  dhl: h('div.msg.info', h('div', h('b', 'DHL Paket (Parcel DE Shipping API v2): '), 'Anbindung „Offline“ ist vorbereitet (Nummernkreis, Prüfziffern), wird aber erst mit dem DHL EDI-Pflichtenheft und der Labelfreigabe aktiv. Für Ausfälle „Notbetrieb“ aktivieren. ', 'Auf developer.dhl.com eine App anlegen und „Parcel DE Shipping (Post & Parcel Germany)“ freischalten – Client ID = API-Key, Client Secret = API-Secret. In der Testumgebung genügen API-Key und -Secret (Testbenutzer user-valid, EKP 3333333333). Für den Echtbetrieb GKP-Systembenutzer, EKP und ggf. Teilnahmen eintragen; DHL schaltet den Produktivzugang nach Prüfung frei.')),
  dpd: h('div.msg.info', h('div', h('b', 'DPD: '), 'Online = DPD Web Services (DELIS-ID + Passwort von DPD, Testsystem über esolutions.dpd.com) – Etiketten kommen von DPD. Offline = eigene Etiketten nach DPD-Paketscheinspezifikation: Routendatenbank und Paketnummernkreis vom Depot unter „Offline & EDI“ einspielen, Daten gehen beim Tagesabschluss als MPSEXPDATA-Datei ans Depot. Vor dem Echtbetrieb verlangt DPD eine Etikettenzertifizierung (Testetiketten an DPD schicken).')),
  gls: h('div.msg.info', h('div', h('b', 'GLS ShipIT: '), 'Endpunkt-URL, ShipIT-Benutzer, Passwort und Contact-ID gibt es vom GLS-Ansprechpartner (für Test- und Produktivsystem getrennt). Etiketten kommen als ZPL (200/300 dpi) oder PDF/PNG.')),
};

async function accounts(box) {
  const [list, clientsList] = await Promise.all([get('/admin/accounts'), get('/admin/clients')]);
  const edit = (a, carrierId) => {
    const car = state.meta.carriers.find(c => c.id === (a?.carrier || carrierId));
    const base = [
      { key: 'name', label: 'Bezeichnung', required: true, default: car.name },
      { key: 'clientId', label: 'Mandant', type: 'select', options: clientsList.map(c => [c.id, c.name]) },
      { key: 'mode', label: 'Modus', type: 'select', options: [['simulation', 'Simulation (keine Übertragung, Muster-Etiketten)'], ['sandbox', 'Testumgebung des Frachtführers'], ['production', 'Produktiv']] },
      { key: 'autoCloseTime', label: 'Automatischer Tagesabschluss (HH:MM, leer = manuell)', type: 'time' },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
    ];
    const groups = {};
    for (const fdef of car.accountFields) (groups[fdef.group || 'Zugangsdaten'] ||= []).push(fdef);
    const fields = [...base];
    for (const [g, fs] of Object.entries(groups)) {
      fields.push({ type: 'section', label: g });
      for (const fdef of fs) fields.push({ key: `config.${fdef.key}`, label: fdef.label, type: ['checkbox', 'select', 'password', 'textarea'].includes(fdef.type) ? fdef.type : 'text', options: fdef.options, default: fdef.default, help: fdef.help, placeholder: fdef.placeholder, isSet: a?.secretsSet?.[fdef.key], when: fdef.when, span: fdef.type === 'textarea' ? 'sall' : undefined, rows: 4 });
    }
    const values = a ? { name: a.name, clientId: a.clientId, mode: a.mode, autoCloseTime: a.autoCloseTime || '', active: a.active, ...Object.fromEntries(Object.entries(a.config).map(([k, v]) => [`config.${k}`, v])) } : { clientId: state.clientId, mode: 'sandbox', active: true };
    const f = form(fields, values);
    const result = h('div');
    // Felder nur zeigen, wenn ihre Bedingung passt (z. B. SFTP-Felder nur bei Übertragungsart SFTP)
    const visible = () => {
      for (const { input, f: fd } of Object.values(f.inputs)) {
        if (!fd.when) continue;
        const ok = Object.entries(fd.when).every(([k, vals]) => vals.includes(f.inputs[`config.${k}`]?.input.value ?? car.accountFields.find(x => x.key === k)?.default));
        input.closest('label').style.display = ok ? '' : 'none';
      }
      sftpBox.style.display = f.inputs['config.transferMode']?.input.value === 'sftp' && (!f.inputs['config.connection'] || f.inputs['config.connection'].input.value === 'offline') ? '' : 'none';
    };
    const sftpBox = h('div.stack.sall', { style: { padding: '8px 0 4px' } });
    if (car.transfer) {
      const out = h('div');
      const writeTest = h('input', { type: 'checkbox' });
      const run = async (ignoreHostKey = false) => {
        const v = f.get(); const config = {};
        for (const [k, val] of Object.entries(v)) if (k.startsWith('config.sftp')) config[k.slice(7)] = val;
        clear(out, h('div.msg.info', 'Teste Verbindung … (bis zu 20 Sekunden)'));
        try {
          const r = await post(a ? `/admin/accounts/${a.id}/transfer-test` : '/admin/transfer-test', { config, writeTest: writeTest.checked, ignoreHostKey });
          const hk = r.hostKey;
          clear(out, h(`div.msg.${r.ok ? 'ok' : 'err'}`, h('div', h('b', r.ok ? 'Verbindung in Ordnung' : 'Verbindung fehlgeschlagen'), r.ms ? h('span.small', ` · ${(r.ms / 1000).toFixed(1).replace('.', ',')} s`) : null)),
            h('ul.steps', r.steps.map(st => h(`li.${st.ok ? 'ok' : 'bad'}`, h('span.i', st.ok ? '✓' : '✗'), h('span', st.text), h('span.ms', `${st.ms} ms`)))),
            hk && !hk.known ? h('div.msg.warn', h('div', h('div', 'Fingerabdruck des Servers: ', h('code', hk.fingerprint), ` (${hk.type})`),
              h('div.small', 'Mit dem Fingerabdruck aus den Unterlagen des Frachtführers vergleichen. Erst danach übernehmen – sonst wird nicht automatisch hochgeladen.'),
              h('button.btn.sm.primary', { style: { marginTop: '6px' }, onclick: () => { f.inputs['config.sftpHostKey'].input.value = hk.fingerprint; toast('Fingerabdruck übernommen – Konto noch speichern', 'ok'); } }, 'Fingerabdruck übernehmen'))) : null,
            hk && hk.matches === false ? h('div.msg.err', h('div', h('b', 'Achtung: '), `Der Server meldet ${hk.fingerprint}, gespeichert ist ein anderer. Nur übernehmen, wenn der Frachtführer den Wechsel bestätigt.`,
              h('div', h('button.btn.sm', { style: { marginTop: '6px' }, onclick: () => run(true) }, 'Ohne gespeicherten Fingerabdruck erneut testen')))) : null);
        } catch (e) { clear(out, h('div.msg.err', e.message)); }
      };
      sftpBox.append(h('div.row.wrap', h('button.btn', { type: 'button', onclick: () => run(false) }, 'SFTP testen'), h('label.check', writeTest, 'mit Schreibtest (legt kurz eine Testdatei an und löscht sie)')),
        h('div.small.muted', 'Prüft der Reihe nach: Servername (DNS) → Port/Firewall → SSH → Fingerabdruck → Anmeldung → Zielverzeichnis. Läuft vom Server aus, auf dem versandzentrale installiert ist – also genau durch dessen Firewall. Ungespeicherte Eingaben werden mitgetestet.'), out);
      f.inputs['config.sftpHostKey']?.input.closest('label').after(sftpBox);
    }
    for (const { input } of Object.values(f.inputs)) input.addEventListener('change', visible);
    visible();
    // Nummernkreis direkt am Konto zeigen (DPD/DHL offline)
    const rangeInfo = h('div');
    if (a && ['dpd', 'dhl'].includes(car.id)) get(`/admin/number-ranges?accountId=${a.id}`).then(rs => {
      const act = rs.filter(r => r.active);
      if (!act.length && car.id === 'dhl') return;
      clear(rangeInfo, h(`div.msg.${!act.length || act.some(r => r.remaining <= r.warn_remaining) ? 'warn' : 'info'}`, h('div',
        h('b', 'Nummernkreis: '), act.length ? act.map(r => `${r.prefix ? r.prefix + ' ' : ''}${String(r.range_start).padStart(r.digits, '0')}–${String(r.range_end).padStart(r.digits, '0')}, nächste ${String(r.next_value).padStart(r.digits, '0')}, frei ${nf(r.remaining, 0)}`).join(' · ') : 'noch keiner eingetragen – für Offline-Etiketten nötig',
        ' ', h('a', { href: '#/admin/offline', onclick: () => document.querySelector('.modal-bg')?.remove() }, 'bearbeiten'))));
    }).catch(() => {});
    modal(a ? `${car.name}: ${a.name}` : `Neues ${car.name}-Konto`, h('div.stack', CARRIER_HELP[car.id], rangeInfo, f.el, result), { wide: true, buttons: [
      ...(a ? [{ label: 'Verbindung testen', onClick: async () => { clear(result, h('div.msg.info', 'Teste …')); const r = await post(`/admin/accounts/${a.id}/test`); clear(result, h(`div.msg.${r.ok ? 'ok' : 'err'}`, r.message)); } },
        { label: 'Deaktivieren', cls: 'danger', onClick: async (cl) => { try { await del(`/admin/accounts/${a.id}`); cl(); await refresh(); accounts(clear(box)); } catch (e) { toast(e.message, 'err'); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const body = { carrier: car.id, name: v.name, clientId: Number(v.clientId), mode: v.mode, autoCloseTime: v.autoCloseTime || null, active: v.active, config: {} };
        for (const [k, val] of Object.entries(v)) if (k.startsWith('config.')) body.config[k.slice(7)] = val;
        try { a ? await put(`/admin/accounts/${a.id}`, body) : await post('/admin/accounts', body); cl(); toast('Gespeichert', 'ok'); await refresh(); accounts(clear(box)); } catch (e) { toast(e.message, 'err', 7000); }
      } }] });
  };
  const choose = () => modal('Frachtführer wählen', h('div.row.wrap', state.meta.carriers.map(c => h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, c.id); } }, carTag(c.id, c.name), ' ', c.name))));
  box.append(listPanel('Frachtführer-Konten', ['Frachtführer', 'Bezeichnung', 'Mandant', 'Modus', 'Tagesabschluss', 'Status', 'Geändert'],
    list.map(a => h('tr.click', { onclick: () => edit(a) }, h('td', carTag(a.carrier, a.carrierName)), h('td', h('b', a.name)), h('td', clientsList.find(c => c.id === a.clientId)?.name || ''), h('td', modeTag(a.mode) || h('span.tag.ok', 'Produktiv')), h('td', a.autoCloseTime ? `${a.autoCloseTime} Uhr` : 'manuell'), h('td', yes(a.active)), h('td.small.muted', dt(a.updatedAt)))), choose,
    'Zugangsdaten werden verschlüsselt gespeichert (Schlüssel in data/secret.key bzw. VZ_SECRET). Weitere Frachtführer werden als Module ergänzt – siehe docs/FRACHTFUEHRER.md.'));
}

// --- Drucker -----------------------------------------------------------------------
const DRIVERS = [['raw-tcp', 'Netzwerk (Port 9100, Rohdaten)'], ['agent', 'Druckagent am Packplatz (USB/Windows/CUPS)'], ['zebra-browser-print', 'Zebra Browser Print (aus dem Browser)'], ['browser', 'Browser-Druckdialog (PDF)'], ['command', 'Befehl auf dem Server (z. B. CUPS lp)'], ['file', 'Datei in Verzeichnis schreiben']];

async function printers(box) {
  const [list, agents] = await Promise.all([get('/admin/printers'), get('/admin/agents')]);
  const edit = (p) => {
    const fields = [
      { key: 'name', label: 'Name', required: true },
      { key: 'driver', label: 'Anbindung', type: 'select', options: DRIVERS },
      { key: 'language', label: 'Druckersprache', type: 'select', options: [['ZPL', 'ZPL (Zebra & kompatible Etikettendrucker)'], ['PDF', 'PDF (Laser/Tinte, Browser)']] },
      { key: 'dpi', label: 'Auflösung', type: 'select', options: [['203', '203 dpi (8 Punkte/mm)'], ['300', '300 dpi (12 Punkte/mm)'], ['600', '600 dpi']] },
      { key: 'config.host', label: 'IP-Adresse / Hostname (Netzwerk)' }, { key: 'config.port', label: 'Port', default: '9100' },
      { key: 'agentId', label: 'Druckagent', type: 'select', options: opt(agents.filter(a => a.active).map(a => [a.id, `${a.name}${a.hostname ? ` (${a.hostname})` : ''}`]), '–') },
      { key: 'config.agentTarget', label: 'Ziel am Agenten', placeholder: 'windows:ZDesigner ZD421 · tcp://10.0.0.5:9100 · cups:Zebra · sumatra:HP LaserJet', span: 'sall' },
      { key: 'config.command', label: 'Druckbefehl (Server)', placeholder: 'lp -d zebra -o raw {file}', span: 'sall', help: 'Platzhalter: {file}, {printer}, {copies}' },
      { key: 'config.queue', label: 'Warteschlange für {printer}' }, { key: 'config.directory', label: 'Verzeichnis (Datei-Ausgabe)' },
      { key: 'config.zebraName', label: 'Name in Zebra Browser Print (leer = Standarddrucker)' },
      { key: 'config.labelWidth', label: 'Etikettbreite mm (Muster-Etiketten)', default: '103' }, { key: 'config.labelHeight', label: 'Etiketthöhe mm', default: '150' },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
    ];
    const f = form(fields, p ? { ...p, ...Object.fromEntries(Object.entries(p.config).map(([k, v]) => [`config.${k}`, v])), agentId: p.agent_id || '', dpi: String(p.dpi) } : { driver: 'raw-tcp', language: 'ZPL', dpi: '203', active: true });
    const show = () => {
      const d = f.inputs.driver.input.value;
      const vis = { 'config.host': d === 'raw-tcp', 'config.port': d === 'raw-tcp', agentId: d === 'agent', 'config.agentTarget': d === 'agent', 'config.command': d === 'command', 'config.queue': d === 'command', 'config.directory': d === 'file', 'config.zebraName': d === 'zebra-browser-print' };
      for (const [k, v] of Object.entries(vis)) f.inputs[k].input.closest('label').classList.toggle('hidden', !v);
    };
    f.inputs.driver.input.addEventListener('change', show); show();
    const help = h('div.msg.info.small', h('div', 'Thermodrucker (Zebra, cab, Honeywell u. a.) bekommen ZPL – Etiketten werden dann gleich im ZPL-Format beim Frachtführer bestellt. Laser-/Bürodrucker bekommen PDF. ', h('b', 'Netzwerk'), ' = Server druckt direkt; ', h('b', 'Druckagent'), ' = kleines Programm am Packplatz (USB-/Windows-Drucker); ', h('b', 'Browser'), ' = ohne Installation über den Druckdialog.'));
    modal(p ? `Drucker ${p.name}` : 'Neuer Drucker', h('div.stack', help, f.el), { wide: true, buttons: [
      ...(p ? [{ label: 'Testdruck', onClick: async () => { try { const r = await post(`/admin/printers/${p.id}/test`); await handlePrintResults(r.print); if (r.print[0]?.status === 'done') toast('Testdruck gesendet', 'ok'); else if (r.print[0]?.status === 'queued') toast('An Druckagent übergeben'); } catch (e) { toast(e.message, 'err'); } } },
        { label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`Drucker ${p.name} löschen?`, { danger: true, ok: 'Löschen' })) { await del(`/admin/printers/${p.id}`); cl(); await refresh(); printers(clear(box)); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const body = { name: v.name, driver: v.driver, language: v.language, dpi: Number(v.dpi), agentId: v.agentId ? Number(v.agentId) : null, active: v.active, config: {} };
        for (const [k, val] of Object.entries(v)) if (k.startsWith('config.') && val !== '') body.config[k.slice(7)] = val;
        try { p ? await put(`/admin/printers/${p.id}`, body) : await post('/admin/printers', body); cl(); toast('Gespeichert', 'ok'); await refresh(); printers(clear(box)); } catch (e) { toast(e.message, 'err'); }
      } }] });
  };
  box.append(listPanel('Drucker', ['Name', 'Anbindung', 'Sprache', 'Ziel', 'Letzter Status', ''],
    list.map(p => h('tr.click', { onclick: () => edit(p) }, h('td', h('b', p.name)), h('td', DRIVERS.find(d => d[0] === p.driver)?.[1] || p.driver), h('td', `${p.language}${p.language === 'ZPL' ? ` · ${p.dpi} dpi` : ''}`),
      h('td.mono.small', p.driver === 'raw-tcp' ? `${p.config.host}:${p.config.port || 9100}` : p.driver === 'agent' ? `${p.agent_name || '?'} → ${p.config.agentTarget || '–'}` : p.config.command || p.config.directory || ''),
      h('td.small', p.last_status ? [statusTag(p.last_status), ' ', dt(p.last_used), p.last_error ? h('div.muted', p.last_error) : null] : h('span.muted', '–')), h('td', yes(p.active)))), () => edit(null)));
}

// --- Packplätze -----------------------------------------------------------------------
async function stations(box) {
  const [list, prs, cls, agents] = await Promise.all([get('/admin/stations'), get('/admin/printers'), get('/admin/clients'), get('/admin/agents')]);
  const pOpts = opt(prs.map(p => [p.id, `${p.name} (${p.language})`]), '– Browser-Druck –');
  const SCALE_MODES = [['none', 'keine Waage'], ['browser', 'COM/USB am Arbeitsplatz – direkt im Browser (Chrome/Edge)'], ['agent', 'COM/USB am PC mit Druckagent'], ['tcp', 'Netzwerkwaage / Seriell-Ethernet-Wandler (TCP)']];
  const edit = (s) => {
    const sc = s?.settings?.scale || {};
    const f = form([
      { key: 'name', label: 'Name', required: true }, { key: 'clientId', label: 'Standard-Mandant', type: 'select', options: opt(cls.map(c => [c.id, c.name]), '–') },
      { key: 'labelPrinterId', label: 'Etikettendrucker', type: 'select', options: pOpts }, { key: 'documentPrinterId', label: 'Dokumentendrucker (Zoll, Listen)', type: 'select', options: pOpts },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
      { type: 'section', label: 'Waage' },
      { key: 'scale.mode', label: 'Anschluss', type: 'select', options: SCALE_MODES, span: 'sall' },
      { key: 'scale.agentId', label: 'Druckagent', type: 'select', options: opt(agents.filter(a => a.active).map(a => [a.id, `${a.name}${a.hostname ? ` (${a.hostname})` : ''}`]), '–') },
      { key: 'scale.port', label: 'Schnittstelle am Agenten', placeholder: 'COM3 bzw. /dev/ttyUSB0' },
      { key: 'scale.host', label: 'IP-Adresse der Waage' }, { key: 'scale.tcpPort', label: 'TCP-Port', placeholder: '4001' },
      { key: 'scale.baudRate', label: 'Baudrate', type: 'select', options: [['', 'wie Grundeinstellung'], ['2400', '2400'], ['4800', '4800'], ['9600', '9600'], ['19200', '19200'], ['38400', '38400']] },
      { key: 'scale.dataBits', label: 'Datenbits', type: 'select', options: [['', 'wie Grundeinstellung'], ['8', '8'], ['7', '7']] },
      { key: 'scale.parity', label: 'Parität', type: 'select', options: [['', 'wie Grundeinstellung'], ['none', 'keine'], ['even', 'gerade (even)'], ['odd', 'ungerade (odd)']] },
      { key: 'scale.stopBits', label: 'Stoppbits', type: 'select', options: [['', 'wie Grundeinstellung'], ['1', '1'], ['2', '2']] },
      { key: 'scale.command', label: 'Abfragebefehl (leer = wie Grundeinstellung)', placeholder: 'z. B. W\\r\\n, \\x05 oder S\\r\\n' },
      { key: 'scale.pattern', label: 'Erkennung (leer = wie Grundeinstellung)' },
    ], s ? { ...s, clientId: s.clientId || '', labelPrinterId: s.labelPrinterId || '', documentPrinterId: s.documentPrinterId || '', ...Object.fromEntries(Object.entries(sc).map(([k, v]) => [`scale.${k}`, String(v ?? '')])) } : { active: true, 'scale.mode': 'none' });
    const show = () => {
      const m = f.inputs['scale.mode'].input.value;
      const vis = { 'scale.agentId': m === 'agent', 'scale.port': m === 'agent', 'scale.host': m === 'tcp', 'scale.tcpPort': m === 'tcp',
        'scale.baudRate': m === 'agent' || m === 'browser', 'scale.dataBits': m === 'agent' || m === 'browser', 'scale.parity': m === 'agent' || m === 'browser', 'scale.stopBits': m === 'agent' || m === 'browser',
        'scale.command': m !== 'none', 'scale.pattern': m !== 'none' };
      for (const [k, v] of Object.entries(vis)) f.inputs[k].input.closest('label').classList.toggle('hidden', !v);
    };
    f.inputs['scale.mode'].input.addEventListener('change', show); show();
    const result = h('div');
    modal(s ? `Packplatz ${s.name}` : 'Neuer Packplatz', h('div.stack', f.el, result), { wide: true, buttons: [
      ...(s ? [{ label: 'Waage testen', onClick: async () => {
        clear(result, h('div.msg.info', 'Lese Waage … (vorher speichern, falls geändert)'));
        try { const r = await post('/scale/read', { stationId: s.id }); clear(result, h('div.msg.ok', `Gewicht: ${kg(r.weight)}${r.raw ? ` · empfangen: ${JSON.stringify(r.raw.slice(-60))}` : ''}`)); }
        catch (e) { clear(result, h('div.msg.err', e.message)); }
      } },
      { label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`Packplatz ${s.name} löschen?`, { danger: true, ok: 'Löschen' })) { await del(`/admin/stations/${s.id}`); cl(); await refresh(); stations(clear(box)); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const scale = {};
        for (const [k, val] of Object.entries(v)) if (k.startsWith('scale.') && val !== '') scale[k.slice(6)] = ['agentId', 'tcpPort', 'baudRate', 'dataBits', 'stopBits'].includes(k.slice(6)) ? Number(val) : val;
        const body = { name: v.name, clientId: Number(v.clientId) || null, labelPrinterId: Number(v.labelPrinterId) || null, documentPrinterId: Number(v.documentPrinterId) || null, active: v.active, settings: { ...(s?.settings || {}), scale } };
        try { s ? await put(`/admin/stations/${s.id}`, body) : await post('/admin/stations', body); cl(); await refresh(); toast('Gespeichert', 'ok'); stations(clear(box)); } catch (e) { toast(e.message, 'err'); }
      } }] });
  };
  const scaleText = (s) => { const m = s.settings?.scale?.mode; return !m || m === 'none' ? h('span.muted', '–') : m === 'tcp' ? `Netzwerk ${s.settings.scale.host || '?'}` : m === 'agent' ? `Agent ${s.settings.scale.port || '?'}` : 'Browser'; };
  box.append(listPanel('Packplätze', ['Name', 'Mandant', 'Etikettendrucker', 'Dokumentendrucker', 'Waage', 'Status'],
    list.map(s => h('tr.click', { onclick: () => edit(s) }, h('td', h('b', s.name)), h('td', cls.find(c => c.id === s.clientId)?.name || ''), h('td', prs.find(p => p.id === s.labelPrinterId)?.name || h('span.muted', 'Browser')), h('td', prs.find(p => p.id === s.documentPrinterId)?.name || h('span.muted', '–')), h('td', scaleText(s)), h('td', yes(s.active)))), () => edit(null),
    'Jeder Arbeitsplatz wählt oben rechts seinen Packplatz – darüber werden Drucker, Waage und Mandant bestimmt.'));
}

// --- Benutzer ---------------------------------------------------------------------------
async function users(box) {
  const [list, cls, sts] = await Promise.all([get('/admin/users'), get('/admin/clients'), get('/admin/stations')]);
  const ROLES = [['versand', 'Versand (Packplatz)'], ['leser', 'Nur lesen'], ['admin', 'Administrator']];
  const edit = (u) => {
    const f = form([
      { key: 'username', label: 'Benutzername', required: true }, { key: 'name', label: 'Name' },
      { key: 'role', label: 'Rolle', type: 'select', options: ROLES },
      { key: 'clientId', label: 'Nur Mandant (optional)', type: 'select', options: opt(cls.map(c => [c.id, c.name]), 'alle') },
      { key: 'stationId', label: 'Standard-Packplatz', type: 'select', options: opt(sts.map(s => [s.id, s.name]), '–') },
      { key: 'password', label: u ? 'Neues Passwort (leer = unverändert)' : 'Passwort', type: 'password', required: !u },
      { key: 'mustChangePassword', label: 'Passwort bei nächster Anmeldung ändern', type: 'checkbox', default: true },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true }],
    u ? { ...u, clientId: u.client_id || '', stationId: u.station_id || '', mustChangePassword: !!u.must_change_password, active: !!u.active } : { role: 'versand', active: true });
    if (u) f.inputs.username.input.readOnly = true;
    modal(u ? `Benutzer ${u.username}` : 'Neuer Benutzer', f.el, { buttons: [
      ...(u ? [{ label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`Benutzer ${u.username} löschen?`, { danger: true, ok: 'Löschen' })) { try { await del(`/admin/users/${u.id}`); cl(); users(clear(box)); } catch (e) { toast(e.message, 'err'); } } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const body = { ...v, clientId: Number(v.clientId) || null, stationId: Number(v.stationId) || null };
        try { u ? await put(`/admin/users/${u.id}`, body) : await post('/admin/users', body); cl(); toast('Gespeichert', 'ok'); users(clear(box)); } catch (e) { toast(e.message, 'err'); }
      } }] });
  };
  box.append(listPanel('Benutzer', ['Benutzer', 'Name', 'Rolle', 'Mandant', 'Letzte Anmeldung', 'Status'],
    list.map(u => h('tr.click', { onclick: () => edit(u) }, h('td.mono', u.username), h('td', u.name), h('td', ROLES.find(r => r[0] === u.role)?.[1]), h('td', cls.find(c => c.id === u.client_id)?.name || 'alle'), h('td.small', dt(u.last_login)), h('td', yes(u.active), u.must_change_password ? h('span.tag.warn', { style: { marginLeft: '4px' } }, 'PW ändern') : null))), () => edit(null)));
}

// --- Frachtkosten ----------------------------------------------------------------------
// Die Pflege der Preislisten liegt im FCC (Frachtkosten → Preislisten); hier nur der Verweis
async function rates(box) {
  location.replace('#/frachtkosten/preise');
  box.append(h('div.msg.info', 'Preislisten werden unter ', h('a', { href: '#/frachtkosten/preise' }, 'Frachtkosten → Preislisten'), ' gepflegt.'));
}

// --- Schnittstellen -------------------------------------------------------------------------
async function interfaces(box) {
  const [keys, agents, cls, sts] = await Promise.all([get('/admin/apikeys'), get('/admin/agents'), get('/admin/clients'), get('/admin/stations')]);
  const origin = location.origin;
  const newKey = () => {
    const f = form([{ key: 'name', label: 'Bezeichnung (z. B. ERP)', required: true }, { key: 'role', label: 'Rechte', type: 'select', options: [['versand', 'Versand (Sendungen anlegen/stornieren)'], ['leser', 'Nur lesen'], ['admin', 'Administrator']] },
      { key: 'clientId', label: 'Mandant', type: 'select', options: opt(cls.map(c => [c.id, c.name]), 'alle') }, { key: 'stationId', label: 'Packplatz (Drucker)', type: 'select', options: opt(sts.map(s => [s.id, s.name]), '–') }]);
    modal('Neuer API-Schlüssel', f.el, { buttons: [{ label: 'Abbrechen', onClick: c => c() }, { label: 'Erzeugen', cls: 'primary', onClick: async (c) => {
      const v = f.get();
      try { const r = await post('/admin/apikeys', { ...v, clientId: Number(v.clientId) || null, stationId: Number(v.stationId) || null }); c(); showSecret('API-Schlüssel', r.key, 'Header „X-API-Key“ oder „Authorization: Bearer …“. Der Schlüssel wird nur jetzt angezeigt.'); interfaces(clear(box)); } catch (e) { toast(e.message, 'err'); }
    } }] });
  };
  const newAgent = () => {
    const f = form([{ key: 'name', label: 'Name (z. B. Packplatz 1)', required: true }]);
    modal('Neuer Druckagent', f.el, { buttons: [{ label: 'Abbrechen', onClick: c => c() }, { label: 'Erzeugen', cls: 'primary', onClick: async (c) => {
      try { const r = await post('/admin/agents', f.get()); c(); showSecret('Token für den Druckagenten', r.token, 'In agent-config.json als "token" eintragen. Das Token wird nur jetzt angezeigt.'); interfaces(clear(box)); } catch (e) { toast(e.message, 'err'); }
    } }] });
  };
  const showSecret = (title, secret, text) => modal(title, h('div.stack', h('div.msg.warn', text), h('div.row', h('input.mono', { type: 'text', value: secret, readOnly: true }), h('button.btn', { onclick: () => copy(secret) }, 'Kopieren'))));
  const curl = `curl -X POST ${origin}/api/v1/shipments \\\n  -H "X-API-Key: vz_…" -H "Content-Type: application/json" \\\n  -d '{"reference":"LS-100045","carrier":"dhl","product":"V01PAK",\n       "consignee":{"name1":"Max Mustermann","street":"Hauptstraße","houseNo":"12","postalCode":"80331","city":"München","country":"DE","email":"max@example.com"},\n       "parcels":[{"weight":2.4}],"services":{"preferredNeighbour":"Huber"},"returnLabels":true}'`;
  const curlLabel = `# Etikett direkt zurück (ZPL für Thermodrucker, 203 dpi) – Sendungsnummer im Header X-Tracking-Numbers\ncurl -X POST "${origin}/api/v1/labels?format=zpl&dpi=203" -H "X-API-Key: vz_…" \\\n  -H "Content-Type: application/json" -d '{"reference":"LS-100046","consignee":{…},"parcels":[{"weight":1.2}]}' -o etikett.zpl\n\n# CSV rein (je Zeile eine Sendung, Spalten wie Stapeldruck) → Ergebnis-CSV raus\ncurl -X POST "${origin}/api/v1/labels/csv?print=true" -H "X-API-Key: vz_…" -H "Content-Type: text/csv" --data-binary @auftraege.csv`;
  box.append(
    listPanel('API-Schlüssel (ERP, Shop, Black-Box-Betrieb)', ['Name', 'Präfix', 'Rechte', 'Mandant', 'Zuletzt benutzt', 'Status', ''],
      keys.map(k => h('tr', h('td', h('b', k.name)), h('td.mono', `${k.prefix}…`), h('td', k.role), h('td', cls.find(c => c.id === k.client_id)?.name || 'alle'), h('td.small', dt(k.last_used)), h('td', yes(k.active)),
        h('td', k.active ? h('button.btn.sm.danger', { onclick: async () => { if (await confirmDlg(`Schlüssel ${k.name} sperren?`, { danger: true, ok: 'Sperren' })) { await del(`/admin/apikeys/${k.id}`); interfaces(clear(box)); } } }, 'Sperren') : null))), newKey),
    h('div.panel', h('div.panel-h', h('h2', 'REST-API – Labeldruck')), h('div.panel-b.stack',
      h('div.small', 'Sendung anlegen und Etikett drucken (Drucker laut Packplatz des Schlüssels) oder das Etikett direkt als ZPL/PDF zurückbekommen. Weitere Endpunkte: GET /api/v1/shipments?reference=…, POST /api/v1/shipments/{id}/cancel, GET /api/v1/shipments/{id}/tracking, GET /api/v1/shipments/{id}/pod, POST /api/v1/orders, POST /api/v1/dayclose, POST /api/v1/rates/quote – Details in docs/API.md.'),
      h('pre.code', curl), h('pre.code', curlLabel))),
    listPanel('Druckagenten', ['Name', 'Rechner', 'Version', 'Zuletzt gesehen', 'Status', ''],
      agents.map(a => h('tr', h('td', h('b', a.name)), h('td', a.hostname || h('span.muted', 'noch nie verbunden')), h('td', a.version || ''), h('td.small', a.last_seen ? dt(a.last_seen) : '–'), h('td', yes(a.active)),
        h('td', a.active ? h('button.btn.sm.danger', { onclick: async () => { if (await confirmDlg(`Agent ${a.name} sperren?`, { danger: true, ok: 'Sperren' })) { await del(`/admin/agents/${a.id}`); interfaces(clear(box)); } } }, 'Sperren') : null))), newAgent,
      h('span', 'Download: ', h('a', { href: '/downloads/print-agent.js' }, 'print-agent.js'), ' · ', h('a', { href: '/downloads/windows/raw-print.ps1' }, 'windows/raw-print.ps1'), ' · ', h('a', { href: '/downloads/windows/scale-read.ps1' }, 'windows/scale-read.ps1'), ' · ', h('a', { href: '/downloads/agent-config.example.json' }, 'agent-config.example.json'), ' – Start mit „node print-agent.js“ (Node.js ≥ 18). Danach unter Drucker die Anbindung „Druckagent“ wählen.')));
  await labelInterfaces(box, cls, sts);
}

// --- Labeldruck-Schnittstellen: Datenbank-Tabelle und Hotfolder ------------------------------
const FIELD_OPTIONS = [['reference', 'Referenz'], ['carrier', 'Frachtführer (dhl/gls/dpd)'], ['product', 'Produkt'], ['consignee.name1', 'Name 1'], ['consignee.name2', 'Name 2'], ['consignee.street', 'Straße'], ['consignee.houseNo', 'Hausnummer'],
  ['consignee.postalCode', 'PLZ'], ['consignee.city', 'Ort'], ['consignee.country', 'Land'], ['consignee.email', 'E-Mail'], ['consignee.phone', 'Telefon'], ['weight', 'Gewicht'], ['count', 'Anzahl Packstücke'], ['cod', 'Nachnahme'], ['services', 'Services (JSON)']];

async function labelInterfaces(box, cls, sts) {
  const data = await get('/admin/interfaces');
  const panel = h('div');
  box.append(panel);
  const reload = async () => { panel.remove(); await labelInterfaces(box, cls, sts); };
  const edit = (it, kind) => {
    kind = it?.kind || kind;
    const c = { ...(kind === 'database' ? data.defaults.database : data.defaults.hotfolder), ...(it?.config || {}) };
    const wb = { ...data.defaults.database.writeBack, ...(c.writeBack || {}) };
    const common = [
      { key: 'name', label: 'Name', required: true },
      { key: 'mode', label: 'Verarbeitung', type: 'select', options: [['ship', 'Versenden & Etikett drucken'], ['orders', 'Nur als Auftrag übernehmen (Versand per Scan)']] },
      { key: 'clientId', label: 'Mandant', type: 'select', options: opt(cls.map(x => [x.id, x.name]), '–') },
      { key: 'stationId', label: 'Packplatz (Drucker)', type: 'select', options: opt(sts.map(x => [x.id, x.name]), '– ohne Druck/Browser –') },
      { key: 'print', label: 'Etikett drucken', type: 'checkbox', default: true },
      { key: 'labelFormat', label: 'Etikettformat', type: 'select', options: [['', 'wie Drucker des Packplatzes'], ['ZPL', 'ZPL'], ['PDF', 'PDF']] },
      { key: 'intervalSec', label: 'Abfrage alle (Sekunden)', type: 'number' },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
    ];
    const dbFields = [
      { type: 'section', label: 'Verbindung' },
      { key: 'driver', label: 'Datenbank', type: 'select', options: Object.entries(data.drivers).map(([k, d]) => [k, d.label]) },
      { key: 'file', label: 'SQLite-Datei (Pfad auf dem Server)' },
      { key: 'host', label: 'Server' }, { key: 'port', label: 'Port', type: 'number' }, { key: 'database', label: 'Datenbank' },
      { key: 'user', label: 'Benutzer' }, { key: 'password', label: 'Passwort', type: 'password', isSet: it?.passwordSet },
      { key: 'encrypt', label: 'Verschlüsselt (TLS)', type: 'checkbox', default: true }, { key: 'trustServerCertificate', label: 'Serverzertifikat vertrauen (selbst signiert)', type: 'checkbox' },
      { type: 'section', label: 'Auftragstabelle' },
      { key: 'table', label: 'Tabelle' }, { key: 'keyColumn', label: 'Schlüsselspalte' }, { key: 'statusColumn', label: 'Statusspalte' }, { key: 'batchSize', label: 'Zeilen je Lauf', type: 'number' },
      { key: 'statusNew', label: 'Status „neu“' }, { key: 'statusProcessing', label: 'Status „in Arbeit“' }, { key: 'statusDone', label: 'Status „erledigt“' }, { key: 'statusError', label: 'Status „Fehler“' },
      { key: 'selectSql', label: 'Eigene Abfrage statt Tabelle (optional, muss Schlüssel- und Statusspalte liefern)', type: 'textarea', rows: 2, span: 'sall' },
      { type: 'section', label: 'Rückmeldung in die Tabelle (Spaltennamen, leer = nicht schreiben)' },
      ...['trackingNumbers', 'shipmentId', 'carrier', 'product', 'cost', 'error', 'processedAt', 'label'].map(k => ({ key: `wb.${k}`, label: { trackingNumbers: 'Sendungsnummer(n)', shipmentId: 'Sendungs-ID', carrier: 'Frachtführer', product: 'Produkt', cost: 'Frachtkosten', error: 'Fehlertext', processedAt: 'Verarbeitet am', label: 'Etikett (Base64)' }[k] })),
    ];
    const hfFields = [
      { type: 'section', label: 'Verzeichnis' },
      { key: 'directory', label: 'Verzeichnis (Unterordner in/out/done/error werden angelegt)', span: 'sall' },
      { key: 'encoding', label: 'Zeichensatz der Dateien', type: 'select', options: [['utf8', 'UTF-8'], ['latin1', 'Windows/ISO-8859-1 (ANSI)']] },
      { key: 'writeLabels', label: 'Etiketten zusätzlich als Datei nach „out“ schreiben', type: 'checkbox' },
    ];
    const mapFields = [{ type: 'section', label: 'Feste Spaltenzuordnung (optional – sonst automatische Erkennung über die Spaltennamen)' }, ...FIELD_OPTIONS.map(([k, l]) => ({ key: `map.${k}`, label: l, placeholder: 'Spaltenname' }))];
    const values = { name: it?.name || (kind === 'database' ? 'ERP-Datenbank' : 'Hotfolder'), active: it ? it.active : true, ...c, clientId: c.clientId || '', stationId: c.stationId || '',
      ...Object.fromEntries(Object.entries(wb).map(([k, v]) => [`wb.${k}`, v || ''])), ...Object.fromEntries(Object.entries(c.mapping || {}).map(([k, v]) => [`map.${k}`, v])) };
    const f = form([...common, ...(kind === 'database' ? dbFields : hfFields), ...mapFields], values, { cols: 4 });
    if (kind === 'database') {
      const show = () => {
        const d = f.inputs.driver.input.value;
        for (const k of ['host', 'port', 'database', 'user', 'password']) f.inputs[k].input.closest('label').classList.toggle('hidden', d === 'sqlite');
        f.inputs.file.input.closest('label').classList.toggle('hidden', d !== 'sqlite');
        for (const k of ['encrypt', 'trustServerCertificate']) f.inputs[k].input.closest('label').classList.toggle('hidden', d === 'sqlite');
      };
      f.inputs.driver.input.addEventListener('change', show); show();
    }
    const result = h('div');
    const tpl = h('div');
    modal(it ? `Schnittstelle ${it.name}` : (kind === 'database' ? 'Neue Datenbank-Schnittstelle' : 'Neuer Hotfolder'), h('div.stack',
      h('div.msg.info.small', kind === 'database'
        ? 'Das ERP schreibt Versandaufträge mit Status „NEU“ in eine Tabelle. versandzentrale holt sie ab, erstellt die Sendung, druckt das Etikett und schreibt Sendungsnummer, Kosten bzw. Fehlertext zurück. Spaltennamen wie im Stapeldruck werden automatisch erkannt (name1, strasse, plz, ort, land, gewicht, frachtfuehrer …). SQLite ist eingebaut; für PostgreSQL, MySQL/MariaDB und SQL Server einmalig „npm install pg“, „npm install mysql2“ bzw. „npm install mssql“ im Programmordner ausführen.'
        : 'CSV- oder JSON-Dateien in „in“ ablegen. Ergebnis (Sendungsnummern, Fehler) landet in „out“ als .result.csv/.result.json, auf Wunsch mit den Etiketten als Dateien; die Originaldatei wandert nach „done“ bzw. „error“.'),
      f.el, kind === 'database' ? h('div.row', h('button.btn.sm', { onclick: async () => { const r = await get(`/admin/interfaces/template${qs({ driver: f.inputs.driver.input.value, table: f.inputs.table.input.value })}`); clear(tpl, h('pre.code', r.sql), h('button.btn.sm', { onclick: () => copy(r.sql) }, 'SQL kopieren')); } }, 'Vorlage für die Auftragstabelle (SQL)')) : null, tpl, result), { wide: true, buttons: [
      ...(it ? [
        { label: 'Verbindung testen', onClick: async () => { clear(result, h('div.msg.info', 'Teste …')); const r = await post(`/admin/interfaces/${it.id}/test`); clear(result, h(`div.msg.${r.ok ? 'ok' : 'err'}`, r.message)); } },
        { label: 'Jetzt ausführen', onClick: async () => { clear(result, h('div.msg.info', 'Läuft …')); const r = await post(`/admin/interfaces/${it.id}/run`); clear(result, h(`div.msg.${r.error ? 'err' : 'ok'}`, r.error || JSON.stringify(r))); } },
        { label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`Schnittstelle ${it.name} löschen?`, { danger: true, ok: 'Löschen' })) { await del(`/admin/interfaces/${it.id}`); cl(); reload(); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const config = {}, writeBack = {}, mapping = {};
        for (const [k, val] of Object.entries(v)) {
          if (k.startsWith('wb.')) writeBack[k.slice(3)] = val;
          else if (k.startsWith('map.')) { if (val) mapping[k.slice(4)] = val; }
          else if (!['name', 'active', 'password'].includes(k)) config[k] = val;
        }
        config.clientId = Number(config.clientId) || null; config.stationId = Number(config.stationId) || null;
        if (kind === 'database') config.writeBack = writeBack;
        config.mapping = mapping;
        const body = { kind, name: v.name, active: v.active, config, password: v.password };
        try { it ? await put(`/admin/interfaces/${it.id}`, body) : await post('/admin/interfaces', body); cl(); toast('Gespeichert', 'ok'); reload(); } catch (e) { toast(e.message, 'err', 7000); }
      } }] });
  };
  const showLog = async (it) => {
    const rows = await get(`/admin/interfaces/${it.id}/log`);
    modal(`Protokoll ${it.name}`, rows.length ? h('table.list.compact', h('tbody', rows.map(r => h('tr', h('td.nowrap.small', dt(r.ts)), h('td', statusTag(r.level === 'error' ? 'error' : r.level === 'warn' ? 'partial' : 'ok')), h('td.small', r.ref || ''),
      h('td.small', r.message, r.shipment_id ? h('a', { href: `#/sendungen/${r.shipment_id}`, style: { marginLeft: '6px' } }, `Sendung ${r.shipment_id}`) : null))))) : h('div.empty', 'Noch keine Einträge'), { wide: true });
  };
  const choose = () => modal('Art der Schnittstelle', h('div.row.wrap',
    h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, 'database'); } }, '🗄 Datenbank-Tabelle (ERP/WMS)'),
    h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, 'hotfolder'); } }, '📁 Hotfolder (CSV/JSON-Dateien)')));
  panel.append(listPanel('Labeldruck-Schnittstellen (Datenbank & Hotfolder)', ['Art', 'Name', 'Ziel', 'Letzter Lauf', 'Verarbeitet', 'Fehler', 'Status', ''],
    data.list.map(it => h('tr', h('td', it.kind === 'database' ? 'Datenbank' : 'Hotfolder'), h('td.click', { onclick: () => edit(it) }, h('b', it.name)),
      h('td.small.mono', it.kind === 'database' ? `${data.drivers[it.config.driver]?.label || it.config.driver} · ${it.config.driver === 'sqlite' ? it.config.file : `${it.config.host}/${it.config.database || ''}`} · ${it.config.table}` : it.config.directory),
      h('td.small', it.lastRun ? [dt(it.lastRun), it.lastMessage ? h('div.muted', it.lastMessage) : null] : '–'), h('td.num', nf(it.processedCount, 0)), h('td.num', it.errorCount ? h('span.tag.warn', it.errorCount) : '0'),
      h('td', it.active ? (it.lastStatus === 'error' ? h('span.tag.err', 'Fehler') : h('span.tag.ok', 'aktiv')) : h('span.tag', 'inaktiv')),
      h('td.nowrap', h('button.btn.sm', { onclick: () => edit(it) }, 'Bearbeiten'), ' ', h('button.btn.sm', { onclick: () => showLog(it) }, 'Protokoll')))), choose,
    'Für Fremdsysteme ohne REST-API: Aufträge per Datenbank-Tabelle oder Dateiablage übergeben, versandzentrale druckt die Etiketten am gewählten Packplatz und meldet das Ergebnis zurück.'));
}

// --- Offline-Betrieb: Routendatenbank, Nummernkreise, Datenübertragung -------------------------
async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function offlineSection(box) {
  const [info, ranges, transfers, accs] = await Promise.all([get('/admin/dpd/routing'), get('/admin/number-ranges'), get('/admin/transfers?limit=50'), get('/admin/accounts')]);
  const accName = (id) => accs.find(a => a.id === id)?.name || `Konto ${id}`;
  // Routendatenbank
  const fileIn = h('input', { type: 'file', multiple: true, accept: '.zip,.txt,.csv' });
  const upload = async () => {
    const files = [...fileIn.files];
    if (!files.length) { toast('Datei wählen (GeoRouteDB_R….zip oder ROUTES, SERVICE, COUNTRY, DEPOTS)', 'err'); return; }
    try {
      const body = files.length === 1 && /\.zip$/i.test(files[0].name) ? { zip: await fileBase64(files[0]) } : { files: Object.fromEntries(await Promise.all(files.map(async f => [f.name, await fileBase64(f)]))) };
      const r = await post('/admin/dpd/routing', body);
      toast(`Routendatenbank ${r.version} importiert: ${nf(r.routes, 0)} Routen`, 'ok', 6000);
      offlineSection(clear(box));
    } catch (e) { toast(e.message, 'err', 8000); }
  };
  // automatische Aktualisierung über den Verteildienst von DPD
  const auto = info.auto || {};
  const autoBox = h('div.stack');
  const autoOn = h('input', { type: 'checkbox', checked: auto.enabled !== false });
  const autoTime = h('input', { type: 'time', value: auto.time || '05:30', style: { width: '110px' } });
  const autoOut = h('div');
  const st = auto.state;
  const stText = !st ? 'noch nicht geprüft' : st.status === 'current' ? `aktuell (Version ${st.latest})` : st.status === 'updated' ? `aktualisiert auf Version ${st.latest}${st.previous ? ` (vorher ${st.previous})` : ''}` : `Fehler: ${st.message}`;
  const saveAuto = async () => { try { await put('/admin/dpd/routing/auto', { enabled: autoOn.checked, time: autoTime.value, url: auto.url || '' }); toast('Gespeichert', 'ok'); } catch (e) { toast(e.message, 'err'); } };
  const runNow = async (force) => {
    clear(autoOut, h('div.msg.info', 'Frage bei DPD die aktuelle Version ab …'));
    const r = await post('/admin/dpd/routing/update', { force });
    if (!r.ok) { clear(autoOut, h('div.msg.err', r.error)); return; }
    if (r.status === 'current') clear(autoOut, h('div.msg.ok', `Aktuell – bei DPD ist Version ${r.latest} die neueste.`, h('button.btn.sm.ghost', { style: { marginLeft: '8px' }, onclick: () => runNow(true) }, 'trotzdem neu laden')));
    else { toast(`Routendatenbank ${r.latest} eingespielt`, 'ok', 6000); offlineSection(clear(box)); }
  };
  autoBox.append(...[
    h('div.row.wrap', h('label.check', autoOn, 'automatisch aktualisieren – täglich um'), autoTime, h('button.btn.sm', { onclick: saveAuto }, 'Speichern'), h('button.btn.sm.primary', { onclick: () => runNow(false) }, 'Jetzt prüfen')),
    h('div.small', { style: { color: st?.status === 'error' ? 'var(--err)' : '' } }, h('span.muted', 'Letzte Prüfung: '), st ? `${dt(st.lastCheck)} – ${stText}` : stText),
    !auto.inUse ? h('div.small.muted', 'Es gibt kein aktives DPD-Konto mit Anbindung „offline“ – solange wird nicht automatisch geprüft.') : null,
    h('div.small.muted', `DPD stellt die aktuelle Version ohne Zugangsdaten per HTTPS bereit (${new URL(auto.url || auto.defaultUrl || 'https://esolutions.dpd.com').host}) und empfiehlt eine tägliche Prüfung. Die Firewall muss vom Server aus HTTPS (Port 443) dorthin erlauben. Die alte Version bleibt aktiv, bis die neue vollständig eingelesen ist; bei Fehlern gibt es eine Warnung.`),
    autoOut].filter(Boolean));
  const routingPanel = h('div.panel', h('div.panel-h', h('h2', 'DPD-Routendatenbank (GeoRouting)')), h('div.panel-b.stack',
    info.missing ? h('div.msg.warn', 'Noch nicht importiert – ohne Routendatenbank druckt DPD offline keine Etiketten.')
      : h('table.list.compact', h('tbody', [['Version', info.distVersion && info.distVersion !== info.version ? `${info.version} (DPD-Version ${info.distVersion})` : info.version], ['Gültig bis', h(`span${info.expired ? '.tag.err' : ''}`, String(info.expiration || '–').replace(/^(\d{4})(\d\d)(\d\d)$/, '$3.$2.$1'))], ['Eingespielt', `${dt(info.importedAt)}${info.source ? ` · ${info.source}` : ''}`], ['Inhalt', `${nf(info.routes, 0)} Routen · ${nf(info.depots, 0)} Depots · ${nf(info.countries, 0)} Länder · ${nf(info.services, 0)} Services`]].map(([k, v]) => h('tr', h('td.muted', k), h('td', v))))),
    autoBox,
    h('details', h('summary.small', 'Datei von Hand einspielen'), h('div.row.wrap', { style: { marginTop: '6px' } }, fileIn, h('button.btn.primary', { onclick: upload }, 'Importieren')))));
  // Nummernkreise
  const offlineAccs = accs.filter(a => ['dpd', 'dhl'].includes(a.carrier));
  const editRange = (r) => {
    const f = form([
      { key: 'accountId', label: 'Frachtführer-Konto', type: 'select', options: offlineAccs.map(a => [a.id, `${a.carrierName}: ${a.name}`]) },
      { key: 'name', label: 'Art', type: 'select', options: [['DPD Paketnummern', 'DPD Paketnummern (14-stellig)'], ['DHL Sendungsnummern', 'DHL Sendungsnummern (11 + Prüfziffer)']] },
      { key: 'prefix', label: 'Präfix (z. B. DPD-Depot 0163)', placeholder: '0163' },
      { key: 'digits', label: 'Stellen der laufenden Nummer', type: 'number', default: 10 },
      { key: 'rangeStart', label: 'Von', type: 'number' }, { key: 'rangeEnd', label: 'Bis', type: 'number' },
      { key: 'nextValue', label: 'Nächste Nummer (leer = Von)', type: 'number' }, { key: 'warnRemaining', label: 'Warnen ab Rest', type: 'number', default: 1000 },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
    ], r ? { accountId: r.carrier_account_id, name: r.name, prefix: r.prefix, digits: r.digits, rangeStart: r.range_start, rangeEnd: r.range_end, nextValue: r.next_value, warnRemaining: r.warn_remaining, active: r.active } : { name: 'DPD Paketnummern', digits: 10, warnRemaining: 1000, active: true });
    modal(r ? 'Nummernkreis bearbeiten' : 'Neuer Nummernkreis', h('div.stack', h('div.msg.info.small', 'Nummernkreise vergibt der Frachtführer (DPD: Depot; DHL: Geschäftskundenportal → Vertragsdaten → Nummernkreise). Jede Nummer darf nur einmal verwendet werden.'), f.el), { buttons: [
      { label: 'Abbrechen', onClick: c => c() },
      { label: 'Speichern', cls: 'primary', onClick: async (c) => { const v = f.get(); try { r ? await put(`/admin/number-ranges/${r.id}`, { ...v, accountId: +v.accountId }) : await post('/admin/number-ranges', { ...v, accountId: +v.accountId }); c(); offlineSection(clear(box)); } catch (e) { toast(e.message, 'err'); } } }] });
  };
  const rangesPanel = listPanel('Nummernkreise (eigene Etiketten)', ['Konto', 'Art', 'Präfix', 'Von', 'Bis', 'Nächste', 'Frei', 'Status'],
    ranges.map(r => h('tr.click', { onclick: () => editRange(r) }, h('td', accName(r.carrier_account_id)), h('td', r.name), h('td.mono', r.prefix), h('td.mono', String(r.range_start).padStart(r.digits, '0')), h('td.mono', String(r.range_end).padStart(r.digits, '0')),
      h('td.mono', String(r.next_value).padStart(r.digits, '0')), h('td.num', h(`span${r.remaining <= r.warn_remaining ? '.tag.warn' : ''}`, nf(r.remaining, 0))), h('td', yes(r.active)))), offlineAccs.length ? () => editRange(null) : null,
    offlineAccs.length ? null : 'Erst ein DPD- oder DHL-Konto anlegen.');
  // Datenübertragungen
  const transferPanel = listPanel('Datenübertragungen (EDI)', ['Erstellt', 'Konto', 'Datei', 'Größe', 'Status', 'Meldung', ''],
    transfers.map(t => h('tr', h('td.nowrap', dt(t.created_at)), h('td', accName(t.carrier_account_id)), h('td.mono.small', t.filename), h('td.num', `${nf(t.size / 1024, 1)} KB`),
      h('td', statusTag(t.status === 'sent' ? 'ok' : t.status === 'pending' ? 'queued' : 'error')),
      h('td.small.wrap', t.message || (t.sent_at ? `gesendet ${dt(t.sent_at)}${t.target ? ` → ${t.target}` : ''}` : ''), t.status === 'error' && t.next_attempt_at ? h('div.muted', `${t.attempts}. Versuch · nächster ${dt(t.next_attempt_at)}`) : null),
      h('td.nowrap', h('a.btn.sm', { href: `/api/v1/admin/transfers/${t.id}/content` }, 'Datei'), ' ',
        h('button.btn.sm', { onclick: async () => { const r = await post(`/admin/transfers/${t.id}/send`); toast(r.ok ? 'Übertragen' : r.error, r.ok ? 'ok' : 'err', 6000); offlineSection(clear(box)); } }, 'Senden')))), null,
    'Offline-Konten erzeugen beim Tagesabschluss die Sendungsdatei (DPD: MPSEXPDATA). Übertragungsart im Frachtführer-Konto einstellen (SFTP mit Verbindungstest); Fehlversuche werden mit wachsendem Abstand wiederholt und lösen eine Warnung aus.');
  box.append(alertBanner(a => /^(transfer|range|dpd-routing)/.test(a.key)), routingPanel, rangesPanel, transferPanel);
}

// --- Einstellungen ---------------------------------------------------------------------------
async function settings(box) {
  const s = await get('/admin/settings');
  const gen = form([
    { key: 'weightTolerancePercent', label: 'Toleranz Soll-/Ist-Gewicht (%)', type: 'number' },
    { key: 'logRetentionDays', label: 'Protokolle aufbewahren (Tage)', type: 'number' },
    { key: 'documentRetentionDays', label: 'Etiketten/Dokumente aufbewahren (Tage)', type: 'number' },
  ], s.general, { cols: 3 });
  const scale = form([
    { key: 'baudRate', label: 'Baudrate', type: 'select', options: [['2400', '2400'], ['4800', '4800'], ['9600', '9600'], ['19200', '19200'], ['38400', '38400']] },
    { key: 'dataBits', label: 'Datenbits', type: 'select', options: [['8', '8'], ['7', '7']] },
    { key: 'parity', label: 'Parität', type: 'select', options: [['none', 'keine'], ['even', 'gerade (even)'], ['odd', 'ungerade (odd)']] },
    { key: 'stopBits', label: 'Stoppbits', type: 'select', options: [['1', '1'], ['2', '2']] },
    { key: 'command', label: 'Abfragebefehl (z. B. W\\r\\n oder \\x05)', placeholder: 'leer = Waage sendet selbst' },
    { key: 'pattern', label: 'Erkennung (regulärer Ausdruck, Gruppe 1 = Gewicht)' },
    { key: 'unit', label: 'Einheit', type: 'select', options: [['kg', 'kg'], ['g', 'g']] },
  ], s.scale, { cols: 4 });
  const mail = form([
    { key: 'enabled', label: 'Versandavis per E-Mail an Empfänger senden', type: 'checkbox', span: 'sall' },
    { key: 'host', label: 'SMTP-Server' }, { key: 'port', label: 'Port', type: 'number' },
    { key: 'security', label: 'Verschlüsselung', type: 'select', options: [['starttls', 'STARTTLS (587)'], ['tls', 'SSL/TLS (465)'], ['none', 'keine']] },
    { key: 'user', label: 'Benutzer' }, { key: 'password', label: 'Passwort', type: 'password', isSet: s.mail.passwordSet },
    { key: 'from', label: 'Absender (z. B. Versand <versand@firma.de>)' }, { key: 'bcc', label: 'Blindkopie an' },
    { key: 'sendInSimulation', label: 'Auch bei Simulations-Sendungen senden', type: 'checkbox' },
    { key: 'subject', label: 'Betreff', span: 'sall' }, { key: 'body', label: 'Text – Platzhalter {name} {referenz} {sendungsnummern} {link} {frachtfuehrer} {datum} {absender}', type: 'textarea', rows: 7, span: 'sall' },
  ], s.mail, { cols: 3 });
  const pod = form([
    { key: 'enabled', label: 'Sendungsstatus automatisch abfragen (POD)', type: 'checkbox', span: 'sall' },
    { key: 'firstCheckHours', label: 'Erste Abfrage nach (Std.)', type: 'number' }, { key: 'intervalHours', label: 'Danach alle (Std.)', type: 'number' },
    { key: 'maxDays', label: 'Höchstens (Tage)', type: 'number' }, { key: 'batch', label: 'Sendungen je Lauf (alle 5 Min.)', type: 'number' },
  ], s.pod, { cols: 4 });
  const fccForm = form([
    { key: 'abs', label: 'Toleranz Rechnungsprüfung (€ je Sendung)', type: 'number' }, { key: 'percent', label: 'oder (%)', type: 'number' },
  ], s.fcc.tolerance, { cols: 2 });
  const alertForm = form([
    { key: 'mailTo', label: 'Empfänger (mehrere mit Komma)', placeholder: 'versand@firma.de, it@firma.de', span: 's2' },
    { key: 'mailLevel', label: 'Mailen ab', type: 'select', options: [['warn', 'Warnung (z. B. Nummernkreis wird knapp)'], ['error', 'nur Fehler (z. B. Übertragung gescheitert)']] },
    { key: 'remindHours', label: 'Erinnern alle … Stunden, solange offen', type: 'number' },
  ], s.alerts || {}, { cols: 4 });
  const testTo = h('input', { type: 'email', placeholder: 'Testempfänger', style: { width: '240px' } });
  const save = async (part, data) => { try { await put('/admin/settings', { [part]: data }); toast('Gespeichert', 'ok'); await refresh(); } catch (e) { toast(e.message, 'err'); } };
  box.append(
    h('div.panel', h('div.panel-h', h('h2', 'Allgemein'), h('div.actions', h('button.btn.primary', { onclick: () => save('general', gen.get()) }, 'Speichern'))), h('div.panel-b', gen.el)),
    h('div.panel', h('div.panel-h', h('h2', 'Waage – Grundeinstellung (Protokoll)'), h('div.actions', h('button.btn.primary', { onclick: () => save('scale', { ...scale.get(), enabled: true }) }, 'Speichern'))),
      h('div.panel-b.stack', scale.el, h('div.small.muted', 'Gilt für alle Packplätze, sofern dort nichts anderes eingetragen ist. Den Anschluss (Browser, Druckagent mit COM-Port, Netzwerkwaage) stellt man je Packplatz ein. Viele Waagen senden z. B. „ST,GS,+  2.345kg“ – die Erkennung nimmt die erste Zahl vor „kg“. Abfragebefehle: SICS/Mettler „S\\r\\n“, viele Industriewaagen „W\\r\\n“ oder ENQ „\\x05“.'))),
    h('div.panel', h('div.panel-h', h('h2', 'Sendungsstatus & Zustellnachweis (POD)'), h('div.actions', h('button.btn.primary', { onclick: () => save('pod', pod.get()) }, 'Speichern'))),
      h('div.panel-b.stack', pod.el, h('div.small.muted', 'Fragt den Status offener Sendungen bei DHL (Shipment Tracking – Unified, eigener API-Key/Kontingent im Konto), GLS (ShipIT Tracking) und DPD (ParcelLifeCycle) ab und speichert den Zustellnachweis. Zugestellte Sendungen werden nicht mehr abgefragt.'))),
    h('div.panel', h('div.panel-h', h('h2', 'Frachtkosten (FCC)'), h('div.actions', h('button.btn.primary', { onclick: () => save('fcc', { tolerance: fccForm.get() }) }, 'Speichern'))),
      h('div.panel-b.stack', fccForm.el, h('div.small.muted', 'Preislisten und den monatlichen Kraftstoffzuschlag pflegt ihr unter ', h('a', { href: '#/frachtkosten/preise' }, 'Frachtkosten → Preislisten'), '.'))),
    h('div.panel', h('div.panel-h', h('h2', 'Warnungen per E-Mail'), h('div.actions',
      h('button.btn', { onclick: async () => { const r = await post('/admin/alerts/test-mail', { to: alertForm.get().mailTo }); toast(r.message, r.ok ? 'ok' : 'err', 7000); } }, 'Testmail'),
      h('button.btn.primary', { onclick: () => save('alerts', alertForm.get()) }, 'Speichern'))),
      h('div.panel-b.stack', alertForm.el, h('div.small.muted', 'Bei fehlgeschlagener Datenübertragung an Frachtführer, fast verbrauchtem Nummernkreis oder ablaufender DPD-Routendatenbank. Die Warnung steht außerdem an der Glocke oben rechts. Versand über den SMTP-Server aus „E-Mail-Versandavis“ (muss dafür nicht aktiviert sein).'))),
    h('div.panel', h('div.panel-h', h('h2', 'E-Mail-Versandavis'), h('div.actions', testTo, h('button.btn', { onclick: async () => { const r = await post('/admin/mail/test', { to: testTo.value }); toast(r.message, r.ok ? 'ok' : 'err', 7000); } }, 'Testmail'), h('button.btn.primary', { onclick: () => save('mail', mail.get()) }, 'Speichern'))),
      h('div.panel-b', mail.el)));
}

// --- System -------------------------------------------------------------------------------------
async function system(box) {
  const s = await get('/admin/system');
  const mb = (b) => `${nf(b / 1048576, 1)} MB`;
  box.append(h('div.grid.g2',
    h('div.panel', h('div.panel-h', h('h2', 'Server')), h('div.panel-b', h('table.list.compact', h('tbody',
      [['Node.js', s.node], ['System', s.platform], ['Rechner', s.hostname], ['Laufzeit', `${Math.floor(s.uptimeSec / 3600)} h ${Math.floor(s.uptimeSec % 3600 / 60)} min`], ['Speicher', `${s.memoryMb} MB`], ['Datenverzeichnis', s.dataDir], ['Datenbank', mb(s.dbSize)],
        ['PDF→ZPL (pdftoppm)', s.pdftoppm ? h('span.tag.ok', 'verfügbar') : h('span.tag.warn', 'nicht installiert – PDF kann nicht auf ZPL-Drucker umgewandelt werden')]].map(([k, v]) => h('tr', h('td.muted', k), h('td', v))))))),
    h('div.panel', h('div.panel-h', h('h2', 'Datenbestand'), h('div.actions', h('a.btn.primary', { href: '/api/v1/admin/backup' }, 'Datensicherung herunterladen'))),
      h('div.panel-b.stack', h('table.list.compact', h('tbody', Object.entries(s.counts).map(([k, v]) => h('tr', h('td.muted', { shipments: 'Sendungen', parcels: 'Packstücke', documents: 'Dokumente', app_log: 'Anwendungsprotokoll', comm_log: 'Kommunikationsprotokoll', audit_log: 'Audit', orders: 'Aufträge', addresses: 'Adressen' }[k] || k), h('td.num', nf(v, 0)))))),
        h('div.small.muted', 'Die Sicherung enthält die verschlüsselten Zugangsdaten. Zum Wiederherstellen wird zusätzlich data/secret.key (bzw. VZ_SECRET) gebraucht.')))));
}
