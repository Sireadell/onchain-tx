import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePurl, parseNamedRelease, collapseVulns, parseAdvisoryYaml, advisoryMatches, answerSecurityFacts,
} from './securityFacts.js';

test('security facts: reads package addresses and pinned releases', () => {
  assert.deepEqual(parsePurl('Review pkg:pypi/jinja2@3.1.5.'), { purl: 'pkg:pypi/jinja2@3.1.5', ecosystem: 'PyPI', name: 'jinja2', version: '3.1.5' });
  assert.equal(parsePurl('pkg:maven/org.yaml/snakeyaml@2.7?').name, 'org.yaml:snakeyaml');
  assert.deepEqual(parseNamedRelease('octoprint==1.8.2 on a web app'), { name: 'octoprint', version: '1.8.2', ecosystem: 'PyPI' });
  assert.equal(parseNamedRelease('release @grackle-ai/powerline@0.70.0. Do not').name, '@grackle-ai/powerline');
});

test('security facts: source code comparisons are not read as releases', () => {
  assert.equal(parseNamedRelease('pragma solidity ^0.4.2;\ncontract A { function f() { if (tot==2.0) {} } }'), null);
});

test('security facts: records that share a CVE count once', () => {
  const list = collapseVulns([
    { id: 'GHSA-cpwx-vrp4-4pq7', aliases: ['CVE-2025-27516'], summary: 'Jinja2 sandbox breakout', database_specific: { severity: 'MODERATE' }, affected: [{ ranges: [{ events: [{ introduced: '0' }, { fixed: '3.1.6' }] }] }] },
    { id: 'PYSEC-2026-1471', aliases: ['CVE-2025-27516'], affected: [] },
    { id: 'GO-2020-0001', aliases: ['GHSA-6vm3-jj99-7229', 'CVE-2020-36567'], affected: [] },
    { id: 'GHSA-6vm3-jj99-7229', aliases: ['CVE-2020-36567'], affected: [] },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'GHSA-cpwx-vrp4-4pq7');
  assert.deepEqual(list[0].fixed, ['3.1.6']);
  assert.equal(list[1].id, 'GHSA-6vm3-jj99-7229');
});

test('security facts: FriendsOfPHP advisory files parse in both list styles', () => {
  const flow = parseAdvisoryYaml("title:     Link injection\nlink:      https://x\ncve:       CVE-2020-5301\nbranches:\n    master:\n        time:     2016-06-06 09:50:45\n        versions: ['>=1.0.0', '<1.18.6']\nreference: composer://simplesamlphp/simplesamlphp\n");
  assert.equal(flow.cve, 'CVE-2020-5301');
  assert.deepEqual(flow.branches[0].versions, ['>=1.0.0', '<1.18.6']);
  assert.equal(advisoryMatches(flow, '1.17.2'), true);
  assert.equal(advisoryMatches(flow, '1.18.6'), false);
  const block = parseAdvisoryYaml("title: X\nbranches:\n    1.x:\n        time: 2020-01-01\n        versions:\n            - '>=1.0'\n            - '<1.5'\n    2.x:\n        time: 2020-01-01\n        versions: ['>=2.0', '<2.3']\n");
  assert.equal(block.branches.length, 2);
  assert.equal(advisoryMatches(block, '1.4.9'), true);
  assert.equal(advisoryMatches(block, '1.9'), false);
  assert.equal(advisoryMatches(block, '2.2'), true);
});

test('security facts: an advisory check says whether the version is affected', async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/vulns/GHSA-39gf-864w-pxw4')) {
      return new Response(JSON.stringify({
        id: 'GHSA-39gf-864w-pxw4', aliases: ['CVE-2022-2930'], summary: 'Unverified Password Change in OctoPrint',
        database_specific: { severity: 'MODERATE' },
        affected: [{ package: { name: 'octoprint', ecosystem: 'PyPI' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1.8.3' }] }] }],
      }), { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  t.after(() => { globalThis.fetch = original; });
  const hit = await answerSecurityFacts('Security check: octoprint==1.8.2. Is it affected by GHSA-39gf-864w-pxw4 (CVE-2022-2930)?');
  assert.equal(hit.verdict, 'Affected');
  assert.match(hit.summary, /Upgrade to 1\.8\.3 or later/);
  const miss = await answerSecurityFacts('Our scanner flags octoprint==1.8.3 for GHSA-39gf-864w-pxw4. True positive or not?');
  assert.equal(miss.verdict, 'False positive');
});

test('security facts: plain code review questions are left to the reviewer', async () => {
  assert.equal(await answerSecurityFacts("auth/session.py: response.set_cookie('session', token) # site is HTTPS only"), null);
});
