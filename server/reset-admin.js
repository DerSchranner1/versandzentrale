// Administrator-Passwort zurücksetzen: npm run reset-admin (Server darf dabei laufen)
// Setzt für „admin“ (bzw. den als Argument genannten Benutzer) ein neues Zufallspasswort, das bei der Anmeldung geändert werden muss.
import * as db from './db.js';
import { hashPassword, randomToken } from './crypto.js';

db.open();
const name = process.argv[2] || 'admin';
let u = db.q.get('SELECT id FROM users WHERE username = ?', name);
const pw = randomToken('', 9);
if (!u) {
  if (name !== 'admin') { console.error(`Benutzer „${name}“ gibt es nicht.`); process.exit(1); }
  db.q.insert('users', { username: 'admin', name: 'Administrator', password_hash: hashPassword(pw), role: 'admin', must_change_password: 1 });
} else {
  db.q.run("UPDATE users SET password_hash = ?, must_change_password = 1, active = 1, role = CASE WHEN username = 'admin' THEN 'admin' ELSE role END WHERE id = ?", hashPassword(pw), u.id);
  try { db.q.run('DELETE FROM sessions WHERE user_id = ?', u.id); } catch { /* ältere Datenbank */ }
}
console.log(`\n${'='.repeat(72)}\n  Neues Passwort für „${name}“: ${pw}\n  (muss bei der nächsten Anmeldung geändert werden)\n${'='.repeat(72)}\n`);
db.close();
