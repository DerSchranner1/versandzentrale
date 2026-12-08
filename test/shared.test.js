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
