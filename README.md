# versandzentrale

Multi-Carrier-Versandsoftware im Browser: Versandmaske für den Packplatz, echte Etiketten (ZPL und PDF) über die Schnittstellen der Frachtführer, Tagesabschluss, Verladekontrolle, Frachtkostenrechner, Statistik, Protokolle und Administration. **DHL Paket** und **GLS** sind als erste Frachtführer angebunden; weitere kommen als Module dazu.

- **Server:** Node.js ≥ 22.13, **keine externen Abhängigkeiten** (eingebautes SQLite, HTTP, fetch). Kein `npm install` nötig.
- **Oberfläche:** läuft in jedem aktuellen Browser, ohne Build-Schritt.
- **Betrieb:** direkt mit Node, als Docker-Container oder als Dienst (systemd / Windows).

## Funktionen

| Bereich | Was geht |
|---|---|
| **Versandmaske** | Scan der Referenz lädt den Auftrag · Empfänger mit Adressbuch-Suche · Adresse, Packstation, Postfiliale, PaketShop · Straße/Hausnummer-Trennung · PLZ-Prüfung je Land · mehrere Packstücke mit Maßen · Waage (Web Serial) · Zusatzleistungen je Frachtführer und Produkt · Zoll für Nicht-EU-Ziele · Gefahrgut (ADR) · Deckadresse/Neutralversand · Live-Prüfung mit Hinweisen am Feld · Preisvergleich und automatische Frachtführerwahl · Etikettenvorschau (PDF und ZPL) · Nachdruck, Storno · Tastatur: F2 Neu, F3 Scan, F4 Prüfen, F6 Waage, F8 Nachdruck, F9 Drucken |
| **DHL Paket** | Parcel DE Shipping API v2 · OAuth oder Basic Auth · DHL Paket, Kleinpaket, Paket International, Europaket, Warenpost International · Wunschnachbar, Wunschablageort, Wunschtag, Keine Nachbarschaftszustellung, Persönliche Übergabe, Empfängerunterschrift, Alterssichtprüfung, Ident-Check, Nachnahme, Transportversicherung, Sperrgut, Retourenbeileger, Filialrouting, Premium, Vorausverfügung, CDP, DDP, GoGreen Plus · Zolldaten (CN23) · ZPL2 oder PDF in allen DHL-Etikettenformaten · Storno · Manifest/Tagesabschluss mit Einlieferungsliste |
| **GLS** | ShipIT REST · PARCEL und EXPRESS · FlexDelivery, Guaranteed24, AddresseeOnly, PrivateDelivery, Signature, DocumentReturn, Tyre, Deposit (Ablagegenehmigung), ShopDelivery (PaketShop), ShopReturn, Ident, IdentPIN, Nachnahme (Cash), Höherhaftung, Express-Zeitfenster, LQ/Gefahrgut · ZPL 200/300 dpi, PDF oder PNG · Storno · Tagesabschluss (End of Day) |
| **Simulation** | Jedes Konto kann im Modus *Simulation* laufen: kompletter Ablauf mit deutlich als MUSTER markierten Etiketten, ohne Übertragung. Ideal zum Einrichten und Schulen. |
| **Drucken** | Netzwerkdrucker (Port 9100) · Druckagent am Packplatz für USB-/Windows-/CUPS-Drucker · Zebra Browser Print · Browser-Druckdialog · Server-Befehl (z. B. `lp`) · Dateiausgabe. Etiketten werden passend zum Drucker bestellt (ZPL für Thermodrucker, PDF sonst); PDF → ZPL-Umwandlung, wenn `pdftoppm` vorhanden ist. Siehe [docs/DRUCKEN.md](docs/DRUCKEN.md). |
| **Tagesabschluss** | je Konto manuell oder zeitgesteuert · Bruttosummenliste (PDF) · Einlieferungsliste des Frachtführers · 1000-Punkte-Liste für Gefahrgut · Historie |
| **Verladekontrolle** | Ladungen (LKW/Tour) anlegen, Packstücke scannen, Warnung bei falschem Frachtführer/storniert, Vollständigkeit je Sendung, Ladeliste als PDF |
| **Aufträge & Stapel** | Aufträge per CSV, Hotfolder oder REST-API · Stapeldruck aus CSV · Adressbuch und Deckadressen mit CSV-Import |
| **Statistik** | Sendungen pro Tag, Frachtführer/Produkte, Zielländer, PLZ-Regionen, Gewichtsklassen, Uhrzeiten, Services, Benutzer, Schnittstellen-Fehlerquote, CSV-Export |
| **Administration** | Mandanten (eigene Absender-/Retourenadressen), Frachtführer-Konten (Zugangsdaten verschlüsselt), Drucker, Packplätze, Benutzer & Rollen, Frachtkosten (Zonen, Gewichtsstaffeln, Zuschläge), API-Schlüssel, Druckagenten, Hotfolder, Waage, E-Mail-Versandavis, Datensicherung |
| **Protokolle** | Anwendungslog, Kommunikationslog jeder Frachtführer-Anfrage (Zugangsdaten maskiert, Etiketten gekürzt), Audit-Log aller Benutzeraktionen |
| **Schnittstellen** | REST-API mit API-Schlüsseln (Black-Box-Betrieb für ERP/Shop), Hotfolder (CSV/JSON rein, Ergebnis raus), siehe [docs/API.md](docs/API.md) |

