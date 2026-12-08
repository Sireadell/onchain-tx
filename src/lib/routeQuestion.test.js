import { test } from 'node:test';
import assert from 'node:assert/strict';
import { namedCoordinatePair, suppliedMinutes, secondsWords, extraPair, pairForSupplied, stripPostal } from './routeQuestion.js';

test('a bare "X to Y" with no "from" gives a pair', () => {
  assert.deepEqual(extraPair('Logistics desk: I need the routed duration for Phoenix to Detroit.'), { origin: 'Phoenix', destination: 'Detroit' });
});

test('"to whole seconds" is never read as a destination', () => {
  const q = 'Supplied IGN car cost: 31.015 minutes. Round minutes to whole seconds and resolve both centres.';
  assert.equal(extraPair(q), null);
});

test('arrow and "towards" give a pair, postal codes dropped for the place search', () => {
  const a = pairForSupplied('the road estimate for Vitré (35500), France → Châteaugiron (35410), France, with both centres resolved.');
  assert.deepEqual(a, { origin: 'Vitré, France', destination: 'Châteaugiron, France' });
  const b = pairForSupplied('my drive from Saumur (49400), France towards Doué-en-Anjou (49700), France? IGN routing excerpt: 30.455 minutes.');
  assert.deepEqual(b, { origin: 'Saumur, France', destination: 'Doué-en-Anjou, France' });
  assert.equal(stripPostal('Saumur (49400), France'), 'Saumur, France');
});

test('supplied minutes are read from prose and from a JOURNEY_DATA tag', () => {
  assert.deepEqual(suppliedMinutes('Supplied IGN car cost: 31.015 minutes, retrieved 2026-11-14T07:05:15.824377+00:00. Round minutes to whole seconds.'), { minutes: 31.015, captured: '2026-11-14T07:05:15.824377+00:00' });
  assert.deepEqual(suppliedMinutes('<CAPTURE_DATE>2026-11-14T10:51:00</CAPTURE_DATE> <JOURNEY_DATA>7</JOURNEY_DATA>'), { minutes: 7, captured: '2026-11-14T10:51:00' });
});

test('an ordinary question that mentions minutes is not a supplied figure', () => {
  assert.equal(suppliedMinutes('How many minutes from Nagpur to Mumbai by car?'), null);
});

test('coordinates written beside names are used directly', () => {
  const p = namedCoordinatePair('Route me from Zocalo (19.4326,-99.1332) across to Chapultepec Park (19.4194,-99.1896) as of 2026-11-26.');
  assert.deepEqual(p.origin, { name: 'Zocalo', latitude: 19.4326, longitude: -99.1332 });
  assert.deepEqual(p.destination, { name: 'Chapultepec Park', latitude: 19.4194, longitude: -99.1896 });
});

test('secondsWords spells the duration out', () => {
  assert.equal(secondsWords(1861), '31 minutes 1 second');
  assert.equal(secondsWords(420), '7 minutes');
  assert.equal(secondsWords(3600), '1 hour');
});
