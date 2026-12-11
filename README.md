# versandzentrale

Multi-Carrier-Versandsoftware im Browser: Versandmaske für den Packplatz, echte Etiketten (ZPL und PDF) über die Schnittstellen der Frachtführer, Tagesabschluss, Verladekontrolle, Frachtkostenrechner, Statistik, Protokolle und Administration. **DHL Paket**, **GLS** und **DPD** (online und offline) sind angebunden; weitere kommen als Module dazu. Dazu Sendungsstatus bis zum Zustellnachweis (**POD**), Frachtkostenrechner mit Rechnungsprüfung (**FCC**) und Labeldruck-Schnittstellen für ERP/WMS (REST, CSV, Datenbank).

- **Server:** Node.js ≥ 22.13, **keine externen Abhängigkeiten** (eingebautes SQLite, HTTP, fetch). Kein `npm install` nötig – nur für die Datenbank-Schnittstelle zu PostgreSQL, MySQL/MariaDB oder SQL Server einmalig den passenden Treiber (`npm install pg` / `mysql2` / `mssql`).
- **Oberfläche:** läuft in jedem aktuellen Browser, ohne Build-Schritt.
- **Betrieb:** direkt mit Node, als Docker-Container oder als Dienst (systemd / Windows).

## Funktionen

| Bereich | Was geht |
|---|---|
| **Versandmaske** | Scan der Referenz lädt den Auftrag · Empfänger mit Adressbuch-Suche · Adresse, Packstation, Postfiliale, PaketShop – nur die Arten, die der Frachtführer kann; „Packstation 123“, „Postfiliale 502“ oder „PaketShop …“ in der Straße wird erkannt und übernommen (wie auf dhl.de), samt Postnummer, ggf. mit Wechsel auf DHL · Straße/Hausnummer-Trennung · PLZ-Prüfung je Land · mehrere Packstücke mit Maßen · Waage (Web Serial) · Zusatzleistungen je Frachtführer und Produkt · Zoll für Nicht-EU-Ziele · Gefahrgut (ADR) · Deckadresse/Neutralversand · Live-Prüfung mit Hinweisen am Feld · Preisvergleich und automatische Frachtführerwahl · Etikettenvorschau (PDF und ZPL) · Nachdruck, Storno · Tastatur: F2 Neu, F3 Scan, F4 Prüfen, F6 Waage, F8 Nachdruck, F9 Drucken |
| **DHL Paket** | Parcel DE Shipping API v2 · OAuth oder Basic Auth · DHL Paket, Kleinpaket, Paket International, Europaket, Warenpost International · Wunschnachbar, Wunschablageort, Wunschtag, Keine Nachbarschaftszustellung, Persönliche Übergabe, Empfängerunterschrift, Alterssichtprüfung, Ident-Check, Nachnahme, Transportversicherung, Sperrgut, Retourenbeileger, Filialrouting, Premium, Vorausverfügung, CDP, DDP, GoGreen Plus · Zolldaten (CN23) · ZPL2 oder PDF in allen DHL-Etikettenformaten · Storno · Manifest/Tagesabschluss mit Einlieferungsliste |
| **GLS** | ShipIT REST · PARCEL und EXPRESS · FlexDelivery, Guaranteed24, AddresseeOnly, PrivateDelivery, Signature, DocumentReturn, Tyre, Deposit (Ablagegenehmigung), ShopDelivery (PaketShop), ShopReturn, Ident, IdentPIN, Nachnahme (Cash), Höherhaftung, Express-Zeitfenster, LQ/Gefahrgut · ZPL 200/300 dpi, PDF oder PNG · Storno · Tagesabschluss (End of Day) |
| **DPD** | Schalter je Konto: **online** über DPD Web Services (LoginService 2.0, ShipmentService 4.4: Classic, Home/Predict, Express 8:30–18:00, International Express, Paketshop-Zustellung, Samstag, Höherversicherung; Etikett PDF oder ZPL von DPD) oder **offline** mit eigenen Etiketten nach DPD-Paketscheinspezifikation (Routendatenbank/GeoRouting mit täglicher automatischer Aktualisierung, Code 128, Aztec-2D-Code, Nummernkreis vom Depot, Classic, Home/Predict, Kleinpaket, Nachnahme, Höherversicherung) und Sendungsdaten als **MPSEXPDATA 1.30** beim Tagesabschluss – direkt per **SFTP** mit Verbindungstest und Warnung bei Fehlern, oder per Verzeichnis/Befehl; mit Semaphor-Datei. Siehe [docs/DPD.md](docs/DPD.md). |
| **DHL offline** | Schalter „Offline“ je DHL-Konto ist vorbereitet (Nummernkreis, Prüfziffern); aktiv wird er mit dem DHL-EDI-Pflichtenheft und der Labelfreigabe – siehe [docs/DHL-OFFLINE.md](docs/DHL-OFFLINE.md). Bis dahin: **Notbetrieb**. |
| **Notbetrieb** | Pro Konto zuschaltbar: Ist die Schnittstelle des Frachtführers nicht erreichbar (Zeitüberschreitung, 5xx), wird die Sendung gepuffert (Status „wartet“) und automatisch nachgesendet; das Etikett druckt dann am Packplatz. |
| **POD – Sendungsstatus** | Automatische Statusabfrage offener Sendungen (DHL Shipment Tracking – Unified mit Tageskontingent, GLS ShipIT Tracking, DPD ParcelLifeCycle) · Verlauf je Packstück · Status in der Sendungsliste (unterwegs, in Zustellung, zugestellt, Problem) · Zustellnachweis als PDF (vom Frachtführer, sonst aus den Statusdaten) · Laufzeitauswertung in Werktagen |
| **FCC – Frachtkosten** | **Preislisten** für verhandelte Vertragspreise je Konto/Mandant mit Gültigkeit: Länder- und PLZ-Zonen, Gewichtsstaffel mit Aufpreis je kg, Abrechnungsgewicht (Rundung, Volumengewicht), frei definierbare Zuschläge (je Sendung/Packstück/kg, % der Fracht, % vom Wert, mit Bedingungen wie Service, Zone, PLZ, Gurtmaß, Zeitraum), Mindestpreis, Kraftstoffzuschlag je Monat · Preise aus Excel einfügen, neue Preisrunde per Kopie (+ %), Probe rechnen, Kosten neu berechnen (siehe [docs/FRACHTKOSTEN.md](docs/FRACHTKOSTEN.md)) · Kosten je Sendung mit Aufschlüsselung · automatische Wahl des günstigsten Frachtführers · Auswertung je Frachtführer/Produkt/Monat · **Rechnungsprüfung**: CSV-Rechnung importieren, je Sendung mit den berechneten Kosten vergleichen (Abweichung, unbekannte Nummer, doppelt berechnet, Storno berechnet, nicht berechnet) · **Einsparpotenzial**: alle Sendungen mit allen Tabellen neu gerechnet |
| **Waagen** | je Packplatz: USB/COM direkt im Browser (Web Serial), COM-Port am PC mit Druckagent (Windows `COM3`, Linux `/dev/ttyUSB0`) oder Netzwerkwaage/Seriell-Ethernet-Wandler per TCP · Abfragebefehl und Erkennungsmuster einstellbar |
| **Simulation** | Jedes Konto kann im Modus *Simulation* laufen: kompletter Ablauf mit deutlich als MUSTER markierten Etiketten, ohne Übertragung. Ideal zum Einrichten und Schulen. |
| **Drucken** | Netzwerkdrucker (Port 9100) · Druckagent am Packplatz für USB-/Windows-/CUPS-Drucker · Zebra Browser Print · Browser-Druckdialog · Server-Befehl (z. B. `lp`) · Dateiausgabe. Etiketten werden passend zum Drucker bestellt (ZPL für Thermodrucker, PDF sonst); PDF → ZPL-Umwandlung, wenn `pdftoppm` vorhanden ist. Siehe [docs/DRUCKEN.md](docs/DRUCKEN.md). |
| **Tagesabschluss** | je Konto manuell oder zeitgesteuert · Bruttosummenliste (PDF) · Einlieferungsliste des Frachtführers · 1000-Punkte-Liste für Gefahrgut · Historie |
| **Verladekontrolle** | Ladungen (LKW/Tour) anlegen, Packstücke scannen, Warnung bei falschem Frachtführer/storniert, Vollständigkeit je Sendung, Ladeliste als PDF |
| **Aufträge & Stapel** | Aufträge per CSV, Hotfolder oder REST-API · Stapeldruck aus CSV mit Spaltenbeschreibung, Beispielen, Vorlage und Anzeige der erkannten Spalten · Adressbuch und Deckadressen mit CSV-Import |
| **Statistik** | Sendungen pro Tag, Frachtführer/Produkte, Zielländer, PLZ-Regionen, Gewichtsklassen, Uhrzeiten, Services, Benutzer, Schnittstellen-Fehlerquote, CSV-Export |
| **Administration** | Mandanten (eigene Absender-/Retourenadressen), Frachtführer-Konten (Zugangsdaten verschlüsselt), Drucker, Packplätze mit Waage, Benutzer & Rollen, Frachtkosten, Offline & EDI (Routendatenbank, Nummernkreise, Datenübertragungen per SFTP mit Verbindungstest), Warnungen an der Glocke und per E-Mail (Übertragung fehlgeschlagen, Nummernkreis knapp, Routendatenbank läuft ab), API-Schlüssel, Druckagenten, Schnittstellen, POD- und FCC-Einstellungen, E-Mail-Versandavis, Datensicherung |
| **Protokolle** | Anwendungslog, Kommunikationslog jeder Frachtführer-Anfrage (Zugangsdaten maskiert, Etiketten gekürzt), Audit-Log aller Benutzeraktionen |
| **Schnittstellen** | REST-API mit API-Schlüsseln (Black-Box-Betrieb für ERP/Shop) · Label-API: Etikett direkt als ZPL/PDF zurück oder CSV rein → Ergebnis-CSV raus · beliebig viele Hotfolder (CSV/JSON rein, Ergebnis- und Etikettdateien raus) · Datenbank-Schnittstelle (SQLite, PostgreSQL, MySQL/MariaDB, SQL Server): ERP schreibt Aufträge in eine Tabelle, versandzentrale druckt und schreibt Sendungsnummer/Kosten/Fehler zurück. Siehe [docs/API.md](docs/API.md) und [docs/SCHNITTSTELLEN.md](docs/SCHNITTSTELLEN.md) |

