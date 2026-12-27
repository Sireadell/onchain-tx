import test from 'node:test';
import assert from 'node:assert/strict';
import { turnaroundAnswer, airspaceFlowAnswer, answersItself } from './newIntents.js';
import { askedLabel, specialAddress, judgeSuppliedEvidence } from './checkThreatIpReputation.js';
import { isGeneralQuestion } from './newData.js';

test('turnaround takes the later of ready time and schedule', () => {
  const q = 'Flight AA1828 arrives at MSP scheduled 15:00 UTC but is 45 minutes late. The aircraft needs a minimum turnaround of 40 minutes. Its next departure is scheduled for 16:00 UTC.';
  assert.match(turnaroundAnswer(q), /earliest next departure is 16:25 UTC/);
});

test('airspace flow is read from the FAA feed', () => {
  const xml = '<Airspace_Flow><CTL_Element>FCAMC1</CTL_Element><Reason>airspace volume</Reason><AFP_StartTime>1630</AFP_StartTime><AFP_EndTime>0159</AFP_EndTime><Avg>1 hour</Avg></Airspace_Flow>';
  assert.match(airspaceFlowAnswer(xml, 'FCAMC1'), /1630Z to 0159Z.*airspace volume/);
  assert.match(airspaceFlowAnswer(xml, 'FCAZZ9'), /no airspace flow program/);
});

test('a question that carries its facts is not sent to the live feed', () => {
  assert.equal(answersItself('The airline has announced an IT outage. Is a flight from DTW disrupted?'), true);
  assert.equal(answersItself('Is my flight from DTW delayed right now?'), false);
});

test('private address leads with the label asked for', () => {
  const q = 'is the IP address 192.168.1.1 malicious? Answer malicious true or false.';
  assert.equal(askedLabel(q, specialAddress('192.168.1.1', q)), 'False. ');
});

test('supplied evidence is what gets judged', async () => {
  const q = 'Check whether 220.202.112.72 appears on the list. Snapshot (retrieved 2026-12-16): 220.202.112.70 220.202.112.72';
  const r = await judgeSuppliedEvidence(q, async () => ({ text: 'Yes, it is listed in the snapshot.' }));
  assert.equal(r.answer, 'Yes, it is listed in the snapshot.');
  assert.equal(await judgeSuppliedEvidence('Is 35.210.216.137 a known bad host?', async () => ({ text: 'x' })), null);
});

test('general knowledge is not treated as a post search', () => {
  assert.equal(isGeneralQuestion('What year was Twitter founded?'), true);
  assert.equal(isGeneralQuestion('What are people saying about yarn?'), false);
});
