# Upgrade auf eine neue Version

Kurz: **Dienst stoppen → sichern → `git pull` → starten.** Datenbank-Änderungen laufen beim Start automatisch (Migrationen), Einstellungen, Konten, Sendungen und Schlüssel bleiben erhalten.

## 1 · Version prüfen

Die laufende Version steht unten links in der Navigation, unter *Einstellungen → System* und in der Startmeldung. Was sich geändert hat: [CHANGELOG.md](../CHANGELOG.md) (auch unter *Hilfe & Doku → Änderungen*) und die Pull Requests auf GitHub (`https://github.com/DerSchranner1/versandzentrale/pulls?q=is%3Apr`) – jede Änderung kommt als eigene PR mit Beschreibung.

## 2 · Sichern (immer)

Entweder in der Oberfläche *Einstellungen → System → „Datensicherung herunterladen“* **plus** die Datei `data/secret.key` kopieren – ohne diesen Schlüssel lassen sich die verschlüsselten Zugangsdaten nicht mehr lesen. Oder einfach den ganzen Ordner `data/` (bei gestopptem Dienst) wegkopieren.

## 3 · Aktualisieren

**Windows (Eingabeaufforderung):**

```bat
cd /d C:\versandzentrale
```

Server-Fenster schließen bzw. Dienst stoppen (`nssm stop versandzentrale`), dann:

```bat
git pull
npm start
```

bzw. `nssm start versandzentrale` oder `start-windows.cmd` doppelklicken.

**Linux:**

```bash
cd /opt/versandzentrale
sudo systemctl stop versandzentrale
git pull
sudo systemctl start versandzentrale
```

**Docker:**

```bash
cd versandzentrale
git pull
docker compose up -d --build
```

## 4 · Nach dem Start prüfen

- Konsole bzw. Log: Zeile „Datenbank auf Stand …“ – Migrationen sind durch.
- Version unten links ist neu.
- *Einstellungen → Einrichtung* zeigt, ob alles grün ist (Konten, Drucker, Schnittstellen).
- Eine Testsendung im Simulationsmodus oder einen Testdruck machen.

## Wenn `git pull` meckert

- **„Your local changes would be overwritten“** – jemand hat Dateien im Programmordner geändert. Eigene Einstellungen gehören in `config.json` bzw. Umgebungsvariablen, nicht in den Code. Änderungen beiseitelegen: `git stash`, dann `git pull`.
- **„not a git repository“** – der Ordner wurde als ZIP heruntergeladen. Neu klonen (`git clone https://github.com/DerSchranner1/versandzentrale.git`) und den alten Ordner `data/` (und ggf. `config.json`) hineinkopieren.
- **Node.js zu alt** – der Server meldet beim Start die benötigte Version; Node.js LTS neu installieren.
- **Zurück auf die alte Version** – Dienst stoppen, gesicherten Ordner `data/` zurückkopieren, `git checkout <alter Commit>`, starten. Eine neuere Datenbank startet nicht mit einer älteren Version.

## Druckagenten

Läuft an Packplätzen der Druckagent (`agent/print-agent.js`), dort ebenfalls `git pull` bzw. die Datei neu herunterladen (*Einstellungen → Schnittstellen → Druckagenten*) und den Agenten neu starten. Alte Agenten funktionieren weiter, neue Funktionen (z. B. Waage) brauchen den neuen Agenten.
