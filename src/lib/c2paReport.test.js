import { test } from 'node:test';
import assert from 'node:assert/strict';
import { c2paVerdict } from './c2paReport.js';

test('a hash mismatch in the report means the image changed after signing', () => {
  assert.match(c2paVerdict({ validation_status: [{ code: 'assertion.dataHash.mismatch', explanation: 'asset hash error' }] }), /^Yes, it was altered/);
  assert.match(c2paVerdict({ active_manifest: 'x' }), /^No alteration/);
});
