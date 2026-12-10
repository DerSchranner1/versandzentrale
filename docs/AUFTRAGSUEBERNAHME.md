# Auftragsübernahme für die Versandmaske („Referenz scannen“)

Am Packplatz scannt der Mitarbeiter den Lieferschein bzw. die Auftragsnummer ins Feld **Scan** (F3). versandzentrale füllt dann Empfänger, Gewicht, Frachtführer und Services aus dem Auftrag – der Mitarbeiter prüft nur noch, wiegt und drückt **F9** (Versenden).

Damit das klappt, muss der Auftrag zur Referenz bekannt sein. Dafür gibt es vier Wege – das Datenformat ist bei allen gleich (**Standard-Mapping** unten), der Kunde/ERP-Partner muss also nur eine Feldliste umsetzen.

| Weg | Wann | Wer liefert | Einrichtung in versandzentrale |
|---|---|---|---|
| **A · Aufträge vorab schicken (REST)** | ERP kann HTTP senden | ERP → `POST /api/v1/orders` | *Einstellungen → Schnittstellen → API-Schlüssel* |
| **B · Auftragsdatei ablegen (Hotfolder)** | ERP kann nur Dateien schreiben | ERP legt CSV/JSON in einen Ordner | *Schnittstellen → Hotfolder*, Modus „Aufträge für die Versandmaske“ |
| **C · Datenbank-Tabelle** | ERP schreibt in eine Tabelle | ERP füllt `vz_versandauftraege` | *Schnittstellen → Datenbank*, Modus „Aufträge“ |
| **D · Abruf beim Scannen (live)** | Daten sollen erst beim Scan geholt werden, immer aktuell | versandzentrale fragt das ERP | *Schnittstellen → Auftragsabruf beim Scannen* |

Reihenfolge beim Scan: 1. bereits übernommener Auftrag (A–C), 2. Auftragsabruf (D), alle aktiven Abrufe nacheinander, der erste Treffer zählt. Ein abgerufener Auftrag wird gespeichert (Quelle *abruf*) und erscheint unter *Aufträge*. Wurde zur Referenz schon versendet, zeigt die Maske einen Hinweis mit Link auf die Sendung.

## Standard-Mapping (Feldliste für Kunden)

Diese Tabelle kann so an Kunden bzw. ERP-Dienstleister weitergegeben werden. Gilt für CSV-Spalten, JSON-Felder (flach) und Datenbankspalten gleichermaßen.

- **Spalte** = empfohlener Name. Groß-/Kleinschreibung, Leerzeichen, `_`, `.` und `-` sind egal; viele andere Schreibweisen werden zusätzlich erkannt (`Firma`, `Postleitzahl`, `zip` …), die vollständige Liste steht in der Oberfläche unter *Stapeldruck → Aufbau der Datei*.
- **Feld** = Name im JSON-Format der API (verschachtelt: `consignee.name1` → `{ "consignee": { "name1": … } }`). Flache JSON-Objekte mit den Spaltennamen gehen auch.
- Heißen die Felder im ERP ganz anders, wird das in versandzentrale an der Schnittstelle unter **Zuordnung** eingetragen – der Kunde muss dann nichts umbenennen.
- Zahlen mit Komma oder Punkt; PLZ immer als Text (führende Null!); Datum `JJJJ-MM-TT` oder `TT.MM.JJJJ`; Zeichensatz UTF-8 (Hotfolder auch Windows-1252 einstellbar).

