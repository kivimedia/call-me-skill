// node --test any/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appOf, eventOf, scope, chatLink, appMessage, pickWindow,
  cursorLastAssistant, cursorStillWaiting, codexLastAssistant, codexStillWaiting, codexTitle,
} from '../lib/apps.mjs';

const ID = '11111111-2222-4333-8444-555555555555';
// The Cursor 3.22 stop payload shape (read from Cursor's hooks service).
const cursorStop = { conversation_id: ID, generation_id: 'g', model: 'm', status: 'completed', loop_count: 0, session_id: ID, hook_event_name: 'stop', cursor_version: '3.22.12', workspace_roots: ['/c:/projects/my-app'], user_email: null, transcript_path: 'x.jsonl' };

test('appOf: Cursor payload, Codex flag, Claude Code stays null', () => {
  assert.equal(appOf(cursorStop, []), 'cursor');
  assert.equal(appOf({ hook_event_name: 'Stop', session_id: ID }, ['node', 'hook.mjs', '--app', 'codex']), 'codex');
  assert.equal(appOf({ hook_event_name: 'Stop', session_id: ID, last_assistant_message: 'x' }, ['node', 'hook.mjs']), null);
  assert.equal(appOf({ hook_event_name: 'Stop' }, ['--app', 'nope']), null);
  assert.equal(appOf(null, []), null);
});

test('eventOf: Cursor lowercase stop only when completed', () => {
  assert.deepEqual(eventOf('cursor', cursorStop), { kind: 'stop', sessionId: ID });
  assert.equal(eventOf('cursor', { ...cursorStop, status: 'aborted' }).kind, null);
  assert.equal(eventOf('cursor', { ...cursorStop, status: 'error' }).kind, null);
  assert.equal(eventOf('cursor', { ...cursorStop, hook_event_name: 'preToolUse' }).kind, null);
});

test('eventOf: Codex Stop and PermissionRequest', () => {
  assert.deepEqual(eventOf('codex', { hook_event_name: 'Stop', session_id: ID }), { kind: 'stop', sessionId: ID });
  assert.deepEqual(eventOf('codex', { hook_event_name: 'PermissionRequest', session_id: ID }), { kind: 'approval', sessionId: ID });
  assert.equal(eventOf('codex', { hook_event_name: 'PreToolUse', session_id: ID }).kind, null);
});

const P = (name, pid) => ({ pid, ppid: 0, name });

test('scope: a Cursor chat (hook shell under Cursor.exe) is in, main = topmost Cursor.exe', () => {
  const chain = [P('node.exe', 1), P('cmd.exe', 2), P('Cursor.exe', 75664), P('Cursor.exe', 19192), P('explorer.exe', 12660)];
  const s = scope('cursor', chain);
  assert.equal(s.ok, true);
  assert.equal(s.mainPid, 19192);
});

test('scope: cursor-agent in a terminal, or a script, is out', () => {
  assert.equal(scope('cursor', [P('node.exe', 1), P('cmd.exe', 2), P('WindowsTerminal.exe', 3), P('explorer.exe', 4)]).ok, false);
  assert.equal(scope('cursor', [P('node.exe', 1), P('node.exe', 2), P('Cursor.exe', 3)]).ok, false);
  assert.equal(scope('cursor', [P('node.exe', 1), P('powershell.exe', 2)]).ok, false);
});

test('scope: a ChatGPT app chat (shell < codex.exe < ChatGPT.exe) is in, main = topmost ChatGPT.exe', () => {
  const chain = [P('node.exe', 1), P('powershell.exe', 2), P('codex.exe', 18224), P('ChatGPT.exe', 18304), P('ChatGPT.exe', 10624), P('explorer.exe', 9)];
  const s = scope('codex', chain);
  assert.equal(s.ok, true);
  assert.equal(s.mainPid, 10624);
  // the sandbox wrapper may sit in between
  assert.equal(scope('codex', [P('node.exe', 1), P('powershell.exe', 2), P('codex.exe', 3), P('codex.exe', 4), P('ChatGPT.exe', 5)]).ok, true);
});

test('scope: Codex in VS Code, headless codex exec, nested helpers and ChatGPT without codex are out', () => {
  assert.equal(scope('codex', [P('node.exe', 1), P('powershell.exe', 2), P('codex.exe', 3), P('Code.exe', 4)]).ok, false);
  assert.equal(scope('codex', [P('node.exe', 1), P('powershell.exe', 2), P('codex.exe', 3), P('bash.exe', 4), P('WindowsTerminal.exe', 5)]).ok, false);
  assert.equal(scope('codex', [P('node.exe', 1), P('powershell.exe', 2), P('codex.exe', 3), P('node_repl.exe', 4), P('codex.exe', 5), P('ChatGPT.exe', 6)]).ok, false);
  assert.equal(scope('codex', [P('node.exe', 1), P('powershell.exe', 2), P('ChatGPT.exe', 3)]).ok, false);
});

