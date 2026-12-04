// node --test any/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { quietNow, isMeeting, meetingTitle, calendarMeetingNow, localMinutes } from '../lib/rules.mjs';

// A fixed time zone with no daylight saving, so the tests read the same on any machine.
const TZ = 'Asia/Tokyo'; // UTC+9
const R = (quiet) => ({ tz: TZ, quiet, meetings: { windows: true, calendars: [] } });
const at = (hm) => new Date(`2026-12-02T${hm}:00+09:00`);

test('localMinutes reads the rules time zone, not the machine clock', () => {
  assert.equal(localMinutes(at('23:05'), TZ), 23 * 60 + 5);
  assert.equal(localMinutes(new Date('2026-12-02T14:30:00Z'), TZ), 23 * 60 + 30);
});

test('quiet hours 23:00-07:00 cross midnight', () => {
  const r = R({ from: '23:00', to: '07:00' });
  for (const t of ['23:00', '23:59', '00:00', '03:30', '06:59']) assert.ok(quietNow(at(t), r), `${t} should be quiet`);
  for (const t of ['07:00', '07:01', '12:00', '22:59']) assert.equal(quietNow(at(t), r), null, `${t} should ring`);
  assert.match(quietNow(at('01:00'), r), /quiet hours \(23:00-07:00\)/);
});

test('a same-day window and an off switch', () => {
  assert.ok(quietNow(at('13:30'), R({ from: '13:00', to: '14:00' })));
  assert.equal(quietNow(at('14:00'), R({ from: '13:00', to: '14:00' })), null);
  assert.equal(quietNow(at('01:00'), R({ from: '23:00', to: '07:00', off: true })), null);
  assert.equal(quietNow(at('01:00'), R(null)), null);
});

const ev = (o) => ({ start: { dateTime: '2026-12-02T17:00:00+09:00' }, end: { dateTime: '2026-12-02T18:00:00+09:00' }, ...o });
const SAM = { name: 'Sam' };

test('meetings: attendees, video links, "X / <you>" naming, meeting words, Hebrew', () => {
  assert.ok(isMeeting(ev({ summary: 'Jordan / Sam', attendees: [{ self: true, responseStatus: 'accepted' }, { responseStatus: 'accepted' }] }), SAM));
  assert.ok(isMeeting(ev({ summary: 'Alex / Sam' }), SAM)); // no attendees, the "X / you" naming
  assert.ok(isMeeting(ev({ summary: 'Sam and Robin weekly' }), SAM));
  assert.ok(isMeeting(ev({ summary: 'Robin Lee (Meeting Sam for 15 minutes)' }), SAM));
  assert.ok(isMeeting(ev({ summary: 'Robin Lee', location: 'https://us02web.zoom.us/j/123' }), SAM));
  assert.ok(isMeeting(ev({ summary: 'x', hangoutLink: 'https://meet.google.com/abc-defg-hij' }), SAM));
  assert.ok(isMeeting(ev({ summary: 'Lunch meeting downtown' }), SAM));
  assert.ok(isMeeting(ev({ summary: 'פגישה עם רובין' }), SAM));
});

test('NOT meetings: task blocks, all-day, free, declined, zero-length, cancelled', () => {
  assert.equal(isMeeting(ev({ summary: 'Reconcile invoices' }), SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Migrate the reports job off the old server' }), SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Measure churn' }), SAM), false);
  assert.equal(isMeeting({ summary: 'Alex / Sam', start: { date: '2026-12-02' }, end: { date: '2026-12-03' } }, SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Alex / Sam', transparency: 'transparent' }), SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Alex / Sam', attendees: [{ self: true, responseStatus: 'declined' }, { responseStatus: 'accepted' }] }), SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Pay team call', end: { dateTime: '2026-12-02T17:00:00+09:00' } }), SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Alex / Sam', status: 'cancelled' }), SAM), false);
  assert.equal(isMeeting(ev({ summary: 'Focus', eventType: 'focusTime', attendees: [{ responseStatus: 'accepted' }] }), SAM), false);
});

test('meetingTitle: someone else\'s name or no name does not count, extra words do', () => {
  assert.equal(meetingTitle('Alex / Sam', { name: 'Robin' }), false);
  assert.equal(meetingTitle('Alex / Sam', { name: '' }), false);
  assert.equal(meetingTitle('Board council', { name: '' }), false);
  assert.equal(meetingTitle('Board council', { name: '', extraWords: ['council'] }), true);
  assert.equal(meetingTitle('Samantha / Alex', { name: 'Sam' }), false, 'a longer name is not a match');
});

test('meetingTitle: nicknames pair like the name, and only in the pairing shapes', () => {
  assert.equal(meetingTitle('Alex / Sammy', { name: 'Sam', names: ['Sammy'] }), true);
  assert.equal(meetingTitle('Sammy and Alex', { name: 'Sam', names: ['Sammy'] }), true);
  assert.equal(meetingTitle('Alex / Sammy', { name: 'Sam' }), false, 'no nickname set');
  assert.equal(meetingTitle('Sammy review notes', { name: 'Sam', names: ['Sammy'] }), false, 'a nickname alone is not a meeting');
  assert.ok(isMeeting(ev({ summary: 'Alex / Sammy' }), { name: 'Sam', names: ['Sammy'] }));
});

test('calendarMeetingNow picks the meeting you are in, the latest end when they overlap', () => {
  const list = [
    { start: '2026-12-02T17:00:00+09:00', end: '2026-12-02T18:00:00+09:00', summary: 'A' },
    { start: '2026-12-02T17:30:00+09:00', end: '2026-12-02T19:00:00+09:00', summary: 'B' },
    { start: '2026-12-02T20:00:00+09:00', end: '2026-12-02T21:00:00+09:00', summary: 'C' },
  ];
  const r = R(null);
  assert.equal(calendarMeetingNow(at('16:59'), r, list), null);
  assert.equal(calendarMeetingNow(at('17:10'), r, list).summary, 'A');
  assert.equal(calendarMeetingNow(at('17:45'), r, list).summary, 'B');
  assert.equal(calendarMeetingNow(at('19:00'), r, list), null); // end is exclusive
  assert.equal(calendarMeetingNow(at('20:30'), r, list).summary, 'C');
});
