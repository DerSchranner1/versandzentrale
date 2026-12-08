# Drucken

Die Etiketten kommen direkt vom Frachtführer – als **ZPL** (Thermodrucker) oder **PDF** (Laser/Tinte). Welches Format bestellt wird, richtet sich nach dem Etikettendrucker des Packplatzes:

| Drucker „Sprache“ | DHL bestellt | GLS bestellt |
|---|---|---|
| ZPL, 203 dpi | `docFormat=ZPL2`, Format laut Konto (Standard 910-300-610, 103×199) | `ZEBRA` / `ZPL_200` |
| ZPL, 300 dpi | wie oben (DHL liefert ZPL für 203 dpi – Drucker ggf. auf 203 dpi stellen oder PDF nehmen) | `ZEBRA` / `ZPL_300` |
| PDF | `docFormat=PDF`, Format laut Konto (Standard 910-300-700) | `PDF` oder `PNG` |

Zolldokumente (PDF) gehen auf den **Dokumentendrucker** des Packplatzes, wenn einer zugeordnet ist.

## Anbindungen

### 1. Netzwerk (Port 9100) – empfohlen für Zebra & Co. im LAN
Der Server schickt die Rohdaten per TCP an den Drucker. Einstellungen → Drucker → *Netzwerk*, IP-Adresse eintragen, Sprache **ZPL**, Auflösung wählen, „Testdruck“. Viele Laserdrucker können über Port 9100 auch PDF direkt drucken (Sprache PDF).

### 2. Druckagent – für USB-Drucker und Windows-Druckerwarteschlangen
Der Agent ist ein kleines Node-Programm am Packplatz-PC. Er holt die Druckaufträge beim Server ab (ausgehende Verbindung, keine Portfreigabe nötig) und druckt lokal.

1. Einstellungen → Schnittstellen → Druckagenten → *Neu* → Token kopieren.
2. Am PC: Node.js installieren, `print-agent.js`, `windows/raw-print.ps1` und `agent-config.example.json` herunterladen (Links stehen in der Oberfläche) bzw. aus dem Ordner `agent/` nehmen.
3. `agent-config.example.json` → `agent-config.json`, Server-URL und Token eintragen.
4. Starten: `node print-agent.js` (zum Prüfen: `node print-agent.js --list`).
5. Einstellungen → Drucker → *Druckagent*, Agent wählen und das **Ziel am Agenten** eintragen:

| Ziel | Wofür |
|---|---|
| `windows:ZDesigner ZD421-203dpi ZPL` | Windows-Druckerwarteschlange, ZPL roh über den Spooler (winspool) – Name wie in „Drucker & Scanner“ |
| `tcp://192.168.1.50:9100` | Netzwerkdrucker aus Sicht des Packplatzes |
| `cups:Zebra_ZD421` | Linux/macOS mit CUPS (ZPL roh, PDF normal) |
| `sumatra:HP LaserJet Pro` | PDF unter Windows über SumatraPDF (Pfad in `sumatraPath`) |
| `cmd:lp -d etiketten -o raw {file}` | beliebiger Befehl |
| `file:C:\Druck\Ausgang` | Datei in einen Ordner schreiben |

Als Dienst unter Windows z. B. mit [NSSM](https://nssm.cc): `nssm install vz-agent "C:\Program Files\nodejs\node.exe" "C:\vz\print-agent.js"`.

### 3. Zebra Browser Print – ohne eigenen Agenten
Wenn auf dem PC bereits *Zebra Browser Print* läuft, schickt der Browser das ZPL direkt an den lokalen Dienst. Drucker mit Anbindung *Zebra Browser Print* anlegen (optional Druckername eintragen, sonst Standarddrucker). Beim ersten Mal muss die Seite in Browser Print freigegeben werden.

### 4. Browser-Druckdialog
Ohne Installation: PDF-Etiketten öffnen den Druckdialog des Browsers. Für Etikettendrucker in den Druckeinstellungen das Papierformat passend einstellen (z. B. 103×199 mm) und Skalierung „Tatsächliche Größe“. Im Kiosk-Modus von Chrome (`--kiosk-printing`) druckt der Browser ohne Dialog auf den Standarddrucker.

### 5. Server-Befehl / Datei
*Befehl auf dem Server*: z. B. `lp -d zebra -o raw {file}` (CUPS auf dem Server). *Datei*: schreibt jedes Dokument in ein Verzeichnis – für vorhandene Drucksysteme, die einen Ordner überwachen.

## PDF auf ZPL-Druckern
Wird ein PDF (z. B. eine Liste) an einen ZPL-Drucker geschickt, wandelt der Server es mit `pdftoppm` in eine Grafik um (`^GFA`). Dafür auf dem Server *poppler-utils* installieren (im Docker-Image enthalten). Einstellungen → System zeigt, ob es verfügbar ist.

## Fehlersuche
- Druckaufträge mit Status und Fehlermeldung stehen in den Sendungsdetails; fehlgeschlagene können dort wiederholt werden.
- Einstellungen → Drucker zeigt den letzten Status je Drucker.
- Port 9100: `nc -vz 192.168.1.50 9100` vom Server aus prüfen.
