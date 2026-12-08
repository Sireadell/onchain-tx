import test from 'node:test';
import assert from 'node:assert/strict';
import { imageUrlFrom, pinnedHashFrom, instructionFrom } from './imageCaption.js';

test('image caption: link, pinned hash and request wording are read from the question', () => {
  const q = 'Pinned image bytes (SHA-256): ec5a558c5461e06732d35402f6a38023f76fd7ffde732cb45e1ad2d2953d4558 Focus on what a reader needs. This photo needs a short factual description: https://s3.amazonaws.com/images.cocodataset.org/train2017/000000110707.jpg';
  assert.equal(imageUrlFrom(q), 'https://s3.amazonaws.com/images.cocodataset.org/train2017/000000110707.jpg');
  assert.equal(pinnedHashFrom(q), 'ec5a558c5461e06732d35402f6a38023f76fd7ffde732cb45e1ad2d2953d4558');
  const want = instructionFrom(q);
  assert.doesNotMatch(want, /https?:|ec5a558c/);
  assert.match(want, /Focus on what a reader needs/);
});

test('image caption: trailing punctuation is cut from the link and a question with no link gives none', () => {
  assert.equal(imageUrlFrom('Describe (https://example.com/a.png).'), 'https://example.com/a.png');
  assert.equal(imageUrlFrom('A red barn in snow'), null);
  assert.equal(pinnedHashFrom('no hash here'), null);
});
