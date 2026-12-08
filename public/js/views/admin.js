// Administration: Mandanten, Frachtführer-Konten, Drucker, Packplätze, Benutzer, Frachtkosten, Schnittstellen, Einstellungen, System
import { h, clear, toast, form, modal, confirmDlg, dt, carTag, modeTag, statusTag, nf, kg, copy } from '../dom.js';
import { get, post, put, del } from '../api.js';
import { state, loadMeta } from '../state.js';
import { countryList } from '/shared/countries.js';
import { handlePrintResults } from '../print-client.js';

const SECTIONS = [
  ['mandanten', 'Mandanten'], ['konten', 'Frachtführer-Konten'], ['drucker', 'Drucker'], ['packplaetze', 'Packplätze'], ['benutzer', 'Benutzer'],
  ['frachtkosten', 'Frachtkosten'], ['offline', 'Offline & EDI'], ['schnittstellen', 'Schnittstellen'], ['einstellungen', 'Einstellungen'], ['system', 'System'],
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
      for (const fdef of fs) fields.push({ key: `config.${fdef.key}`, label: fdef.label, type: fdef.type === 'checkbox' ? 'checkbox' : fdef.type === 'select' ? 'select' : fdef.type === 'password' ? 'password' : 'text', options: fdef.options, default: fdef.default, help: fdef.help, placeholder: fdef.placeholder, isSet: a?.secretsSet?.[fdef.key] });
    }
    const values = a ? { name: a.name, clientId: a.clientId, mode: a.mode, autoCloseTime: a.autoCloseTime || '', active: a.active, ...Object.fromEntries(Object.entries(a.config).map(([k, v]) => [`config.${k}`, v])) } : { clientId: state.clientId, mode: 'sandbox', active: true };
    const f = form(fields, values);
    const result = h('div');
    modal(a ? `${car.name}: ${a.name}` : `Neues ${car.name}-Konto`, h('div.stack', CARRIER_HELP[car.id], f.el, result), { wide: true, buttons: [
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
async function rates(box) {
  const list = await get('/admin/rates');
  const edit = (r) => {
    const t = r ? JSON.parse(JSON.stringify(r)) : { carrier: state.meta.carriers[0].id, product: state.meta.carriers[0].products[0].code, name: '', currency: 'EUR', zones: [{ name: 'DE', countries: 'DE' }], prices: [], surcharges: {}, active: true };
    const body = h('div.stack');
    const draw = () => {
      const car = state.meta.carriers.find(c => c.id === t.carrier);
      const weights = [...new Set(t.prices.map(p => p.maxWeight))].sort((a, b) => a - b);
      if (!weights.length) weights.push(1, 5, 10, 31.5);
      const cell = (zone, w) => {
        const p = t.prices.find(x => x.zone === zone && x.maxWeight === w);
        return h('input.num', { type: 'text', value: p ? String(p.price).replace('.', ',') : '', style: { width: '76px' }, onchange: (e) => {
          const v = Number(e.target.value.replace(',', '.'));
          t.prices = t.prices.filter(x => !(x.zone === zone && x.maxWeight === w));
          if (e.target.value !== '' && Number.isFinite(v)) t.prices.push({ zone, maxWeight: w, price: v });
        } });
      };
      const sc = t.surcharges;
      sc.services = sc.services || {};
      clear(body,
        h('div.grid.g4',
          h('label.field', h('span', 'Frachtführer'), h('select', { onchange: (e) => { t.carrier = e.target.value; t.product = state.meta.carriers.find(c => c.id === t.carrier).products[0].code; draw(); } }, state.meta.carriers.map(c => h('option', { value: c.id, selected: c.id === t.carrier }, c.name)))),
          h('label.field', h('span', 'Produkt'), h('select', { onchange: (e) => { t.product = e.target.value; } }, car.products.map(p => h('option', { value: p.code, selected: p.code === t.product }, p.name)))),
          h('label.field', h('span', 'Bezeichnung'), h('input', { type: 'text', value: t.name, oninput: (e) => { t.name = e.target.value; } })),
          h('label.check', h('input', { type: 'checkbox', checked: t.active, onchange: (e) => { t.active = e.target.checked; } }), 'aktiv')),
        h('h3', 'Zonen'),
        h('table.list.grid-input', h('thead', h('tr', h('th', 'Zone'), h('th', 'Länder (ISO, Leerzeichen-getrennt; * = alle übrigen)'), h('th'))),
          h('tbody', t.zones.map((z, i) => h('tr', h('td', h('input', { type: 'text', value: z.name, style: { width: '120px' }, onchange: (e) => { const old = z.name; z.name = e.target.value; t.prices.forEach(p => { if (p.zone === old) p.zone = z.name; }); draw(); } })),
            h('td', h('input', { type: 'text', value: Array.isArray(z.countries) ? z.countries.join(' ') : z.countries, onchange: (e) => { z.countries = e.target.value.toUpperCase(); } })),
            h('td', h('button.btn.ghost.sm', { onclick: () => { t.zones.splice(i, 1); t.prices = t.prices.filter(p => p.zone !== z.name); draw(); } }, '✕')))))),
        h('div', h('button.btn.sm', { onclick: () => { t.zones.push({ name: `Zone ${t.zones.length + 1}`, countries: '' }); draw(); } }, '+ Zone')),
        h('h3', 'Preise je Packstück (Gewicht bis … kg)'),
        h('table.list.grid-input', h('thead', h('tr', h('th', 'bis kg'), t.zones.map(z => h('th', z.name)), h('th'))),
          h('tbody', weights.map(w => h('tr', h('td', h('b', nf(w, w % 1 ? 1 : 0))), t.zones.map(z => h('td', cell(z.name, w))), h('td', h('button.btn.ghost.sm', { onclick: () => { t.prices = t.prices.filter(p => p.maxWeight !== w); draw(); } }, '✕')))))),
        h('div.row', h('input.num', { type: 'text', placeholder: 'kg', style: { width: '80px' }, id: 'newW' }), h('button.btn.sm', { onclick: () => { const w = Number(document.getElementById('newW').value.replace(',', '.')); if (w > 0) { t.zones.forEach(z => { if (!t.prices.some(p => p.zone === z.name && p.maxWeight === w)) t.prices.push({ zone: z.name, maxWeight: w, price: 0 }); }); draw(); } } }, '+ Gewichtsstufe')),
        h('h3', 'Zuschläge'),
        h('div.grid.g4',
          ...[['dieselPercent', 'Dieselzuschlag %'], ['tollPerParcel', 'Maut je Packstück €'], ['islandFee', 'Inselzuschlag €'], ['oversizeGirth', 'Sperrgut ab Gurtmaß cm'], ['oversizeFee', 'Sperrgutzuschlag €']].map(([k, l]) =>
            h('label.field', h('span', l), h('input.num', { type: 'text', value: sc[k] != null ? String(sc[k]).replace('.', ',') : '', onchange: (e) => { const v = Number(e.target.value.replace(',', '.')); if (e.target.value === '') delete sc[k]; else sc[k] = v; } }))),
          h('label.field.s3', h('span', 'Insel-PLZ (Präfixe, Leerzeichen-getrennt)'), h('input', { type: 'text', value: sc.islandPostalCodes || '', onchange: (e) => { sc.islandPostalCodes = e.target.value; } }))),
        h('h3', 'Servicepreise (je Sendung)'),
        h('div.grid.g4', car.services.map(s => h('label.field', h('span', s.label.replace(/\s*\(.*\)$/, '')), h('input.num', { type: 'text', value: sc.services[s.code] != null ? String(sc.services[s.code]).replace('.', ',') : '', onchange: (e) => { if (e.target.value === '') delete sc.services[s.code]; else sc.services[s.code] = Number(e.target.value.replace(',', '.')); } })))));
    };
    draw();
    modal(r ? `Frachtkosten: ${r.name}` : 'Neue Preistabelle', body, { wide: true, buttons: [
      ...(r ? [{ label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg('Preistabelle löschen?', { danger: true, ok: 'Löschen' })) { await del(`/admin/rates/${r.id}`); cl(); rates(clear(box)); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => { try { r ? await put(`/admin/rates/${r.id}`, t) : await post('/admin/rates', t); cl(); toast('Gespeichert', 'ok'); rates(clear(box)); } catch (e) { toast(e.message, 'err'); } } }] });
  };
  box.append(listPanel('Frachtkosten', ['Frachtführer', 'Produkt', 'Bezeichnung', 'Zonen', 'Stufen', 'Status'],
    list.map(r => h('tr.click', { onclick: () => edit(r) }, h('td', carTag(r.carrier, state.meta.carriers.find(c => c.id === r.carrier)?.name)), h('td.mono', r.product), h('td', r.name), h('td', r.zones.map(z => z.name).join(', ')), h('td.num', new Set(r.prices.map(p => p.maxWeight)).size), h('td', yes(r.active)))), () => edit(null),
    'Grundlage für Preisvergleich und automatische Frachtführerwahl in der Versandmaske. Die mitgelieferten Tabellen sind Beispielwerte – bitte durch eure Vertragspreise ersetzen.'));
}

// --- Schnittstellen -------------------------------------------------------------------------
async function interfaces(box) {
  const [keys, agents, cls, sts, settingsData] = await Promise.all([get('/admin/apikeys'), get('/admin/agents'), get('/admin/clients'), get('/admin/stations'), get('/admin/settings')]);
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
  const hf = settingsData.hotfolder;
  const hfForm = form([
    { key: 'enabled', label: 'Hotfolder aktiv', type: 'checkbox' },
    { key: 'mode', label: 'Verarbeitung', type: 'select', options: [['orders', 'Als Aufträge importieren (Versand per Scan)'], ['ship', 'Direkt versenden & drucken (Black Box)']] },
    { key: 'directory', label: 'Verzeichnis (Unterordner in/out/done/error)', span: 's2' },
    { key: 'clientId', label: 'Mandant', type: 'select', options: cls.map(c => [c.id, c.name]) },
    { key: 'stationId', label: 'Packplatz/Drucker (bei Direktversand)', type: 'select', options: opt(sts.map(s => [s.id, s.name]), '–') },
  ], hf);
  const curl = `curl -X POST ${origin}/api/v1/shipments \\\n  -H "X-API-Key: vz_…" -H "Content-Type: application/json" \\\n  -d '{"reference":"LS-100045","carrier":"dhl","product":"V01PAK",\n       "consignee":{"name1":"Max Mustermann","street":"Hauptstraße","houseNo":"12","postalCode":"80331","city":"München","country":"DE","email":"max@example.com"},\n       "parcels":[{"weight":2.4}],"services":{"preferredNeighbour":"Huber"},"returnLabels":true}'`;
  box.append(
    listPanel('API-Schlüssel (ERP, Shop, Black-Box-Betrieb)', ['Name', 'Präfix', 'Rechte', 'Mandant', 'Zuletzt benutzt', 'Status', ''],
      keys.map(k => h('tr', h('td', h('b', k.name)), h('td.mono', `${k.prefix}…`), h('td', k.role), h('td', cls.find(c => c.id === k.client_id)?.name || 'alle'), h('td.small', dt(k.last_used)), h('td', yes(k.active)),
        h('td', k.active ? h('button.btn.sm.danger', { onclick: async () => { if (await confirmDlg(`Schlüssel ${k.name} sperren?`, { danger: true, ok: 'Sperren' })) { await del(`/admin/apikeys/${k.id}`); interfaces(clear(box)); } } }, 'Sperren') : null))), newKey),
    h('div.panel', h('div.panel-h', h('h2', 'REST-API – Beispiel')), h('div.panel-b.stack',
      h('div.small', 'Sendung anlegen und Etikett drucken (Drucker laut Packplatz des Schlüssels). Antwort enthält Sendungsnummern und mit "returnLabels": true die Etiketten als Base64. Weitere Endpunkte: GET /api/v1/shipments?reference=…, POST /api/v1/shipments/{id}/cancel, POST /api/v1/orders, POST /api/v1/dayclose, POST /api/v1/rates/quote – Details in docs/API.md.'),
      h('pre.code', curl))),
    listPanel('Druckagenten', ['Name', 'Rechner', 'Version', 'Zuletzt gesehen', 'Status', ''],
      agents.map(a => h('tr', h('td', h('b', a.name)), h('td', a.hostname || h('span.muted', 'noch nie verbunden')), h('td', a.version || ''), h('td.small', a.last_seen ? dt(a.last_seen) : '–'), h('td', yes(a.active)),
        h('td', a.active ? h('button.btn.sm.danger', { onclick: async () => { if (await confirmDlg(`Agent ${a.name} sperren?`, { danger: true, ok: 'Sperren' })) { await del(`/admin/agents/${a.id}`); interfaces(clear(box)); } } }, 'Sperren') : null))), newAgent,
      h('span', 'Download: ', h('a', { href: '/downloads/print-agent.js' }, 'print-agent.js'), ' · ', h('a', { href: '/downloads/windows/raw-print.ps1' }, 'windows/raw-print.ps1'), ' · ', h('a', { href: '/downloads/windows/scale-read.ps1' }, 'windows/scale-read.ps1'), ' · ', h('a', { href: '/downloads/agent-config.example.json' }, 'agent-config.example.json'), ' – Start mit „node print-agent.js“ (Node.js ≥ 18). Danach unter Drucker die Anbindung „Druckagent“ wählen.')),
    h('div.panel', h('div.panel-h', h('h2', 'Hotfolder (Dateischnittstelle)'), h('div.actions', h('button.btn.primary', { onclick: async () => { const v = hfForm.get(); try { await put('/admin/settings', { hotfolder: { ...v, clientId: Number(v.clientId) || null, stationId: Number(v.stationId) || null } }); toast('Gespeichert', 'ok'); } catch (e) { toast(e.message, 'err'); } } }, 'Speichern'))),
      h('div.panel-b.stack', hfForm.el, h('div.small.muted', 'CSV- oder JSON-Dateien in „in“ ablegen. Ergebnisse (Sendungsnummern, Fehler) landen in „out“ als .result.json/.result.csv, die Originaldatei in „done“ bzw. „error“. Abfrage alle 10 Sekunden.'))));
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
  const routingPanel = h('div.panel', h('div.panel-h', h('h2', 'DPD-Routendatenbank (GeoRouting)')), h('div.panel-b.stack',
    info.missing ? h('div.msg.warn', 'Noch nicht importiert – ohne Routendatenbank druckt DPD offline keine Etiketten.')
      : h('table.list.compact', h('tbody', [['Version', info.version], ['Gültig bis', h(`span${info.expired ? '.tag.err' : ''}`, info.expiration || '–')], ['Importiert', dt(info.importedAt)], ['Inhalt', `${nf(info.routes, 0)} Routen · ${nf(info.depots, 0)} Depots · ${nf(info.countries, 0)} Länder · ${nf(info.services, 0)} Services`]].map(([k, v]) => h('tr', h('td.muted', k), h('td', v))))),
    h('div.row.wrap', fileIn, h('button.btn.primary', { onclick: upload }, 'Importieren')),
    h('div.small.muted', 'Die Routendatenbank gibt es von DPD (Kundenportal bzw. Depot) und wird regelmäßig aktualisiert – nach dem Ablaufdatum bitte die neue Version einspielen.')));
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
      h('td', statusTag(t.status === 'sent' ? 'ok' : t.status === 'pending' ? 'queued' : 'error')), h('td.small', t.message || (t.sent_at ? `gesendet ${dt(t.sent_at)}` : '')),
      h('td.nowrap', h('a.btn.sm', { href: `/api/v1/admin/transfers/${t.id}/content` }, 'Datei'), ' ',
        h('button.btn.sm', { onclick: async () => { const r = await post(`/admin/transfers/${t.id}/send`); toast(r.ok ? 'Übertragen' : r.error, r.ok ? 'ok' : 'err', 6000); offlineSection(clear(box)); } }, 'Senden')))), null,
    'Offline-Konten erzeugen beim Tagesabschluss die Sendungsdatei (DPD: MPSEXPDATA). Übertragungsart im Frachtführer-Konto einstellen; Fehlversuche werden alle 2 Minuten wiederholt.');
  box.append(routingPanel, rangesPanel, transferPanel);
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
  const testTo = h('input', { type: 'email', placeholder: 'Testempfänger', style: { width: '240px' } });
  const save = async (part, data) => { try { await put('/admin/settings', { [part]: data }); toast('Gespeichert', 'ok'); await refresh(); } catch (e) { toast(e.message, 'err'); } };
  box.append(
    h('div.panel', h('div.panel-h', h('h2', 'Allgemein'), h('div.actions', h('button.btn.primary', { onclick: () => save('general', gen.get()) }, 'Speichern'))), h('div.panel-b', gen.el)),
    h('div.panel', h('div.panel-h', h('h2', 'Waage – Grundeinstellung (Protokoll)'), h('div.actions', h('button.btn.primary', { onclick: () => save('scale', { ...scale.get(), enabled: true }) }, 'Speichern'))),
      h('div.panel-b.stack', scale.el, h('div.small.muted', 'Gilt für alle Packplätze, sofern dort nichts anderes eingetragen ist. Den Anschluss (Browser, Druckagent mit COM-Port, Netzwerkwaage) stellt man je Packplatz ein. Viele Waagen senden z. B. „ST,GS,+  2.345kg“ – die Erkennung nimmt die erste Zahl vor „kg“. Abfragebefehle: SICS/Mettler „S\\r\\n“, viele Industriewaagen „W\\r\\n“ oder ENQ „\\x05“.'))),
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
