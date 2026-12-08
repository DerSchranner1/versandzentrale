# DHL Paket offline

Ein DHL-Konto hat den Schalter **Anbindung: Online / Offline**.

## Stand

- **Online** (Parcel DE Shipping API v2) ist der Normalbetrieb. Für Ausfälle der DHL-Schnittstelle gibt es den **Notbetrieb** (Konto → „Notbetrieb: bei Ausfall puffern“): Sendungen werden gespeichert und automatisch nachgesendet, das Etikett druckt dann am Packplatz.
- **Offline** (eigene DHL-Etiketten + Datenübertragung) ist vorbereitet: Nummernkreis (*Offline & EDI → Nummernkreise*, Art „DHL Sendungsnummern“, 11 Stellen) und Prüfziffer (Modulo 10, Gewichte 4/9) sind fertig. Solange das Pflichtenheft fehlt, lehnt das Konto Sendungen mit einem klaren Hinweis ab und „Verbindung testen“ zeigt, was fehlt.

## Was für den echten Offline-Betrieb nötig ist

1. **EDI-Pflichtenheft für Eigenprogrammierer** und die **Labelspezifikation** von DHL. Beides liegt im Downloadbereich von developer.dhl.com und wird erst nach Registrierung und Freischaltung durch DHL sichtbar – also beim DHL-Vertrieb bzw. Geschäftskundenservice anfragen.
2. **Nummernkreis** aus dem DHL-Geschäftskundenportal (Vertragsdaten → Nummernkreise).
3. **Labelfreigabe/Zertifizierung** durch DHL: selbst erzeugte Etiketten müssen vor dem Echtbetrieb freigegeben werden.

Sobald die Unterlagen da sind, wird `server/carriers/dhl/offline.js` um Etikettlayout und Datenübertragung ergänzt – Schalter, Nummernkreis, Tagesabschluss-Übertragung (wie bei DPD) und Oberfläche sind bereits vorhanden.
