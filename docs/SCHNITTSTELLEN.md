# Schnittstellen zum Labeldruck

Fremdsysteme (ERP, WMS, Shop) können Sendungen und Aufträge auf fünf Wegen an versandzentrale geben. Alle laufen durch dieselbe Prüfung wie die Versandmaske, nutzen die Preis- und Frachtführerwahl und landen in Sendungsliste, Tagesabschluss und Statistik (Quelle *api*, *hotfolder*, *datenbank*).

| Weg | Geeignet für | Einrichtung |
|---|---|---|
| REST-API JSON | Systeme, die HTTP sprechen | API-Schlüssel unter *Einstellungen → Schnittstellen* |
| Label-API (ZPL/PDF/CSV) | Systeme, die das Etikett selbst drucken oder nur CSV können | wie REST |
| Hotfolder | Systeme, die Dateien ablegen können | *Schnittstellen → Labeldruck-Schnittstellen → Hotfolder* |
| Datenbank-Tabelle | ERP/WMS mit eigener Datenbank, ohne HTTP | *Schnittstellen → Labeldruck-Schnittstellen → Datenbank* |
| Auftragsabruf beim Scannen | Versandmaske soll den Auftrag erst beim Scan live im ERP holen (HTTP oder SQL) | *Schnittstellen → Labeldruck-Schnittstellen → Auftragsabruf* |

Für die **Versandmaske (Referenz scannen)** und das **Standard-Mapping zum Weitergeben an Kunden** siehe [AUFTRAGSUEBERNAHME.md](AUFTRAGSUEBERNAHME.md).

## CSV-Spalten

Stapeldruck, Auftragsimport, Hotfolder, Label-API (CSV) und Datenbank-Schnittstelle verstehen dieselben Spalten. Die vollständige Liste mit Bedeutung, Beispielen und allen erkannten Schreibweisen steht in der Oberfläche unter *Stapeldruck → Aufbau der Datei* (dort auch Produktcodes und Service-Codes je Frachtführer, Beispiele zum Laden und eine Vorlage zum Herunterladen); im Code in `shared/csv-columns.js`. Kurzfassung:

- Pflicht: `Name`, `PLZ`, `Ort`, `Gewicht` und – bei Hausadresse – `Strasse` (Hausnummer darf darin stehen)
- `Frachtfuehrer` (dhl, gls, dpd) und `Produkt`; ohne Frachtführer wählt versandzentrale den günstigsten nach Preisliste
- `Adresstyp` im Klartext (Adresse, Packstation, Postfiliale, PaketShop) oder automatisch aus `Packstation`/`Postfiliale`/`PaketShop`
- `Nachnahme` und `Versicherung` als Betrag setzen den passenden Service; weitere Services als Spalte `service:<Code>` („ja“/„x“/„1“ = an)
- `Versanddatum` als JJJJ-MM-TT oder TT.MM.JJJJ; Spaltennamen sind unabhängig von Groß-/Kleinschreibung, Leerzeichen, `_`, `.` und `-`

## Label-API

```bash
# Sendung anlegen, Etikett als ZPL zurück (203 oder 300 dpi); Sendungsnummern im Header X-Tracking-Numbers
curl -X POST "https://versand.firma.local/api/v1/labels?format=zpl&dpi=203" -H "X-API-Key: vz_…" \
  -H "Content-Type: application/json" -d @sendung.json -o etikett.zpl

# Etikett als PDF (bei einem Dokument roh, sonst JSON mit Base64)
curl -X POST "https://versand.firma.local/api/v1/labels?format=pdf" …

# JSON mit allen Dokumenten als Base64 (Standard)
curl -X POST "https://versand.firma.local/api/v1/labels" …

# CSV rein (Kopfzeile, ; oder , getrennt), Ergebnis-CSV raus: Zeile;Referenz;Status;Sendungsnummern;Sendung;Fehler
curl -X POST "https://versand.firma.local/api/v1/labels/csv?print=true&stationId=1" -H "X-API-Key: vz_…" \
  -H "Content-Type: text/csv" --data-binary @auftraege.csv
```

`print=true` druckt zusätzlich am Packplatz des API-Schlüssels. Ist der Frachtführer nicht erreichbar und der Notbetrieb aktiv, antwortet `/labels?format=zpl|pdf` mit 202 – das Etikett kommt später (`GET /api/v1/shipments/{id}`).

## Hotfolder

Beliebig viele Hotfolder, je mit eigenem Verzeichnis, Mandant, Packplatz/Drucker, Zeichensatz (UTF-8 oder Windows-ANSI) und Intervall.

```
<verzeichnis>/in      hier legt das ERP CSV- oder JSON-Dateien ab
<verzeichnis>/out     <datei>.result.csv / .result.json, optional Etiketten <datei>_<referenz>_<n>.pdf|zpl
<verzeichnis>/done    verarbeitete Originale
<verzeichnis>/error   Dateien, die nicht gelesen werden konnten (+ .fehler.txt)
```

Dateien werden erst verarbeitet, wenn sie 2 Sekunden nicht mehr geändert wurden. Spaltennamen siehe [API.md](API.md#hotfolder); abweichende Namen lassen sich je Hotfolder fest zuordnen.

## Datenbank-Schnittstelle

Das ERP schreibt Versandaufträge in eine Tabelle, versandzentrale holt sie ab:

1. Zeilen mit `status = 'NEU'` lesen (Anzahl je Lauf einstellbar),
2. jede Zeile auf `IN_ARBEIT` setzen – nur wenn sie noch `NEU` ist (so greifen mehrere Server nie doppelt zu),
3. Sendung anlegen und Etikett am Packplatz drucken (oder nur als Auftrag übernehmen),
4. zurückschreiben: `ERLEDIGT` mit Sendungsnummer(n), Sendungs-ID, Frachtkosten, Zeitpunkt (optional Frachtführer, Produkt, Etikett als Base64) – oder `FEHLER` mit Fehlertext.

Statuswerte, Tabellen- und Spaltennamen sind frei einstellbar; statt der Tabelle kann eine eigene `SELECT`-Abfrage (z. B. auf eine View) verwendet werden. Spalten werden wie beim CSV-Import über den Namen erkannt (`name1`, `strasse`, `plz`, `ort`, `land`, `gewicht`, `anzahl`, `frachtfuehrer`, `produkt`, `nachnahme`, `services` …) oder fest zugeordnet.

**Datenbanken:** SQLite (eingebaut), PostgreSQL, MySQL/MariaDB, Microsoft SQL Server. Für die drei letzten einmalig im Programmordner den Treiber installieren und den Dienst neu starten:

```bash
npm install mssql      # SQL Server
npm install pg         # PostgreSQL
npm install mysql2     # MySQL / MariaDB
```

Eine passende `CREATE TABLE`-Vorlage für jede Datenbank zeigt der Dialog („Vorlage für die Auftragstabelle“) bzw. `GET /api/v1/admin/interfaces/template?driver=mssql`. Für den Zugriff reicht ein Datenbankbenutzer mit `SELECT` und `UPDATE` auf diese Tabelle. Das Passwort wird verschlüsselt gespeichert. Jeder Lauf und jede Zeile steht im Protokoll der Schnittstelle.
