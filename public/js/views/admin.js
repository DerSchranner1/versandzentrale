// Administration: Mandanten, Frachtführer-Konten, Drucker, Packplätze, Benutzer, Frachtkosten, Schnittstellen, Einstellungen, System
import { h, clear, toast, form, modal, confirmDlg, dt, carTag, modeTag, statusTag, nf, kg, copy } from '../dom.js';
import { get, post, put, del, qs } from '../api.js';
import { state, loadMeta } from '../state.js';
import { countryList } from '/shared/countries.js';
import { fieldRequired } from '/shared/required.js';
import { handlePrintResults } from '../print-client.js';
import { alertBanner } from '../alerts.js';
import { mcpSection } from './admin-mcp.js';

const SECTIONS = [
  ['einrichtung', 'Einrichtung'], ['mandanten', 'Mandanten'], ['konten', 'Frachtführer-Konten'], ['drucker', 'Drucker'], ['packplaetze', 'Packplätze'], ['benutzer', 'Benutzer'],
  ['offline', 'Offline & EDI'], ['schnittstellen', 'Schnittstellen'], ['ki', 'KI-Zugang'], ['einstellungen', 'Einstellungen'], ['system', 'System'],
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
  const sec = SECTIONS.find(s => s[0] === params[0])?.[0] || 'einrichtung';
  const content = h('div.stack');
  clear(root, h('div.page',
    h('div.panel', h('div.tabs', SECTIONS.map(([k, l]) => h(`button${k === sec ? '.on' : ''}`, { onclick: () => { location.hash = `#/admin/${k}`; } }, l)))),
    content));
  const fn = { einrichtung: setupGuide, mandanten: clients, konten: accounts, drucker: printers, packplaetze: stations, benutzer: users, frachtkosten: rates, offline: offlineSection, schnittstellen: interfaces, ki: mcpSection, einstellungen: settings, system }[sec];
  await fn(content, params.slice(1));
}

// --- Geführte Einrichtung -----------------------------------------------------------------
const SETUP_TAG = { ok: ['span.tag.ok', 'erledigt'], todo: ['span.tag.warn', 'offen'], warn: ['span.tag.warn', 'prüfen'], optional: ['span.tag', 'optional'], info: ['span.tag', 'Simulation'] };
const setupTag = (st) => { const [sel, t] = SETUP_TAG[st] || SETUP_TAG.todo; return h(sel, t); };
const SETUP_HOW = {
  absender: 'Name, Straße, PLZ, Ort, Telefon und E-Mail des Versenders – steht so auf jedem Etikett.',
  konten: 'Je Frachtführer: Zugangsdaten eintragen → Modus „Testumgebung“ → „Verbindung testen“ → ein, zwei Testsendungen → Modus „Produktiv“. Offline-Konten fragen dort auch Nummernkreis und Datenübertragung (EDI) ab.',
  drucker: 'Zebra & Co. im Netzwerk: Anbindung „Netzwerk (RAW)“, IP-Adresse, Port 9100, ZPL, 203 dpi, A6. Ohne Drucker zum Ausprobieren: „Testdrucker ZPL (Datei)“. Nach dem Testdruck bleibt der Status grün.',
  packplatz: 'Jedem Arbeitsplatz den Etikettendrucker (und optional Dokumentendrucker, Waage) zuordnen. Am Arbeitsplatz oben rechts den Packplatz wählen.',
  preise: 'Vertragspreise je Frachtführer/Produkt mit Zonen und Gewichtsstaffeln, am besten je Konto mit „gültig ab“.',
  warnungen: 'SMTP-Server eintragen und Empfänger für Warnungen (Übertragung fehlgeschlagen, Nummernkreis knapp, Routendatenbank abgelaufen).',
  benutzer: 'Eigene Benutzer statt „admin“ – Rolle „Versand“ für den Packplatz, „Nur lesen“ für Kundendienst.',
  erp: 'Schickt ein ERP oder Shop Sendungen bzw. Aufträge: API-Schlüssel mit Assistent anlegen, oder Hotfolder/Datenbank/Auftragsabruf unter Schnittstellen.',
  sicherung: 'Datenbank herunterladen und data/secret.key an einem sicheren Ort ablegen – vor jedem Upgrade.',
};

async function setupGuide(box) {
  const s = await get('/admin/setup');
  const pct = Math.round(s.done / Math.max(1, s.total) * 100);
  const sub = (items) => items?.length ? h('table.list.compact', { style: { marginTop: '6px' } }, h('tbody', items.map(i => h('tr',
    h('td', { style: { width: '90px' } }, setupTag(i.status)), h('td', h('b', i.name), i.carrier ? h('span.muted.small', ` · ${i.carrier.toUpperCase()}${i.offline ? ' offline' : ''}`) : null, h('div.small.muted', i.detail)),
    h('td.nowrap', { style: { textAlign: 'right' } }, h('a.btn.sm', { href: i.link }, i.status === 'ok' ? 'Öffnen' : 'Einrichten')))))) : null;
  box.append(h('div.panel',
    h('div.panel-h', h('h2', 'Einrichtung'), h('div.actions', h('span.small.muted', `${s.done} von ${s.total} erledigt`), h('button.btn.sm', { onclick: () => setupGuide(clear(box)) }, 'Aktualisieren'))),
    h('div.panel-b.stack',
      h('div', { style: { height: '8px', borderRadius: '4px', background: 'var(--line)', overflow: 'hidden' } }, h('div', { style: { width: `${pct}%`, height: '100%', background: 'var(--accent)' } })),
      h('div.small.muted', 'Schritt für Schritt zum Echtbetrieb. Der Status wird bei jedem Aufruf neu ermittelt – grün heißt: eingerichtet und mindestens einmal erfolgreich benutzt bzw. getestet. ',
        h('a', { href: '#/hilfe/schnellstart' }, 'Schnellstart'), ' · ', h('a', { href: '#/hilfe/upgrade' }, 'Upgrade'), ' · ', h('a', { href: '#/hilfe' }, 'alle Hilfeseiten')),
      h('ol.setup', s.steps.map(st => h('li', { class: `setup-${st.status}` },
        h('div.row', { style: { alignItems: 'flex-start', gap: '10px' } },
          h('div', { style: { width: '90px', flex: 'none' } }, setupTag(st.status)),
          h('div', { style: { flex: '1', minWidth: 0 } }, h('b', st.title), h('div.small', st.detail), h('div.small.muted', SETUP_HOW[st.id] || ''), sub(st.items)),
          h('div.nowrap', { style: { flex: 'none' } },
            st.wizard === 'apikey' ? [h('button.btn.sm.primary', { onclick: async () => { const [cls, sts] = await Promise.all([get('/admin/clients'), get('/admin/stations')]); apiKeyWizard(cls, sts, () => setupGuide(clear(box))); } }, 'Assistent: API-Schlüssel'), ' '] : null,
            st.items?.length ? null : h('a.btn.sm', { href: st.link }, st.status === 'ok' ? 'Öffnen' : 'Einrichten')))))))));
}

