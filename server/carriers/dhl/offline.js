// DHL Paket offline (eigene Etiketten + EDI-Datei) – vorbereitet.
// Für die Umsetzung braucht es das „EDI-Pflichtenheft für Eigenprogrammierer“ und die Labelspezifikation von DHL
// (developer.dhl.com, Downloadbereich nach Registrierung/Freischaltung) sowie eine Labelfreigabe durch DHL.
// Vorhanden sind schon: Schalter im Konto, Nummernkreis (GKP → Vertragsdaten → Nummernkreise) und Prüfziffern.
import { CarrierError } from '../http.js';
import { nextNumber, mod10, listRanges } from '../../services/numbers.js';

export const RANGE_NAME = 'DHL Sendungsnummern';

/** Nächste DHL-Sendungsnummer aus dem Nummernkreis inkl. Prüfziffer (11 Stellen + mod 10, Gewichte 4/9) */
export function nextPieceNumber(accountId) {
  const n = nextNumber(accountId, RANGE_NAME);
  const base = `${n.prefix}${n.padded}`;
  if (!/^\d{11}$/.test(base)) throw new CarrierError(`DHL-Nummernkreis liefert „${base}“ – erwartet 11 Ziffern (ohne Prüfziffer)`);
  return base + mod10(base, [4, 9]);
}

export const OFFLINE_HINT = 'DHL-Offline-Betrieb ist vorbereitet, aber noch nicht freigeschaltet: Es fehlen das DHL EDI-Pflichtenheft für Eigenprogrammierer '
  + 'und die Labelfreigabe (developer.dhl.com → Downloadbereich, Freischaltung über den DHL-Vertrieb). Bis dahin die Online-Anbindung mit „Notbetrieb“ verwenden – '
  + 'Sendungen werden bei einem Ausfall gepuffert und automatisch nachgesendet.';

export function offlineNotReady() {
  return new CarrierError(OFFLINE_HINT, { retryable: false });
}

export function offlineStatus(accountId) {
  const ranges = listRanges(accountId).filter(r => r.active && r.name === RANGE_NAME);
  const left = ranges.reduce((a, r) => a + r.remaining, 0);
  return { ok: false, message: `${OFFLINE_HINT} Nummernkreis: ${left ? `${left.toLocaleString('de-DE')} Nummern frei` : 'noch keiner eingetragen'}.` };
}
