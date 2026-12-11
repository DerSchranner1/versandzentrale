# KI-Zugang (MCP)

Über **MCP** (Model Context Protocol) arbeitet eine KI wie Claude direkt mit versandzentrale. Beispiele für Fragen und Aufträge:

- „Welche DPD-Sendungen von gestern sind noch nicht zugestellt?“
- „Zeig mir den Zustellnachweis für Auftrag LS-100045.“
- „Was hat uns DHL letzten Monat gekostet, aufgeteilt nach Produkt?“
- „Was kostet ein 12-kg-Paket nach Wien bei welchem Frachtführer?“
- „Leg für Musterfirma, Lindenweg 4, 10115 Berlin eine Sendung mit 2 kg an.“ (nur mit Recht *versenden*)
- „Warum ist die DPD-Übertragung heute fehlgeschlagen?“ (nur mit Recht *diagnose*)

## Einrichten

1. *Einstellungen → KI-Zugang* → **„KI-Zugang (MCP) eingeschaltet“** anhaken, ggf. **öffentliche Adresse** eintragen (siehe Erreichbarkeit), speichern.
2. **„+ Neuer KI-Zugang“**: Bezeichnung (wer/welche KI), Rechte, optional Mandant, Ablaufdatum und erlaubte IP-Adressen.
3. Das **Token** (`mcp_…`) wird genau einmal angezeigt – im Dialog stehen die fertigen Verbindungsdaten für claude.ai, Claude Code, Claude Desktop und ein curl-Test. „Zugang testen“ prüft das Token sofort.
4. In der KI verbinden (unten) und eine Frage stellen.

Jeder Zugang hat eigene Zugangsdaten. Sperren, neues Token oder Löschen wirken sofort. In der Liste stehen letzte Nutzung, Werkzeug, IP-Adresse und Anzahl der Aufrufe; alles, was etwas ändert (Sendung anlegen, stornieren, Auftrag anlegen), steht mit dem Namen des Zugangs (`ki:<Name>`) im Protokoll. Sendungen der KI haben die Quelle „KI (MCP)“ in der Statistik.

## Rechte und Werkzeuge

| Recht | Werkzeuge |
|---|---|
| lesen (immer) | `sendungen_suchen`, `sendung_details` (mit Sendungsverlauf und Zustellnachweis/POD), `sendungsstatus_abrufen`, `auftrag_suchen`, `statistik`, `preise_vergleichen` |
| versenden | `sendung_anlegen` (mit `nurPruefen` zum Prüfen vorab, optional drucken am Packplatz) |
| stornieren | `sendung_stornieren` (vor dem Tagesabschluss) |
| auftraege | `auftrag_anlegen` (erscheint in der Versandmaske beim Scannen) |
| diagnose | `systemstatus` (Warnungen, Routendatenbank, Datenübertragungen, Puffer) |

Die KI sieht nur die Werkzeuge, für die der Zugang Rechte hat. Ist ein Mandant eingestellt, sieht sie nur dessen Sendungen. Für Auswertungen und Kundendienst reicht „lesen“.

## Verbinden

**claude.ai / Claude-App** (Pro, Max, Team, Enterprise; Free mit einem eigenen Connector): *Customize → Connectors → „+ Add“ → „Add custom connector“*, Server-URL `https://<öffentliche Adresse>/mcp`, Anmeldung **API key** als „Authorization: Bearer“ mit dem Token. Bei Team/Enterprise legt ein Owner den Connector unter *Organization settings → Connectors* an, die Mitglieder verbinden sich dann selbst.

**Claude Code**:

```bash
claude mcp add --transport http versandzentrale https://<adresse>/mcp --header "Authorization: Bearer mcp_…"
```

**Claude Desktop / andere MCP-Clients**: wie claude.ai über Connectors, oder lokal mit der Brücke `mcp-remote` (Node.js):

```json
{ "mcpServers": { "versandzentrale": { "command": "npx", "args": ["-y", "mcp-remote", "https://<adresse>/mcp", "--header", "Authorization: Bearer mcp_…"] } } }
```

Technik: Transport *Streamable HTTP* (POST, JSON-Antworten), Endpunkt `/mcp`, Anmeldung `Authorization: Bearer mcp_…`. Für Clients ohne eigene Kopfzeilen geht auch `/mcp/<Token>` – die Adresse ist dann wie ein Passwort zu behandeln.

## Erreichbarkeit

**Nur im eigenen Netz:** Claude Code oder Claude Desktop mit lokaler Konfiguration auf einem PC im Firmennetz erreichen versandzentrale direkt über `http://<server>:<port>/mcp`. Nichts freigeben.

**claude.ai, Claude-App, Handy:** Diese Verbindungen kommen **aus dem Rechenzentrum von Anthropic**, nicht vom eigenen PC. Der Server muss deshalb aus dem Internet per **HTTPS auf Port 443** mit gültigem Zertifikat erreichbar sein. Server in einem privaten Netz, hinter VPN oder Firewall gehen nur, wenn die IP-Bereiche von Anthropic freigegeben sind (Liste: docs.claude.com → *IP addresses*).

Bewährte Wege:

- **Reverse-Proxy** in der DMZ (Caddy, nginx, IIS mit ARR) mit eigenem DNS-Namen und Zertifikat (z. B. Let's Encrypt). Nur den Pfad `/mcp` an versandzentrale weiterleiten, nicht die ganze Oberfläche. Beispiel Caddy:

  ```
  versand.firma.de {
    handle /mcp* {
      reverse_proxy 192.168.1.20:8080
    }
    respond 404
  }
  ```

- **Tunnel** (z. B. Cloudflare Tunnel): kein offener Port in der Firewall; ebenfalls nur `/mcp` veröffentlichen.
- Zusätzlich die Firewall bzw. den Proxy auf die IP-Bereiche von Anthropic beschränken und am Zugang „nur von diesen IP-Adressen“ setzen.

Steht ein Proxy davor, in `config.json` `"trustProxy": true` setzen (bzw. `VZ_TRUST_PROXY=true`), sonst sieht versandzentrale nur die Adresse des Proxys – IP-Freigaben und Protokoll wären dann falsch. Anschließend unter *Einstellungen → KI-Zugang* die **öffentliche Adresse** eintragen; „Erreichbarkeit prüfen“ öffnet `<adresse>/health`. Zeigt das Handy ohne WLAN dort `{"ok":true,…}`, ist der Server aus dem Internet erreichbar.

## Sicherheit

- Token nur in der KI eintragen, nicht in Chats, Tickets oder Mails kopieren. Verdacht auf Missbrauch: Zugang sperren oder neues Token.
- Rechte so klein wie möglich; Zugänge mit *versenden/stornieren* am besten mit Ablaufdatum und IP-Freigabe.
- Die KI fragt vor dem Anlegen und Stornieren nach (Hinweis im Server); trotzdem gilt: was mit dem Zugang angelegt wird, ist echt, sobald das Frachtführer-Konto auf „Produktiv“ steht.
- Höchstens 120 Aufrufe je Zugang und Minute (einstellbar).