## Schnellstart

```bash
git clone https://github.com/DerSchranner1/versandzentrale.git
cd versandzentrale
npm start            # oder: node --disable-warning=ExperimentalWarning server/main.js
```

Dann <http://localhost:8080> öffnen. Beim ersten Start legt der Server den Benutzer **admin** an und schreibt das Erstpasswort in die Konsole (oder `VZ_ADMIN_PASSWORD` vorher setzen). Es gibt sofort einen Beispiel-Mandanten, je ein DHL- und GLS-Konto im Simulationsmodus, einen Browser-Drucker und „Packplatz 1“ – man kann also direkt eine Sendung durchspielen.

Mit Docker:

```bash
docker compose up -d
docker compose logs | grep Passwort
```

## Einrichten in fünf Schritten

1. **Einstellungen → Mandanten:** echte Absenderadresse eintragen (erscheint auf dem Etikett), ggf. abweichende Retourenadresse.
2. **Einstellungen → Frachtführer-Konten:** Zugangsdaten hinterlegen und den Modus von *Simulation* auf *Testumgebung* stellen, „Verbindung testen“, ein paar Testsendungen machen, dann auf *Produktiv*.
   - **DHL:** auf [developer.dhl.com](https://developer.dhl.com) eine App mit „Parcel DE Shipping (Post & Parcel Germany)“ anlegen. Client ID = API-Key, Client Secret = API-Secret. In der Testumgebung reichen diese beiden (Testbenutzer `user-valid`, EKP `3333333333` werden automatisch genutzt). Für Produktiv: GKP-Systembenutzer, Passwort, EKP, Teilnahmen bzw. Abrechnungsnummern. Den Produktivzugang schaltet DHL nach erfolgreichem Test frei.
   - **GLS:** ShipIT-Endpunkt, Benutzer, Passwort und Contact-ID kommen vom GLS-Ansprechpartner (Test und Produktiv getrennt).
3. **Einstellungen → Drucker:** Etikettendrucker anlegen (siehe [docs/DRUCKEN.md](docs/DRUCKEN.md)) und „Testdruck“.
4. **Einstellungen → Packplätze:** je Arbeitsplatz Etiketten- und Dokumentendrucker zuordnen. Am Arbeitsplatz oben rechts den Packplatz wählen.
5. **Einstellungen → Frachtkosten:** die Beispielpreise durch eure Vertragspreise ersetzen – davon hängen Preisvergleich und automatische Frachtführerwahl ab.

Optional: Benutzer anlegen (Rollen *Versand*, *Nur lesen*, *Administrator*), automatischen Tagesabschluss je Konto (Uhrzeit), E-Mail-Versandavis, Waage, Hotfolder, API-Schlüssel für das ERP.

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

Die Tests laufen gegen nachgebaute DHL- und GLS-Schnittstellen und prüfen u. a. den Aufbau der Anfragen (Abrechnungsnummer, Ländercodes, Services, Zoll, Druckformate), die Auswertung der Antworten und Fehler, Storno, Tagesabschluss, Rechte, CSRF-Schutz und dass im Kommunikationslog keine Zugangsdaten landen.

## Stand und Grenzen

- Die Anbindungen sind nach den veröffentlichten Spezifikationen gebaut (DHL Parcel DE Shipping v2, GLS ShipIT REST) und gegen nachgebaute Schnittstellen getestet – **noch nicht gegen die echten Testsysteme**. Erster Schritt im Betrieb: Konten auf *Testumgebung* stellen und Testsendungen machen; Abweichungen zeigt das Kommunikationsprotokoll mit vollständiger Anfrage und Antwort.
- GLS: Gefahrgut-/LQ-Services, Express-Zeitfenster und Incoterms hängen vom GLS-Vertrag ab; die JSON-Struktur für Gefahrgut bitte mit GLS abstimmen.
- DHL Retoure als eigenständiges Retourenlabel (Retouren-API), Internetmarke und das Abholen von Sendungsstatus (Tracking-Ereignisse) sind noch nicht eingebaut – Sendungsverfolgung läuft über Links.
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
  carriers/          Frachtführer-Module (dhl/, gls/, Registry, Simulation, Vorlage)
  services/          Sendungen, Druck, Tagesabschluss, Verladung, Frachtkosten, Import/Hotfolder, Statistik, E-Mail, Zeitsteuerung
  docs/              PDF-Erzeugung, ZPL-Hilfen, Listen, Muster-Etiketten
public/              Browser-Oberfläche (ES-Module, kein Build)
shared/              Code für Browser und Server (Länder, Adressen, Code 128, CSV)
agent/               Druckagent für Packplätze (+ Windows-Rohdruck per PowerShell)
deploy/              systemd-Dienst
docs/                Dokumentation
test/                Tests (node --test)
```