| Spalte | Feld (JSON) | Pflicht | Beispiel | Bedeutung |
|---|---|---|---|---|
| **Sendung** | | | | |
| `Referenz` | `reference` |  | `LS-1001` | Referenz – Lieferschein- oder Auftragsnummer; steht auf dem Etikett und dient zum Wiederfinden |
| `Referenz2` | `reference2` |  | `Kd 4711` | Referenz 2 – zweite Referenz, z. B. Kundenbestellnummer |
| `Versanddatum` | `shipDate` |  | `2026-12-10` | Versanddatum – leer = heute; JJJJ-MM-TT oder TT.MM.JJJJ |
| **Empfänger** | | | | |
| `Name` | `consignee.name1` | ja | `Musterfirma GmbH` | Name / Firma |
| `Name2` | `consignee.name2` |  | `z. Hd. Frau Huber` | Name 2 |
| `Name3` | `consignee.name3` |  | `Wareneingang` | Name 3 / Abteilung |
| `Strasse` | `consignee.street` | bei Hausadresse | `Lindenweg` | Straße – Hausnummer darf auch mit in der Straße stehen („Lindenweg 4“) |
| `Hausnummer` | `consignee.houseNo` |  | `4a` | Hausnummer |
| `Adresszusatz` | `consignee.addressExtra` |  | `Hinterhaus` | Adresszusatz |
| `PLZ` | `consignee.postalCode` | ja | `10115` | PLZ – als Text speichern, damit führende Nullen bleiben (01067) |
| `Ort` | `consignee.city` | ja | `Berlin` | Ort |
| `Land` | `consignee.country` |  | `DE` | Land – ISO-Code (DE, AT, CH …); leer = DE |
| `Bundesland` | `consignee.state` |  |  | Bundesland/Provinz – nur für Länder, die es verlangen (z. B. US, CA) |
| `Email` | `consignee.email` |  | `kunde@example.org` | E-Mail – für Zustellbenachrichtigung (Predict, FlexDelivery) und Versandavis |
| `Telefon` | `consignee.phone` |  | `+49 30 123456` | Telefon |
| `Ansprechpartner` | `consignee.contact` |  | `Anna Huber` | Ansprechpartner |
| `Kundennummer` | `consignee.customerNo` |  | `10023` | Kundennummer |
| `Adresstyp` | `consignee.type` |  | `Packstation` | Adresstyp – Adresse, Packstation, Postfiliale oder PaketShop; leer = Adresse (bzw. automatisch, wenn Packstation/Filiale/PaketShop gefüllt ist) |
| `Packstation` | `consignee.lockerId` |  | `123` | Packstation – Nummer der DHL-Packstation |
| `Postnummer` | `consignee.postNumber` |  | `12345678` | Postnummer – DHL-Postnummer für Packstation/Filiale |
| `Filiale` | `consignee.retailId` |  | `502` | Postfiliale – Nummer der DHL-Filiale |
| `Paketshop` | `consignee.parcelShopId` |  | `2760123456` | PaketShop – PaketShop-ID von GLS bzw. DPD |
| **Packstück** | | | | |
| `Gewicht` | `parcels[].weight` | ja | `1,5` | Gewicht (kg) – je Packstück; Komma oder Punkt |
| `Anzahl` | `parcels[].count` |  | `1` | Anzahl Packstücke – gleiche Packstücke einer Sendung; leer = 1 |
| `Laenge` | `parcels[].length` |  | `40` | Länge (cm) |
| `Breite` | `parcels[].width` |  | `30` | Breite (cm) |
| `Hoehe` | `parcels[].height` |  | `20` | Höhe (cm) |
| `Inhalt` | `content` |  | `Ersatzteile` | Inhalt |
| `Sollgewicht` | `expectedWeight` |  |  | Sollgewicht (kg) – für die Gewichtsprüfung beim Verwiegen |
| **Frachtführer & Services** | | | | |
| `Frachtfuehrer` | `carrier` |  | `dhl` | Frachtführer – dhl, gls oder dpd; leer = günstigster nach Preisliste |
| `Konto` | `carrierAccountId` |  |  | Konto – ID des Frachtführer-Kontos, falls es mehrere gibt |
| `Produkt` | `product` |  | `V01PAK` | Produkt – Produktcode (siehe unten); leer = Standardprodukt |
| `Nachnahme` | `cod` |  | `49,90` | Nachnahme (EUR) – Betrag; setzt den Nachnahme-Service des Frachtführers |
| `Versicherung` | `insurance` |  | `1500` | Versicherung (EUR) – Warenwert für Höherversicherung |
| `Services` | `services` |  | `{"preferredNeighbour":"Nr. 3"}` | Services (JSON) – mehrere Services als JSON – einfacher: eigene Spalten „service:Code“ |

