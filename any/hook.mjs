#!/usr/bin/env node
// Global hook for /call-me-any. Installed in ~/.claude/settings.json (by `call-me-skill any install`)
// as an ASYNC hook on:
//   Stop                       -> call if the final message needs you (detect.mjs)
//   PreToolUse AskUserQuestion -> always a decision, call
// Off (no flag file) = exits in milliseconds. Never blocks the session, never prints.
import crypto from 'node:crypto';
import { isOn, flagInfo, withLock, alreadyCalled, log, userName } from './lib/state.mjs';
import { detect, saysStillWorking } from './detect.mjs';
import { findTranscript, tailEntries, lastAssistantText, stillWaiting, questionAnswered, sessionTitle, spokenLabel, openBackgroundTasks } from './lib/session.mjs';
import { callSession, waitOutMeeting, waitForGap } from './call.mjs';
import { appOf } from './lib/apps.mjs';
import { appHook } from './app-worker.mjs';
import { quietNow } from './lib/rules.mjs';

// CALL_ME_ANY_FORCE_ON=1 is for tests only (runs this one hook without turning the mode on).
// A flag file with {"on": false, "trace": true} logs that the hook ran in a session, calls nobody.
if (!isOn() && process.env.CALL_ME_ANY_FORCE_ON !== '1') {
  if (flagInfo()?.trace) {
    let buf = '';
    process.stdin.on('data', (d) => { buf += d; });
    process.stdin.on('end', () => {
      try { const i = JSON.parse(buf); log({ session: i.session_id, kind: 'trace', event: i.hook_event_name, result: 'hook ran (mode off)' }); } catch {}
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000);
  } else {
    process.exit(0);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);

async function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    const t = setTimeout(() => resolve(buf), 5000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { buf += d; });
    process.stdin.on('end', () => { clearTimeout(t); resolve(buf); });
  });
}

async function main() {
  let input;
  try { input = JSON.parse(await readStdin()); } catch { return; }
  // Cursor (runs these same Claude-format hooks) and the ChatGPT app (Codex, `--app codex` in
  // ~/.codex/hooks.json) take their own path: app-worker.mjs.
  const app = appOf(input, process.argv);
  if (app) { await appHook(app, input); return; }
  const ev = input.hook_event_name;
  const sid = input.session_id;
  if (!sid) return;
  // Cheap pre-filter; the process-tree check in callSession is the real one.
  const ep = process.env.CLAUDE_CODE_ENTRYPOINT;
  if (ep && ep !== 'claude-vscode') return;

  const transcript = findTranscript(sid, input.transcript_path);
  let kind, key, message, recheck;

  if (ev === 'Stop') {
    const msg = input.last_assistant_message || lastAssistantText(tailEntries(transcript));
    const d = detect(msg, { name: userName() });
    if (!d.needs) { log({ session: sid, kind: 'stop', result: 'no ask', reason: d.reason }); return; }
    // Not done yet: work still running. It will end its turn again when the work lands, and
    // calls then if the ask still stands.
    if (saysStillWorking(msg)) { log({ session: sid, kind: 'stop', result: 'skipped: still working (message says work is running)', reason: d.reason }); return; }
    const open = openBackgroundTasks(transcript);
    if (open.length) { log({ session: sid, kind: 'stop', result: `skipped: still working (${open.length} background task${open.length > 1 ? 's' : ''} running)`, reason: d.reason, open: open.map((t) => t.id) }); return; }
    kind = `stop (${d.reason})`;
    key = sha(msg);
    recheck = () => { const s = stillWaiting(tailEntries(transcript), msg); return s.waiting ? null : s.why; };
  } else if (ev === 'PreToolUse' && input.tool_name === 'AskUserQuestion') {
    const q = input.tool_input?.questions?.[0]?.question || '';
    kind = 'question';
    key = input.tool_use_id || sha(q);
    recheck = () => (questionAnswered(tailEntries(transcript), input.tool_use_id) ? 'question already answered' : null);
  } else {
    return;
  }

  if (alreadyCalled(sid, key)) { log({ session: sid, kind, result: 'skipped: already called for this' }); return; }

  // Settle: another Stop hook may block this stop and keep the session working.
  await sleep(ev === 'Stop' ? 4000 : 3000);
  const why = recheck();
  if (why) { log({ session: sid, kind, result: `skipped: ${why}` }); return; }

  const label = spokenLabel(sessionTitle(tailEntries(transcript)), input.cwd);
  message = ev === 'Stop' ? `the ${label} session needs your decision` : `the ${label} session has a question for you`;

  // Quiet hours (any-rules.json, default 23:00-07:00): no call, and no hold either.
  const q = quietNow();
  if (q) { log({ session: sid, kind, result: `skipped: ${q}` }); return; }

  // In a meeting (Zoom / Meet window, or your calendar): hold (no sound, no focus jump onto a
  // shared screen), call after it. Bounded by the hook's own timeout in settings.json (7800 s).
  if (process.env.CALL_ME_ANY_DRY !== '1') {
    const m = await waitOutMeeting(2 * 3600 * 1000, (why) => log({ session: sid, kind, result: `holding: ${why}` }));
    if (m.quiet) { log({ session: sid, kind, result: `skipped: the meeting ran into ${m.quiet}` }); return; }
    if (m.stillIn) { log({ session: sid, kind, result: `held: still in a meeting after 2 hours (${m.why}), no call` }); return; }
    if (m.wasInMeeting) {
      const w = recheck();
      if (w) { log({ session: sid, kind, result: `skipped after the meeting: ${w}` }); return; }
    }
  }

  await withLock(async () => {
    // Back-to-back calls: give you the rules' gap to answer the last one first. The checks
    // below run after it, so an ask you answered meanwhile does not ring.
    await waitForGap((ms) => log({ session: sid, kind, result: `waiting ${Math.round(ms / 1000)} s after the previous call` }));
    // Turned off while this call was held (a meeting, the lock): no call.
    if (!isOn() && process.env.CALL_ME_ANY_FORCE_ON !== '1') { log({ session: sid, kind, result: 'skipped: mode turned off' }); return; }
    const q2 = quietNow();
    if (q2) { log({ session: sid, kind, result: `skipped: ${q2}` }); return; }
    const why2 = recheck(); // the lock wait can be long; you may have answered meanwhile
    if (why2) { log({ session: sid, kind, result: `skipped: ${why2}` }); return; }
    await callSession({
      sessionId: sid,
      transcript,
      startPid: process.pid,
      message,
      kind,
      requireVSCode: true,
      skipIfWatching: true,
      maxIdleWaitMs: 120000,
    });
  });
}

if (isOn() || process.env.CALL_ME_ANY_FORCE_ON === '1') {
  main().catch((e) => log({ kind: 'hook', result: `error: ${e.message}` })).finally(() => process.exit(0));
}
