import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupGithubCi, repoCandidates, readRunId, readSha } from './githubChecks.js';

function stubGithub(t, routes) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const path = String(url).replace('https://api.github.com', '');
    if (!String(url).startsWith('https://api.github.com')) return original(url, init);
    const body = routes[path];
    return body ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{}', { status: 404 });
  };
  t.after(() => { globalThis.fetch = original; });
}

test('reads the repo, run id and commit out of a question', () => {
  const q = 'Apply the patch from astral-sh/ruff (revision c117517efdabbf8ff1038ec9112a323a57142b82). Run ID 44530787552.';
  assert.deepEqual(repoCandidates(q), ['astral-sh/ruff']);
  assert.equal(readRunId(q), '44530787552');
  assert.equal(readSha(q), 'c117517efdabbf8ff1038ec9112a323a57142b82');
});

test('a finished run is answered from GitHub with its real conclusion', async (t) => {
  stubGithub(t, { '/repos/o1/r1/actions/runs/123456789': { id: 123456789, name: 'ci', event: 'push', status: 'completed', conclusion: 'failure', head_sha: 'abcdef1234567' } });
  const out = await lookupGithubCi('Did o1/r1 run 123456789 pass?');
  assert.equal(out.verdict, 'Incorrect');
  assert.match(out.summary, /completed with conclusion failure/);
});

test('a run that has not finished is reported as having no conclusion', async (t) => {
  stubGithub(t, { '/repos/o2/r2/actions/runs/222222222': { id: 222222222, name: 'ci', status: 'queued', conclusion: null, head_sha: 'abcdef1234567' } });
  const out = await lookupGithubCi('Check o2/r2 run 222222222');
  assert.equal(out.verdict, 'Cannot tell');
  assert.match(out.summary, /no conclusion yet/);
});

test('a commit is judged from all its checks and a failing one is named', async (t) => {
  stubGithub(t, { '/repos/o3/r3/commits/abc1234/check-runs?per_page=100': { check_runs: [
    { name: 'lint', status: 'completed', conclusion: 'success' },
    { name: 'unit tests', status: 'completed', conclusion: 'failure' },
  ] } });
  const out = await lookupGithubCi('o3/r3@abc1234 did CI pass?');
  assert.equal(out.verdict, 'Incorrect');
  assert.match(out.summary, /unit tests \(failure\)/);
});

test('no record on GitHub means no answer from here, so the model judges instead', async (t) => {
  stubGithub(t, {});
  assert.equal(await lookupGithubCi('Did o4/r4 run 444444444 pass?'), null);
  assert.equal(await lookupGithubCi('Is the patch verified?'), null);
});

test('repoCandidates finds a repo that ends the question with a question mark', () => {
  assert.equal(repoCandidates('What was the conclusion of run 34730395774 of BurntSushi/ripgrep?')[0], 'BurntSushi/ripgrep');
});