| `service:<Code>` | `services.<Code>` | | `service:Wunschnachbar` = `Nr. 3` | einzelner Service je Spalte; „ja“/„x“/„1“ = an, sonst der Wert |

Produkt- und Service-Codes je Frachtführer: Oberfläche *Stapeldruck → Aufbau der Datei* bzw. [FRACHTFUEHRER.md](FRACHTFUEHRER.md).

**Minimal-Datensatz:** `Referenz`, `Name`, `Strasse`, `PLZ`, `Ort`, (`Land`), `Gewicht`. Alles andere ist optional; ohne `Frachtfuehrer` wählt versandzentrale den günstigsten nach Preisliste.

## A · Aufträge vorab per REST schicken

```bash
curl -X POST "https://versand.firma.local/api/v1/orders" \
  -H "X-API-Key: vz_…" -H "Content-Type: application/json" -d '{
  "reference": "LS-100045",
  "consignee": { "name1": "Musterfirma GmbH", "street": "Lindenweg", "houseNo": "4",
                 "postalCode": "10115", "city": "Berlin", "country": "DE", "email": "kunde@example.org" },
  "parcels": [{ "weight": 1.5 }],
  "carrier": "dhl", "product": "V01PAK"
}'
```

- Mehrere auf einmal: `{ "items": [ … ] }` (max. 5000) oder CSV: `{ "csv": "Referenz;Name;…\nLS-1;…" }` bzw. `Content-Type: text/csv`.
- Gleiche Referenz nochmal schicken = Auftrag wird aktualisiert (solange noch nicht versendet).
- Antwort: `{ "created": 1, "updated": 0, "errors": [] }`.
- Der API-Schlüssel braucht die Rolle *Versand*; hängt ein Mandant am Schlüssel, landen die Aufträge dort.

## B · Hotfolder (Datei ablegen)

ERP legt Dateien in `<Ordner>/in` ab (CSV mit Kopfzeile, `;` oder `,`, oder JSON wie bei A). versandzentrale holt sie alle paar Sekunden ab, verschiebt sie nach `done` bzw. `error` und schreibt eine Ergebnisdatei nach `out`.

```csv
Referenz;Name;Strasse;PLZ;Ort;Land;Gewicht;Frachtfuehrer;Email
LS-1001;Musterfirma GmbH;Lindenweg 4;10115;Berlin;DE;1,5;dhl;kunde@example.org
LS-1002;Jonas Weber;;60311;Frankfurt am Main;DE;1,3;dhl;
```

(Zeile 2 ohne Straße geht nur mit Packstation/Filiale/PaketShop – Spalten `Packstation`, `Postnummer` usw.)

## C · Datenbank-Tabelle

Vorlage per Knopf *„Vorlage für die Auftragstabelle (SQL)“* an der Datenbank-Schnittstelle. Das ERP schreibt Zeilen mit `status = 'NEU'`, versandzentrale übernimmt sie als Auftrag und setzt den Status auf `ERLEDIGT` bzw. `FEHLER` (mit Fehlertext).

## D · Auftragsabruf beim Scannen (live)

Findet die Versandmaske keinen Auftrag, fragt versandzentrale das ERP **im Moment des Scans**. Zwei Varianten:

### D1 · HTTP (ERP stellt einen Endpunkt bereit)

In versandzentrale eintragen:

| Feld | Beispiel |
|---|---|
| URL | `https://erp.firma.local/api/versand/{reference}` – `{reference}` wird durch die gescannte Nummer ersetzt (URL-kodiert) |
| Kopfzeile für Anmeldung | `Authorization` mit Präfix `Bearer ` (oder z. B. `X-Api-Key` ohne Präfix) |
| Token / Passwort | wird verschlüsselt gespeichert und nie angezeigt |
| Pfad zu den Daten | leer, oder z. B. `data.order`, wenn das ERP die Daten verschachtelt liefert |
| Zeitlimit | Standard 5 s (der Packplatz wartet so lange) |

