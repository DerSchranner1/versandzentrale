# Frachtkosten: Preislisten pflegen

Unter **Frachtkosten → Preislisten** (nur Administratoren) stehen die Preise, mit denen versandzentrale jede Sendung bewertet. Daraus kommen die Kosten in Sendungsliste und Statistik, der Preisvergleich in der Versandmaske, die automatische Wahl des günstigsten Frachtführers, die Rechnungsprüfung und das Einsparpotenzial.

Nach der Installation gibt es je Produkt eine Liste „Beispielpreise“. Die eigenen, verhandelten Preise legt man als eigene Liste an – am besten **je Konto** (Kundennummer beim Frachtführer) und **mit Gültigkeit**. Die Beispielpreise können als Rückfall stehen bleiben oder gelöscht werden.

## Welche Liste gilt?

Für eine Sendung wird die Liste gesucht, die aktiv ist, zu Frachtführer und Produkt passt und am **Versanddatum** gilt. Gibt es mehrere, gewinnt

1. die Liste genau dieses Kontos vor der eines Mandanten vor der allgemeinen,
2. bei Gleichstand die Liste mit dem späteren „gültig ab“.

So kann die Preisrunde 2027 schon im Dezember angelegt werden („geplant“) und gilt automatisch ab dem 1. Januar. Die Übersicht warnt, wenn ein Produkt eines aktiven Kontos heute keine gültige Liste hat.

## Aufbau einer Liste

**Zonen** – Name, Länder (ISO-Codes, `*` = alle übrigen) und optional PLZ (Präfixe oder Bereiche gleicher Länge, z. B. `01-19 80 26465-26486`). Die **erste passende Zone** gilt; speziellere Zonen wie Inseln gehören nach oben.

**Preise je Packstück** – Gewichtsstaffel je Zone („bis kg“). Optional *Aufpreis je kg*: zusätzlich je angefangenem kg über der vorigen Stufe, z. B. Stufe bis 31,5 kg mit 9,90 € + 0,40 €/kg, vorige Stufe bis 10 kg → ein 12,3-kg-Paket kostet 9,90 + 3 × 0,40 = 11,10 €. Eine leere Zelle heißt: in dieser Zone/Gewicht nicht möglich.

**Abrechnungsgewicht** – höchster Wert aus tatsächlichem Gewicht, Volumengewicht (L × B × H in cm ÷ Divisor, z. B. 5000) und Mindestgewicht, danach aufgerundet (0,1 / 0,5 / 1 kg).

**Zuschläge und Services** – beliebig viele Regeln, von oben nach unten addiert. Jede Regel hat

| Feld | Bedeutung |
|---|---|
| Bedingung | immer · bei Service · in Zone(n) · in Land/Ländern · bei PLZ · Empfängerart (Packstation, Filiale, PaketShop) · Gurtmaß über … cm · längste Seite über … cm · Packstück schwerer als … kg · im Zeitraum (MM-TT bis MM-TT) |
| Berechnung | € je Sendung · € je Packstück · € je kg (Abrechnungsgewicht) · % der Fracht · % vom Wert (Nachnahmebetrag bzw. Versicherungswert) |
| min./max. | Unter- und Obergrenze des Betrags, z. B. Nachnahme 1 % vom Wert, mindestens 1 € |
| nur bei Wert über/bis | bei Services mit Betrag: Staffeln, z. B. Versicherung bis 2.500 € = 6 €, darüber 18 € |
| nur Länder | Regel nur in diesen Ländern, z. B. Maut nur DE |
| mit Kraftstoffzuschlag | ob auf diesen Betrag der Kraftstoffzuschlag gerechnet wird |

Negative Beträge sind erlaubt (Rabatt, z. B. für Zustellung in den PaketShop). Bedingungen zu Gurtmaß, Länge und Packstückgewicht gelten je Packstück.

**Mindestpreis je Sendung** – wird nach den Zuschlägen aufgefüllt. **Kraftstoffzuschlag** – Monatswerte je Frachtführer in der Übersicht; ohne Monatswert gilt der Wert der Liste.

**Probe rechnen** – unten im Editor: Land, PLZ, Datum, Packstücke mit Maßen, Empfängerart und Services eingeben, die Aufschlüsselung erscheint sofort – auch für ungespeicherte Änderungen.

## Preise aus Excel übernehmen

Im Editor *Aus Excel einfügen*: in Excel den Bereich mit Kopfzeile markieren, kopieren, einfügen. Erwartet wird

```
bis kg	DE	Zone 1	Zone 2	Zone 1 je kg
2	4,10	9,90	12,50
5	4,60	11,20	14,90
31,5	9,90	19,00	24,00	0,45
```

Trennzeichen Tab (aus Excel) oder Semikolon, Dezimalkomma oder -punkt, Tausenderpunkte und „€“ werden ignoriert. Spalten „… je kg“ sind Aufpreise je kg. Unbekannte Zonen werden angelegt; die Länder trägt man danach ein. *Als Tabelle kopieren* geht den umgekehrten Weg.

## Neue Preisrunde

*Kopieren / neue Preisrunde*: Kopie mit neuem Namen und „gültig ab“, optional alle Preise um x % ändern (Prozent-Zuschläge bleiben) und die bisherige Liste zum Vortag beenden.

## Kosten neu berechnen

Werden Vertragspreise nachträglich eingetragen oder korrigiert, rechnet *Frachtkosten neu berechnen* die Kosten bereits erzeugter Sendungen eines Zeitraums mit den jetzt gültigen Listen neu – erst als Vorschau mit Differenz, dann auf Knopfdruck. Bereits importierte Rechnungen bei Bedarf neu einlesen.

## Sichern und übertragen

*Exportieren* liefert alle (oder eine) Liste als JSON, *Importieren* liest sie wieder ein – z. B. von der Test- in die Produktivinstallation. Konto- und Mandantenbezug werden beim Import entfernt und sind neu zu setzen. Jede Änderung steht mit Benutzer im Audit-Protokoll.
