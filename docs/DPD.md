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

1. **Routendatenbank** (GeoRouting: Tabellen `ROUTES`, `SERVICE`, `COUNTRY`, `DEPOTS` als ZIP). versandzentrale holt sie **automatisch**: Unter *Einstellungen → Offline & EDI* ist „automatisch aktualisieren – täglich um 05:30“ voreingestellt. DPD veröffentlicht die aktuelle Version ohne Zugangsdaten per HTTPS (`https://esolutions.dpd.com/partnerloesungen/rdbdistributionservice.aspx` liefert `{"version":"JJMMTTVV"}`, mit `?version=…` die ZIP-Datei); ist sie neuer als die eingespielte, wird sie geladen und eingelesen. Die alte Version bleibt aktiv, bis die neue vollständig eingelesen ist. Klappt es nicht (z. B. Firewall sperrt HTTPS nach außen), gibt es eine Warnung an der Glocke und per E-Mail; „Jetzt prüfen“ stößt es von Hand an. Die Firewall muss vom Server aus HTTPS (Port 443) zu `esolutions.dpd.com` erlauben. Eine Datei von DPD/Depot lässt sich weiterhin von Hand einspielen. Eine andere Adresse kann über `VZ_DPD_ROUTING_URL` gesetzt werden.
2. **Paketnummernkreis** vom Depot: unter *Offline & EDI → Nummernkreise* mit Art „DPD Paketnummern“, Präfix = Depotnummer (4-stellig) und 10-stelliger laufender Nummer. versandzentrale warnt, wenn der Kreis knapp wird.
3. **Versanddepot, Kundennummer, DELIS-ID** im Konto, Servicecodes laut Vertrag (Vorgaben: Classic 101, Home/Predict 327, Kleinpaket 136, Kleinpaket Home 328, Classic + Nachnahme 109).
4. **Übertragungsweg** für die Sendungsdaten: am besten **SFTP** direkt im Konto (*Datenübertragung → SFTP*): Server, Port, Benutzer, Passwort oder privater Schlüssel und Zielverzeichnis vom Depot eintragen und **SFTP testen**. Der Test läuft vom versandzentrale-Server aus – also durch genau dessen Firewall – und zeigt Schritt für Schritt: Servername (DNS) → Port erreichbar → SSH-Server meldet sich → Verschlüsselung → Fingerabdruck → Anmeldung → Zielverzeichnis, auf Wunsch mit Schreibtest. Den angezeigten **Fingerabdruck** mit den Unterlagen des Depots vergleichen und übernehmen; ohne bestätigten Fingerabdruck wird nicht automatisch hochgeladen (Schutz vor falschem Server). Alternativ *Verzeichnis* (Ausgangsordner eines FTP-Clients) oder *Befehl*, etwa
   `winscp.com /command "open sftp://user@host/" "put {file}" "put {sem}" "exit"`.
   In jedem Fall folgt der Datendatei die leere Semaphor-Datei `<name>.sem`, die DPD als „Datei vollständig“ erwartet.
5. **Etikettenzertifizierung:** DPD verlangt vor dem Echtbetrieb Testetiketten zur Freigabe. Im Modus *Simulation* oder *Testumgebung* tragen die Etiketten „TESTETIKETT“; erst im Modus *Produktiv* entfällt der Hinweis. Das DPD-Logo als ZPL-Grafik (`^GFA…`) kann im Konto hinterlegt werden.

**Etikett (A6)**

Absender- und Depotblock, Aztec-Code (Inhalt nach ISO/IEC 15434), Empfänger, Referenzen, Paket x/y und Gewicht, Routingfeld (Ziel-Depot mit Land, O-Sort, D-Sort, IATA-Kürzel + Gruppierung), Paketnummer 14-stellig mit Prüfzeichen (ISO 7064 MOD 37,36), Servicekennzeichen und -text, Barcode Code 128 (28 Zeichen: Kennung + PLZ 7-stellig + Paketnummer + Service + Land) mit Klartext und eigenem Prüfzeichen. Nullen in Routing- und Barcodefeldern werden durchgestrichen gedruckt. Auf ZPL-Druckern erzeugt der Drucker Barcode und Aztec-Code selbst (`^BC`, `^B0`), im PDF zeichnet versandzentrale beide.

**Tagesabschluss**

Alle offenen Offline-Sendungen des Kontos gehen in eine Datei `MPSEXPDATA_<DELIS-ID>_CUST_<Depot>_D<JJJJMMTT>T<hhmmss>` (ISO-8859-1, Satzarten HEADER, PARCEL, COD, MSG für Predict). Die Datei wird sofort übertragen; klappt das nicht, wiederholt der Server mit wachsendem Abstand (2, 4, 8 … höchstens 60 Minuten, bis zu 10 Versuche). Gleichzeitig erscheint eine **Warnung** an der Glocke oben rechts, im Tagesabschluss und unter *Offline & EDI* und – wenn unter *Einstellungen → Warnungen per E-Mail* Empfänger stehen – eine E-Mail. Werden die Zugangsdaten am Konto korrigiert, werden fehlgeschlagene Dateien sofort neu versucht. Jede Datei lässt sich außerdem herunterladen und von Hand erneut senden.

**Warnungen** gibt es auch, wenn der Paketnummernkreis die Warnschwelle unterschreitet (Stand direkt im DPD-Konto sichtbar) und wenn die Routendatenbank in 14 Tagen abläuft oder abgelaufen ist.

**SFTP-Technik:** versandzentrale bringt einen eigenen SSH-2/SFTP-Client mit (keine Zusatzpakete): Schlüsseltausch curve25519, ECDH, Diffie-Hellman Gruppe 14/16; Host-Schlüssel Ed25519, ECDSA, RSA; AES-GCM bzw. AES-CTR mit HMAC-SHA2; Anmeldung mit Passwort, keyboard-interactive oder Schlüssel (Ed25519/RSA/ECDSA, PEM oder OpenSSH ohne Passphrase); Schutz gegen die Terrapin-Lücke (strikter Schlüsseltausch).

## Sendungsstatus (POD)

Für die Statusabfrage nutzt versandzentrale den ParcelLifeCycleService. Dafür braucht auch ein Offline-Konto DELIS-ID und Passwort.

## Routendatenbank vom DPD-Verteiler (GeoRouting)

Der automatische Abruf (esolutions.dpd.com) liefert ein ZIP mit einer Datei `bu_customerfile_<Version>_B001_…` im **GeoRouting-Format** der DPDgroup (Pflicht seit 2023): Kopf `#FILE;…`, `#VERSION;…`, je Satzart eine Zeile `#DEF:GEOROUTING:<SATZART>;FELD;…;;`, danach Datenzeilen `<SATZART>;wert;…;`.

versandzentrale liest daraus VERSION (Gültigkeit, Barcode-ID), COUNTRY, SOCODE (Servicecodes = „Servicecode“ im Konto), CUSTOMERROUTE (D-Depot, D-Sort, S-Sort nach Priorität), CUSTOMERR3OSORT (O-Sort je Routingort D/B/C), DEPOTS, BUSINESSUNIT und NETWORK; andere Satzarten werden übersprungen. Ermittelt wird die Route wie in der Spezifikation: gültige Version zum Versanddatum → Land → PLZ → Service → Zielroute mit höchster Priorität → O-Sort. Die alte BIC7-Datenbank (Einzeldateien ROUTES, SERVICE, COUNTRY, DEPOTS oder eine Datei mit `#Filename:`-Abschnitten) wird weiterhin erkannt.

Von Hand einspielen: am besten das ZIP von DPD hochladen (Grenze 64 MB je Upload).
