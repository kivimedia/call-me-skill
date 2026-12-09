#!/usr/bin/env node
// Cursor and ChatGPT (Codex) chats for /call-me-any.
//
// appHook(app, input)  runs INSIDE the app's hook (hook.mjs): both apps wait for their hooks, so
//   it only decides "is this an ask, from a chat inside the real app?", then starts this file as
//   a hidden worker through WMI and returns (about a second).
// node app-worker.mjs <job.json>  the worker: settle, re-check, Zoom guard, lock, call, focus.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Win } from './lib/win.mjs';
import { isOn, withLock, alreadyCalled, log, DIR, userName } from './lib/state.mjs';
import { detect, saysStillWorking } from './detect.mjs';
import { tailEntries, spokenLabel } from './lib/session.mjs';
import {
  APPS, eventOf, scope, chatLink, appMessage, pickWindow,
  cursorLastAssistant, cursorStillWaiting, codexLastAssistant, codexStillWaiting, codexTitle, cursorTitle,
} from './lib/apps.mjs';
import { callApp, waitOutMeeting, waitForGap } from './call.mjs';
import { quietNow } from './lib/rules.mjs';
import { helperHandoff } from './lib/helper.mjs';

const SELF = fileURLToPath(import.meta.url);
const JOBS = path.join(DIR, 'jobs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const testMode = () => process.env.CALL_ME_ANY_FORCE_ON === '1';

/** In the hook process. Never throws, never prints (both apps read a hook's stdout). */
export async function appHook(app, input) {
  const ev = eventOf(app, input);
  if (!ev.kind) return; // a turn you stopped, an error, an event we do not use: nothing to log
  const sid = ev.sessionId;
  const base = { app, session: sid };
  if (!sid) { log({ ...base, kind: ev.kind, result: 'skipped: hook gave no chat id' }); return; }
  const hookAt = Date.now();
  let message = '', kind, key;
  if (ev.kind === 'stop') {
    message = app === 'codex'
      ? (input.last_assistant_message || codexLastAssistant(tailEntries(input.transcript_path)))
      : cursorLastAssistant(tailEntries(input.transcript_path));
    const d = detect(message, { name: userName() });
    if (!d.needs) { log({ ...base, kind: 'stop', result: 'no ask', reason: d.reason }); return; }
    if (saysStillWorking(message)) { log({ ...base, kind: 'stop', result: 'skipped: still working (message says work is running)', reason: d.reason }); return; }
    kind = `stop (${d.reason})`;
    key = sha(message);
  } else {
    kind = 'approval';
    // The command itself is never logged (it can carry secrets); only its hash.
    key = sha(`${input.turn_id || ''}:${JSON.stringify(input.tool_input ?? '')}`);
  }

  // Who started this hook decides whether it may call (scope(), in the worker). The tree above
  // this hook is read NOW, while the hook and its shell are alive, by the same helper start that
  // launches the worker: each process start costs seconds on a busy PC, and the app is waiting.
  // In test mode the walk starts at a real app process instead (CALL_ME_ANY_TEST_PID).
  const testPid = (testMode() && Number(process.env.CALL_ME_ANY_TEST_PID)) || 0;
  const job = {
    app, kind: ev.kind, kindLabel: kind, sessionId: sid, key, message, hookAt,
    hookPid: process.pid, testPid,
    transcript: input.transcript_path || null,
    cwd: input.cwd || (Array.isArray(input.workspace_roots) ? input.workspace_roots[0] : '') || '',
    tool: input.tool_name || null,
    dry: process.env.CALL_ME_ANY_DRY === '1',
    forceOn: testMode(),
    settleMs: testMode() && process.env.CALL_ME_ANY_SETTLE_MS ? Number(process.env.CALL_ME_ANY_SETTLE_MS) : null,
  };
  fs.mkdirSync(JOBS, { recursive: true });
  const file = path.join(JOBS, `${app}-${String(sid).slice(0, 8)}-${hookAt}.json`);
  fs.writeFileSync(file, JSON.stringify(job));
  const cmd = `"${process.execPath}" "${SELF}" "${file}"`;
  let r = helperHandoff(testPid || process.pid, `${file}.chain`, path.dirname(SELF), cmd);
  if (!r.ok && !fs.existsSync(`${file}.chain`)) {
    // No helper (csc missing, build failed): the slower PowerShell path does the same two steps.
    const win = new Win();
    try {
      const ch = await win.cmd({ op: 'chain', pid: testPid || process.pid }, 45000);
      fs.writeFileSync(`${file}.chain`, JSON.stringify(ch));
      r = await win.cmd({ op: 'launch', cmd, cwd: path.dirname(SELF) }, 30000);
      r.how = `powershell (${r.how || 'wmi'})`;
    } finally { win.close(); }
  }
  log({ ...base, kind, result: r.ok ? 'handed to the worker' : `worker did not start (${r.error || r.rc})`, worker: r.pid || null, how: r.how || null, hookMs: Date.now() - hookAt });
  if (!r.ok) for (const f of [file, `${file}.chain`]) try { fs.unlinkSync(f); } catch {}
}

function recheckFor(job) {
  return () => {
    const entries = tailEntries(job.transcript);
    if (!job.transcript || !entries.length) return null; // nothing to read: trust the hook
    const s = job.app === 'cursor' ? cursorStillWaiting(entries, job.message) : codexStillWaiting(entries, job.kind, job.hookAt);
    return s.waiting ? null : s.why;
  };
}

async function worker(file) {
  let job, chain = [];
  try { job = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { log({ kind: 'app worker', result: `error: job file unreadable (${e.message})` }); return; }
  try { chain = JSON.parse(fs.readFileSync(`${file}.chain`, 'utf8').replace(/^﻿/, '')).chain || []; } catch {}
  for (const f of [file, `${file}.chain`]) try { fs.unlinkSync(f); } catch {}
  // Old job files (a worker that never started) are cleared here.
  try { for (const f of fs.readdirSync(JOBS)) { const p = path.join(JOBS, f); if (Date.now() - fs.statSync(p).mtimeMs > 86400000) fs.unlinkSync(p); } } catch {}

  if (job.dry) process.env.CALL_ME_ANY_DRY = '1';
  const on = () => job.forceOn || isOn();
  const base = { app: job.app, session: job.sessionId, kind: job.kindLabel };
  // Only a chat inside the real Cursor / ChatGPT app calls (a test walk starts above the hook).
  const sc = scope(job.app, job.testPid ? [{ pid: job.hookPid, name: 'node.exe' }, ...chain] : chain);
  if (!sc.ok) { log({ ...base, result: `skipped: ${sc.why}`, chain: sc.path }); return; }
  job.mainPid = sc.mainPid;
  if (!on()) { log({ ...base, result: 'skipped: mode turned off' }); return; }
  if (alreadyCalled(`${job.app}:${job.sessionId}`, job.key)) { log({ ...base, result: 'skipped: already called for this' }); return; }

  // Settle: you may answer right away (approval prompts often are), or the chat keeps going.
  await sleep(job.settleMs ?? (job.kind === 'approval' ? 20000 : 4000));
  const recheck = recheckFor(job);
  const why = recheck();
  if (why) { log({ ...base, result: `skipped: ${why}` }); return; }

  const title = job.app === 'cursor' ? await cursorTitle(job.sessionId) : codexTitle(job.sessionId);
  const label = spokenLabel(title, job.cwd);
  const message = appMessage(job.app, job.kind, label);

  // Quiet hours (any-rules.json, default 23:00-07:00): no call, and no hold either.
  const q = quietNow();
  if (q) { log({ ...base, result: `skipped: ${q}` }); return; }

  // This worker runs detached (no hook timeout), so it can hold through a long meeting day;
  // quiet hours end the hold anyway.
  if (process.env.CALL_ME_ANY_DRY !== '1') {
    const m = await waitOutMeeting(8 * 3600 * 1000, (why) => log({ ...base, result: `holding: ${why}` }));
    if (m.quiet) { log({ ...base, result: `skipped: the meeting ran into ${m.quiet}` }); return; }
    if (m.stillIn) { log({ ...base, result: `held: still in a meeting after 8 hours (${m.why}), no call` }); return; }
    if (m.wasInMeeting) {
      const w = recheck();
      if (w) { log({ ...base, result: `skipped after the meeting: ${w}` }); return; }
    }
  }

  await withLock(async () => {
    // Back-to-back calls: the rules' gap first, then the checks (you may answer meanwhile).
    await waitForGap((ms) => log({ ...base, result: `waiting ${Math.round(ms / 1000)} s after the previous call` }));
    if (!on()) { log({ ...base, result: 'skipped: mode turned off' }); return; }
    const q2 = quietNow();
    if (q2) { log({ ...base, result: `skipped: ${q2}` }); return; }
    const w = recheck();
    if (w) { log({ ...base, result: `skipped: ${w}` }); return; }
    await callApp({
      app: job.app,
      appName: APPS[job.app].name,
      mainPid: job.mainPid,
      sessionId: job.sessionId,
      link: chatLink(job.app, job.sessionId),
      message,
      kind: job.kindLabel,
      title,
      skipIfWatching: true,
      maxIdleWaitMs: 90000,
      pick: (wins) => pickWindow(job.app, wins),
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  worker(process.argv[2]).catch((e) => log({ kind: 'app worker', result: `error: ${e.message}` })).finally(() => process.exit(0));
}
