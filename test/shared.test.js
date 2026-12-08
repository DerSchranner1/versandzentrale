// Tests der gemeinsamen Hilfsfunktionen
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeValues, PATTERNS } from '../shared/code128.js';
import { splitStreet, checkAddress, glsClean } from '../shared/address.js';
import { toIso3, needsCustoms, checkPostalCode } from '../shared/countries.js';
import { parseCsv } from '../shared/csv.js';
import { PdfDoc, winAnsi } from '../server/docs/pdf.js';
import { dgPoints } from '../server/docs/lists.js';
import { rowToInput } from '../server/services/importer.js';

test('Code 128: Mustertabelle und Prüfziffer', () => {
  assert.equal(PATTERNS.length, 107);
  for (const [i, p] of PATTERNS.entries()) assert.equal([...p].reduce((a, b) => a + +b, 0), i === 106 ? 13 : 11);
  // reine Ziffern → Zeichensatz C
  assert.deepEqual(encodeValues('00340434161094042557'), [105, 0, 34, 4, 34, 16, 10, 94, 4, 25, 57, 92, 106]);
  // Prüfziffer von "AB" in Satz B: (104 + 33*1 + 34*2) % 103 = 102
  assert.deepEqual(encodeValues('AB'), [104, 33, 34, 102, 106]);
});

test('Straße und Hausnummer trennen', () => {
  assert.deepEqual(splitStreet('Musterstraße 12a'), { street: 'Musterstraße', houseNo: '12a' });
  assert.deepEqual(splitStreet('Hauptstr. 5-7'), { street: 'Hauptstr.', houseNo: '5-7' });
  assert.deepEqual(splitStreet('12 Rue de la Paix'), { street: 'Rue de la Paix', houseNo: '12' });
  assert.deepEqual(splitStreet('Straße des 17. Juni 3'), { street: 'Straße des 17. Juni', houseNo: '3' });
});

test('Länder, PLZ, Zoll', () => {
  assert.equal(toIso3('de'), 'DEU');
  assert.equal(toIso3('CH'), 'CHE');
  assert.equal(needsCustoms('DE', 'AT'), false);
  assert.equal(needsCustoms('DE', 'CH'), true);
  assert.equal(needsCustoms('DE', 'GB'), true);
  assert.ok(checkPostalCode('NL', '1012 AB'));
  assert.ok(!checkPostalCode('DE', '1234'));
  const r = checkAddress({ name1: 'A', street: 'B 1', postalCode: '80331', city: 'München', country: 'DE', email: 'kaputt' });
  assert.deepEqual(r.errors.map(e => e.field), ['email']);
});

test('GLS-Textbereinigung', () => {
  assert.equal(glsClean('Müller (GmbH); "Test" | X', 40), 'Müller GmbH Test X');
});

test('CSV mit Anführungszeichen, Semikolon und BOM', () => {
  const rows = parseCsv('﻿Referenz;Name;PLZ\n"R-1";"Meier; Söhne";"01234"\n');
  assert.deepEqual(rows, [{ Referenz: 'R-1', Name: 'Meier; Söhne', PLZ: '01234' }]);
  const inp = rowToInput({ Referenz: 'R-1', Name: 'Meier', Strasse: 'Weg 1', PLZ: '01234', Ort: 'Dresden', Gewicht: '2,5', Anzahl: '2', Nachnahme: '10', Frachtfuehrer: 'DHL', 'service:preferredNeighbour': 'Huber' });
  assert.equal(inp.consignee.postalCode, '01234');
  assert.equal(inp.parcels[0].weight, 2.5);
  assert.equal(inp.parcels[0].count, 2);
  assert.equal(inp.carrier, 'dhl');
  assert.deepEqual(inp.services, { preferredNeighbour: 'Huber', cashOnDelivery: { amount: 10 } });
});

