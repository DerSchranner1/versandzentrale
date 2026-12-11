// Einstellungen → KI-Zugang (MCP): eigene Zugangsdaten mit Rechten, Erreichbarkeit, Anleitung je KI-Client
import { h, clear, toast, form, modal, confirmDlg, dt, nf, copy } from '../dom.js';
import { get, post, put, del } from '../api.js';

const code = (t) => h('div.row', { style: { alignItems: 'flex-start', gap: '6px' } }, h('pre.code', { style: { flex: '1', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, t),
  h('button.btn.sm', { onclick: () => { copy(t); toast('Kopiert', 'ok'); } }, 'Kopieren'));

export async function mcpSection(box) {
  const [d, clients] = await Promise.all([get('/admin/mcp'), get('/admin/clients')]);
  const s = d.settings;
  const base = () => (s.publicUrl || location.origin).replace(/\/+$/, '');
  const endpoint = () => `${base()}/mcp`;

  // --- Ein/Aus & Adresse -----------------------------------------------------------------
  const f = form([
    { key: 'enabled', label: 'KI-Zugang (MCP) eingeschaltet', type: 'checkbox', span: 'sall' },
    { key: 'publicUrl', label: 'Öffentliche Adresse (wie die KI den Server erreicht)', placeholder: 'https://versand.firma.de', span: 's2' },
    { key: 'rateLimit', label: 'max. Aufrufe je Zugang und Minute', type: 'number' },
  ], { enabled: s.enabled, publicUrl: s.publicUrl, rateLimit: s.rateLimit }, { cols: 4 });
  const reach = h('div.stack');
  const drawReach = () => {
    const u = f.get().publicUrl?.trim() || '';
    let msg;
    if (!u) msg = h('div.msg.warn.small', `Keine öffentliche Adresse eingetragen – angezeigt wird ${location.origin}. Das reicht für eine KI im selben Netz (Claude Code/Claude Desktop auf einem Firmen-PC), nicht für claude.ai oder die Claude-App: deren Verbindungen kommen aus dem Internet (Rechenzentrum von Anthropic).`);
    else if (/^http:\/\//i.test(u) && !/localhost|127\.0\.0\.1/.test(u)) msg = h('div.msg.err.small', 'Über das Internet nur mit https:// – sonst gehen Token und Sendungsdaten unverschlüsselt durchs Netz. claude.ai verbindet sich nur per HTTPS (Port 443).');
    else msg = h('div.msg.ok.small', `Endpunkt: ${u.replace(/\/+$/, '')}/mcp – muss aus dem Internet per HTTPS (Port 443) erreichbar sein, wenn claude.ai/Claude-App genutzt werden.`);
    clear(reach, msg);
  };
  f.inputs.publicUrl.input.addEventListener('input', drawReach); drawReach();
  const checkOut = h('div');
  const check = async () => {
    const u = (f.get().publicUrl?.trim() || location.origin).replace(/\/+$/, '');
    if (new URL(u).origin !== location.origin) {
      // andere Adresse: die Sicherheitsregeln der Oberfläche erlauben keinen direkten Abruf – im neuen Tab öffnen
      window.open(`${u}/health`, '_blank', 'noopener');
      clear(checkOut, h('div.msg.info.small', `Neuer Tab mit ${u}/health: steht dort {"ok":true,…}, ist die Adresse von diesem PC aus erreichbar (und das Zertifikat gültig, wenn der Browser nicht warnt). Für das Internet am besten zusätzlich vom Handy ohne WLAN öffnen.`));
      return;
    }
    clear(checkOut, h('div.small.muted', 'Prüfe …'));
    try {
      const r = await fetch(`${u}/health`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      clear(checkOut, h('div.msg.ok.small', `Von diesem Browser aus erreichbar (${u}, läuft seit ${nf(j.uptime / 3600, 1)} h). Ob es auch aus dem Internet geht, zeigt erst die KI selbst oder ein Test von außerhalb (z. B. Handy ohne WLAN).`));
    } catch (e) {
      clear(checkOut, h('div.msg.err.small', `Von diesem Browser aus nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.message}). Adresse, DNS, Weiterleitung/Proxy und Zertifikat prüfen.`));
    }
  };
  const save = async () => {
    try { Object.assign(s, await put('/admin/mcp/settings', f.get())); toast('Gespeichert', 'ok'); mcpSection(clear(box)); } catch (e) { toast(e.message, 'err'); }
  };

  // --- Zugänge -----------------------------------------------------------------------------
  const permLabel = Object.fromEntries(d.permissions);
  const clientName = (id) => clients.find(c => c.id === id)?.name || 'alle';
  const status = (c) => !c.active ? h('span.tag', 'gesperrt') : c.expiresAt && c.expiresAt < new Date().toISOString().slice(0, 10) ? h('span.tag.err', 'abgelaufen') : c.lastUsed ? h('span.tag.ok', 'in Benutzung') : h('span.tag', 'noch nicht benutzt');
  const list = d.clients.length ? h('table.list', h('thead', h('tr', ['Name', 'Rechte', 'Mandant', 'Token', 'Zuletzt', 'Aufrufe', 'Status', ''].map(t => h('th', t)))),
    h('tbody', d.clients.map(c => h('tr',
      h('td.click', { onclick: () => edit(c) }, h('b', c.name), c.allowIps ? h('div.small.muted', `nur ${c.allowIps}`) : null, c.expiresAt ? h('div.small.muted', `bis ${c.expiresAt}`) : null),
      h('td', c.permissions.map(p => h('span.tag', { title: permLabel[p], style: { marginRight: '3px' } }, p))),
      h('td.small', clientName(c.clientId)), h('td.mono.small', `${c.prefix}…`),
      h('td.small', c.lastUsed ? [dt(c.lastUsed), h('div.muted', `${c.lastTool || ''} · ${c.lastIp || ''}`)] : '–'), h('td.num', nf(c.calls, 0)), h('td', status(c)),
      h('td.nowrap', h('button.btn.sm', { onclick: () => edit(c) }, 'Bearbeiten'), ' ', h('button.btn.sm', { onclick: () => connectInfo(c) }, 'Verbinden')))))) : h('div.empty', 'Noch kein KI-Zugang angelegt.');

  const permFields = d.permissions.map(([k, l]) => ({ key: `perm.${k}`, label: l, type: 'checkbox', span: 'sall', disabled: k === 'lesen' }));
  const fields = [
    { key: 'name', label: 'Bezeichnung (wer/welche KI?)', required: true, placeholder: 'z. B. Claude Matthias, Claude Kundendienst', span: 's2' },
    { key: 'clientId', label: 'Nur Mandant', type: 'select', options: [['', 'alle Mandanten'], ...clients.map(c => [c.id, c.name])] },
    { key: 'expiresAt', label: 'gültig bis (optional)', type: 'date' },
    { type: 'section', label: 'Rechte' }, ...permFields,
    { type: 'section', label: 'Absicherung (optional)' },
    { key: 'allowIps', label: 'nur von diesen IP-Adressen/Netzen (z. B. 192.168.1.0/24, leer = alle)', span: 'sall' },
  ];
  const values = (c) => ({ name: c?.name || '', clientId: c?.clientId || '', expiresAt: c?.expiresAt || '', allowIps: c?.allowIps || '',
    ...Object.fromEntries(d.permissions.map(([k]) => [`perm.${k}`, k === 'lesen' || (c ? c.permissions.includes(k) : false)])) });
  const toBody = (v) => ({ name: v.name, clientId: v.clientId || null, expiresAt: v.expiresAt || '', allowIps: v.allowIps || '',
    permissions: d.permissions.map(([k]) => k).filter(k => k === 'lesen' || v[`perm.${k}`]) });

  function edit(c) {
    const fm = form(fields, values(c), { cols: 4 });
    modal(c ? `KI-Zugang ${c.name}` : 'Neuer KI-Zugang', h('div.stack',
      h('div.msg.info.small', 'Jeder Zugang hat eigene Zugangsdaten (Token) und Rechte. Die KI sieht nur die Werkzeuge, für die sie Rechte hat; Anlegen und Stornieren steht mit dem Namen des Zugangs im Protokoll. Für Auswertungen reicht „Lesen“.'),
      fm.el, c ? h('div.small.muted', `Angelegt ${dt(c.createdAt)}${c.createdBy ? ` von ${c.createdBy}` : ''} · ${nf(c.calls, 0)} Aufrufe`) : null), { wide: true, buttons: [
      ...(c ? [
        { label: 'Löschen', cls: 'danger', onClick: async (cl) => { if (await confirmDlg(`KI-Zugang „${c.name}“ löschen? Die KI kommt danach nicht mehr rein.`, { danger: true, ok: 'Löschen' })) { await del(`/admin/mcp/clients/${c.id}`); cl(); mcpSection(clear(box)); } } },
        { label: c.active ? 'Sperren' : 'Entsperren', onClick: async (cl) => { await put(`/admin/mcp/clients/${c.id}`, { active: !c.active }); cl(); mcpSection(clear(box)); } },
        { label: 'Neues Token', onClick: async (cl) => { if (!await confirmDlg('Neues Token erzeugen? Das alte gilt sofort nicht mehr – in der KI muss das neue eingetragen werden.', { ok: 'Neues Token' })) return; const r = await post(`/admin/mcp/clients/${c.id}/token`); cl(); connectInfo(r, r.token); mcpSection(clear(box)); } }] : []),
      { label: 'Abbrechen', onClick: cl => cl() },
      { label: c ? 'Speichern' : 'Zugang anlegen', cls: 'primary', onClick: async (cl) => {
        const v = fm.get();
        if (!v.name?.trim()) return toast('Bezeichnung fehlt', 'err');
        try {
          if (c) { await put(`/admin/mcp/clients/${c.id}`, toBody(v)); cl(); toast('Gespeichert', 'ok'); }
          else { const r = await post('/admin/mcp/clients', toBody(v)); cl(); connectInfo(r, r.token); }
          mcpSection(clear(box));
        } catch (e) { toast(e.message, 'err', 7000); }
      } }] });
  }

  /** Verbindungsdaten je KI-Client; das Token gibt es nur direkt nach dem Anlegen/Erneuern */
  function connectInfo(c, token) {
    const tok = token || '<Token>';
    const url = endpoint();
    const tabs = [
      ['claude.ai / Claude-App', () => h('div.stack',
        h('ol.small', { style: { margin: 0, paddingLeft: '20px' } },
          h('li', 'In Claude: ', h('b', 'Customize → Connectors'), ' → „+ Add“ → „Add custom connector“ (bei Team/Enterprise legt das ein Owner unter Organization settings → Connectors an).'),
          h('li', 'Server-URL eintragen:'), code(url),
          h('li', 'Anmeldung „API key“ wählen, als „Authorization: Bearer“ senden, Token eintragen:'), code(tok),
          h('li', 'Speichern, dann im Chat z. B. „Welche DPD-Sendungen von gestern sind noch nicht zugestellt?“')),
        h('div.msg.warn.small', 'Voraussetzung: Der Server ist aus dem Internet per HTTPS auf Port 443 erreichbar – die Verbindung kommt aus dem Rechenzentrum von Anthropic, nicht vom eigenen PC. Siehe „Erreichbarkeit“ unten und Hilfe → KI-Zugang.'),
        h('details.small', h('summary', 'Falls der Client keine Kopfzeile (Header) setzen kann'), h('div.stack', h('div', 'Token in der Adresse – dann die Adresse wie ein Passwort behandeln:'), code(`${url}/${tok}`))))],
      ['Claude Code', () => h('div.stack', h('div.small', 'Im Terminal (auch im lokalen Netz ohne Internet-Freigabe):'),
        code(`claude mcp add --transport http versandzentrale ${url} --header "Authorization: Bearer ${tok}"`))],
      ['Claude Desktop & andere', () => h('div.stack', h('div.small', 'Über Customize → Connectors wie bei claude.ai, oder lokal in der MCP-Konfiguration (claude_desktop_config.json) über die Brücke mcp-remote (braucht Node.js):'),
        code(JSON.stringify({ mcpServers: { versandzentrale: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', `Authorization: Bearer ${tok}`] } } }, null, 2)),
        h('div.small', 'Andere MCP-Clients: Transport „Streamable HTTP“, URL wie oben, Kopfzeile Authorization: Bearer <Token>.'))],
      ['Test (curl)', () => h('div.stack', code(`curl -X POST ${url} -H "Authorization: Bearer ${tok}" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"tools/list\\"}"`))],
    ];
    const body = h('div');
    const tabBar = h('div.tabs', { style: { marginBottom: '8px' } });
    const show = (i) => { clear(tabBar, tabs.map(([t], j) => h(`button${i === j ? '.on' : ''}`, { type: 'button', onclick: () => show(j) }, t))); clear(body, tabs[i][1]()); };
    show(0);
    const testOut = h('div');
    const test = async () => {
      if (!token) return toast('Test nur direkt nach dem Anlegen/Erneuern möglich (Token wird nicht gespeichert)', 'warn', 6000);
      clear(testOut, h('div.small.muted', 'Teste …'));
      try {
        const r = await fetch('/mcp', { method: 'POST', credentials: 'omit', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        clear(testOut, h('div.msg.ok.small', `Zugang funktioniert (lokal getestet): ${j.result.tools.length} Werkzeuge – ${j.result.tools.map(t => t.name).join(', ')}`));
      } catch (e) { clear(testOut, h('div.msg.err.small', e.message)); }
    };
    modal(`KI verbinden: ${c.name}`, h('div.stack',
      token ? h('div.msg.warn', h('b', 'Das Token wird nur jetzt angezeigt. '), 'versandzentrale speichert nur einen Fingerabdruck. Verloren? Unter „Bearbeiten → Neues Token“ ersetzen.') : h('div.msg.info.small', 'Das Token wurde beim Anlegen angezeigt und ist nicht gespeichert. Für ein neues: Bearbeiten → Neues Token.'),
      token ? h('div.row', h('pre.code', { style: { flex: '1', margin: 0, fontSize: '14px', userSelect: 'all' } }, token), h('button.btn.sm', { onclick: () => { copy(token); toast('Token kopiert', 'ok'); } }, 'Token kopieren')) : null,
      !s.enabled ? h('div.msg.err.small', 'Der KI-Zugang ist noch ausgeschaltet – oben einschalten und speichern.') : null,
      tabBar, body, h('div.row', h('button.btn.sm.primary', { onclick: test }, 'Zugang testen'), testOut)), { wide: true });
  }

  box.append(
    h('div.panel', h('div.panel-h', h('h2', 'KI-Zugang (MCP)'), h('div.actions', h('a.btn.sm', { href: '#/hilfe/ki' }, 'Anleitung'), h('button.btn.sm.primary', { onclick: save }, 'Speichern'))),
      h('div.panel-b.stack',
        h('div.small.muted', 'Über MCP (Model Context Protocol) arbeitet eine KI wie Claude direkt mit versandzentrale: Sendungen suchen, Status und Zustellnachweis abfragen, Statistik und Preisvergleich – mit Recht auch Sendungen anlegen oder stornieren. Jede KI bekommt einen eigenen Zugang.'),
        f.el, reach, h('div.row', h('button.btn.sm', { onclick: check }, 'Erreichbarkeit prüfen'), checkOut))),
    h('div.panel', h('div.panel-h', h('h2', 'Zugänge'), h('div.actions', h('button.btn.sm.primary', { onclick: () => edit(null) }, '+ Neuer KI-Zugang'))), h('div.panel-b', list)),
    h('div.panel', h('div.panel-h', h('h2', 'Erreichbarkeit')), h('div.panel-b.stack.small',
      h('div', h('b', 'Nur im eigenen Netz'), ' (Claude Code oder Claude Desktop auf einem Firmen-PC mit lokaler MCP-Konfiguration): Adresse wie im Browser, z. B. ', h('code', `http://${location.hostname}:${location.port || d.port}/mcp`), '. Nichts freigeben.'),
      h('div', h('b', 'claude.ai, Claude-App, Handy'), ': Anthropic verbindet sich aus dem Internet. Nötig sind eine Adresse mit gültigem HTTPS-Zertifikat auf Port 443, die auf diesen Server zeigt, z. B. über'),
      h('ul', { style: { margin: 0, paddingLeft: '18px' } },
        h('li', h('b', 'Reverse-Proxy'), ' (Caddy, nginx, IIS mit ARR) in der DMZ mit Weiterleitung auf diesen Server; nur den Pfad ', h('code', '/mcp'), ' freigeben, nicht die ganze Oberfläche.'),
        h('li', h('b', 'Tunnel'), ' (z. B. Cloudflare Tunnel) – kein offener Port in der Firewall nötig.'),
        h('li', 'Firewall/Proxy auf die IP-Bereiche von Anthropic beschränken (docs.claude.com → „IP addresses“) und hier je Zugang „nur von diesen IP-Adressen“ setzen.')),
      h('div', 'Steht ein Proxy davor, in der Konfiguration ', h('code', 'trustProxy'), ' einschalten (aktuell: ', d.trustProxy ? 'an' : 'aus', '), sonst sieht versandzentrale nur die Adresse des Proxys und die IP-Freigabe greift nicht richtig.'),
      h('div', 'Danach oben „Öffentliche Adresse“ eintragen – sie erscheint dann in den Verbindungsdaten.'))),
    h('div.panel', h('div.panel-h', h('h2', 'Werkzeuge, die die KI bekommt')), h('div.panel-b',
      h('table.list.compact', h('tbody', d.tools.map(t => h('tr', h('td.mono.small', t.name), h('td', t.title), h('td', h('span.tag', t.perm))))))))
  );
}
