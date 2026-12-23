import test from 'node:test';
import assert from 'node:assert/strict';
import { barcodeAnswer } from './barcode.js';
import { isReversal } from '../routes/checkFactCheck.js';

test('a correct UPC-A check digit is confirmed with its caveat', () => {
  const r = barcodeAnswer('Check UPC-A/GTIN-12 `036000291452` check digit and explain manufacturer-registry caveat.');
  assert.equal(r.valid, true);
  assert.equal(r.sum, 58);
  assert.match(r.answer, /^Valid check digit/);
  assert.match(r.answer, /does not prove/);
});

test('a wrong digit is reported with the right one', () => {
  const r = barcodeAnswer('Is the check digit of 036000291453 right?');
  assert.equal(r.valid, false);
  assert.equal(r.expected, 2);
});

test('an EAN-13 is worked out too', () => {
  assert.equal(barcodeAnswer('check digit for 4006381333931').valid, true);
});

test('a question about the item itself is left to the judge', () => {
  assert.equal(barcodeAnswer('Is this drone propeller genuine? UPC 036000291452, sold at $3'), null);
  assert.equal(barcodeAnswer('What is a check digit?'), null);
  assert.equal(barcodeAnswer('Compare the check digit of 036000291452 and 4006381333931'), null);
});

test('only a flip between true and false counts as a reversal', () => {
  assert.equal(isReversal('True', 'False'), true);
  assert.equal(isReversal('Mostly False', 'True'), true);
  assert.equal(isReversal('True', 'Mostly True'), false);
  assert.equal(isReversal(null, 'False'), false);
  assert.equal(isReversal('Unverified', 'True'), false);
});
