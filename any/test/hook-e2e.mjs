// End-to-end run of the REAL hook.mjs with planted inputs, in dry mode (moves nothing, plays
// nothing). Usage: node any/test/hook-e2e.mjs <idleSessionIdWhoseLastMessageAsksYou> [<busySessionId>]
// Prints each case's log line and PASS/FAIL against the expected result.
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOG } from '../lib/state.mjs';
import { findTranscript, tailEntries, lastAssistantText } from '../lib/session.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, '..', 'hook.mjs');
const sid = process.argv[2];
if (!sid) { console.error('need a session id'); process.exit(2); }
const transcript = findTranscript(sid);
const real = lastAssistantText(tailEntries(transcript));

// Forget this test's earlier de-dupe marks so case 3 is a first call again.
const SEEN = path.join(path.dirname(LOG), 'any-seen.json');
try {
  const seen = JSON.parse(fs.readFileSync(SEEN, 'utf8'));
  for (const k of Object.keys(seen)) if (k.startsWith(sid) || k.startsWith('00000000-')) delete seen[k];
  fs.writeFileSync(SEEN, JSON.stringify(seen));
} catch {}

const run = (input) => {
  const before = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').length : 0;
  spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(input),
    env: { ...process.env, CALL_ME_ANY_FORCE_ON: '1', CALL_ME_ANY_DRY: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' },
    encoding: 'utf8',
    timeout: 120000,
  });
  const after = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').slice(before).trim() : '';
  const line = after.split('\n').filter(Boolean).pop() || '';
  try { return JSON.parse(line); } catch { return { result: `(no log line) ${line}` }; }
};

const stop = (session, msg) => ({ hook_event_name: 'Stop', session_id: session, transcript_path: findTranscript(session), cwd: os.homedir(), last_assistant_message: msg, stop_hook_active: false });
const cases = [
  ['no ask in a status report', stop(sid, 'Build still pending. The watcher will tell me when the page is served.'), /^no ask$/],
  ['fake session (not VS Code) does not call', stop('00000000-0000-4000-8000-000000000000', 'Say **all** or **one**.'), /another session|not a VS Code extension session/],
  ['real idle session ending on an ask: would call', stop(sid, real), /^dry run: would call$/],
  ['same ask again: de-duped', stop(sid, real), /already called/],
  ['a Stop that kept working: skipped', stop(sid, real + '\n\nSay **all**.'), /kept working/],
  ...(process.argv[3] ? [['a session with work still running: skipped', stop(process.argv[3], lastAssistantText(tailEntries(findTranscript(process.argv[3])))), /still working/]] : []),
  ['a message that asks while work runs: skipped', stop(sid, 'Free training: the final check is running, a second build and then the database tests (subagent build-check). The clip stills still wait for **render** (recommended) or **notes**.'), /still working/],
  ['AskUserQuestion: would call', { hook_event_name: 'PreToolUse', session_id: sid, transcript_path: transcript, cwd: os.homedir(), tool_name: 'AskUserQuestion', tool_use_id: `toolu_test_${Date.now()}`, tool_input: { questions: [{ question: 'Which one?' }] } }, /^dry run: would call$/],
];

let fail = 0;
for (const [name, input, want] of cases) {
  const rec = run(input);
  const ok = want.test(rec.result || '');
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} -> ${rec.result}${rec.wouldOpen ? ` | ${rec.wouldOpen}` : ''}${rec.titleMatches !== undefined ? ` | title matches: ${rec.titleMatches}` : ''}${rec.ms ? ` | ${rec.ms} ms` : ''}`);
}
console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
