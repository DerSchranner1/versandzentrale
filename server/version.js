// Programmversion aus package.json – auch wenn der Server ohne npm gestartet wird
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

export const STARTED_AT = new Date().toISOString();

/** Git-Stand des Programmordners (ohne git aufzurufen) – zeigt, welcher Code wirklich läuft */
export function gitCommit() {
  try {
    const head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return { hash: head.slice(0, 7) };
    const ref = head.slice(4).trim();
    let hash = null;
    try { hash = fs.readFileSync(path.join(root, '.git', ref), 'utf8').trim(); } catch {
      const packed = fs.readFileSync(path.join(root, '.git', 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
      hash = packed?.split(' ')[0] || null;
    }
    return { branch: ref.replace('refs/heads/', ''), hash: hash?.slice(0, 7) || null };
  } catch { return null; }
}
// Stand beim Start merken: ändert sich der Ordner danach (git pull ohne Neustart), sieht man den Unterschied
export const STARTED_COMMIT = gitCommit();
