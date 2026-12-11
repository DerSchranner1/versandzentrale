# Änderungen

Neue Versionen kommen als Pull Request auf GitHub (Branch → PR → Merge nach `main`); jede PR erhöht die Version in `package.json` und trägt hier ein, was sich ändert. Installierte Version: unten links in der Oberfläche bzw. *Einstellungen → System*. Aktualisieren: [UPGRADE.md](docs/UPGRADE.md).

Versionsschema: `Haupt.Funktion.Korrektur` – Korrektur (0.2.**1**) = Fehlerbehebung, Funktion (0.**3**.0) = neue Funktionen, beides ohne Handarbeit beim Upgrade (Datenbank passt sich beim Start an).

## 0.2.3 – 11.12.2026

**Behoben**
- Bestätigungsdialoge wirkten nicht: Ein Klick auf den Bestätigen-Knopf zählte als „Abbrechen“. Betroffen waren u. a. Tagesabschluss („Abschließen“), Sendung stornieren, Ladung abschließen und Löschen.
- Tagesabschluss: Der Knopf zeigt „Läuft …“, solange abgeschlossen und übertragen wird, und Fehler erscheinen als Meldung statt still zu scheitern.

## 0.2.2 – 11.12.2026

**Behoben**
- DPD GeoRouting robuster: Servicecodes werden nur über die Ziffern verglichen (Trennzeichen egal), Sicherheitsnetz ohne Index, Fehlermeldung nennt die Anzahl Routen zur PLZ
- „Route testen“ zeigt, welche Programmversion geantwortet hat (Version, Git-Stand beim Start) und warnt, wenn nach `git pull` noch nicht neu gestartet wurde; ebenso *Einstellungen → System*
- API-Antworten werden vom Browser nicht mehr zwischengespeichert

## 0.2.1 – 11.12.2026

**Behoben**
- ZPL-Vorschau (z. B. GLS-Etikett): DataMatrix-Codes werden echt gezeichnet statt als schraffierte Platzhalter; Einstellungsblöcke ohne Inhalt (`^XA^CI28^XZ`) ergeben keine zweite leere Seite mehr; gespeicherte Formate (`^DF`/`^XF` mit `^FN`-Feldern) werden aufgelöst; Bitmap-Schriften A–H in richtiger Größe; ohne `^LL` wird auf die Etikettenhöhe gekürzt.

## 0.2.0 – 11.12.2026

**Neu**
- KI-Zugang über MCP: eigene Zugänge mit Token und Rechten (lesen, versenden, stornieren, Aufträge, Diagnose), Mandant, IP-Freigabe, Ablaufdatum; Anleitung zur Erreichbarkeit (*Einstellungen → KI-Zugang*, [KI-MCP.md](docs/KI-MCP.md))
- DPD-Routendatenbank im GeoRouting-Format der DPDgroup (Datei vom DPD-Verteiler), automatische tägliche Aktualisierung, „Route testen“ zur Fehlersuche (*Offline & EDI*)
- Geführte Einrichtung (*Einstellungen → Einrichtung*) mit Status je Schritt und Assistent für API-Schlüssel
- Hilfe & Doku in der Oberfläche (API-Doku, Auftragsübernahme mit Standard-Mapping, Upgrade, KI-Zugang), drucken als PDF
- Auftragsabruf beim Scannen: Versandmaske fragt das ERP live (HTTP oder SQL), wenn zur Referenz kein Auftrag da ist
- Offline-Konten: Nummernkreis, Datenübertragung (EDI) und SFTP-Test direkt im Frachtführer-Konto
- Pflichtfelder bei Frachtführer-Konten je Modus markiert und geprüft
- DPD-Simulationskonto und ZPL-Testdrucker (Datei, A6) ab Werk; Etiketten standardmäßig A6
- Status von Druckern und Konten bleibt gespeichert (grün nach erfolgreichem Test oder echtem Druck/Versand)
- Versandmaske: Knöpfe für die Adressart abschaltbar, Packstation/Filiale/PaketShop werden erkannt
- `npm run reset-admin`, Windows-Start (`start-windows.cmd`) mit Ausweichport, Upgrade-Hilfe unter *System*
- Versionsnummer zentral (Oberfläche, *System*, `/health`, Startmeldung)

**Behoben**
- DPD GeoRouting: Route wurde nicht gefunden – PLZ wurde bei gesetztem Länderkennzeichen „FlagPostCodeNo“ verworfen; 4-stellige Servicecodes (0101); Routen der eigenen Geschäftseinheit haben Vorrang; kurze Depotnummer in MPSEXPDATA
- DPD-Routendatenbank: Dateien im ZIP werden nach Inhalt erkannt (auch „customerfile“)

## 0.1.0 – 09.12.2026

Erste Version: Versandmaske, DHL, GLS und DPD (online/offline), Druck über Druckagent (ZPL/PDF), Tagesabschluss, Verladekontrolle, Sendungsstatus und Zustellnachweis (POD), Frachtkosten-Controlling mit Preislisten, Labeldruck-Schnittstellen (REST, CSV, Hotfolder, Datenbank), SFTP-Übertragung mit Warnungen, Statistik, handytaugliche Oberfläche.
