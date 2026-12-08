# REST-API

Basis-URL: `http(s)://<server>/api/v1` · JSON · UTF-8

**Anmeldung für Fremdsysteme:** API-Schlüssel unter *Einstellungen → Schnittstellen* anlegen und mitschicken:

```
X-API-Key: vz_…            oder            Authorization: Bearer vz_…
```

Rechte des Schlüssels: *Versand* (anlegen, stornieren, drucken), *Nur lesen* oder *Administrator*. Ist am Schlüssel ein Mandant hinterlegt, sieht er nur dessen Daten; ist ein Packplatz hinterlegt, wird auf dessen Drucker gedruckt.

Fehler kommen als HTTP-Status ≥ 400 mit `{ "error": "Meldung", "details": { "errors": [{ "field", "message" }], "warnings": [...] } }`. `422` = fachlich abgelehnt (Prüfung oder Frachtführer).

## Sendung anlegen (Black-Box-Betrieb)

`POST /shipments`

```json
{
  "reference": "LS-100045",
  "carrier": "dhl",                 // oder "gls"; ohne Angabe: günstigstes passendes Angebot
  "carrierAccountId": 1,            // optional, sonst erstes aktives Konto des Frachtführers
  "product": "V01PAK",              // optional, sonst Standard je Zielland
  "shipDate": "2026-12-09",         // optional, Standard heute
  "consignee": {
    "type": "address",              // address | locker | postoffice | parcelshop
    "name1": "Max Mustermann", "name2": "", "street": "Hauptstraße", "houseNo": "12",
    "postalCode": "80331", "city": "München", "country": "DE",
    "email": "max@example.com", "phone": "+49 171 1234567"
  },
  "parcels": [{ "weight": 2.4, "length": 30, "width": 20, "height": 10, "count": 1 }],
  "services": { "preferredNeighbour": "Huber", "visualCheckOfAge": "A18" },
  "customs": { "exportType": "COMMERCIAL_GOODS", "invoiceNo": "RE-1", "items": [{ "description": "T-Shirt", "quantity": 2, "value": 19.9, "weight": 0.4, "hsCode": "610910", "origin": "PT" }] },
  "print": true,                    // Etikett drucken (Packplatz des Schlüssels / stationId / printerId)
  "printerId": 3,                   // optional
  "returnLabels": true              // Etiketten als Base64 in der Antwort
}
```

Antwort (gekürzt):

```json
{
  "shipment": { "id": 42, "status": "created", "carrier": "dhl", "product": "V01PAK",
                "trackingNumbers": ["00340434161094042557"], "parcels": [ … ], "cost": 4.9 },
  "print": [{ "jobId": 7, "status": "done" }],
  "labels": [{ "id": 81, "kind": "label", "format": "ZPL", "data": "XlhB…" }],
  "warnings": []
}
```

Packstation: `"consignee": { "type": "locker", "name1": "Erika Muster", "lockerId": "123", "postNumber": "12345678", "postalCode": "53113", "city": "Bonn", "country": "DE" }`
GLS-PaketShop: `"consignee": { "type": "parcelshop", "parcelShopId": "2760012345", "name1": "…", "postalCode": "…", "city": "…", "country": "DE" }`

Die Services je Frachtführer und Produkt liefert `GET /carriers`.

## Weitere Endpunkte

| Methode & Pfad | Zweck |
|---|---|
| `POST /shipments/validate` | Nur prüfen (mit `"remote": true` zusätzlich beim Frachtführer) |
| `GET /shipments?q=&reference=&from=&to=&carrier=&status=&limit=&offset=` | Suchen |
| `GET /shipments/{id}` | Details inkl. Packstücke, Dokumente, Druckaufträge |
| `POST /shipments/{id}/cancel` | Stornieren (nur vor dem Tagesabschluss) |
| `POST /shipments/{id}/reprint` | Nachdruck (`{ "printerId": 3 }` optional) |
| `GET /documents/{id}/content` | Etikett/Dokument (PDF, ZPL, PNG); `?download=1` als Anhang |
| `POST /rates/quote` | Preisvergleich `{ consignee: { country, postalCode }, parcels: [{ weight }], services }` |
| `POST /orders` | Aufträge anlegen/aktualisieren: einzelner Auftrag, `{ "items": [...] }` oder `{ "csv": "…" }` |
| `GET /orders/lookup?reference=` | Auftrag zur Referenz (wie der Scan in der Versandmaske) |
| `GET /dayclose` | offene Sendungen je Konto |
| `POST /dayclose` | Tagesabschluss `{ "accountIds": [1, 2] }` |
| `GET /carriers` | Frachtführer, Produkte, Services |
| `GET /stats?from=&to=` | Kennzahlen |

## Aufträge für die Versandmaske

Das ERP legt Aufträge an, der Packer scannt am Packplatz nur noch den Lieferschein-Barcode (= Referenz):

```bash
curl -X POST https://versand.firma.local/api/v1/orders -H "X-API-Key: vz_…" -H "Content-Type: application/json" \
  -d '{"reference":"LS-100045","consignee":{"name1":"Max Mustermann","street":"Hauptstraße","houseNo":"12","postalCode":"80331","city":"München","country":"DE"},"parcels":[{"weight":2.4}],"expectedWeight":2.4,"carrier":"dhl"}'
```

`expectedWeight` wird mit dem gewogenen Gewicht verglichen (Toleranz unter Einstellungen).

## Hotfolder

CSV/JSON-Dateien in `<hotfolder>/in` ablegen. Je nach Einstellung werden daraus Aufträge oder direkt Sendungen (mit Druck). Ergebnis in `out/<datei>.result.json` und `.result.csv` (Zeile, Referenz, Status, Sendungsnummern, Fehler), Original nach `done/` bzw. `error/`.

CSV-Spalten werden über den Namen erkannt (Groß-/Kleinschreibung egal): `Referenz`, `Referenz2`, `Name`/`Firma`, `Name2`, `Name3`, `Strasse`, `Hausnummer`, `Adresszusatz`, `PLZ`, `Ort`, `Land`, `Bundesland`, `E-Mail`, `Telefon`, `Ansprechpartner`, `Kundennummer`, `Packstation`, `Postnummer`, `Filiale`, `Paketshop`, `Gewicht`, `Anzahl`, `Laenge`, `Breite`, `Hoehe`, `Inhalt`, `Frachtfuehrer`, `Konto`, `Produkt`, `Versanddatum`, `Nachnahme`, `Versicherung`, `Sollgewicht`, `Services` (JSON) und `service:<code>` (z. B. `service:preferredNeighbour`). Trennzeichen `;`, `,` oder Tab.
