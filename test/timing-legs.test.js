import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legDeadline } from '../core/timing/legs.js';

test('day date: 11:59 PM EDT', () => {
  const r = legDeadline('Will X happen by March 31, 2027?', '2027-04-01T03:59:00Z');
  assert.equal(r.iso, '2027-03-31');
  assert.equal(r.ms, Date.parse('2027-04-01T03:59:00Z'));
});

test('day date: 11:59 PM EST', () => {
  const r = legDeadline('by January 31, 2027?', null);
  assert.equal(r.iso, '2027-01-31');
  assert.equal(r.ms, Date.parse('2027-02-01T04:59:00Z'));
});

test('month-only is the last day of the month (leap year too)', () => {
  assert.equal(legDeadline('by March 2027?', null).iso, '2027-03-31');
  assert.equal(legDeadline('by February 2028?', null).iso, '2028-02-29');
});

test('year-only and end-of-year are Dec 31', () => {
  assert.equal(legDeadline('by 2027?', null).iso, '2027-12-31');
  assert.equal(legDeadline('by end of 2027?', null).iso, '2027-12-31');
});

test('"before X" is the day before X', () => {
  assert.equal(legDeadline('before July 1, 2027?', null).iso, '2027-06-30');
  assert.equal(legDeadline('before 2028?', null).iso, '2027-12-31');
});

test('endDate more than 2 days away is excluded; null endDate accepted', () => {
  assert.deepEqual(legDeadline('by March 31, 2027?', '2027-04-04T03:59:00Z'), { excluded: 'end_date_mismatch' });
  assert.ok(legDeadline('by March 31, 2027?', '2027-04-02T03:59:00Z').iso);
  assert.equal(legDeadline('by March 31, 2027?', null).iso, '2027-03-31');
});

test('unparsable wording is excluded (abbreviated month, no date, invalid day, yearless)', () => {
  assert.deepEqual(legDeadline('by Mar 31, 2027?', null), { excluded: 'unparsed' });
  assert.deepEqual(legDeadline('Will it happen?', null), { excluded: 'unparsed' });
  assert.deepEqual(legDeadline('by February 30, 2027?', null), { excluded: 'unparsed' });
  assert.deepEqual(legDeadline('by March 31?', null), { excluded: 'unparsed' });
});

test('"before ... end of" wording is ambiguous and excluded, never guessed', () => {
  for (const q of ['before the end of 2027?', 'before end of 2027?', 'before the end of March 2027?']) {
    assert.deepEqual(legDeadline(q, null), { excluded: 'unparsed' }, q);
  }
});
