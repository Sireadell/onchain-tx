import { test } from 'node:test';
import assert from 'node:assert/strict';
import { styleFrom, styledText, styleWords, knownText } from './ttsStyle.js';

test('tone and pace are read from the request', () => {
  assert.deepEqual(styleFrom('a spoken audio clip of the Gettysburg Address with a somber tone, spoken at a moderate pace'), { tone: 'somber', pace: 'moderate' });
  assert.deepEqual(styleFrom("generate an audio file of the following text, spoken with a cheerful tone: 'Hello'"), { tone: 'cheerful', pace: null });
  assert.deepEqual(styleFrom('in the voice of Charon with a slightly sad tone'), { tone: 'sad', pace: null });
  assert.deepEqual(styleFrom('read this slowly: hello'), { tone: null, pace: 'slow' });
  assert.deepEqual(styleFrom('convert to speech: hello'), { tone: null, pace: null });
});

test('the instruction in front of the words and the answer wording', () => {
  assert.equal(styledText('Hi', { tone: 'somber', pace: 'moderate' }), 'Say in a somber tone at a moderate pace: Hi');
  assert.equal(styledText('Hi', { tone: null, pace: null }), 'Hi');
  assert.equal(styleWords({ tone: 'somber', pace: 'moderate' }), 'a somber tone and a moderate pace');
});

test('a named public-domain speech is expanded, a supplied passage is not', () => {
  const k = knownText('Can you generate a spoken audio clip of the Gettysburg Address with a somber tone?');
  assert.equal(k.name, 'the Gettysburg Address');
  assert.match(k.text, /^Four score and seven years ago/);
  assert.equal(knownText('Read this: "Four score and seven years ago our fathers brought forth on this continent" in a calm tone'), null);
  assert.equal(knownText('Say hello to the team'), null);
});