/** Geführt: API-Schlüssel anlegen → einmal anzeigen & kopieren → mit dem Schlüssel testen → Zugangsblatt für den ERP-Partner */
function apiKeyWizard(cls, sts, onDone) {
  let key = null, step = 1;
  const origin = location.origin;
  const body = h('div.stack');
  const steps = h('div.row.small', { style: { gap: '14px' } });
  const f = form([
    { key: 'name', label: 'Bezeichnung (wer benutzt den Schlüssel?)', required: true, placeholder: 'z. B. ERP Sage, Shopware' },
    { key: 'role', label: 'Rechte', type: 'select', options: [['versand', 'Versand – Sendungen/Aufträge anlegen, stornieren, drucken'], ['leser', 'Nur lesen – Status und Tracking abfragen'], ['admin', 'Administrator (nicht empfohlen)']] },
    { key: 'clientId', label: 'Mandant (Schlüssel sieht nur dessen Daten)', type: 'select', options: opt(cls.map(c => [c.id, c.name]), 'alle Mandanten') },
    { key: 'stationId', label: 'Packplatz für Druck (print=true)', type: 'select', options: opt(sts.map(x => [x.id, x.name]), '– kein Druck, Etikett geht ans ERP –') }], { role: 'versand' });
  const sheet = (k, v) => `versandzentrale – Zugang für ${v.name}\n\nBasis-URL:  ${origin}/api/v1\nSchlüssel:  ${k}\nHeader:     X-API-Key: ${k}\n            (alternativ Authorization: Bearer ${k})\n\nVerbindung prüfen:\n  curl -H "X-API-Key: ${k}" ${origin}/api/v1/me\n\nAuftrag für die Versandmaske übergeben:\n  curl -X POST ${origin}/api/v1/orders -H "X-API-Key: ${k}" -H "Content-Type: application/json" -d '{"reference":"LS-1001","consignee":{"name1":"Musterfirma GmbH","street":"Lindenweg 4","postalCode":"10115","city":"Berlin","country":"DE"},"parcels":[{"weight":1.5}]}'\n\nSendung direkt anlegen, Etikett als ZPL zurück:\n  curl -X POST "${origin}/api/v1/labels?format=zpl" -H "X-API-Key: ${k}" -H "Content-Type: application/json" -d @sendung.json -o etikett.zpl\n\nFeldliste (Standard-Mapping) und API-Doku: in versandzentrale unter Hilfe & Doku → „Auftragsübernahme“ und „REST-API“.\n`;
  let values;
  const render = () => {
    clear(steps, ['1 Zweck & Rechte', '2 Schlüssel sichern', '3 Testen & weitergeben'].map((t, i) => h(i + 1 === step ? 'b' : 'span.muted', t)));
    if (step === 1) clear(body, steps, h('div.msg.info.small', 'Ein API-Schlüssel ist das Passwort für ein Fremdsystem (ERP, Shop, WMS). Je System einen eigenen Schlüssel anlegen – dann lässt er sich einzeln sperren, und im Protokoll steht, wer was angelegt hat.'), f.el);
    if (step === 2) {
      const ok = h('input', { type: 'checkbox' });
      const next = h('button.btn.primary', { disabled: true, onclick: () => { step = 3; render(); } }, 'Weiter');
      ok.addEventListener('change', () => { next.disabled = !ok.checked; });
      clear(body, steps, h('div.msg.warn', h('b', 'Der Schlüssel wird nur jetzt angezeigt. '), 'versandzentrale speichert nur einen Fingerabdruck davon. Geht er verloren: sperren und neu anlegen.'),
        h('pre.code', { style: { fontSize: '15px', userSelect: 'all' } }, key),
        h('div.row', h('button.btn.sm', { onclick: () => { copy(key); toast('Schlüssel kopiert', 'ok'); } }, 'Schlüssel kopieren'), h('button.btn.sm', { onclick: () => { copy(sheet(key, values)); toast('Zugangsblatt kopiert', 'ok'); } }, 'Zugangsblatt kopieren (Schlüssel + Beispiele)')),
        h('label.row', ok, ' Ich habe den Schlüssel sicher abgelegt bzw. an den ERP-Partner übergeben'), h('div.row', next));
    }
    if (step === 3) {
      const res = h('div');
      const test = async () => {
        clear(res, h('div.msg.info', 'Teste …'));
        try {
          const r = await fetch('/api/v1/me', { headers: { 'X-API-Key': key }, credentials: 'omit' });
          const j = await r.json();
          clear(res, r.ok ? h('div.msg.ok', `Schlüssel funktioniert: ${j.user.username}, Rechte „${j.user.role}“${j.user.clientId ? `, Mandant ${cls.find(c => c.id === j.user.clientId)?.name || j.user.clientId}` : ''}.`) : h('div.msg.err', j.error || `HTTP ${r.status}`));
        } catch (e) { clear(res, h('div.msg.err', e.message)); }
      };
      clear(body, steps, h('div.row', h('button.btn.primary', { onclick: test }, 'Mit dem Schlüssel testen')), res,
        h('div.small', 'Für den ERP-Partner:'),
        h('ul.small', { style: { margin: 0, paddingLeft: '18px' } },
          h('li', h('a', { href: '#/hilfe/auftragsuebernahme', target: '_blank' }, 'Auftragsübernahme & Standard-Mapping'), ' – Feldliste zum Weitergeben (Drucken → PDF)'),
          h('li', h('a', { href: '#/hilfe/api', target: '_blank' }, 'REST-API'), ' – alle Endpunkte mit Beispielen'),
          h('li', 'Zugangsblatt mit Schlüssel und curl-Beispielen: ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); copy(sheet(key, values)); toast('Zugangsblatt kopiert', 'ok'); } }, 'kopieren'))),
        h('pre.code.small', `curl -H "X-API-Key: ${key.slice(0, 10)}…" ${origin}/api/v1/me`));
      test();
    }
  };
  render();
  modal('Assistent: API-Schlüssel', body, { wide: true, onClose: () => { key = null; onDone?.(); }, buttons: [
    { label: 'Schließen', onClick: (c) => c() },
    { label: 'Schlüssel erzeugen', cls: 'primary', onClick: async (c, btn) => {
      if (step !== 1) return c();
      values = f.get();
      if (!values.name) return toast('Bezeichnung fehlt', 'err');
      try { const r = await post('/admin/apikeys', { ...values, clientId: Number(values.clientId) || null, stationId: Number(values.stationId) || null }); key = r.key; step = 2; render(); document.querySelectorAll('.modal .btn.primary').forEach(b => { if (b.textContent === 'Schlüssel erzeugen') b.textContent = 'Fertig'; }); } catch (e) { toast(e.message, 'err'); }
    } }] });
}

/** „Route testen“: zeigt, was die GeoRouting-Datenbank für Land/PLZ/Service liefert – zur Fehlersuche */
function routeTester(accs) {
  const dpd = accs.find(a => a.carrier === 'dpd' && a.config?.connection === 'offline') || accs.find(a => a.carrier === 'dpd');
  const inp = (v, w, ph) => h('input', { type: 'text', value: v || '', placeholder: ph, style: { width: w } });
  const cc = inp('DE', '60px'), pc = inp('', '90px', 'PLZ'), svc = inp(dpd?.config?.serviceCode_CL || '101', '70px', 'Service'), dep = inp(dpd?.config?.sendingDepot || '', '80px', 'Depot');
  const out = h('div.stack');
  const run = async () => {
    clear(out, h('div.msg.info.small', 'Suche …'));
    try {
      const d = await get(`/admin/dpd/routing/diagnose${qs({ country: cc.value.trim(), postalCode: pc.value.trim(), serviceCode: svc.value.trim(), sendingDepot: dep.value.trim(), t: Date.now() })}`);
      const tbl = (rows) => rows.length ? h('div', { style: { overflowX: 'auto' } }, h('table.list.compact.small', h('thead', h('tr', ['Service passt', 'gefunden', 'BU', 'Land', 'PLZ von', 'bis', 'Socodes', 'SoAsCodes', 'Prio', 'D-Depot', 'S-Sort', 'D-Sort'].map(t => h('th', t)))),
        h('tbody', rows.map(r => h('tr', h('td', r.serviceOk ? h('span.tag.ok', 'ja') : h('span.tag', 'nein')), h('td', r.found === undefined ? '–' : r.found ? 'ja' : h('span.tag.warn', 'nein')), h('td', r.bu), h('td', r.country), h('td.mono', r.from), h('td.mono', r.to), h('td.mono', { style: { maxWidth: '260px', wordBreak: 'break-all' } }, r.socodes), h('td.mono', { style: { maxWidth: '200px', wordBreak: 'break-all' } }, r.soascodes), h('td.num', r.priority), h('td.mono', r.dDepot), h('td.mono', r.sSort), h('td.mono', r.dSort)))))) : h('div.small.muted', 'keine');
      const sv = d.server;
      const stale = sv && sv.nowCommit?.hash && sv.startedCommit?.hash && sv.nowCommit.hash !== sv.startedCommit.hash;
      clear(out,
        !sv ? h('div.msg.err', 'Antwort von einer alten Programmversion – der Server läuft noch mit altem Code. Alle Server-Fenster schließen (ggf. im Task-Manager „node.exe“ beenden), dann neu starten und die Seite mit Strg+F5 neu laden.')
          : h(`div.small${stale ? '.msg.warn' : '.muted'}`, `Antwort von versandzentrale ${sv.version}, Stand ${sv.startedCommit?.hash || '?'} (gestartet ${dt(sv.startedAt)})`, stale ? ` – im Ordner liegt schon Stand ${sv.nowCommit.hash}: Server neu starten!` : ''),
        d.error ? h('div.msg.err', d.error) : h('div.msg.ok', `Route: D-Depot ${d.result.dDepotStr} · O-Sort ${d.result.oSort || '–'} · D-Sort ${d.result.dSort || '–'} · S-Sort ${d.result.sSort || '–'} · Barcode-ID ${d.result.barcodeId} · ${d.result.serviceText || ''}`),
        h('div.small', h('b', 'Land: '), d.country ? `${d.country.a2} / ${d.country.num} / ${d.country.a3}${d.flagNoPostcode ? ' (Kennzeichen „ohne PLZ“ gesetzt)' : ''}` : 'nicht gefunden', ' · ', h('b', 'Service: '), d.service ? `${d.service.code} ${d.service.text || ''} ${d.service.mark || ''}` : `nicht gefunden (${d.serviceCount} Servicecodes in der Datenbank)`,
          ' · ', h('b', 'Versanddepot: '), d.sendingDepot ? `${d.sendingDepot.depot} ${d.sendingDepot.name1 || ''} ${d.sendingDepot.city || ''} (BU ${d.sendingDepot.bu || '–'})` : 'nicht gefunden'),
        h('div.small', h('b', `Routen für das Land: ${nf(d.routesForCountry, 0)}`), d.countryValues?.length ? h('span.muted', ` · Landeswerte in der Tabelle: ${d.countryValues.map(c => `${c.country || '(leer)'} ${nf(c.n, 0)}`).join(', ')}`) : null),
        h('div.small', h('b', 'Routen, deren PLZ-Bereich passt (Service egal):')), tbl(d.matching),
        d.matching.length ? null : [h('div.small', h('b', 'Nächste Einträge unterhalb der PLZ:')), tbl(d.sample)],
        h('details.small', h('summary', 'Servicecodes in der Datenbank'), h('div.mono', d.services.map(x => `${x.code} ${x.text || ''}`).join(' · '))));
    } catch (e) { clear(out, h('div.msg.err', e.message)); }
  };
  pc.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  return h('details', h('summary.small', 'Route testen (Fehlersuche)'), h('div.stack', { style: { marginTop: '6px' } },
    h('div.row.wrap', h('span.small', 'Land'), cc, h('span.small', 'PLZ'), pc, h('span.small', 'Service'), svc, h('span.small', 'Versanddepot'), dep, h('button.btn.sm.primary', { onclick: run }, 'Route ermitteln')), out));
}

/** Nummernkreis anlegen/bearbeiten (aus Offline & EDI und direkt am Konto) */
function rangeDialog(r, accounts, onSaved, presetAccountId) {
  const acc0 = accounts.find(a => a.id === (r?.carrier_account_id || presetAccountId));
  const f = form([
    { key: 'accountId', label: 'Frachtführer-Konto', type: 'select', options: accounts.map(a => [a.id, `${a.carrierName}: ${a.name}`]) },
    { key: 'name', label: 'Art', type: 'select', options: [['DPD Paketnummern', 'DPD Paketnummern (14-stellig)'], ['DHL Sendungsnummern', 'DHL Sendungsnummern (11 + Prüfziffer)']] },
    { key: 'prefix', label: 'Präfix (z. B. DPD-Depot 0163)', placeholder: '0163' },
    { key: 'digits', label: 'Stellen der laufenden Nummer', type: 'number', default: 10 },
    { key: 'rangeStart', label: 'Von', type: 'number' }, { key: 'rangeEnd', label: 'Bis', type: 'number' },
    { key: 'nextValue', label: 'Nächste Nummer (leer = Von)', type: 'number' }, { key: 'warnRemaining', label: 'Warnen ab Rest', type: 'number', default: 1000 },
    { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
  ], r ? { accountId: r.carrier_account_id, name: r.name, prefix: r.prefix, digits: r.digits, rangeStart: r.range_start, rangeEnd: r.range_end, nextValue: r.next_value, warnRemaining: r.warn_remaining, active: r.active }
    : { accountId: presetAccountId || accounts[0]?.id, name: acc0?.carrier === 'dhl' ? 'DHL Sendungsnummern' : 'DPD Paketnummern', prefix: acc0?.config?.sendingDepot || '', digits: 10, warnRemaining: 1000, active: true });
  modal(r ? 'Nummernkreis bearbeiten' : 'Neuer Nummernkreis', h('div.stack', h('div.msg.info.small', 'Nummernkreise vergibt der Frachtführer (DPD: Depot, Präfix = Depotnummer; DHL: Geschäftskundenportal → Vertragsdaten → Nummernkreise). Jede Nummer darf nur einmal verwendet werden. Wird der Rest knapp, gibt es eine Warnung.'), f.el), { buttons: [
    { label: 'Abbrechen', onClick: c => c() },
    { label: 'Speichern', cls: 'primary', onClick: async (c) => { const v = f.get(); try { r ? await put(`/admin/number-ranges/${r.id}`, { ...v, accountId: +v.accountId }) : await post('/admin/number-ranges', { ...v, accountId: +v.accountId }); c(); toast('Gespeichert', 'ok'); onSaved?.(); } catch (e) { toast(e.message, 'err'); } } }] });
}

/** Status „grün/rot/noch nicht getestet“ aus letztem Erfolg und letztem Fehler */
function health({ okAt, errorAt, error, never = 'noch nicht getestet' }) {
  const ok = okAt && (!errorAt || okAt >= errorAt);
  if (!okAt && !errorAt) return h('span.tag', never);
  return h('span.health', h(`span.tag.${ok ? 'ok' : 'err'}`, ok ? 'OK' : 'Fehler'), ' ',
    h('span.small', ok ? `zuletzt erfolgreich ${dt(okAt)}` : `${dt(errorAt)}${error ? ` – ${error}` : ''}`),
    !ok && okAt ? h('div.small.muted', `zuletzt erfolgreich ${dt(okAt)}`) : null);
}

function listPanel(title, head, rows, onNew, note) {
  return h('div.panel',
    h('div.panel-h', h('h2', title), h('div.actions', onNew ? h('button.btn.primary', { onclick: onNew }, '+ Neu') : null)),
    h('div.panel-b.tight', rows.length ? h('table.list', h('thead', h('tr', head.map(t => h('th', t)))), h('tbody', rows)) : h('div.empty', 'Noch keine Einträge')),
    note ? h('div.panel-b.small.muted', note) : null);
}

// --- Mandanten -----------------------------------------------------------------
async function clients(box, params = []) {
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
  if (params[0]) { const c = list.find(x => x.id === +params[0]); if (c) edit(c); }
}

// --- Frachtführer-Konten ---------------------------------------------------------
const CARRIER_HELP = {
  dhl: h('div.msg.info', h('div', h('b', 'DHL Paket (Parcel DE Shipping API v2): '), 'Anbindung „Offline“ ist vorbereitet (Nummernkreis, Prüfziffern), wird aber erst mit dem DHL EDI-Pflichtenheft und der Labelfreigabe aktiv. Für Ausfälle „Notbetrieb“ aktivieren. ', 'Auf developer.dhl.com eine App anlegen und „Parcel DE Shipping (Post & Parcel Germany)“ freischalten – Client ID = API-Key, Client Secret = API-Secret. In der Testumgebung genügen API-Key und -Secret (Testbenutzer user-valid, EKP 3333333333). Für den Echtbetrieb GKP-Systembenutzer, EKP und ggf. Teilnahmen eintragen; DHL schaltet den Produktivzugang nach Prüfung frei.')),
  dpd: h('div.msg.info', h('div', h('b', 'DPD: '), 'Online = DPD Web Services (DELIS-ID + Passwort von DPD, Testsystem über esolutions.dpd.com) – Etiketten kommen von DPD. Offline = eigene Etiketten nach DPD-Paketscheinspezifikation: Routendatenbank und Paketnummernkreis vom Depot unter „Offline & EDI“ einspielen, Daten gehen beim Tagesabschluss als MPSEXPDATA-Datei ans Depot. Vor dem Echtbetrieb verlangt DPD eine Etikettenzertifizierung (Testetiketten an DPD schicken).')),
  gls: h('div.msg.info', h('div', h('b', 'GLS ShipIT: '), 'Endpunkt-URL, ShipIT-Benutzer, Passwort und Contact-ID gibt es vom GLS-Ansprechpartner (für Test- und Produktivsystem getrennt). Etiketten kommen als ZPL (200/300 dpi) oder PDF/PNG.')),
};

async function accounts(box, params = []) {
  const [list, clientsList] = await Promise.all([get('/admin/accounts'), get('/admin/clients')]);
  const edit = (a, carrierId, focus) => {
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
    // Pflichtfelder: Stern je nach Modus/Anbindung/Übertragungsart, beim Speichern rot markieren
    const ctx = () => {
      const c = { mode: f.inputs.mode.input.value };
      for (const fd of car.accountFields) { const inp = f.inputs[`config.${fd.key}`]?.input; if (inp) c[fd.key] = inp.type === 'checkbox' ? inp.checked : inp.value; }
      return c;
    };
    const stars = car.accountFields.filter(fd => fd.required && f.inputs[`config.${fd.key}`]).map(fd => {
      const star = h('b.req', { title: 'Pflichtfeld' }, '*');
      f.inputs[`config.${fd.key}`].input.closest('label').querySelector('span')?.append(star);
      return { fd, star };
    });
    const reqLegend = h('div.small.muted.sall', h('b.req', '*'), ' Pflichtfeld für den gewählten Modus – im Modus „Simulation“ ist nichts Pflicht.');
    const isEmpty = (fd) => { const inp = f.inputs[`config.${fd.key}`].input; return !String(inp.value || '').trim() && !(fd.secret && a?.secretsSet?.[fd.key]); };
    const missingRequired = () => { const c = ctx(); return stars.filter(({ fd }) => fieldRequired(fd, car.accountFields, c) && isEmpty(fd)).map(({ fd }) => fd); };
    const markRequired = () => {
      const c = ctx();
      for (const { fd, star } of stars) {
        const req = fieldRequired(fd, car.accountFields, c);
        star.style.display = req ? '' : 'none';
        if (!req || !isEmpty(fd)) f.inputs[`config.${fd.key}`].input.classList.remove('invalid');
      }
    };
    f.inputs.mode.input.closest('label').after(reqLegend);
    // Felder nur zeigen, wenn ihre Bedingung passt (z. B. SFTP-Felder nur bei Übertragungsart SFTP)
    const visible = () => {
      for (const { input, f: fd } of Object.values(f.inputs)) {
        if (!fd.when) continue;
        const ok = Object.entries(fd.when).every(([k, vals]) => vals.includes(f.inputs[`config.${k}`]?.input.value ?? car.accountFields.find(x => x.key === k)?.default));
        input.closest('label').style.display = ok ? '' : 'none';
      }
      markRequired();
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
    for (const { input } of Object.values(f.inputs)) { input.addEventListener('change', visible); input.addEventListener('input', markRequired); }
    visible();
    // Offline-Betrieb direkt am Konto: Nummernkreis und Datenübertragungen (EDI)
    const offlineBox = h('div.stack.sall.offline-box');
    const isOffline = () => (f.inputs['config.connection']?.input.value || car.accountFields.find(x => x.key === 'connection')?.default) === 'offline';
    const drawOffline = async () => {
      if (!a) { clear(offlineBox, h('div.msg.info.small', 'Nummernkreis und Datenübertragung lassen sich nach dem ersten Speichern hier eintragen.')); return; }
      const [rs, ts, accsAll] = await Promise.all([get(`/admin/number-ranges?accountId=${a.id}`), get(`/admin/transfers?accountId=${a.id}&limit=5`), get('/admin/accounts')]);
      const offAccs = accsAll.filter(x => ['dpd', 'dhl'].includes(x.carrier));
      const pad = (r, n) => String(n).padStart(r.digits, '0');
      clear(offlineBox,
        h('h3', 'Nummernkreis (Paketnummern für eigene Etiketten)'),
        rs.length ? h('table.list.compact', h('tbody', rs.map(r => h('tr.click', { onclick: () => rangeDialog(r, offAccs, drawOffline) },
          h('td', r.name), h('td.mono', `${r.prefix ? r.prefix + ' ' : ''}${pad(r, r.range_start)}–${pad(r, r.range_end)}`), h('td.small', 'nächste ', h('span.mono', pad(r, r.next_value))),
          h('td', h(`span.tag${r.remaining <= r.warn_remaining ? '.warn' : '.ok'}`, `frei ${nf(r.remaining, 0)}`)), h('td', r.active ? '' : h('span.tag', 'inaktiv'))))))
          : h('div.msg.warn.small', 'Noch kein Nummernkreis – ohne ihn druckt dieses Konto offline keine Etiketten. Den Bereich bekommt ihr vom Frachtführer (DPD: Depot).'),
        h('div', h('button.btn.sm', { type: 'button', onclick: () => rangeDialog(null, offAccs, drawOffline, a.id) }, '+ Nummernkreis')),
        h('h3', 'Datenübertragung (EDI)'),
        h('div.small', 'Übertragungsart und SFTP-Zugang: Felder direkt darüber. ',
          a.status?.transferCheck ? [h('span.muted', 'Letzter SFTP-Test: '), health({ okAt: a.status.transferCheck.ok ? a.status.transferCheck.at : null, errorAt: a.status.transferCheck.ok ? null : a.status.transferCheck.at, error: a.status.transferCheck.message })] : null),
        ts.length ? h('table.list.compact', h('tbody', ts.map(t => h('tr', h('td.nowrap.small', dt(t.created_at)), h('td.mono.small', t.filename),
          h('td', statusTag(t.status === 'sent' ? 'ok' : t.status === 'pending' ? 'queued' : 'error')), h('td.small.wrap', t.status === 'sent' ? `gesendet ${dt(t.sent_at)}` : t.message || ''),
          h('td.nowrap', t.status !== 'sent' ? h('button.btn.sm', { type: 'button', onclick: async () => { const r = await post(`/admin/transfers/${t.id}/send`); toast(r.ok ? 'Übertragen' : r.error, r.ok ? 'ok' : 'err', 6000); drawOffline(); } }, 'Senden') : null)))))
          : h('div.small.muted', 'Noch keine Übertragungen – die Datei entsteht beim Tagesabschluss.'));
    };
    const showOffline = () => { const on = car.transfer && isOffline(); offlineBox.style.display = on ? '' : 'none'; if (on && !offlineBox.dataset.loaded) { offlineBox.dataset.loaded = '1'; drawOffline().catch(e => clear(offlineBox, h('div.msg.err', e.message))); } };
    f.inputs['config.connection']?.input.addEventListener('change', showOffline);
    // direkt hinter die Felder der Datenübertragung setzen
    const lastEdi = f.inputs['config.transferCommand']?.input.closest('label');
    if (lastEdi) lastEdi.after(offlineBox); else if (f.inputs['config.transferMode']) f.el.append(offlineBox);
    showOffline();
    // Status des Kontos
    const st = a?.status;
    const statusBox = a ? h('div.row.wrap.small', h('span.muted', 'Betrieb: '), health({ okAt: st.okAt, errorAt: st.errorAt, error: st.error, never: 'noch keine Sendung' }),
      h('span.muted', { style: { marginLeft: '12px' } }, 'Verbindungstest: '), health({ okAt: st.check?.ok ? st.check.at : null, errorAt: st.check && !st.check.ok ? st.check.at : null, error: st.check?.message })) : null;
    const dlg = modal(a ? `${car.name}: ${a.name}` : `Neues ${car.name}-Konto`, h('div.stack', CARRIER_HELP[car.id], statusBox, f.el, result), { wide: true, buttons: [
      ...(a ? [{ label: 'Verbindung testen', onClick: async () => { clear(result, h('div.msg.info', 'Teste …')); const r = await post(`/admin/accounts/${a.id}/test`); clear(result, h(`div.msg.${r.ok ? 'ok' : 'err'}`, r.message || (r.ok ? 'Verbindung in Ordnung' : 'Fehler'))); } },
        { label: 'Deaktivieren', cls: 'danger', onClick: async (cl) => { try { await del(`/admin/accounts/${a.id}`); cl(); await refresh(); accounts(clear(box)); } catch (e) { toast(e.message, 'err'); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const miss = missingRequired();
        if (miss.length) {
          for (const fd of miss) f.inputs[`config.${fd.key}`].input.classList.add('invalid');
          f.inputs[`config.${miss[0].key}`].input.scrollIntoView({ block: 'center' });
          f.inputs[`config.${miss[0].key}`].input.focus();
          return toast(`Bitte ausfüllen: ${miss.map(fd => fd.label).join(', ')}`, 'err', 7000);
        }
        const v = f.get();
        const body = { carrier: car.id, name: v.name, clientId: Number(v.clientId), mode: v.mode, autoCloseTime: v.autoCloseTime || null, active: v.active, config: {} };
        for (const [k, val] of Object.entries(v)) if (k.startsWith('config.')) body.config[k.slice(7)] = val;
        try { a ? await put(`/admin/accounts/${a.id}`, body) : await post('/admin/accounts', body); cl(); toast('Gespeichert', 'ok'); await refresh(); accounts(clear(box)); } catch (e) { toast(e.message, 'err', 7000); }
      } }] });
    if (focus === 'edi') setTimeout(() => (f.inputs['config.transferMode']?.input || offlineBox).scrollIntoView({ block: 'center' }), 50);
    return dlg;
  };
  const choose = () => modal('Frachtführer wählen', h('div.row.wrap', state.meta.carriers.map(c => h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, c.id); } }, carTag(c.id, c.name), ' ', c.name))));
  const accHealth = (a) => {
    const okAt = [a.status?.okAt, a.status?.check?.ok ? a.status.check.at : null].filter(Boolean).sort().at(-1) || null;
    const errAt = [a.status?.errorAt, a.status?.check && !a.status.check.ok ? a.status.check.at : null].filter(Boolean).sort().at(-1) || null;
    return health({ okAt: okAt?.replace('T', ' ').slice(0, 19), errorAt: errAt?.replace('T', ' ').slice(0, 19), error: errAt === a.status?.errorAt ? a.status?.error : a.status?.check?.message });
  };
  box.append(listPanel('Frachtführer-Konten', ['Frachtführer', 'Bezeichnung', 'Mandant', 'Modus', 'Anbindung', 'Tagesabschluss', 'Status'],
    list.map(a => h('tr.click', { onclick: () => edit(a) }, h('td', carTag(a.carrier, a.carrierName)), h('td', h('b', a.name), a.active ? null : h('div.small.muted', 'inaktiv')), h('td', clientsList.find(c => c.id === a.clientId)?.name || ''), h('td', modeTag(a.mode) || h('span.tag.ok', 'Produktiv')),
      h('td.small', a.config.connection === 'offline' ? 'offline (eigene Etiketten)' : 'online'), h('td', a.autoCloseTime ? `${a.autoCloseTime} Uhr` : 'manuell'), h('td', accHealth(a)))), choose,
    'Zugangsdaten werden verschlüsselt gespeichert (Schlüssel in data/secret.key bzw. VZ_SECRET). Status: grün nach erfolgreicher Sendung oder Verbindungstest, rot mit Meldung bei technischem Fehler. Offline-Konten (DPD, DHL offline): Nummernkreis und Datenübertragung direkt im Konto.'));
  // Direktaufruf #/admin/konten/<id>[/edi]
  if (params[0]) { const a = list.find(x => x.id === +params[0]); if (a) edit(a, null, params[1]); }
}

// --- Drucker -----------------------------------------------------------------------
const DRIVERS = [['raw-tcp', 'Netzwerk (Port 9100, Rohdaten)'], ['agent', 'Druckagent am Packplatz (USB/Windows/CUPS)'], ['zebra-browser-print', 'Zebra Browser Print (aus dem Browser)'], ['browser', 'Browser-Druckdialog (PDF)'], ['command', 'Befehl auf dem Server (z. B. CUPS lp)'], ['file', 'Datei in Verzeichnis schreiben']];

async function printers(box, params = []) {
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
      { key: 'config.labelWidth', label: 'Etikettbreite mm (Standard A6: 105)', default: '105' }, { key: 'config.labelHeight', label: 'Etiketthöhe mm (Standard A6: 148)', default: '148' },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
    ];
    const f = form(fields, p ? { ...p, ...Object.fromEntries(Object.entries(p.config).map(([k, v]) => [`config.${k}`, v])), agentId: p.agent_id || '', dpi: String(p.dpi) } : { driver: 'raw-tcp', language: 'ZPL', dpi: '203', active: true, 'config.labelWidth': '105', 'config.labelHeight': '148' });
    const show = () => {
      const d = f.inputs.driver.input.value;
      const vis = { 'config.host': d === 'raw-tcp', 'config.port': d === 'raw-tcp', agentId: d === 'agent', 'config.agentTarget': d === 'agent', 'config.command': d === 'command', 'config.queue': d === 'command', 'config.directory': d === 'file', 'config.zebraName': d === 'zebra-browser-print' };
      for (const [k, v] of Object.entries(vis)) f.inputs[k].input.closest('label').classList.toggle('hidden', !v);
    };
    f.inputs.driver.input.addEventListener('change', show); show();
    const help = h('div.msg.info.small', h('div', 'Thermodrucker (Zebra, cab, Honeywell u. a.) bekommen ZPL – Etiketten werden dann gleich im ZPL-Format beim Frachtführer bestellt. Laser-/Bürodrucker bekommen PDF. ', h('b', 'Netzwerk'), ' = Server druckt direkt; ', h('b', 'Druckagent'), ' = kleines Programm am Packplatz (USB-/Windows-Drucker); ', h('b', 'Browser'), ' = ohne Installation über den Druckdialog.'));
    const statusBox = h('div');
    const drawStatus = (x) => clear(statusBox, x ? h('div.row.wrap', h('b.small', 'Status: '), health({ okAt: x.last_ok_at, errorAt: x.last_status === 'error' ? x.last_used : null, error: x.last_error }),
      x.driver === 'file' ? h('button.btn.sm', { type: 'button', onclick: () => showOutput(x) }, 'Ausgabe ansehen') : null) : null);
    drawStatus(p);
    modal(p ? `Drucker ${p.name}` : 'Neuer Drucker', h('div.stack', statusBox, help, f.el), { wide: true, buttons: [
      ...(p ? [{ label: 'Testdruck', onClick: async () => { await testPrint(p); const fresh = (await get('/admin/printers')).find(x => x.id === p.id); drawStatus(fresh); } },
        { label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`Drucker ${p.name} löschen?`, { danger: true, ok: 'Löschen' })) { await del(`/admin/printers/${p.id}`); cl(); await refresh(); printers(clear(box)); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const body = { name: v.name, driver: v.driver, language: v.language, dpi: Number(v.dpi), agentId: v.agentId ? Number(v.agentId) : null, active: v.active, config: {} };
        for (const [k, val] of Object.entries(v)) if (k.startsWith('config.') && val !== '') body.config[k.slice(7)] = val;
        try { p ? await put(`/admin/printers/${p.id}`, body) : await post('/admin/printers', body); cl(); toast('Gespeichert', 'ok'); await refresh(); printers(clear(box)); } catch (e) { toast(e.message, 'err'); }
      } }] });
  };
  const testPrint = async (p) => {
    try {
      const r = await post(`/admin/printers/${p.id}/test`);
      await handlePrintResults(r.print);
      const st = r.print[0]?.status;
      if (st === 'done') toast(p.driver === 'file' ? 'Testetikett geschrieben – unter „Ausgabe ansehen“' : 'Testdruck gesendet', 'ok');
      else if (st === 'queued') toast('An Druckagent übergeben – Status kommt, sobald er gedruckt hat');
      else if (st === 'error') toast(r.print[0].error || 'Druck fehlgeschlagen', 'err', 7000);
    } catch (e) { toast(e.message, 'err'); }
  };
  const showOutput = async (p) => {
    const o = await get(`/admin/printers/${p.id}/output`);
    modal(`Ausgabe: ${p.name}`, h('div.stack', h('div.small.muted', `Ordner auf dem Server: ${o.directory}. ZPL-Dateien lassen sich in einem ZPL-Viewer (z. B. labelary.com) ansehen.`),
      o.files.length ? h('table.list.compact', h('tbody', o.files.map(fl => h('tr', h('td.nowrap', dt(fl.time)), h('td.mono.small', fl.name), h('td.num', `${nf(fl.size / 1024, 1)} KB`),
        h('td', h('a.btn.sm', { href: `/api/v1/admin/printers/${p.id}/output/${encodeURIComponent(fl.name)}` }, 'Laden')))))) : h('div.empty', 'Noch nichts gedruckt – „Testdruck“ probieren.')));
  };
  box.append(listPanel('Drucker', ['Name', 'Anbindung', 'Sprache / Größe', 'Ziel', 'Status', ''],
    list.map(p => h('tr.click', { onclick: () => edit(p) }, h('td', h('b', p.name), p.active ? null : h('div.small.muted', 'inaktiv')), h('td', DRIVERS.find(d => d[0] === p.driver)?.[1] || p.driver),
      h('td', `${p.language}${p.language === 'ZPL' ? ` · ${p.dpi} dpi` : ''}`, p.config.labelWidth ? h('div.small.muted', `${p.config.labelWidth} × ${p.config.labelHeight} mm${+p.config.labelWidth === 105 && +p.config.labelHeight === 148 ? ' (A6)' : ''}`) : null),
      h('td.mono.small', p.driver === 'raw-tcp' ? `${p.config.host}:${p.config.port || 9100}` : p.driver === 'agent' ? `${p.agent_name || '?'} → ${p.config.agentTarget || '–'}` : p.config.command || p.config.directory || ''),
      h('td', health({ okAt: p.last_ok_at, errorAt: p.last_status === 'error' ? p.last_used : null, error: p.last_error })),
      h('td.nowrap', h('button.btn.sm', { onclick: async (e) => { e.stopPropagation(); await testPrint(p); printers(clear(box)); } }, 'Testdruck')))), () => edit(null),
    'Der Status bleibt gespeichert: grün nach erfolgreichem Testdruck oder echtem Druck über versandzentrale, rot mit Meldung bei einem Fehler. Der „Testdrucker ZPL (Datei)“ schreibt die Etiketten nur in einen Ordner – zum Ausprobieren ohne echten Drucker.'));
  if (params[0]) { const p = list.find(x => x.id === +params[0]); if (p) edit(p); }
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
  const newKey = () => apiKeyWizard(cls, sts, () => interfaces(clear(box)));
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
    if (kind === 'lookup') return editLookup(it);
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
  // Auftragsabruf beim Scannen: HTTP-Endpunkt oder SQL-Abfrage im ERP
  const editLookup = (it) => {
    const c = { ...data.defaults.lookup, ...(it?.config || {}) };
    const fields = [
      { key: 'name', label: 'Name', required: true },
      { key: 'source', label: 'Abruf über', type: 'select', options: [['http', 'HTTP (ERP-Endpunkt, JSON)'], ['sql', 'SQL (ERP-Datenbank / View)']] },
      { key: 'clientId', label: 'Nur für Mandant', type: 'select', options: opt(cls.map(x => [x.id, x.name]), '– alle –') },
      { key: 'active', label: 'aktiv', type: 'checkbox', default: true },
      { type: 'section', label: 'HTTP' },
      { key: 'url', label: 'URL mit Platzhalter {reference}', placeholder: 'https://erp.firma.local/api/versand/{reference}', span: 'sall' },
      { key: 'authHeader', label: 'Kopfzeile für Anmeldung', placeholder: 'Authorization' },
      { key: 'authPrefix', label: 'Präfix', placeholder: 'Bearer ' },
      { key: 'password', label: 'Token / Schlüssel', type: 'password', isSet: it?.passwordSet },
      { key: 'dataPath', label: 'Pfad zu den Daten (optional)', placeholder: 'data.order' },
      { type: 'section', label: 'SQL' },
      { key: 'driver', label: 'Datenbank', type: 'select', options: Object.entries(data.drivers).map(([k, d]) => [k, d.label]) },
      { key: 'file', label: 'SQLite-Datei (Pfad auf dem Server)' },
      { key: 'host', label: 'Server' }, { key: 'port', label: 'Port', type: 'number' }, { key: 'database', label: 'Datenbank' },
      { key: 'user', label: 'Benutzer (nur Leserechte!)' }, { key: 'dbPassword', label: 'Passwort', type: 'password', isSet: it?.passwordSet },
      { key: 'encrypt', label: 'Verschlüsselt (TLS)', type: 'checkbox', default: true }, { key: 'trustServerCertificate', label: 'Serverzertifikat vertrauen', type: 'checkbox' },
      { key: 'query', label: 'Abfrage mit Platzhalter :reference', type: 'textarea', rows: 3, span: 'sall', placeholder: 'SELECT * FROM v_versandzentrale WHERE Referenz = :reference' },
      { key: 'timeoutMs', label: 'Zeitlimit (ms)', type: 'number' },
      { type: 'section', label: 'Zuordnung (nur nötig, wenn die ERP-Felder anders heißen als im Standard-Mapping)' },
      ...FIELD_OPTIONS.map(([k, l]) => ({ key: `map.${k}`, label: l, placeholder: 'Feld im ERP' })),
    ];
    const values = { name: it?.name || 'Auftragsabruf ERP', active: it ? it.active : true, ...c, clientId: c.clientId || '', ...Object.fromEntries(Object.entries(c.mapping || {}).map(([k, v]) => [`map.${k}`, v])) };
    const f = form(fields, values, { cols: 4 });
    const lbl = (k) => f.inputs[k]?.input.closest('label');
    const sections = [...f.el.querySelectorAll('h3')];
    const show = () => {
      const sql = f.inputs.source.input.value === 'sql', d = f.inputs.driver.input.value;
      for (const k of ['url', 'authHeader', 'authPrefix', 'password', 'dataPath']) lbl(k)?.classList.toggle('hidden', sql);
      for (const k of ['driver', 'query', 'dbPassword']) lbl(k)?.classList.toggle('hidden', !sql);
      for (const k of ['host', 'port', 'database', 'user', 'encrypt', 'trustServerCertificate']) lbl(k)?.classList.toggle('hidden', !sql || d === 'sqlite');
      lbl('file')?.classList.toggle('hidden', !sql || d !== 'sqlite');
      for (const el of sections) { if (el.textContent === 'HTTP') el.classList.toggle('hidden', sql); if (el.textContent === 'SQL') el.classList.toggle('hidden', !sql); }
    };
    f.inputs.source.input.addEventListener('change', show); f.inputs.driver.input.addEventListener('change', show); show();
    const ref = h('input', { type: 'text', placeholder: 'echte Auftragsnummer', style: { width: '200px' } });
    const result = h('div');
    const test = async () => {
      if (!it) return toast('Erst speichern, dann testen', 'warn');
      clear(result, h('div.msg.info', 'Frage ERP …'));
      const r = await post(`/admin/interfaces/${it.id}/test`, { reference: ref.value.trim() });
      clear(result, h(`div.msg.${r.ok ? 'ok' : 'err'}`, r.message),
        r.raw ? h('details', { open: !r.ok }, h('summary', 'Rohdaten vom ERP'), h('pre.code', JSON.stringify(r.raw, null, 2))) : null,
        r.input ? h('details', h('summary', 'Daraus wird in der Versandmaske'), h('pre.code', JSON.stringify(r.input, null, 2))) : null);
    };
    modal(it ? `Auftragsabruf ${it.name}` : 'Neuer Auftragsabruf beim Scannen', h('div.stack',
      h('div.msg.info.small', 'Findet die Versandmaske zur gescannten Referenz keinen Auftrag, fragt versandzentrale hier live nach und übernimmt die Daten. Feldnamen wie im Standard-Mapping werden automatisch erkannt (Referenz, Name, Strasse, PLZ, Ort, Land, Gewicht, Frachtfuehrer …). ',
        h('a', { href: '#/hilfe/auftragsuebernahme', target: '_blank' }, 'Doku & Standard-Mapping für Kunden')),
      f.el,
      h('div.row', h('b', 'Test:'), ref, h('button.btn.sm', { onclick: test }, 'Abruf testen')), result), { wide: true, buttons: [
      ...(it ? [{ label: 'Protokoll', onClick: () => showLog(it) },
        { label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`Schnittstelle ${it.name} löschen?`, { danger: true, ok: 'Löschen' })) { await del(`/admin/interfaces/${it.id}`); cl(); reload(); } } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: 'Speichern', cls: 'primary', onClick: async (cl) => {
        const v = f.get();
        const config = {}, mapping = {};
        for (const [k, val] of Object.entries(v)) {
          if (k.startsWith('map.')) { if (val) mapping[k.slice(4)] = val; }
          else if (!['name', 'active', 'password', 'dbPassword'].includes(k)) config[k] = val;
        }
        config.clientId = Number(config.clientId) || null; config.mapping = mapping;
        const pw = config.source === 'sql' ? v.dbPassword : v.password;
        const body = { kind: 'lookup', name: v.name, active: v.active, config, password: pw };
        try { const saved = it ? await put(`/admin/interfaces/${it.id}`, body) : await post('/admin/interfaces', body); cl(); toast('Gespeichert – jetzt mit einer Auftragsnummer testen', 'ok'); await reload(); if (!it) editLookup(saved); } catch (e) { toast(e.message, 'err', 7000); }
      } }] });
  };
  const showLog = async (it) => {
    const rows = await get(`/admin/interfaces/${it.id}/log`);
    modal(`Protokoll ${it.name}`, rows.length ? h('table.list.compact', h('tbody', rows.map(r => h('tr', h('td.nowrap.small', dt(r.ts)), h('td', statusTag(r.level === 'error' ? 'error' : r.level === 'warn' ? 'partial' : 'ok')), h('td.small', r.ref || ''),
      h('td.small', r.message, r.shipment_id ? h('a', { href: `#/sendungen/${r.shipment_id}`, style: { marginLeft: '6px' } }, `Sendung ${r.shipment_id}`) : null))))) : h('div.empty', 'Noch keine Einträge'), { wide: true });
  };
  const choose = () => modal('Art der Schnittstelle', h('div.row.wrap',
    h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, 'database'); } }, '🗄 Datenbank-Tabelle (ERP/WMS)'),
    h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, 'hotfolder'); } }, '📁 Hotfolder (CSV/JSON-Dateien)'),
    h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); edit(null, 'lookup'); } }, '🔎 Auftragsabruf beim Scannen (ERP live)')));
  panel.append(listPanel('Labeldruck- & Auftragsschnittstellen', ['Art', 'Name', 'Ziel', 'Letzter Lauf', 'Verarbeitet', 'Fehler', 'Status', ''],
    data.list.map(it => h('tr', h('td', { database: 'Datenbank', hotfolder: 'Hotfolder', lookup: 'Abruf beim Scan' }[it.kind]), h('td.click', { onclick: () => edit(it) }, h('b', it.name)),
      h('td.small.mono', it.kind === 'lookup' ? (it.config.source === 'sql' ? `SQL · ${data.drivers[it.config.driver]?.label || it.config.driver}` : it.config.url) : it.kind === 'database' ? `${data.drivers[it.config.driver]?.label || it.config.driver} · ${it.config.driver === 'sqlite' ? it.config.file : `${it.config.host}/${it.config.database || ''}`} · ${it.config.table}` : it.config.directory),
      h('td.small', it.lastRun ? [dt(it.lastRun), it.lastMessage ? h('div.muted', it.lastMessage) : null] : '–'), h('td.num', nf(it.processedCount, 0)), h('td.num', it.errorCount ? h('span.tag.warn', it.errorCount) : '0'),
      h('td', it.active ? (it.lastStatus === 'error' ? h('span.tag.err', 'Fehler') : h('span.tag.ok', 'aktiv')) : h('span.tag', 'inaktiv')),
      h('td.nowrap', h('button.btn.sm', { onclick: () => edit(it) }, 'Bearbeiten'), ' ', h('button.btn.sm', { onclick: () => showLog(it) }, 'Protokoll')))), choose,
    h('span', 'Für Fremdsysteme ohne REST-API: Aufträge per Datenbank-Tabelle oder Dateiablage übergeben, oder beim Scannen in der Versandmaske live im ERP abrufen. ', h('a', { href: '#/hilfe/auftragsuebernahme' }, 'Doku & Standard-Mapping für Kunden'), ' · ', h('a', { href: '#/hilfe/api' }, 'API-Doku'))));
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
      : h('table.list.compact', h('tbody', [['Version', info.distVersion && info.distVersion !== info.version ? `${info.version} (DPD-Version ${info.distVersion})` : info.version], ['Gültig bis', h(`span${info.expired ? '.tag.err' : ''}`, String(info.expiration || '–').replace(/^(\d{4})(\d\d)(\d\d)$/, '$3.$2.$1'))], ['Eingespielt', `${dt(info.importedAt)}${info.source ? ` · ${info.source}` : ''}`], ['Format', info.format === 'georouting' ? 'GeoRouting (DPDgroup, seit 2023)' : 'BIC7 (alt: ROUTES/SERVICE/COUNTRY/DEPOTS)'], ['Inhalt', `${nf(info.routes, 0)} Routen${info.osorts ? ` · ${nf(info.osorts, 0)} O-Sort-Regeln` : ''} · ${nf(info.depots, 0)} Depots · ${nf(info.countries, 0)} Länder · ${nf(info.services, 0)} Services`]].map(([k, v]) => h('tr', h('td.muted', k), h('td', v))))),
    autoBox,
    info.format === 'georouting' ? routeTester(accs) : null,
    h('details', h('summary.small', 'Datei von Hand einspielen'), h('div.row.wrap', { style: { marginTop: '6px' } }, fileIn, h('button.btn.primary', { onclick: upload }, 'Importieren')))));
  // Nummernkreise
  const offlineAccs = accs.filter(a => ['dpd', 'dhl'].includes(a.carrier));
  const editRange = (r) => rangeDialog(r, offlineAccs, () => offlineSection(clear(box)));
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
        h('button.btn.sm', { onclick: async () => { const r = await post(`/admin/transfers/${t.id}/send`); toast(r.ok ? 'Übertragen' : r.error, r.ok ? 'ok' : 'err', 6000); offlineSection(clear(box)); } }, 'Senden')))),
    () => {
      const cands = accs.filter(a => a.transfer !== false && ['dpd', 'dhl'].includes(a.carrier));
      if (!cands.length) { toast('Erst ein DPD- oder DHL-Konto anlegen (Frachtführer-Konten)', 'warn'); return; }
      if (cands.length === 1) { location.hash = `#/admin/konten/${cands[0].id}/edi`; return; }
      modal('Übertragung einrichten – für welches Konto?', h('div.stack', cands.map(a => h('button.btn', { onclick: () => { document.querySelector('.modal-bg')?.remove(); location.hash = `#/admin/konten/${a.id}/edi`; } }, carTag(a.carrier, a.carrierName), ' ', a.name, a.config.connection === 'offline' ? '' : ' (derzeit online)'))));
    },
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
  const shipForm = form([{ key: 'addressTypeButtons', label: 'Knöpfe für Adressart anzeigen (Adresse / Packstation / Postfiliale / PaketShop)', type: 'checkbox', span: 'sall' }], s.shipMask || {});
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
    h('div.panel', h('div.panel-h', h('h2', 'Versandmaske'), h('div.actions', h('button.btn.primary', { onclick: () => save('shipMask', shipForm.get()) }, 'Speichern'))),
      h('div.panel-b.stack', shipForm.el, h('div.small.muted', 'Ohne die Knöpfe zeigt der Empfänger nur die Hausadresse. Packstation, Postfiliale und PaketShop werden erkannt, sobald man sie in die Straße schreibt (z. B. „Packstation 123“, „Postfiliale 502“, „PaketShop 2760…“) – die passenden Felder erscheinen dann automatisch.'))),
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
  const upCmd = `${/^[A-Za-z]:/.test(s.programDir || '') ? 'cd /d' : 'cd'} ${s.programDir}\ngit pull\nnpm start`;
  box.append(h('div.grid.g2',
    h('div.panel', h('div.panel-h', h('h2', 'Server')), h('div.panel-b', h('table.list.compact', h('tbody',
      [['Version', [s.version || '–', s.startedCommit?.hash ? h('span.muted.small', ` · Stand ${s.startedCommit.hash}${s.startedCommit.branch ? ` (${s.startedCommit.branch})` : ''}`) : null, h('span.muted.small', ` · Schema ${s.schema}`),
        s.commit?.hash && s.startedCommit?.hash && s.commit.hash !== s.startedCommit.hash ? h('div.msg.warn.small', `Im Programmordner liegt schon Stand ${s.commit.hash} – der Server läuft noch mit ${s.startedCommit.hash}. Neu starten, damit die Änderungen wirken.`) : null]], ['Programmordner', h('span.mono.small', s.programDir)], ['Node.js', s.node], ['System', s.platform], ['Rechner', s.hostname], ['Laufzeit', `${Math.floor(s.uptimeSec / 3600)} h ${Math.floor(s.uptimeSec % 3600 / 60)} min`], ['Speicher', `${s.memoryMb} MB`], ['Datenverzeichnis', s.dataDir], ['Datenbank', mb(s.dbSize)],
        ['PDF→ZPL (pdftoppm)', s.pdftoppm ? h('span.tag.ok', 'verfügbar') : h('span.tag.warn', 'nicht installiert – PDF kann nicht auf ZPL-Drucker umgewandelt werden')]].map(([k, v]) => h('tr', h('td.muted', k), h('td', v))))))),
    h('div.panel', h('div.panel-h', h('h2', 'Datenbestand'), h('div.actions', h('a.btn.primary', { href: '/api/v1/admin/backup' }, 'Datensicherung herunterladen'))),
      h('div.panel-b.stack', h('table.list.compact', h('tbody', Object.entries(s.counts).map(([k, v]) => h('tr', h('td.muted', { shipments: 'Sendungen', parcels: 'Packstücke', documents: 'Dokumente', app_log: 'Anwendungsprotokoll', comm_log: 'Kommunikationsprotokoll', audit_log: 'Audit', orders: 'Aufträge', addresses: 'Adressen' }[k] || k), h('td.num', nf(v, 0)))))),
        h('div.small.muted', 'Die Sicherung enthält die verschlüsselten Zugangsdaten. Zum Wiederherstellen wird zusätzlich data/secret.key (bzw. VZ_SECRET) gebraucht.')))),
    h('div.panel', h('div.panel-h', h('h2', 'Upgrade auf eine neue Version'), h('div.actions', h('a.btn.sm', { href: '#/hilfe/upgrade' }, 'Ausführliche Anleitung'))),
      h('div.panel-b.stack',
        h('ol.small', { style: { margin: 0, paddingLeft: '20px' } },
          h('li', 'Datensicherung herunterladen (Knopf oben) und ', h('code', 'data/secret.key'), ' kopieren.'),
          h('li', 'Server stoppen (Fenster schließen bzw. Dienst stoppen).'),
          h('li', 'Im Programmordner ', h('code', 'git pull'), ' ausführen.'),
          h('li', 'Server starten (', h('code', 'npm start'), ' / start-windows.cmd / Dienst) – Datenbank-Änderungen laufen automatisch.'),
          h('li', 'Hier prüfen: Version und Stand sind neu; unter Einstellungen → Einrichtung ist alles grün.')),
        h('pre.code', upCmd), h('div.row', h('button.btn.sm', { onclick: () => copy(upCmd) }, 'Befehle kopieren')))));
}
