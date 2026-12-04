// node --test any/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleShows, stillWaiting, spokenLabel, openTasksFromText, speakable } from '../lib/session.mjs';

// Raw transcript lines in the shapes Claude Code writes.
const NOW = Date.parse('2026-11-26T12:00:00Z');
const at = (min) => new Date(NOW - min * 60000).toISOString();
const launchBash = (id, m) => `{"type":"user","timestamp":"${at(m)}","message":{"content":[{"type":"tool_result","content":"Command running in background with ID: ${id}. Output is being written to: x"}]}}`;
const launchAgent = (id, m) => `{"type":"user","timestamp":"${at(m)}","message":{"content":[{"type":"tool_result","content":[{"type":"text","text":"Async agent launched successfully. (internal)\\nagentId: ${id} (internal ID)"}]}]}}`;
const fgAgent = (id, m) => `{"type":"user","timestamp":"${at(m)}","message":{"content":[{"type":"tool_result","content":[{"type":"text","text":"Here is the result.\\nagentId: ${id} (internal ID)"}]}]}}`;
const event = (id, m) => `{"type":"queue-operation","operation":"enqueue","timestamp":"${at(m)}","content":"<task-notification>\\n<task-id>${id}</task-id>\\n<summary>Monitor event</summary>\\n<event>step done</event>\\n</task-notification>"}`;
const finished = (id, m, s = 'completed') => `{"type":"user","timestamp":"${at(m)}","message":{"content":"<task-notification>\\n<task-id>${id}</task-id>\\n<status>${s}</status>\\n<summary>done</summary>\\n</task-notification>"}}`;
const stopped = (id, m) => `{"type":"user","timestamp":"${at(m)}","message":{"content":[{"type":"tool_result","content":"{\\"message\\":\\"Successfully stopped task: ${id}\\"}"}]}}`;
const open = (...lines) => openTasksFromText(lines.join('\n'), NOW).map((t) => t.id).sort();

test('open tasks: background command with no result is running', () => {
  assert.deepEqual(open(launchBash('bgcmd001', 5)), ['bgcmd001']);
});
test('open tasks: a final status closes it (completed or failed)', () => {
  assert.deepEqual(open(launchBash('bgcmd001', 9), finished('bgcmd001', 2)), []);
  assert.deepEqual(open(launchBash('bgcmd002', 9), finished('bgcmd002', 2, 'failed')), []);
});
test('open tasks: a Monitor sending events with no status is running', () => {
  assert.deepEqual(open(event('bv0957kjd', 30), event('bv0957kjd', 1)), ['bv0957kjd']);
});
test('open tasks: a Monitor that expired is finished', () => {
  const expired = `{"type":"queue-operation","operation":"enqueue","timestamp":"${at(2)}","content":"<task-notification>\\n<task-id>buk7nyb01</task-id>\\n<summary>Monitor event</summary>\\n<event>[Monitor expired after 30m with 3 events]</event>\\n</task-notification>"}`;
  assert.deepEqual(open(event('buk7nyb01', 30), expired), []);
});
test('open tasks: async agent counts, a foreground agent result does not', () => {
  assert.deepEqual(open(launchAgent('a55ced42a9b11e75d', 10), fgAgent('a99999999999999ff', 10)), ['a55ced42a9b11e75d']);
});
test('open tasks: TaskStop closes it', () => {
  assert.deepEqual(open(launchBash('b57ads3il', 6), stopped('b57ads3il', 3)), []);
});
test('open tasks: an auto-backgrounded command counts', () => {
  const line = `{"type":"user","timestamp":"${at(4)}","message":{"content":[{"type":"tool_result","content":"Command did not complete within its 120s timeout and was moved to the background (ID: b57ads3il). Output is being written to: x"}]}}`;
  assert.deepEqual(open(line), ['b57ads3il']);
});
test('open tasks: launch text quoted inside another tool output does not count', () => {
  const quoted = `{"type":"user","timestamp":"${at(4)}","message":{"content":[{"type":"tool_result","content":"grep hit: ...\\"text\\\\\\":\\\\\\"Async agent launched successfully.\\\\nagentId: a55ced42a9b11e75d (internal ID) and Command running in background with ID: bquoted01"}]}}`;
  assert.deepEqual(open(quoted), []);
});
test('open tasks: nothing heard for over 3 hours is not counted', () => {
  assert.deepEqual(open(launchBash('oldtask01', 200)), []);
});

test('titleShows: full tab title in the window title', () => {
  assert.equal(titleShows('my-app ✦ Call-me-any command', 'Call-me-any command'), true);
});
test('titleShows: numbered and cut tab title', () => {
  assert.equal(titleShows('my-app ✦ #3 Pricing page redesign…', 'Pricing page redesign for spring'), true);
});
test('titleShows: a different session in that window', () => {
  assert.equal(titleShows('my-app ✦ Open items on the CRM', 'Call-me-any command'), false);
});
test('titleShows: a too-short cut segment does not match everything', () => {
  assert.equal(titleShows('my-app ✦ Pay…', 'Paying the designer $10'), false);
});
test('titleShows: empty session title never matches', () => {
  assert.equal(titleShows('my-app ✦ anything', ''), false);
});

const A = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const U = (text) => ({ type: 'user', message: { content: text } });
const TR = () => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } });

test('stillWaiting: turn ended on the message', () => {
  assert.equal(stillWaiting([U('go'), A('Say all?')], 'Say all?').waiting, true);
});
test('stillWaiting: you already replied', () => {
  assert.equal(stillWaiting([U('go'), A('Say all?'), U('all')], 'Say all?').waiting, false);
});
test('stillWaiting: a blocked Stop made the session keep working', () => {
  assert.equal(stillWaiting([U('go'), A('Say all?'), TR(), A('Fixed the draft first. Say all?')], 'Say all?').waiting, false);
});
test('stillWaiting: tool results are not your reply', () => {
  assert.equal(stillWaiting([U('go'), A('Say all?'), TR()], 'Say all?').waiting, true);
});

// Ids are never spoken. Tab titles in the shapes sessions get.
const NO_IDS = [
  ['Payment gateway support case 123456789', 'Payment gateway support case'],
  ['T-12345 Webhook login access', 'Webhook login access'],
  ['Mobile app release 6 (T-67890)', 'Mobile app release 6'],
  ['Portal password for someone@example.com', 'Portal password'],
  ['#3 Pricing page redesign…', 'Pricing page redesign'],
  ['Resend draft d-1a2b3c4d5e to Sam', 'Resend draft to Sam'],
  ['Login ticket LG-abcdef for the portal', 'Login ticket for the portal'],
  ['Check https://example.com/pricing layout', 'Check layout'],
  ['Helpdesk #432 reply', 'Helpdesk reply'],
];
for (const [title, want] of NO_IDS) {
  test(`spokenLabel drops ids: ${title}`, () => assert.equal(spokenLabel(title), want));
}
test('speakable: a /call-me message loses its ids too', () => {
  assert.equal(speakable('T-12345 import ran, case 123456789 still open'), 'import ran, case still open');
});

test('spokenLabel: strips tab number and ellipsis, caps length', () => {
  assert.equal(spokenLabel('#3 Pricing page redesign…'), 'Pricing page redesign');
  assert.equal(spokenLabel('one two three four five six seven eight nine').split(' ').length, 7);
  assert.equal(spokenLabel('', 'C:\\Users\\me\\projects\\my-app'), 'my-app');
  assert.equal(spokenLabel('', '/c:/projects/my-app/'), 'my-app');
  assert.equal(spokenLabel('', ''), 'a session');
});
