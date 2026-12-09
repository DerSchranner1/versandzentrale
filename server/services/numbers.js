// Nummernkreise für Frachtführer mit eigener Etikettierung (offline): DPD, später DHL
import { q, tx } from '../db.js';
import { HttpError } from '../http.js';
import { log } from '../log.js';

// Warnungen (Glocke/E-Mail) werden von außen angehängt, um Kreisabhängigkeiten zu vermeiden
let rangeHook = null;
export function onRangeLow(fn) { rangeHook = fn; }

export function listRanges(accountId) {
  return q.all('SELECT * FROM number_ranges WHERE (:a IS NULL OR carrier_account_id = :a) ORDER BY carrier_account_id, id', { a: accountId ?? null })
    .map(r => ({ ...r, remaining: Math.max(0, r.range_end - r.next_value + 1), active: !!r.active }));
}

export function saveRange(d, id = null) {
  const start = Number(d.rangeStart), end = Number(d.rangeEnd), digits = Number(d.digits);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) throw new HttpError(400, 'Nummernkreis: Start und Ende prüfen');
  if (!(digits >= 1 && digits <= 15)) throw new HttpError(400, 'Stellenzahl 1–15');
  if (String(end).length > digits) throw new HttpError(400, `Ende ${end} hat mehr als ${digits} Stellen`);
  const next = d.nextValue !== undefined && d.nextValue !== '' ? Number(d.nextValue) : start;
  if (next < start || next > end + 1) throw new HttpError(400, 'Nächste Nummer liegt außerhalb des Kreises');
  const row = { carrier_account_id: Number(d.accountId), name: String(d.name || 'Nummernkreis').slice(0, 60), prefix: String(d.prefix || '').trim(), range_start: start, range_end: end, next_value: next, digits, warn_remaining: Number(d.warnRemaining) || 1000, active: d.active !== false };
  if (id) { q.update('number_ranges', id, row); return id; }
  return q.insert('number_ranges', row);
}

/**
 * Nächste freie Nummer eines Kontos (atomar). Liefert { prefix, value, padded, rangeId }.
 * Ist ein Kreis erschöpft, wird der nächste aktive des Kontos genommen.
 */
export function nextNumber(accountId, name) {
  return tx(() => {
    const r = q.get(`SELECT * FROM number_ranges WHERE carrier_account_id = ? AND active = 1 AND next_value <= range_end ${name ? 'AND name = ?' : ''} ORDER BY id LIMIT 1`, ...(name ? [accountId, name] : [accountId]));
    if (!r) throw new HttpError(422, 'Kein freier Nummernkreis – unter Einstellungen → Nummernkreise einen neuen Kreis vom Frachtführer eintragen');
    q.run('UPDATE number_ranges SET next_value = next_value + 1 WHERE id = ?', r.id);
    const remaining = r.range_end - r.next_value;
    if (remaining <= r.warn_remaining && (!r.warned_at || remaining % 100 === 0)) {
      q.run("UPDATE number_ranges SET warned_at = datetime('now') WHERE id = ?", r.id);
      log.warn('nummernkreis', `Nummernkreis „${r.name}“ (Konto ${accountId}) fast verbraucht: noch ${remaining} Nummern`, { rangeId: r.id });
      rangeHook?.();
    }
    return { prefix: r.prefix, value: r.next_value, padded: String(r.next_value).padStart(r.digits, '0'), rangeId: r.id };
  });
}

// --- Prüfziffern ---------------------------------------------------------------------

// Prüfziffern liegen in shared/checkdigits.js (auch im Browser nutzbar)
export { mod3736, mod10 } from '../../shared/checkdigits.js';
