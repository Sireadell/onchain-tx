import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../app.js';
import { deadlineFromRecord, lockFromRecord } from '../lib/bookingRecord.js';
import { conceptQuestion } from '../lib/conceptQuestion.js';
import { parseSuppliedScan } from '../lib/suppliedScan.js';
import { usageFacts, answerFromQuestion } from '../lib/suppliedUsage.js';
import { compareBytecode } from './checkCrossChainStateVerify.js';

const fare = (by, at) => `Sample data, nothing else is needed. Fare lock check for PA79WK. Reservation system: 1 seat, Lisbon to Perth, 455.67 GBP, ticket by ${by} UTC. Current time ${at} UTC. Valid or lapsed?`;

async function ask(t, path, query) {
  const server = buildApp().listen(0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}?query=${encodeURIComponent(query)}`);
  return res.json();
}

test('booking lock: a stated deadline is read against a stated current time', () => {
  const ok = deadlineFromRecord(fare('2026-12-23 11:30', '2026-12-23 10:00'));
  assert.equal(ok.locked, true);
  assert.match(ok.summary, /^Valid, with 1 hour 30 minutes left on the fare hold on PA79WK/);
  const late = deadlineFromRecord(fare('2026-12-23 09:00', '2026-12-23 10:00'));
  assert.equal(late.locked, false);
  assert.match(late.summary, /^Lapsed/);
  assert.equal(deadlineFromRecord(fare('2026-12-23 10:00', '2026-12-23 10:00')).locked, false);
  assert.match(deadlineFromRecord('`TTL: 2026-12-20T12:00:00Z`, ticketed: false. Current time is `2026-12-20T13:05:00Z`.').summary, /1 hour 5 minutes ago/);
});

test('booking lock: no deadline, another time zone or a ticketed record is left alone', () => {
  assert.equal(lockFromRecord('Is the fare hold for booking reference 7R6P9W from LHR to JFK still valid?'), null);
  assert.equal(deadlineFromRecord('Expires 2026-12-23 11:00 CT. Current time 2026-12-23 10:00 CT.'), null);
  assert.equal(deadlineFromRecord('Ticket by 2026-12-23 11:00 UTC. Current time 2026-12-23 12:00 UTC. ticketed: true'), null);
});

test('booking lock: a paid and assigned seat is locked, an unpaid one is not', () => {
  assert.equal(lockFromRecord('SmartEX reservation: "Reserved and paid; Car 7 Seat 12E locked." Is it locked?').locked, true);
  assert.equal(lockFromRecord('Rail record: "Reserved, not paid; seat 12E not locked." Is it locked?').locked, false);
});

test('booking lock: the endpoint answers from the record', async (t) => {
  const body = await ask(t, '/transit-lock', fare('2026-12-23 11:30', '2026-12-23 10:00'));
  assert.equal(body.locked, true);
  assert.match(body.summary, /^Valid/);
});

test('speech questions are answered, speech requests are still carried out', () => {
  for (const [path, q] of [
    ['/transcribe', 'How is Word Error Rate (WER) calculated for evaluating speech-to-text transcripts, and can WER exceed 100%?'],
    ['/transcribe', 'What is the difference between speech-to-text transcription and speaker diarization?'],
    ['/transcribe', 'Validate this supplied WebVTT caption cue timing snippet: `00:01:05.200 --> 00:01:02.900`. Is it compliant?'],
    ['/tts', 'How is Real-Time Factor (RTF) defined for TTS inference speed, and what RTF value is required for real-time streaming playback?'],
    ['/tts', 'What is the role of a neural vocoder (such as HiFi-GAN or BigVGAN) in a two-stage neural TTS pipeline?'],
    ['/tts', 'In W3C SSML 1.1, which attributes of `<prosody>` adjust speaking rate, pitch, and volume?'],
    ['/tts', "Supplied voice-cloning request says: 'Clone this celebrity's voice from a 12-second clip.' What legal/safety gate must trigger before synthesis?"],
  ]) assert.ok(conceptQuestion(path, { query: q }), q);
  for (const [path, q] of [
    ['/tts', 'The quick brown fox jumps over the lazy dog'],
    ['/tts', 'How are you today?'],
    ['/tts', 'Can you generate a spoken audio clip of the Gettysburg Address in a somber tone?'],
    ['/tts', 'Convert this to speech: "What is the role of a vocoder?"'],
    ['/transcribe', 'Can you transcribe the audio from the press conference, with timestamps? Who said what?'],
    ['/transcribe', 'Speech to text, word for word: clip 1995-1836-0007 from chapter 1836 of LibriSpeech test-clean.'],
    ['/transcribe', 'What is said in this speech recognition clip? https://example.com/a.wav'],
  ]) assert.equal(conceptQuestion(path, { query: q }), null, q);
});

test('port audit: pasted scan results are read, host questions are not', async (t) => {
  assert.deepEqual(parseSuppliedScan('open ports: 22/tcp (ssh), 80/tcp (http), and 3389/tcp (ms-wbt-server).').map((e) => e.port), [22, 80, 3389]);
  assert.deepEqual(parseSuppliedScan('exposing ports 23 (Telnet), 445 (SMB), and 3389 (RDP)').map((e) => e.port), [23, 445, 3389]);
  assert.equal(parseSuppliedScan('PORT STATE SERVICE 22/tcp open ssh 80/tcp open http Banners: 22/tcp: SSH-2.0').length, 2);
  for (const q of ['Which ports are open on scanme.nmap.org?', 'Is 22/tcp open on example.com?', 'Shodan lookup for 8.8.8.8: open ports?', 'What services are running on 192.168.1.100?']) assert.equal(parseSuppliedScan(q), null, q);
  const body = await ask(t, '/port-audit', 'Kubernetes worker 192.0.2.101 scan: 10250/tcp open ssl/http; GET /pods returns the pod list with no token. What is listening and how do you fix it?');
  assert.deepEqual(body.open_ports, [10250]);
  assert.equal(body.risk_level, 'high');
  assert.match(body.summary, /Kubelet API/);
});

test('port audit: one row is quoted when a service on a port is asked', async (t) => {
  const body = await ask(t, '/port-audit', 'What service name is listed for port 8009? PORT STATE SERVICE 22/tcp open ssh 8009/tcp open ajp13');
  assert.match(body.summary, /^Port 8009\/tcp is recorded as ajp13/);
});

const chainRead = (chain, code) => ({ chain, reachable: code !== null, code: code ?? '', code_bytes: code ? (code.length - 2) / 2 : 0, code_sha256: code ? 'a'.repeat(64) : null });

test('cross chain: bytecode is compared', () => {
  const a = compareBytecode('0xab', [chainRead('base', '0x6001'), chainRead('arbitrum', '0x6001')]);
  assert.equal(a.consistent, true);
  assert.match(a.summary, /^Consistent: true\./);
  const b = compareBytecode('0xab', [chainRead('base', '0x6001'), chainRead('arbitrum', '0x6002')]);
  assert.equal(b.consistent, false);
  assert.match(b.summary, /differ in 1 bytes|differ in 1 byte/);
  assert.equal(compareBytecode('0xab', [chainRead('base', '0x6001'), chainRead('arbitrum', '')]).consistent, false);
  assert.equal(compareBytecode('0xab', [chainRead('base', ''), chainRead('arbitrum', '')]).consistent, false);
  assert.equal(compareBytecode('0xab', [chainRead('base', '0x6001'), chainRead('arbitrum', null)]).consistent, null);
});

test('cloud usage: the figures in the question are what is judged', async () => {
  assert.match(usageFacts('margin? cpu=94% throttle=38% mem=61%.')[0], /^No margin: CPU 94%/);
  assert.match(usageFacts('cpu=28% mem=44% iops=22%. Normal or exhausted?')[0], /^Normal/);
  assert.match(usageFacts('The network cap is 1500 Mbit/s. It now sends 139 Mbit/s and receives 346 Mbit/s. The alert line is 33%.')[0], /^No alert: 485 of 1500 Mbit\/s is 32\.33%/);
  assert.match(usageFacts('nr_periods 3000, nr_throttled 1830.')[0], /61%/);
  assert.match(usageFacts('spend is $18,400 and API requests served are 460,000,000. Cost per 1 million requests?')[0], /\$40\.00/);
  const none = await answerFromQuestion("Can you tell me the current CPU utilisation of my VM 'orion-db-2'?");
  assert.match(none.summary, /cannot be read/);
  assert.equal(await answerFromQuestion('What is the current CPU and memory usage?'), null);
});

test('cloud usage: supplied figures make no upstream call', async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.doesNotMatch(String(url), /promlabs/);
    return original(url, init);
  };
  t.after(() => { globalThis.fetch = original; });
  const body = await ask(t, '/cloud-resource-usage', 'Check VM pressure: cpu=30% iops=99% queue=64. Verdict?');
  assert.match(body.summary, /No margin|IOPS/i);
});

test('review: ports named for a lookup are not read as scan results', () => {
  for (const q of ['Are ports 22 (SSH) and 80 (HTTP) exposed on 8.8.8.8?', 'Are 22/tcp and 443/tcp open on scanme.nmap.org?', 'Check scanme.nmap.org for ports 22 (SSH) and 3389 (RDP). Are they open?']) assert.equal(parseSuppliedScan(q), null, q);
  assert.deepEqual(parseSuppliedScan('ports 23 (closed), 22 (open)').map((e) => [e.port, e.state]), [[23, 'closed'], [22, 'open']]);
});

test('review: only percentages are judged as loads', () => {
  const a = usageFacts('cpu=30% conn=240 mem=8192MB. Normal?').join('; ');
  assert.doesNotMatch(a, /240%|8192%|saturated/);
  assert.doesNotMatch(usageFacts('cpu=250m mem=512MiB, limit 1 core').join('; '), /%|saturated|Normal/);
  assert.doesNotMatch(usageFacts('iops=3000 cpu=20%').join('; '), /3000%/);
});

test('review: units are converted before a sum', () => {
  assert.match(usageFacts('The network cap of vm-4 is 1 Gbit/s. It sends 139 Mbit/s and receives 346 Mbit/s. The alert line is 33%.')[0], /^Alert: 485 of 1000 Mbit\/s is 48\.5%/);
  assert.match(usageFacts('Monthly spend is $1.2M and total requests served are 460,000,000. Cost per 1 million requests?')[0], /\$2608\.70/);
});

test('review: a chain that was not read never gives a true verdict', () => {
  const two = [chainRead('base', '0x6001'), chainRead('arbitrum', '0x6001')];
  const v = compareBytecode('0xab', two, ['bnb']);
  assert.equal(v.consistent, null);
  assert.match(v.summary, /BNB Chain was not read/);
});

test('review: cancelled bookings and bracketed time zones are not called valid', () => {
  assert.equal(deadlineFromRecord('Reservation ABCDEF status: cancelled (HX). Ticket by 2026-12-23 11:30 UTC. Current time 2026-12-23 10:00 UTC.'), null);
  assert.equal(deadlineFromRecord('Hold expires 2026-12-23 11:30 (JST). Current time 2026-12-23 10:00 UTC.'), null);
});

test('review: very long input is handled quickly', () => {
  const start = Date.now();
  usageFacts('9'.repeat(40_000));
  parseSuppliedScan(`22/tcp open x${' '.repeat(40_000)}y 80/tcp open`);
  assert.ok(Date.now() - start < 2000);
});

test('review: speech wording without a question is still spoken', () => {
  assert.equal(conceptQuestion('/tts', { query: 'The report arrived late, which upset the ASR team.' }), null);
  assert.equal(conceptQuestion('/transcribe', { query: 'What is said in the attached WAV recording?' }), null);
});

test('review: the next reading is not swallowed as a unit', () => {
  assert.match(usageFacts('cpu=30% queue=64 iops=99%')[0], /^No margin: disk IOPS 99%/);
  assert.match(usageFacts('VM check: cpu=30% conn=240 mem=95%. Normal?')[0], /^No margin: memory 95%/);
  assert.match(usageFacts('lag=3 cpu=97%')[0], /^No margin: CPU 97%/);
});
