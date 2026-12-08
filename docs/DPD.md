# DPD

Jedes DPD-Konto hat den Schalter **Anbindung**: *online* oder *offline*. Beide können parallel laufen (z. B. ein Offline-Konto für das Tagesgeschäft und ein Online-Konto für Express).

## Online – DPD Web Services

- LoginService 2.0 (`getAuth`) holt ein Token; es wird bis kurz vor Ablauf wiederverwendet und bei einem abgelaufenen Token automatisch erneuert.
- ShipmentService 4.4 (`storeOrders`) legt die Sendung an und liefert das Etikett (A6, PDF oder ZPL – je nach Drucker des Packplatzes).
- Produkte: Classic, Home (Classic + Predict), Express 8:30/10:00/12:00/18:00, International Express. Paketshop-Zustellung über den Adresstyp *PaketShop* (Pickup-ID).
- Gewicht wird in 10-g-Einheiten übertragen, Höherversicherung in Cent.
- **Nachnahme** nimmt der ShipmentService 4.4 nicht mehr an – dafür die Offline-Anbindung nutzen.
- DPD hat keine Storno-Schnittstelle: ein nicht übergebenes Paket wird nicht berechnet.
- Zugang: DELIS-ID und Passwort. Für das Testsystem (`public-ws-stage.dpd.com`) gibt es Zugangsdaten über esolutions.dpd.com; *Testumgebung* im Konto wählt das Testsystem, *Produktiv* `public-ws.dpd.com`. Eine abweichende URL kann im Konto eingetragen werden.

## Offline – eigene Etiketten und MPSEXPDATA

Damit druckt versandzentrale die DPD-Paketscheine selbst – auch wenn keine Verbindung zu DPD besteht – und schickt die Sendungsdaten beim Tagesabschluss als Datei an das Depot.

**Was man von DPD braucht**

1. **Routendatenbank** (GeoRouting, Datei `GeoRouteDB_R<Datum>.zip` bzw. die Tabellen `ROUTES`, `SERVICE`, `COUNTRY`, `DEPOTS`). Einspielen unter *Einstellungen → Offline & EDI*. Sie hat ein Ablaufdatum – danach warnt die Versandmaske, bitte die neue Version einspielen.
2. **Paketnummernkreis** vom Depot: unter *Offline & EDI → Nummernkreise* mit Art „DPD Paketnummern“, Präfix = Depotnummer (4-stellig) und 10-stelliger laufender Nummer. versandzentrale warnt, wenn der Kreis knapp wird.
3. **Versanddepot, Kundennummer, DELIS-ID** im Konto, Servicecodes laut Vertrag (Vorgaben: Classic 101, Home/Predict 327, Kleinpaket 136, Kleinpaket Home 328, Classic + Nachnahme 109).
4. **Übertragungsweg** für die Sendungsdaten (meist SFTP zum Depot): im Konto *Verzeichnis* (z. B. Ausgangsordner eines FTP-Clients) oder *Befehl*, etwa
   `winscp.com /command "open sftp://user@host/" "put {file}" "put {sem}" "exit"`.
   `{file}` ist die Datendatei, `{sem}` die leere Semaphor-Datei `<name>.sem`, die DPD als „Datei vollständig“ erwartet.
5. **Etikettenzertifizierung:** DPD verlangt vor dem Echtbetrieb Testetiketten zur Freigabe. Im Modus *Simulation* oder *Testumgebung* tragen die Etiketten „TESTETIKETT“; erst im Modus *Produktiv* entfällt der Hinweis. Das DPD-Logo als ZPL-Grafik (`^GFA…`) kann im Konto hinterlegt werden.

**Etikett (A6)**

Absender- und Depotblock, Aztec-Code (Inhalt nach ISO/IEC 15434), Empfänger, Referenzen, Paket x/y und Gewicht, Routingfeld (Ziel-Depot mit Land, O-Sort, D-Sort, IATA-Kürzel + Gruppierung), Paketnummer 14-stellig mit Prüfzeichen (ISO 7064 MOD 37,36), Servicekennzeichen und -text, Barcode Code 128 (28 Zeichen: Kennung + PLZ 7-stellig + Paketnummer + Service + Land) mit Klartext und eigenem Prüfzeichen. Nullen in Routing- und Barcodefeldern werden durchgestrichen gedruckt. Auf ZPL-Druckern erzeugt der Drucker Barcode und Aztec-Code selbst (`^BC`, `^B0`), im PDF zeichnet versandzentrale beide.

**Tagesabschluss**

Alle offenen Offline-Sendungen des Kontos gehen in eine Datei `MPSEXPDATA_<DELIS-ID>_CUST_<Depot>_D<JJJJMMTT>T<hhmmss>` (ISO-8859-1, Satzarten HEADER, PARCEL, COD, MSG für Predict). Die Datei wird sofort übertragen; klappt das nicht, wiederholt der Server alle 2 Minuten. Unter *Offline & EDI* bzw. im Tagesabschluss lässt sich jede Datei herunterladen und erneut senden.

## Sendungsstatus (POD)

Für die Statusabfrage nutzt versandzentrale den ParcelLifeCycleService. Dafür braucht auch ein Offline-Konto DELIS-ID und Passwort.
