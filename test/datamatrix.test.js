// DataMatrix ECC200: Beispiel aus ISO/IEC 16022 („123456“ → 142 164 186 + Fehlerwörter 114 25 5 88 102)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '../shared/datamatrix.js';

test('DataMatrix: Codewörter und Fehlerkorrektur wie im ISO-Beispiel', () => {
  const s = encode('123456');
  assert.equal(s.rows, 10);
  assert.deepEqual(s.codewords, [142, 164, 186, 114, 25, 5, 88, 102]);
  // Suchmuster: linke Spalte und untere Zeile durchgehend, obere Zeile abwechselnd
  for (let i = 0; i < 10; i++) { assert.ok(s.dark(i, 0)); assert.ok(s.dark(9, i)); assert.equal(s.dark(0, i), i % 2 === 0); }
});

test('DataMatrix: Größe wächst mit den Daten, mehrere Blöcke', () => {
  assert.equal(encode('GLS|ZHOB04PZ|85368|DE').rows, 18);
  assert.equal(encode('X'.repeat(400)).rows, 80);
  assert.throws(() => encode('X'.repeat(2000)), /zu lang/);
});
