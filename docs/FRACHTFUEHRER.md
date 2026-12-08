# Weitere Frachtführer anbinden

Ein Frachtführer ist ein Modul unter `server/carriers/<id>/index.js`, das ein Objekt mit Metadaten und Operationen exportiert. Die Oberfläche (Versandmaske, Admin, Statistik, Tagesabschluss, Verladung) arbeitet nur mit diesen Metadaten – für einen neuen Frachtführer muss an der Oberfläche nichts geändert werden.

## Ablauf

1. `server/carriers/_vorlage.js` nach `server/carriers/<id>/index.js` kopieren.
2. Produkte, Services und Kontofelder nach der Spezifikation des Frachtführers eintragen.
3. `validate`, `buildRequest`, `createShipment`, `cancelShipment`, `reprint`, `closeDay`, `testConnection` umsetzen.
4. In `server/carriers/index.js` importieren und in `CARRIERS` aufnehmen.
5. Test mit nachgebauter Schnittstelle schreiben (Muster: `test/carriers.test.js`).
6. Optional: Farbe für das Kürzel in `public/css/app.css` (`.car.<id>`) und eine Beispiel-Preistabelle.

Zusätzliche, optionale Operationen:

- `track(ctx, parcels)` → `[{ trackingNumber, status, events: [{ time, code, status, text, location }], deliveredAt, recipient, pod?: { format, data } }]` – für den Sendungsstatus (POD). `status`: `pre-transit`, `transit`, `out-for-delivery`, `delivered`, `exception`, `returned`, `unknown`.
- `localLabels(account)` → `true`, wenn das Konto Etiketten selbst erzeugt (Offline-Betrieb wie DPD). Dann läuft es auch im Simulationsmodus durch das Modul (Testetiketten) statt durch den Simulator.
- `closeDay` darf `transfers: [{ filename, content, semaphore }]` zurückgeben – die Dateien überträgt versandzentrale nach den Einstellungen im Konto (`transferMode`, `transferDirectory`, `transferCommand`) und wiederholt bei Fehlern.
- Offline-Nummern: `nextNumber(accountId, name)` aus `server/services/numbers.js` (Nummernkreise pflegt der Admin unter *Offline & EDI*), Prüfziffern `mod3736` und `mod10`.

Gute Vorlagen: `dhl/` (REST + OAuth), `gls/` (REST), `dpd/` (SOAP online, eigene Etiketten + EDI-Datei offline).

## Schnittstelle des Moduls

```js
export default {
  id: 'ups',                       // Kürzel, klein
  name: 'UPS',                     // Anzeigename
  color: '#351c15',
  products: [{ code, name, maxWeight, zone }],     // zone: domestic | international | europe | all
  services: [{ code, label, type, products, options?, fields?, max?, help? }],
  accountFields: [{ key, label, type, secret?, required?: ['sandbox','production'], default?, options?, group?, help?, pattern? }],
  consigneeTypes: ['address', 'parcelshop'],       // address | locker | postoffice | parcelshop | pobox
  customsFields: null | { exportTypes, shippingConditions },
  productAllowed(code, country) → bool,
  defaultProduct(country) → code,
  trackingUrl(nummer) → url,
  validate(sendung, konto) → { errors: [{field, message}], warnings: [...] },
  async createShipment(ctx, sendung, { labelSpec, validateOnly }) → {
    parcels: [{ trackingNumber, routingCode?, carrierData? }],     // je Packstück, gleiche Reihenfolge
    documents: [{ kind: 'label'|'return_label'|'customs'|'cod', format: 'ZPL'|'PDF'|'PNG', data: Buffer, parcelIndex }],
    returnTrackingNumber?, warnings?: [{message, level}], carrierData?
  },
  async cancelShipment(ctx, sendung) → { ok: true },               // wirft CarrierError bei Fehler
  async reprint(ctx, sendung, { labelSpec }) → { documents },
  async closeDay(ctx, sendungen, { date }) → { ok, results: [{trackingNumber, ok, message}], documents, message },
  async testConnection(ctx) → { ok, message },
};
```

### Die normalisierte Sendung

Alle Module bekommen dieselbe Struktur (Gewichte in kg, Maße in cm, Länder als ISO-3166-Alpha-2):

```js
{
  product, shipDate: 'JJJJ-MM-TT', reference, reference2, costCenter,
  consignee: { type, name1, name2, name3, street, houseNo, addressExtra, postalCode, city, state, country,
               contact, phone, email, customerNo, category, lockerId, postNumber, retailId, parcelShopId },
  shipper: {...}, returnAddress: {...}, coverAddress?: {...},        // Deckadresse = Absender auf dem Etikett
  parcels: [{ weight, length, width, height, reference, content }],
  services: { <code>: true | 'text' | zahl | { feld: wert } },
  customs?: { exportType, invoiceNo, shippingConditions, mrn, postalCharges, currency, items: [{ description, quantity, value, weight, hsCode, origin }] },
  dangerousGoods?: [{ unNumber, description, category, quantity, lq, glsHazNo, parcelIndex }],
}
```

`labelSpec` = `{ type: 'ZPL' | 'PDF', dpi: 203 | 300, size? }` – das Format, das der Etikettendrucker des Packplatzes braucht.

### HTTP und Protokoll

Immer `carrierFetch(ctx, operation, { method, url, headers, json | form })` aus `server/carriers/http.js` verwenden: Timeout, Kommunikationsprotokoll und das Maskieren von Zugangsdaten passieren dort automatisch. Fehler als `CarrierError(meldung, { status, messages })` werfen – die Meldung erscheint so in der Versandmaske.

### Simulationsmodus

Konten im Modus *Simulation* rufen das Modul nicht auf; Sendungsnummern und Muster-Etiketten erzeugt die Registry. Damit lassen sich Abläufe und Schulungen ohne Zugangsdaten durchspielen.

### Frachtführer mit Datei-/EDI-Übertragung

Für Frachtführer ohne Label-API (eigene Etiketten + Datenübertragung per Datei/SFTP) erzeugt `createShipment` das Etikett selbst (siehe `server/docs/sample-label.js` und `pdf.js`/`zpl.js` für ZPL, PDF und Code 128) und vergibt Sendungsnummern aus einem Nummernkreis; `closeDay` erzeugt dann die Übergabedatei. Den Nummernkreis bitte in einer eigenen Tabelle (Migration in `server/db.js`) führen.
