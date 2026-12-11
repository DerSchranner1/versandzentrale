// Hilfe in der Oberfläche: die Markdown-Dokumente aus docs/ (und README) lesbar unter #/hilfe/<name>
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';
import { HttpError } from '../http.js';

export const HELP_PAGES = [
  { name: 'schnellstart', title: 'Schnellstart & Installation', file: 'README.md', role: 'leser' },
  { name: 'upgrade', title: 'Upgrade auf eine neue Version', file: 'docs/UPGRADE.md', role: 'admin' },
  { name: 'aenderungen', title: 'Änderungen (Versionen)', file: 'CHANGELOG.md', role: 'leser' },
  { name: 'auftragsuebernahme', title: 'Auftragsübernahme & Standard-Mapping', file: 'docs/AUFTRAGSUEBERNAHME.md', role: 'leser' },
  { name: 'api', title: 'REST-API', file: 'docs/API.md', role: 'leser' },
  { name: 'ki', title: 'KI-Zugang (MCP)', file: 'docs/KI-MCP.md', role: 'admin' },
  { name: 'schnittstellen', title: 'Schnittstellen zum Labeldruck', file: 'docs/SCHNITTSTELLEN.md', role: 'leser' },
  { name: 'drucken', title: 'Drucker & Etiketten', file: 'docs/DRUCKEN.md', role: 'leser' },
  { name: 'frachtfuehrer', title: 'Frachtführer, Produkte & Services', file: 'docs/FRACHTFUEHRER.md', role: 'leser' },
  { name: 'dpd', title: 'DPD (online & offline)', file: 'docs/DPD.md', role: 'leser' },
  { name: 'dhl-offline', title: 'DHL offline', file: 'docs/DHL-OFFLINE.md', role: 'leser' },
  { name: 'frachtkosten', title: 'Frachtkosten & Rechnungsprüfung', file: 'docs/FRACHTKOSTEN.md', role: 'leser' },
];

const RANK = { leser: 1, versand: 2, admin: 3 };
const allowed = (user, p) => (RANK[user?.role] || 0) >= RANK[p.role];

export const helpIndex = (user) => HELP_PAGES.filter(p => allowed(user, p) && fs.existsSync(path.join(ROOT, p.file))).map(({ name, title }) => ({ name, title }));

export function helpPage(name, user) {
  const p = HELP_PAGES.find(x => x.name === name);
  if (!p || !allowed(user, p)) throw new HttpError(404, 'Hilfeseite nicht gefunden');
  let markdown;
  try { markdown = fs.readFileSync(path.join(ROOT, p.file), 'utf8'); } catch { throw new HttpError(404, `${p.file} fehlt im Programmordner`); }
  // Links zwischen den Dokumenten auf die Hilfe umbiegen
  const byFile = new Map(HELP_PAGES.map(x => [path.basename(x.file).toLowerCase(), x.name]));
  markdown = markdown.replace(/\]\((?:\.\.\/|docs\/)?([A-Za-z-]+\.md)(#[^)]*)?\)/g, (m, f) => byFile.has(f.toLowerCase()) ? `](#/hilfe/${byFile.get(f.toLowerCase())})` : m);
  return { name: p.name, title: p.title, file: p.file, markdown };
}
