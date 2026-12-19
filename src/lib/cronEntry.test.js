import test from 'node:test';
import assert from 'node:assert/strict';
import { cronEntryFor } from './cronEntry.js';

test('cronEntryFor puts the minute and weekday range in the right fields', () => {
  const r = cronEntryFor('Write a crontab entry that runs /usr/local/bin/backup.sh at 09:30 UTC every Monday through Friday, and state the command used to install it for the current user.');
  assert.equal(r.line, '30 9 * * 1-5 /usr/local/bin/backup.sh');
  assert.match(r.summary, /crontab -/);
});

test('cronEntryFor handles one day and ignores non-cron text', () => {
  assert.equal(cronEntryFor('crontab to run /opt/job.sh at 23:05 every Sunday').line, '5 23 * * 0 /opt/job.sh');
  assert.equal(cronEntryFor('Write a recipe for cookies'), null);
});