test('PDF-Erzeugung und WinAnsi', () => {
  assert.deepEqual(winAnsi('äöüß€'), [0xE4, 0xF6, 0xFC, 0xDF, 0x80]);
  assert.deepEqual(winAnsi('č'), [0x63]);
  const d = new PdfDoc({ title: 'Test' });
  const p = d.addPage(100, 150);
  p.text(10, 10, 'Grüße (Test)');
  p.code128(10, 20, 15, 'ABC123');
  const buf = d.toBuffer();
  assert.equal(buf.subarray(0, 8).toString(), '%PDF-1.4');
  assert.match(buf.toString('latin1'), /startxref\n\d+\n%%EOF/);
  // xref-Offset stimmt
  const off = Number(/startxref\n(\d+)/.exec(buf.toString('latin1'))[1]);
  assert.equal(buf.subarray(off, off + 4).toString(), 'xref');
});

test('Gefahrgut: 1000-Punkte-Berechnung nach ADR 1.1.3.6', () => {
  const { total, rows } = dgPoints([{ category: 2, quantity: 100 }, { category: 3, quantity: 50 }, { category: 1, quantity: 2, lq: true }]);
  assert.equal(total, 350);
  assert.equal(rows[2].points, 0);
});

// --- Aztec: unabhängiger Prüf-Decoder (Bit-Auslese nach ISO/IEC 24778 bzw. ZXing-Decoder) ---------
function gfTables(w) {
  const prim = { 4: 0x13, 6: 0x43, 8: 0x12D, 10: 0x409, 12: 0x1069 }[w];
  const size = 1 << w, exp = [], log = [];
  let x = 1;
  for (let i = 0; i < size; i++) { exp[i] = x; x <<= 1; if (x & size) x ^= prim; }
  for (let i = 0; i < size - 1; i++) log[exp[i]] = i;
  const mul = (a, b) => (a && b ? exp[(log[a] + log[b]) % (size - 1)] : 0);
  return { exp, mul };
}
function syndromesZero(words, ec, w) {
  const F = gfTables(w);
  for (let i = 1; i <= ec; i++) {
    let acc = 0;
    for (const c of words) acc = F.mul(acc, F.exp[i % ((1 << w) - 1)]) ^ c;
    if (acc !== 0) return false;
  }
  return true;
}
function decodeAztec(sym) {
  const c = Math.floor(sym.size / 2), compact = sym.compact;
  const mb = [];
  if (compact) {
    const t = [], r = [], b = [], l = [];
    for (let i = 0; i < 7; i++) { const off = c - 3 + i; t[i] = sym.get(off, c - 5); r[i] = sym.get(c + 5, off); b[20 - i - 14] = sym.get(off, c + 5); l[27 - i - 21] = sym.get(c - 5, off); }
    mb.push(...t, ...r, ...b, ...l);
  } else {
    const t = [], r = [], b = [], l = [];
    for (let i = 0; i < 10; i++) { const off = c - 5 + i + Math.floor(i / 5); t[i] = sym.get(off, c - 7); r[i] = sym.get(c + 7, off); b[29 - i - 20] = sym.get(off, c + 7); l[39 - i - 30] = sym.get(c - 7, off); }
    mb.push(...t, ...r, ...b, ...l);
  }
  const modeWords = [];
  for (let i = 0; i < mb.length; i += 4) modeWords.push(mb.slice(i, i + 4).reduce((a, v) => a * 2 + (v ? 1 : 0), 0));
  assert.ok(syndromesZero(modeWords, compact ? 5 : 6, 4), 'Modusnachricht: Reed-Solomon fehlerhaft');
  const bitsStr = modeWords.slice(0, compact ? 2 : 4).map(v => v.toString(2).padStart(4, '0')).join('');
  const layers = parseInt(bitsStr.slice(0, compact ? 2 : 5), 2) + 1;
  const dataWords = parseInt(bitsStr.slice(compact ? 2 : 5), 2) + 1;
  // Datenbits Schicht für Schicht auslesen
  const base = (compact ? 11 : 14) + layers * 4;
  const amap = [];
  if (compact) for (let i = 0; i < base; i++) amap[i] = i;
  else {
    const size = base + 1 + 2 * Math.floor((Math.floor(base / 2) - 1) / 15), oc = Math.floor(base / 2), cc = Math.floor(size / 2);
    for (let i = 0; i < oc; i++) { const n = i + Math.floor(i / 15); amap[oc - i - 1] = cc - n - 1; amap[oc + i] = cc + n + 1; }
  }
  const raw = [];
  for (let i = 0, ro = 0; i < layers; i++) {
    const rs = (layers - i) * 4 + (compact ? 9 : 12), low = i * 2, high = base - 1 - low;
    for (let j = 0; j < rs; j++) for (let k = 0; k < 2; k++) {
      raw[ro + j * 2 + k] = sym.get(amap[low + k], amap[low + j]);
      raw[ro + 2 * rs + j * 2 + k] = sym.get(amap[low + j], amap[high - k]);
      raw[ro + 4 * rs + j * 2 + k] = sym.get(amap[high - k], amap[high - j]);
      raw[ro + 6 * rs + j * 2 + k] = sym.get(amap[high - j], amap[low + k]);
    }
    ro += rs * 8;
  }
  const w = [4, 6, 6, 8, 8, 8, 8, 8, 8, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12][layers];
  const words = [];
  for (let off = raw.length % w; off + w <= raw.length; off += w) words.push(raw.slice(off, off + w).reduce((a, v) => a * 2 + (v ? 1 : 0), 0));
  assert.ok(syndromesZero(words, words.length - dataWords, w), 'Daten: Reed-Solomon fehlerhaft');
  const mask = (1 << w) - 1, bits = [];
  for (const d of words.slice(0, dataWords)) {
    assert.ok(d !== 0 && d !== mask, 'unzulässiges Datenwort');
    if (d === 1 || d === mask - 1) for (let i = 0; i < w - 1; i++) bits.push(d > 1);
    else for (let b = w - 1; b >= 0; b--) bits.push(((d >> b) & 1) === 1);
  }
  const read = (i, n) => bits.slice(i, i + n).reduce((a, v) => a * 2 + (v ? 1 : 0), 0);
  const out = [];
  let i = 0;
  while (bits.length - i >= 5) {
    assert.equal(read(i, 5), 31, 'erwartet Binary-Shift'); i += 5;
    if (bits.length - i < 5) break;
    let n = read(i, 5); i += 5;
    if (n === 0) { if (bits.length - i < 11) break; n = read(i, 11) + 31; i += 11; }
    if (bits.length - i < 8 * n) break;
    for (let k = 0; k < n; k++) { out.push(read(i, 8)); i += 8; }
  }
  return { layers, dataWords, bytes: Buffer.from(out) };
}

test('Aztec: Symbol lässt sich unabhängig dekodieren (kompakt und Vollformat)', async () => {
  const { aztec } = await import('../shared/aztec.js');
  const samples = ['A', '[)>\x1e01\x1d0290411\x1d276\x1d327\x1d01630000000001\x1dGEOP\x1d123456\x1d342\x1dA-4711\x1d1/2\x1d2\x1dN\x1dTestweg 5\x1dNurnberg\x1d\x1e\x04', 'x'.repeat(200), 'Müller ' + '0123456789'.repeat(40)];
  for (const s of samples) {
    const sym = aztec(s, 23);
    const d = decodeAztec(sym);
    assert.equal(d.layers, sym.layers);
    assert.equal(d.bytes.toString('latin1'), s, `Inhalt (${s.length} Zeichen, ${sym.compact ? 'kompakt' : 'voll'} ${sym.layers} Schichten)`);
    // Zielscheibe: Mitte dunkel, Ring 1 hell, Ring 2 dunkel
    const c = Math.floor(sym.size / 2);
    assert.equal(sym.get(c, c), true); assert.equal(sym.get(c + 1, c), false); assert.equal(sym.get(c + 2, c), true);
  }
  assert.ok(aztec('x'.repeat(200)).compact === false);
});