**Was das ERP liefern muss (Vertrag für den Kunden):**

- `GET <URL>` mit `Accept: application/json`
- **200** + JSON-Objekt mit den Feldern aus dem Standard-Mapping – flach (`{ "Referenz": "LS-1001", "Name": "…", "PLZ": "…" }`) **oder** im API-Format (`{ "reference": "…", "consignee": { … }, "parcels": [ … ] }`). Ein Array ist auch erlaubt, dann zählt der erste Eintrag.
- **404** (oder leeres Ergebnis) = Auftrag unbekannt → die Maske meldet „Kein Auftrag“, der Mitarbeiter erfasst von Hand.
- Andere Statuscodes, Zeitüberschreitung oder kein JSON = Fehler; er steht im Protokoll der Schnittstelle und unter *Protokoll*.

Beispielantwort:

```json
{
  "Referenz": "LS-100045",
  "Name": "Musterfirma GmbH", "Name2": "z. Hd. Frau Huber",
  "Strasse": "Lindenweg", "Hausnummer": "4", "PLZ": "10115", "Ort": "Berlin", "Land": "DE",
  "Email": "kunde@example.org", "Telefon": "+49 30 123456",
  "Gewicht": "1,5", "Frachtfuehrer": "dhl", "Produkt": "V01PAK"
}
```

### D2 · SQL (direkt auf die ERP-Datenbank bzw. eine View)

Treiber wie bei der Datenbank-Schnittstelle (SQLite eingebaut; PostgreSQL, MySQL/MariaDB, SQL Server nach `npm install pg|mysql2|mssql`). Eine einzelne `SELECT`-Abfrage mit dem Platzhalter `:reference` – er wird als Parameter übergeben (keine SQL-Injection über den Scan möglich):

```sql
SELECT a.belegnr      AS Referenz,
       k.firma        AS Name,
       k.strasse      AS Strasse,
       k.plz          AS PLZ,
       k.ort          AS Ort,
       k.land_iso     AS Land,
       k.email        AS Email,
       a.gewicht_kg   AS Gewicht,
       a.versandart   AS Produkt
FROM auftraege a JOIN kunden k ON k.id = a.kunde_id
WHERE a.belegnr = :reference
```

Am saubersten legt der ERP-Partner dafür eine **View** `v_versandzentrale` mit genau den Spaltennamen des Standard-Mappings an und gibt einem eigenen Datenbankbenutzer nur Leserechte darauf – dann lautet die Abfrage `SELECT * FROM v_versandzentrale WHERE Referenz = :reference`.

### Einrichten und testen

1. *Einstellungen → Schnittstellen → Labeldruck-Schnittstellen → „+ Neu“ → Auftragsabruf beim Scannen*.
2. URL bzw. Abfrage, Anmeldung und ggf. Mandant eintragen, speichern.
3. **„Testen“** mit einer echten Auftragsnummer: zeigt die Rohdaten des ERP und was daraus in der Versandmaske wird. Fehlen Empfängerfelder, unter *Zuordnung* die ERP-Feldnamen eintragen (z. B. *Name / Firma* → `KundeName`).
4. In der Versandmaske eine Auftragsnummer scannen, die noch nicht übernommen ist.

## Checkliste für den Kunden

- [ ] Welcher Weg (A–D)? Bei D: URL bzw. Datenbankzugang (nur Leserechte) und Token
- [ ] Feldliste nach Standard-Mapping umgesetzt, mindestens die Pflichtfelder
- [ ] Referenz = genau das, was auf dem Lieferschein als Barcode steht (keine Präfixe/Leerzeichen)
- [ ] PLZ als Text, Gewicht in kg je Packstück, Land als ISO-Code
- [ ] 3–5 Testaufträge (Hausadresse, Packstation, Ausland, Nachnahme) mit dem Betreiber durchgespielt