## Schnellstart

Voraussetzung: [Node.js](https://nodejs.org) ab Version 22.13 (LTS) und Git.

```bash
git clone https://github.com/DerSchranner1/versandzentrale.git
cd versandzentrale
npm start
```

Dann <http://localhost:8080> öffnen. Ist Port 8080 belegt oder gesperrt, weicht der Server auf 8081, 8082 … aus und zeigt die Adresse an; fest einstellen lässt er sich mit `VZ_PORT`. Beim ersten Start legt der Server den Benutzer **admin** an und schreibt das Erstpasswort in die Konsole (oder `VZ_ADMIN_PASSWORD` vorher setzen). Passwort vergessen oder Konsole schon zu: im Programmordner `npm run reset-admin` – das setzt ein neues Passwort und zeigt es an. Es gibt sofort einen Beispiel-Mandanten, je ein DHL-, DPD- und GLS-Konto im Simulationsmodus, einen Browser-Drucker, einen **„Testdrucker ZPL (Datei)“** (schreibt die Etiketten nach `data/testdrucker`, A6) und „Packplatz 1“ – man kann also direkt eine Sendung durchspielen. Danach führt **Einstellungen → Einrichtung** Schritt für Schritt zum Echtbetrieb (mit Status je Schritt), und **Hilfe & Doku** in der Navigation zeigt alle Anleitungen direkt in der Oberfläche.

**Windows:**

1. Node.js (LTS) und Git für Windows installieren.
2. Eingabeaufforderung öffnen – Administratorrechte sind nicht nötig – und in einen eigenen Ordner wechseln, **nicht** in `C:\Windows\System32` (dort startet „Als Administrator ausführen“ standardmäßig):
   ```bat
   cd /d C:\
   git clone https://github.com/DerSchranner1/versandzentrale.git
   cd versandzentrale
   npm start
   ```
   Alternativ `start-windows.cmd` im Programmordner doppelklicken.
3. Hinweis: In der Eingabeaufforderung ist `#` kein Kommentarzeichen – Befehle ohne Zusätze abtippen.
4. Port 8080 ist unter Windows oft für Hyper-V/WSL/Docker reserviert (Fehler `EACCES`). Dann weicht versandzentrale automatisch aus; einen festen Port setzt man mit `set VZ_PORT=3000` vor `npm start` (PowerShell: `$env:VZ_PORT=3000`). Reservierte Bereiche zeigt `netsh interface ipv4 show excludedportrange protocol=tcp`.
5. Fragt die Windows-Firewall nach, für *private Netzwerke* zulassen – dann erreichen auch die Packplatz-PCs den Server (`http://<Servername>:8080`).
6. Als Dienst (startet mit Windows, ohne angemeldeten Benutzer) z. B. mit [NSSM](https://nssm.cc): `nssm install versandzentrale "C:\Program Files\nodejs\node.exe" "--disable-warning=ExperimentalWarning C:\versandzentrale\server\main.js"`, Arbeitsverzeichnis `C:\versandzentrale`.

Mit Docker:

```bash
docker compose up -d
docker compose logs | grep Passwort
```

## KI-Zugang (MCP)

Claude & Co. können über MCP Sendungen suchen, Status und Zustellnachweis abfragen, auswerten und – mit Recht – Sendungen anlegen. Eigene Zugänge mit Rechten unter *Einstellungen → KI-Zugang*; Erreichbarkeit und Verbinden: [docs/KI-MCP.md](docs/KI-MCP.md).

## Upgrade

Dienst stoppen → Datensicherung (*Einstellungen → System*) plus `data/secret.key` → im Programmordner `git pull` → wieder starten. Datenbank-Änderungen laufen beim Start automatisch. Ausführlich, auch für Docker und bei Problemen: [docs/UPGRADE.md](docs/UPGRADE.md) bzw. *Hilfe & Doku → Upgrade*.

## Einrichten in fünf Schritten

Geführt geht das unter **Einstellungen → Einrichtung** (Checkliste mit Status, Sprung direkt in den jeweiligen Dialog, Assistent für API-Schlüssel).


1. **Einstellungen → Mandanten:** echte Absenderadresse eintragen (erscheint auf dem Etikett), ggf. abweichende Retourenadresse.
2. **Einstellungen → Frachtführer-Konten:** Zugangsdaten hinterlegen und den Modus von *Simulation* auf *Testumgebung* stellen, „Verbindung testen“, ein paar Testsendungen machen, dann auf *Produktiv*.
   - **DHL:** auf [developer.dhl.com](https://developer.dhl.com) eine App mit „Parcel DE Shipping (Post & Parcel Germany)“ anlegen. Client ID = API-Key, Client Secret = API-Secret. In der Testumgebung reichen diese beiden (Testbenutzer `user-valid`, EKP `3333333333` werden automatisch genutzt). Für Produktiv: GKP-Systembenutzer, Passwort, EKP, Teilnahmen bzw. Abrechnungsnummern. Den Produktivzugang schaltet DHL nach erfolgreichem Test frei.
   - **GLS:** ShipIT-Endpunkt, Benutzer, Passwort und Contact-ID kommen vom GLS-Ansprechpartner (Test und Produktiv getrennt).
   - **DPD:** online DELIS-ID und Passwort (Testzugang über esolutions.dpd.com); offline zusätzlich Routendatenbank und Paketnummernkreis vom Depot unter *Offline & EDI* einspielen – Details in [docs/DPD.md](docs/DPD.md).
3. **Einstellungen → Drucker:** Etikettendrucker anlegen (siehe [docs/DRUCKEN.md](docs/DRUCKEN.md)) und „Testdruck“.
4. **Einstellungen → Packplätze:** je Arbeitsplatz Etiketten- und Dokumentendrucker zuordnen. Am Arbeitsplatz oben rechts den Packplatz wählen.
5. **Frachtkosten → Preislisten:** eure Vertragspreise eintragen (am besten je Konto, mit „gültig ab“) – davon hängen Preisvergleich, automatische Frachtführerwahl und Rechnungsprüfung ab. Unter *Einstellungen → Warnungen per E-Mail* Empfänger für Störungsmeldungen eintragen.

Optional: Benutzer anlegen (Rollen *Versand*, *Nur lesen*, *Administrator*), automatischen Tagesabschluss je Konto (Uhrzeit), Notbetrieb je Konto, E-Mail-Versandavis, Waage je Packplatz, Kraftstoffzuschläge, Schnittstellen (Hotfolder, Datenbank) und API-Schlüssel für das ERP.

## Konfiguration

Umgebungsvariablen – alternativ eine `config.json` im Projektordner mit den Schlüsseln `port`, `host`, `dataDir`, `secret`, `adminPassword`, `sessionHours`, `trustProxy`, `carrierTimeout`:

| Variable | Standard | Bedeutung |
|---|---|---|
| `VZ_PORT` | `8080` | HTTP-Port |
| `VZ_HOST` | `0.0.0.0` | Adresse, auf der der Server lauscht |
| `VZ_DATA_DIR` | `./data` | Datenbank, Schlüssel, Hotfolder |
| `VZ_SECRET` | – | Geheimnis für die Verschlüsselung der Zugangsdaten. Ohne Angabe wird `data/secret.key` erzeugt – **mitsichern!** |
| `VZ_ADMIN_PASSWORD` | – | Passwort für den ersten Admin |
| `VZ_SESSION_HOURS` | `12` | Gültigkeit einer Anmeldung |
| `VZ_TRUST_PROXY` | `false` | Hinter HTTPS-Reverse-Proxy: `true` (Secure-Cookie, echte Client-IP) |
| `VZ_CARRIER_TIMEOUT` | `30000` | Timeout für Frachtführer-Aufrufe (ms) |
| `TZ` | `Europe/Berlin` | Zeitzone für Versanddatum und Tagesabschluss |

**HTTPS:** Für den Betrieb im Netz einen Reverse-Proxy (Caddy, nginx, IIS) mit TLS davorsetzen und `VZ_TRUST_PROXY=true`. Die Waage (Web Serial) funktioniert im Browser nur über HTTPS oder `localhost`.

**Datensicherung:** Einstellungen → System → „Datensicherung herunterladen“ (SQLite-Datei) plus `data/secret.key`. Oder den Ordner `data/` sichern.

## Tests

```bash
npm test
```

Die Tests laufen gegen nachgebaute DHL-, GLS- und DPD-Schnittstellen und prüfen u. a. DPD-Routing, Barcode/Prüfziffern, Aztec (unabhängig dekodiert) und MPSEXPDATA, Notbetrieb, Waagen (TCP und Druckagent), POD, Rechnungsprüfung, Datenbank-Schnittstelle, Hotfolder und Label-API sowie den Aufbau der Anfragen (Abrechnungsnummer, Ländercodes, Services, Zoll, Druckformate), die Auswertung der Antworten und Fehler, Storno, Tagesabschluss, Rechte, CSRF-Schutz und dass im Kommunikationslog keine Zugangsdaten landen.

## Demo ohne Server

`npm run demo` baut eine Klick-Demo der echten Oberfläche nach `dist/demo/` (eine `index.html` plus `demo-data.json`). Dafür startet `demo/make-data.mjs` einen temporären Server, legt einen Beispiel-Mandanten mit Konten, Druckern, Packplätzen, gut 30 Arbeitstagen Sendungen, Tagesabschlüssen, Zustellstatus, Rechnungen und Schnittstellen an und speichert alle Antworten als Momentaufnahme. `demo/build.mjs` bündelt danach Oberfläche und `demo/mock.js` (beantwortet die API im Browser aus der Momentaufnahme, rechnet Angebote und zeichnet DPD-Etiketten live) zu einer Seite. Nichts wird gespeichert; die Daten verschieben sich wochenweise auf das aktuelle Datum.

Benötigt: `esbuild` (`npm install --no-save esbuild`), für die Etikettenbilder `pdftoppm` (poppler-utils); `sharp` verkleinert die Bilder, ist aber optional. Liegen die Pakete außerhalb des Repos, zeigt `VZ_TOOLS_DIR` auf deren Ordner. Nur die Oberfläche neu bauen: `npm run demo:build`.

## Stand und Grenzen

- Die Anbindungen sind nach den veröffentlichten Spezifikationen gebaut (DHL Parcel DE Shipping v2 und Shipment Tracking, GLS ShipIT REST, DPD Web Services, DPD-Paketscheinspezifikation, MPSEXPDATA 1.30) und gegen nachgebaute Schnittstellen getestet – **noch nicht gegen die echten Testsysteme**. Erster Schritt im Betrieb: Konten auf *Testumgebung* stellen und Testsendungen machen; Abweichungen zeigt das Kommunikationsprotokoll mit vollständiger Anfrage und Antwort.
- GLS: Gefahrgut-/LQ-Services, Express-Zeitfenster und Incoterms hängen vom GLS-Vertrag ab; die JSON-Struktur für Gefahrgut bitte mit GLS abstimmen.
- DPD offline: Eigene Etiketten brauchen vor dem Echtbetrieb die **Etikettenzertifizierung durch DPD** (Testetiketten einschicken); Servicecodes und Predict-Regel laut DPD-Vertrag prüfen. Den Aztec-Code im PDF erzeugt versandzentrale selbst (gegen einen unabhängigen Decoder getestet), auf ZPL-Druckern druckt der Drucker ihn nativ – vor Produktivstart einmal mit dem Handscanner gegenlesen.
- DPD: Nachnahme geht nur offline (der ShipmentService 4.4 nimmt keine Nachnahme mehr an); Zolldaten für Nicht-EU sind noch nicht angebunden.
- DHL offline ist vorbereitet, aber ohne DHL-Pflichtenheft nicht aktiv (siehe [docs/DHL-OFFLINE.md](docs/DHL-OFFLINE.md)).
- DHL Retoure als eigenständiges Retourenlabel (Retouren-API) und Internetmarke sind noch nicht eingebaut.
- POD: Die DHL-Tracking-API hat ein Tageskontingent (Standard 250 Abfragen, im Konto einstellbar); Unterschriftsbilder liefert DHL nicht in jedem Fall.
- Die ZPL-Vorschau im Browser stellt 2D-Codes (DataMatrix, QR) nur als Platzhalter dar; maßgeblich ist der Ausdruck.
- PDF auf ZPL-Druckern braucht `pdftoppm` (Paket *poppler-utils*) auf dem Server – im Docker-Image enthalten.

## Weitere Frachtführer

Jeder Frachtführer ist ein Modul in `server/carriers/<id>/index.js` mit Produkten, Services, Kontofeldern, Prüfung und den Operationen Anlegen, Storno, Nachdruck, Tagesabschluss. Anleitung und Vorlage: [docs/FRACHTFUEHRER.md](docs/FRACHTFUEHRER.md), `server/carriers/_vorlage.js`.

## Projektstruktur

```
server/              Node.js-Server (ohne Abhängigkeiten)
  main.js            Start, HTTP, Routing, Erststart
  db.js              SQLite (node:sqlite) und Migrationen
  auth.js crypto.js  Anmeldung, Rollen, API-Schlüssel, Verschlüsselung
  log.js             Anwendungs-, Kommunikations- und Audit-Log
  api/               REST-Endpunkte (core.js, admin.js)
  carriers/          Frachtführer-Module (dhl/, gls/, dpd/, Registry, Simulation, Vorlage)
  services/          Sendungen, Druck, Tagesabschluss, Verladung, Frachtkosten (rates, fcc), Sendungsstatus (tracking),
                     Schnittstellen (interfaces, db-drivers), Nummernkreise, Datenübertragung, Waage, Import, Statistik, E-Mail, Zeitsteuerung
  docs/              PDF-Erzeugung, ZPL-Hilfen, Listen, Muster-Etiketten
public/              Browser-Oberfläche (ES-Module, kein Build)
shared/              Code für Browser und Server (Länder, Adressen, Code 128, Aztec, CSV)
agent/               Druckagent für Packplätze (+ Windows-Rohdruck und COM-Waage per PowerShell)
deploy/              systemd-Dienst
start-windows.cmd    Start unter Windows per Doppelklick
docs/                Dokumentation
test/                Tests (node --test)
```
