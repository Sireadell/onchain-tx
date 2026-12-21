import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ndviFromBands } from './checkSatelliteImagery.js';
import { parseValidatorId, solanaVoteKey } from './checkValidatorPerformance.js';
import { textToEmbed } from './newData.js';

test('band values in the question give the index', () => {
  assert.equal(ndviFromBands('NIR=0.346929, red=0.180551 after scaling').ndvi, 0.3154);
  assert.equal(ndviFromBands('What is the NDVI near Manaus?'), null);
});

test('validator ids are read from backticks and Solana vote accounts', () => {
  assert.equal(parseValidatorId(null, 'How is validator `250` doing?'), '250');
  assert.equal(solanaVoteKey('Solana vote account CcaHc2L43ZWjwCHART3oZoJvHLAe9hzT2DJNUpBzoTN1 status'), 'CcaHc2L43ZWjwCHART3oZoJvHLAe9hzT2DJNUpBzoTN1');
});

test('only the quoted sentence is embedded', () => {
  assert.equal(textToEmbed("Generate a vector embedding for the following sentence: 'The quick brown fox.'"), 'The quick brown fox.');
  assert.equal(textToEmbed('decentralized AI'), 'decentralized AI');
});