test('chatLink: the two deep links, and no link for an odd id', () => {
  assert.equal(chatLink('cursor', ID), `cursor://anysphere.cursor-deeplink/background-agent?bcId=${ID}`);
  assert.equal(chatLink('codex', '01a21789-d3fe-7c60-a33a-ab3e0c54a62e'), 'codex://threads/01a21789-d3fe-7c60-a33a-ab3e0c54a62e');
  assert.equal(chatLink('codex', 'x&evil=1'), null);
  assert.equal(chatLink('codex', ''), null);
  assert.equal(chatLink('nope', ID), null);
});

test('appMessage and pickWindow', () => {
  assert.equal(appMessage('cursor', 'stop', 'Billing export'), 'the Billing export chat in Cursor needs your decision');
  assert.equal(appMessage('codex', 'approval', 'Release notes'), 'the Release notes chat in ChatGPT is waiting for your approval');
  const w = [{ hwnd: 1, title: 'my-app - Cursor' }, { hwnd: 2, title: 'Cursor Agents' }];
  assert.equal(pickWindow('cursor', w).hwnd, 2);
  assert.equal(pickWindow('codex', [{ hwnd: 7, title: 'ChatGPT' }]).hwnd, 7);
  assert.equal(pickWindow('cursor', [{ hwnd: 1, title: 'a - Cursor' }, { hwnd: 3, title: 'b - Cursor' }]), null);
});

const ca = (text) => ({ role: 'assistant', message: { content: [{ type: 'text', text }] } });
const cu = (text) => ({ role: 'user', message: { content: [{ type: 'text', text: `<user_query>${text}</user_query>` }] } });
const ASK = 'Both fixes are ready.\n\nSay **all** to ship both.';

test('Cursor transcript: last assistant text, still waiting, replied, kept working', () => {
  const t = [cu('ship it'), ca('Looking.'), ca(ASK), { type: 'turn_ended', status: 'success' }];
  assert.equal(cursorLastAssistant(t), ASK);
  assert.equal(cursorStillWaiting(t, ASK).waiting, true);
  assert.equal(cursorStillWaiting([...t, cu('all')], ASK).waiting, false);
  assert.equal(cursorStillWaiting([...t, ca('Shipping both now.')], ASK).waiting, false);
  assert.equal(cursorLastAssistant([]), '');
});

const cx = (ts, type, payload) => ({ timestamp: new Date(ts).toISOString(), type, payload });

test('Codex transcript: last assistant text from either record type', () => {
  assert.equal(codexLastAssistant([cx(1, 'event_msg', { type: 'agent_message', message: 'Reply **yes** to push.' })]), 'Reply **yes** to push.');
  assert.equal(codexLastAssistant([cx(1, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Say all' }] })]), 'Say all');
  assert.equal(codexLastAssistant([cx(1, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] })]), '');
});

test('Codex re-check: Stop waits until a new turn; approval waits until anything happens', () => {
  const at = Date.parse('2026-11-26T12:00:00Z');
  const before = [cx(at - 5000, 'event_msg', { type: 'agent_message', message: 'Say all' }), cx(at - 4000, 'event_msg', { type: 'task_complete' })];
  assert.equal(codexStillWaiting(before, 'stop', at).waiting, true);
  assert.equal(codexStillWaiting([...before, cx(at + 9000, 'event_msg', { type: 'user_message', message: 'all' })], 'stop', at).waiting, false);
  assert.equal(codexStillWaiting([...before, cx(at + 9000, 'event_msg', { type: 'token_count' })], 'stop', at).waiting, true);
  // approval
  assert.equal(codexStillWaiting([...before, cx(at + 1000, 'event_msg', { type: 'exec_approval_request' }), cx(at + 2000, 'event_msg', { type: 'token_count' })], 'approval', at).waiting, true);
  assert.equal(codexStillWaiting([...before, cx(at + 8000, 'response_item', { type: 'function_call_output', output: 'ok' })], 'approval', at).waiting, false);
});

test('codexTitle reads session_index.jsonl, newest line wins', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cma-')), 'session_index.jsonl');
  fs.writeFileSync(f, [
    JSON.stringify({ id: ID, thread_name: 'Old name', updated_at: '1' }),
    JSON.stringify({ id: 'other', thread_name: 'Not this', updated_at: '2' }),
    JSON.stringify({ id: ID, thread_name: 'Release notes', updated_at: '3' }),
  ].join('\n'));
  assert.equal(codexTitle(ID, f), 'Release notes');
  assert.equal(codexTitle('missing', f), '');
  assert.equal(codexTitle(ID, f + '.nope'), '');
});
