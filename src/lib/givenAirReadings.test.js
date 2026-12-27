import test from 'node:test';
import assert from 'node:assert/strict';
import { givenAirReadings } from './givenAirReadings.js';

test('computes the overall US AQI from supplied readings', () => {
  const r = givenAirReadings('Overall US AQI for Fort Saskatchewan, given ozone (8-hour) 29 ppb, PM2.5 (24-hour) 6.9 µg/m³?');
  assert.equal(r.aqi, 38);
  assert.match(r.answer, /set by PM2\.5/);
});

test('reads a value written before the pollutant', () => {
  const r = givenAirReadings('I have one reading, 50 µg/m³ of PM2.5 (24-hour average). Work out the AQI.');
  assert.equal(r.aqi, 137);
  assert.equal(r.category, 'Unhealthy for Sensitive Groups');
});

test('finds the peak of a supplied hourly series', () => {
  const r = givenAirReadings('how high did the European AQI climb? 00h=34 01h=42 02h=48 03h=52 04h=53 05h=51');
  assert.match(r.answer, /peaked at 53 at 04:00 UTC/);
});

test('a live reading question is left alone', () => {
  assert.equal(givenAirReadings('What are the live PM2.5 and US AQI levels for Tokyo?'), null);
});
