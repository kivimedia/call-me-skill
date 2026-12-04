// node --test any/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detect, saysStillWorking } from '../detect.mjs';

// Shapes taken from real session endings (names and ids invented).
export const POSITIVE = [
  'The thank-you email is drafted. Say **all**, **blue** or **green** whenever you are ready.',
  'If you meant holding everything until 28 Dec, reply **december** and I will change the card.',
  'The plan is at plans/leads-intro.md. Progress is noted on the card. Send it = d-1a2b3c4d5e + d-6f7a8b9c0d',
  'Step 4 of 12 is running. The clip stills still wait for **render** (recommended) or **notes**.',
  '1. **`paid`**: read the receipt and mark the row paid.\n2. **`again`**: one more passkey try.',
  'Both drafts are shown above in full. Should I send it to both of them?',
  'Phase 2 / 4 done: the importer is built and tested. Say all to run phases 3 and 4, or continue for phase 3 only.',
  'The migration is ready but it rewrites 1,200 rows. Want me to run it now?',
  'Two ways to fix the header:\n1. **inline**: patch the CSS on the page.\n2. **theme**: change the theme file.',
  'Everything is built. The release itself waits on you: it needs your yes before it goes live.',
  'The card is parked and the deploy is green. This one is your call.',
  'Which of the two logos should go on the invoice?',
  'The build passed and the URL returned 200.\n\nDo you want the same change on the staging site too?',
  'Reply yes to approve the refund preview, or no to drop it.',
];

export const NEGATIVE = [
  'The GPU is back to its normal load (about 3.3 GB used). A note with these numbers is on the card.',
  'Build still pending (started 10:56 local time). The watcher will tell me when the page is served.',
  'Email 3 is fully checked: 575 readers, nothing flagged. Email 4 is about a quarter done, roughly 15 minutes to go.',
  'Three fixes shipped. Nothing is running and nothing waits on you.',
  'The full account is in the notes file, plus how to pull the hourly report.',
  'Your message ended with a comma, so if there are more names to remove, send them and I will take them out.',
  'Done. The handoff is below.\n```\nStart the next phase. Say phase N / M at every checkpoint. Say all to keep going.\n```',
  '- **Build**: passed\n- **Tests**: 41 of 41\n- **Deploy**: live, not yet proven',
  'I replied all on the thread with the corrected date, as you asked.',
  'I would say a few words about the delay in the next update. It is already in the draft that went out.',
  'The release is running its checks (21 test runs active). Expected around 11:05. I will report back.',
  'Fixed the overflow at 390px and re-checked the page: no sideways scroll. Nothing to do.',
  '',
  // A message that only DESCRIBES the feature ("needs your decision" inside a "When ..." clause)
  // must not call.
  'call-me-any is on now. When any session in either VS Code window finishes and needs your decision, that session\'s tab comes to the front and you get a call. All three setup checks passed, and your Zoom share has ended, so nothing is holding calls.\n\n`/call-me-off` turns it off.\n\nThere hasn\'t been a live call yet. The first session that asks you something is the first real test. If that call doesn\'t come or lands on the wrong window, the log will show why.',
  'If a session needs your approval, it waits for you. That is how the gate works; nothing is pending now.',
];

for (const [i, m] of POSITIVE.entries()) {
  test(`positive #${i}: ${m.slice(0, 50)}`, () => {
    const r = detect(m);
    assert.equal(r.needs, true, `expected a call (reason: ${r.reason})`);
  });
}

for (const [i, m] of NEGATIVE.entries()) {
  test(`negative #${i}: ${m.slice(0, 50)}`, () => {
    const r = detect(m);
    assert.equal(r.needs, false, `expected no call, got reason "${r.reason}"`);
  });
}

test('your first name counts like "you"', () => {
  assert.equal(detect('The release is built. It now waits on Sam.', { name: 'Sam' }).needs, true);
  assert.equal(detect('The release is built. This one is Sam\'s call.', { name: 'Sam' }).needs, true);
  assert.equal(detect('The release is built. It now waits on Sam.').needs, false, 'no name set: a name is not "you"');
  assert.equal(detect('The release is built. It now waits on Sam.', { name: 'Robin' }).needs, false, 'someone else\'s name');
});

// An ask repeated while work still runs is not "done and needs you".
const STILL_WORKING = [
  'Free training: the final check is running, a second build and then the database tests (subagent build-check). The clip stills still wait for **render** (recommended) or **notes**.',
  'Free training, 12:25: the first full pass is done. Now a second pass re-runs everything that failed. Then it repeats the type checks and the build. After that it comes to me for review. The clip stills still wait for **render** (recommended) or **notes**.',
  'The deploy is still running. Meanwhile, say **all** to approve the copy.',
  'Two subagents are working in the background; I will report back when they finish.',
];
const DONE = [
  'Three fixes shipped. Nothing is running and nothing waits on you.',
  'The thank-you email is drafted. Say **all**, **blue** or **green** whenever you are ready.',
  'The build passed and the URL returned 200.\n\nDo you want the same change on the staging site too?',
  'Nothing is still running. Say **all** to send both.',
  'Done.\n```\nThe watcher is still running in the next session\n```\nSay **one** or **two**.',
];
for (const [i, m] of STILL_WORKING.entries()) {
  test(`still working #${i}: ${m.slice(0, 50)}`, () => assert.equal(saysStillWorking(m), true));
}
for (const [i, m] of DONE.entries()) {
  test(`done #${i}: ${m.slice(0, 50)}`, () => assert.equal(saysStillWorking(m), false));
}

// The checker must be able to fail. A detector that always says yes must fail at least one
// negative; one that always says no must fail at least one positive; and the suite must hold
// real cases (0 cases = fail, never pass).
test('suite can fail: planted broken detectors are caught', () => {
  assert.ok(POSITIVE.length >= 10 && NEGATIVE.length >= 10, 'too few planted cases');
  const alwaysYes = () => ({ needs: true });
  const alwaysNo = () => ({ needs: false });
  assert.ok(NEGATIVE.some((m) => alwaysYes(m).needs !== false), 'always-yes detector would pass');
  assert.ok(POSITIVE.some((m) => alwaysNo(m).needs !== true), 'always-no detector would pass');
});
