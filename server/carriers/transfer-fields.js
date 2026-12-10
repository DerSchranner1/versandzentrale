// Felder der Datenübertragung (EDI-Dateien an den Frachtführer) – gemeinsam für DPD und DHL offline
const G = 'Datenübertragung (offline)';
const SFTP = { transferMode: ['sftp'] };
const LIVE = ['sandbox', 'production'];  // Pflicht außer im Simulationsmodus

export const TRANSFER_FIELDS = [
  { key: 'transferMode', label: 'Datenübertragung', type: 'select', group: G, default: 'none', options: [
    ['none', 'manuell (Datei im Tagesabschluss herunterladen)'],
    ['sftp', 'SFTP – direkt zum Frachtführer hochladen (empfohlen)'],
    ['directory', 'in Verzeichnis schreiben (z. B. für FTP-Client)'],
    ['command', 'Befehl ausführen (WinSCP, sftp …)']] },
  { key: 'sftpHost', label: 'SFTP-Server', type: 'text', group: G, when: SFTP, required: LIVE, placeholder: 'z. B. sftp.dpd.de' },
  { key: 'sftpPort', label: 'Port', type: 'text', group: G, when: SFTP, default: '22', pattern: '^\\d{1,5}$' },
  { key: 'sftpUser', label: 'Benutzer', type: 'text', group: G, when: SFTP, required: LIVE },
  { key: 'sftpPassword', label: 'Passwort', type: 'password', secret: true, group: G, when: SFTP },
  { key: 'sftpPrivateKey', label: 'Privater Schlüssel (statt/zusätzlich zum Passwort, PEM oder OpenSSH ohne Passphrase)', type: 'textarea', secret: true, group: G, when: SFTP, placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----\n…' },
  { key: 'sftpDirectory', label: 'Zielverzeichnis (leer = Startverzeichnis)', type: 'text', group: G, when: SFTP, placeholder: 'z. B. /in oder upload' },
  { key: 'sftpHostKey', label: 'Fingerabdruck des Servers (wird beim Verbindungstest übernommen)', type: 'text', group: G, when: SFTP, placeholder: 'SHA256:…', help: 'Schützt davor, Daten an einen falschen Server zu schicken. Ohne bestätigten Fingerabdruck wird nicht automatisch hochgeladen.' },
  { key: 'sftpTempName', label: 'erst unter Zwischennamen (.part) hochladen, dann umbenennen', type: 'checkbox', group: G, when: SFTP, default: false },
  { key: 'transferDirectory', label: 'Verzeichnis', type: 'text', group: G, when: { transferMode: ['directory'] }, required: LIVE },
  { key: 'transferCommand', label: 'Befehl ({file} = Datei, {sem} = Semaphor-Datei, {name} = Dateiname)', type: 'text', group: G, when: { transferMode: ['command'] }, required: LIVE, placeholder: 'winscp.com /command "open sftp://user@host/" "put {file}" "put {sem}" "exit"' },
];
