#!/usr/bin/env node
// Bring a Claude Code session's own VS Code tab to the front, then call you out loud.
//
// CLI (plain /call-me, from inside a session):
//   call-me-skill call "<msg>" [--no-intro] [--no-focus]
//   (same as: node <package>/any/call.mjs --message "<msg>")
// Library (hook.mjs): callSession({...})
//
// Focus path: claude.exe -> parent Code.exe extension host -> window id (renderer.log)
//   -> vscode://anthropic.claude-code/open?session=<id>&windowId=<n>
// VS Code routes the URL to that window, the extension reveals the session's tab, and the
// window force-focuses itself. Fallback: find the window whose title shows the tab, foreground it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Win } from './lib/win.mjs';
import { findTranscript, tailEntries, sessionTitle, windowIdForExtHost, titleShows, registryEntry, registryByPid, speakable } from './lib/session.mjs';
import { log, noteCallEnded, lastCallEnded } from './lib/state.mjs';
import { readRules, quietNow, calendarMeetingNow, hhmm, gapWaitMs } from './lib/rules.mjs';

// call-me-any ships inside the call-me-skill package: the CLI is one folder up.
const SKILL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function jumpTo(desktop, hwnd) {
  if (!desktop) return false;
  try {
    const mod = await import(pathToFileURL(path.join(SKILL_DIR, 'src', 'desktop.mjs')).href);
    mod.jumpToDesktop(desktop, hwnd);
    return true;
  } catch {
    return false;
  }
}

/** Point the Win+Ctrl+J daemon (last-call.json) at the window you were actually moved to. */
function pinHotkey(hwnd, desktop) {
  const f = path.join(os.homedir(), '.config', 'call-me-skill', 'last-call.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.window_handle = hwnd;
    if (desktop) j.desktop_index = desktop;
    j.focus_used = 'call-me-any: moved window';
    fs.writeFileSync(f, JSON.stringify(j, null, 2));
  } catch {}
}

function speak(message, { hwnd, noIntro, stable } = {}) {
  const cli = path.join(SKILL_DIR, 'bin', 'call-me-skill');
  if (!fs.existsSync(cli)) return { ok: false, error: 'call-me-skill CLI not found' };
  // Ids, case numbers, emails and links are never spoken: they mean nothing out loud.
  const said = speakable(message) || 'your turn';
  const args = [cli, 'speak', said];
  if (noIntro) args.push('--no-intro');
  if (stable) args.push('--stable');
  // The session comes to the front anyway, so "calling from desktop N" is left out.
  args.push('--no-desktop');
  const env = { ...process.env };
  if (hwnd) env.CALL_ME_HWND = String(hwnd);
  const r = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 90000, windowsHide: true });
  return { ok: r.status === 0, status: r.status, out: (r.stdout || '').trim().slice(-300), err: (r.stderr || '').trim().slice(-300) };
}

/**
 * @param {object} o
 * @param {string} o.sessionId
 * @param {number} o.startPid       a process inside the session (the hook or the Bash tool)
 * @param {string} o.message        what to say after "<name>, <address>,"
 * @param {string} [o.transcript]
 * @param {boolean} [o.requireVSCode=true]   hook mode: not a VS Code extension session = no call
 * @param {boolean} [o.skipIfWatching=false] hook mode: you are on that tab and active = no call
 * @param {boolean} [o.focus=true]
 * @param {number} [o.maxIdleWaitMs=120000]  never steal focus mid-typing; wait for a pause
 */
export async function callSession(o) {
  const t0 = Date.now();
  const rec = { session: o.sessionId, kind: o.kind || 'call', message: o.message };
  const win = new Win();
  try {
    // Which claude.exe runs this session: Claude Code's registry first (the parent walk breaks
    // inside Git Bash), then CLAUDE_PID, then walking up from a process inside the session.
    const reg = registryEntry(o.sessionId);
    rec.entrypoint = reg?.entrypoint;
    const envPid = Number(process.env.CLAUDE_PID) || 0;
    const startPid = reg?.pid || (o.sessionId === process.env.CLAUDE_CODE_SESSION_ID ? envPid : 0) || o.startPid;
    const anc = await win.cmd({ op: 'ancestry', pid: startPid }, 45000);
    rec.claudePid = anc.claudePid; rec.extPid = anc.extPid; rec.mainPid = anc.mainPid;
    // The claude.exe we found must be THIS session's (a fallback walk can land on another one).
    const owner = registryByPid(anc.claudePid);
    if (owner && owner.sessionId !== o.sessionId) {
      rec.result = 'skipped: that claude.exe belongs to another session';
      return rec;
    }
    // Only a session the registry confirms live gets the reveal link: an unknown id would make
    // the extension open a new tab for it.
    const confirmed = !!owner && owner.sessionId === o.sessionId;
    rec.confirmed = confirmed;
    const isVSCode = !!(anc.ok && anc.isExtHost) && (!reg || reg.entrypoint === 'claude-vscode');
    if (!isVSCode && o.requireVSCode !== false) {
      rec.result = 'skipped: not a VS Code extension session';
      rec.chain = (anc.chain || []).map((c) => c.name).join('<');
      return rec;
    }

    const entries = tailEntries(findTranscript(o.sessionId, o.transcript));
    const title = sessionTitle(entries);
    rec.title = title;
    const windowId = isVSCode && confirmed ? windowIdForExtHost(anc.extPid, anc.mainStart) : 0;
    rec.windowId = windowId;

    if (o.skipIfWatching && isVSCode) {
      const st = await win.cmd({ op: 'state', mainPid: anc.mainPid });
      if (st.fg && st.fg.pid === anc.mainPid && titleShows(st.fg.title, title) && st.idleMs < 60000) {
        rec.result = 'skipped: you are on that session right now';
        return rec;
      }
    }

    if (process.env.CALL_ME_ANY_DRY === '1') {
      // Test mode: report what would happen, move nothing, play nothing.
      const st = await win.cmd({ op: 'state', mainPid: anc.mainPid });
      const hits = (st.windows || []).filter((w) => titleShows(w.title, title));
      rec.result = 'dry run: would call';
      rec.wouldOpen = windowId ? `vscode://anthropic.claude-code/open?session=${o.sessionId}&windowId=${windowId}` : null;
      rec.titleMatches = hits.length;
      return rec;
    }

    // In a meeting: never speak into it or pull VS Code onto a shared screen.
    // (The hook waits a meeting out BEFORE taking the call lock, see waitOutMeeting.)
    const mt = await meetingNow(win);
    if (mt.inMeeting) {
      rec.result = `held: ${mt.why}, no call`;
      return rec;
    }

    // 1. SPEAK FIRST, move you only after the voice is done. The voice is your cue to take your
    //    hands off the keyboard; playback blocks until it ends.
    //    The spoken desktop number comes from a best-guess window before anything moves.
    const pre = isVSCode ? await win.cmd({ op: 'state', mainPid: anc.mainPid }) : { windows: [] };
    const preHits = (pre.windows || []).filter((w) => titleShows(w.title, title));
    const desks = new Set((pre.windows || []).map((w) => w.desktop));
    const hint = preHits.length === 1 ? preHits[0].hwnd : (desks.size === 1 && pre.windows.length ? pre.windows[0].hwnd : 0);
    const s = speak(o.message, { hwnd: hint, noIntro: o.noIntro, stable: true });
    rec.spoke = s.ok; if (!s.ok) rec.speakError = s.err || s.out || s.error || `exit ${s.status}`;

    // 2. THEN MOVE YOU, once your hands are off (keys must never land in the wrong session).
    let target = 0;
    if (o.focus !== false && isVSCode) {
      const maxWait = o.maxIdleWaitMs ?? 90000;
      const idle = await win.cmd({ op: 'idle', minIdleMs: 1500, maxWaitMs: maxWait }, maxWait + 15000);
      rec.idleWaitMs = idle.waitedMs;
      if (!idle.ok) {
        rec.focus = 'not moved: you kept typing after the voice';
      } else {
        if (windowId) {
          const url = `vscode://anthropic.claude-code/open?session=${encodeURIComponent(o.sessionId)}&windowId=${windowId}`;
          await win.cmd({ op: 'open', url });
          for (let i = 0; i < 8; i++) {
            await sleep(500);
            const st = await win.cmd({ op: 'state', mainPid: anc.mainPid });
            if (st.fg && st.fg.pid === anc.mainPid && titleShows(st.fg.title, title)) {
              target = st.fg.hwnd; rec.focus = 'vscode url'; rec.desktop = st.fg.desktop; break;
            }
          }
        }
        if (!target) {
          // Fallback: the window whose title shows this session's tab.
          const st = await win.cmd({ op: 'state', mainPid: anc.mainPid });
          const hits = (st.windows || []).filter((w) => titleShows(w.title, title));
          if (hits.length === 1) {
            const w = hits[0];
            if (w.onCurrent === 0) await jumpTo(w.desktop, w.hwnd);
            const f = await win.cmd({ op: 'force', hwnd: w.hwnd });
            target = w.hwnd; rec.desktop = w.desktop;
            rec.focus = f.ok ? 'title match + force' : 'title match (Windows refused the foreground; Win+Ctrl+J goes there)';
          } else {
            rec.focus = hits.length ? `ambiguous: ${hits.length} windows show this title` : (windowId ? 'url sent, window title never showed the session' : 'no window id and no title match');
          }
        } else {
          const st = await win.cmd({ op: 'state', mainPid: anc.mainPid });
          if (st.fg && st.fg.hwnd === target && st.fg.onCurrent === 0) await jumpTo(st.fg.desktop, target);
        }
      }
    }
    if (!target && preHits.length === 1) { target = preHits[0].hwnd; rec.desktop = preHits[0].desktop; }
    rec.hwnd = target;
    // 3. Aim Win+Ctrl+J at the window you were moved to (speak saved its best guess before the move).
    if (target) pinHotkey(target, rec.desktop);
    rec.result = s.ok ? 'called' : 'speak failed';
    return rec;
  } catch (e) {
    rec.result = `error: ${e.message}`;
    return rec;
  } finally {
    win.close();
    rec.ms = Date.now() - t0;
    if (rec.spoke) noteCallEnded();
    log(rec);
  }
}

/**
 * Back-to-back calls: wait until the rules' gapSec has passed since the last call that spoke
 * ended, so you can answer the session you were just moved to. Call it while holding the lock.
 * Returns the ms waited (0 = none).
 */
export async function waitForGap(onWait) {
  const ms = gapWaitMs(lastCallEnded(), Date.now(), readRules());
  if (ms > 0) {
    if (onWait) onWait(ms);
    await sleep(ms);
  }
  return ms;
}

/**
 * Cursor or the ChatGPT app: call you, then bring that app to the front on that chat.
 * Same order as callSession (voice first, then move you once your hands are off).
 * @param {object} o  {app, appName, mainPid, sessionId, link, message, kind, skipIfWatching, maxIdleWaitMs, pick}
 *                    pick(windows) -> the window to bring forward when the link does not.
 */
export async function callApp(o) {
  const t0 = Date.now();
  const rec = { app: o.app, session: o.sessionId, kind: o.kind || 'call', message: o.message, mainPid: o.mainPid };
  const win = new Win();
  try {
    const st0 = await win.cmd({ op: 'state', mainPid: o.mainPid });
    const wins = st0.windows || [];
    rec.windows = wins.length;
    // You are in that app and active: you can see the chat finish there (its list marks it).
    if (o.skipIfWatching && st0.fg && st0.fg.pid === o.mainPid && st0.idleMs < 60000) {
      rec.result = `skipped: you are in ${o.appName} right now`;
      return rec;
    }
    if (process.env.CALL_ME_ANY_DRY === '1') {
      const w = o.pick(wins);
      rec.result = 'dry run: would call';
      rec.wouldOpen = o.link;
      rec.wouldFront = w ? { hwnd: w.hwnd, title: w.title, desktop: w.desktop } : null;
      return rec;
    }
    const mt = await meetingNow(win);
    if (mt.inMeeting) { rec.result = `held: ${mt.why}, no call`; return rec; }

    // 1. SPEAK FIRST.
    const hint = o.pick(wins);
    const s = speak(o.message, { hwnd: hint?.hwnd || 0, stable: true });
    rec.spoke = s.ok; if (!s.ok) rec.speakError = s.err || s.out || s.error || `exit ${s.status}`;

    // 2. THEN MOVE YOU, once your hands are off.
    let target = 0;
    const maxWait = o.maxIdleWaitMs ?? 90000;
    const idle = await win.cmd({ op: 'idle', minIdleMs: 1500, maxWaitMs: maxWait }, maxWait + 15000);
    rec.idleWaitMs = idle.waitedMs;
    if (!idle.ok) {
      rec.focus = 'not moved: you kept typing after the voice';
    } else {
      if (o.link) {
        await win.cmd({ op: 'open', url: o.link });
        for (let i = 0; i < 8; i++) {
          await sleep(500);
          const st = await win.cmd({ op: 'state', mainPid: o.mainPid });
          if (st.fg && st.fg.pid === o.mainPid) { target = st.fg.hwnd; rec.desktop = st.fg.desktop; rec.focus = 'chat link'; break; }
        }
      }
      if (!target) {
        // The link opened the chat but the window stayed behind (or no link): bring it forward.
        const st = await win.cmd({ op: 'state', mainPid: o.mainPid });
        const w = o.pick(st.windows || []);
        if (w) {
          if (w.onCurrent === 0) await jumpTo(w.desktop, w.hwnd);
          const f = await win.cmd({ op: 'force', hwnd: w.hwnd });
          target = w.hwnd; rec.desktop = w.desktop;
          rec.focus = f.ok ? (o.link ? 'chat link + window forced' : 'window forced') : 'Windows refused the foreground; Win+Ctrl+J goes there';
        } else {
          rec.focus = `no single ${o.appName} window to bring forward (${(st.windows || []).length} open)`;
        }
      } else {
        const st = await win.cmd({ op: 'state', mainPid: o.mainPid });
        if (st.fg && st.fg.hwnd === target && st.fg.onCurrent === 0) await jumpTo(st.fg.desktop, target);
      }
    }
    if (!target && hint) { target = hint.hwnd; rec.desktop = hint.desktop; }
    rec.hwnd = target;
    if (target) pinHotkey(target, rec.desktop);
    rec.result = s.ok ? 'called' : 'speak failed';
    return rec;
  } catch (e) {
    rec.result = `error: ${e.message}`;
    return rec;
  } finally {
    win.close();
    rec.ms = Date.now() - t0;
    if (rec.spoke) noteCallEnded();
    log(rec);
  }
}

/**
 * Are you in a meeting right now? A Zoom / Google Meet window (win.ps1 'meeting'), or a meeting on
 * your Google calendar when one is configured (lib/rules.mjs).
 * Returns {inMeeting, why, until} (until = the calendar meeting's end, when that is the reason).
 */
export async function meetingNow(win, rules = readRules()) {
  if (rules.meetings?.windows !== false) {
    const mt = await win.cmd({ op: 'meeting' });
    if (mt.inMeeting) return { inMeeting: true, why: `${mt.app || 'Zoom'} meeting open`, until: null };
  }
  const ev = calendarMeetingNow(new Date(), rules);
  if (ev) return { inMeeting: true, why: `meeting on your calendar until ${hhmm(new Date(ev.end), rules.tz)} (${ev.summary.slice(0, 60)})`, until: new Date(ev.end).getTime() };
  return { inMeeting: false, why: null, until: null };
}

/**
 * Hold while you are in a meeting. A meeting window is polled every 15 s; a calendar meeting
 * sleeps until its end (the helper PowerShell is closed during long sleeps). Quiet hours
 * starting during the hold end it: no call.
 * Returns {wasInMeeting, stillIn, quiet, why, waitedMs}.
 */
export async function waitOutMeeting(maxMs, onHold) {
  const t0 = Date.now();
  let win = null;
  try {
    let wasInMeeting = false, why = null;
    for (;;) {
      const rules = readRules();
      const q = quietNow(new Date(), rules);
      if (q) return { wasInMeeting, stillIn: false, quiet: q, why, waitedMs: Date.now() - t0 };
      win = win || new Win();
      const m = await meetingNow(win, rules);
      if (!m.inMeeting) return { wasInMeeting, stillIn: false, quiet: null, why, waitedMs: Date.now() - t0 };
      if (!wasInMeeting && onHold) onHold(m.why);
      wasInMeeting = true; why = m.why;
      if (Date.now() - t0 >= maxMs) return { wasInMeeting, stillIn: true, quiet: null, why, waitedMs: Date.now() - t0 };
      const nap = m.until ? Math.min(Math.max(m.until - Date.now() + 2000, 15000), 10 * 60000) : 15000;
      if (nap > 60000) { win.close(); win = null; }
      await sleep(nap);
    }
  } finally {
    if (win) win.close();
  }
}

/** CLI body, shared by `node any/call.mjs` and `call-me-skill call`. */
export async function callCli(a) {
  const get = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const valued = new Set(['--message', '--session', '--pid']);
  const positional = a.filter((x, i) => !x.startsWith('--') && !valued.has(a[i - 1]));
  const message = get('--message') || positional.join(' ') || 'your turn';
  const rec = await callSession({
    sessionId: get('--session') || process.env.CLAUDE_CODE_SESSION_ID,
    startPid: Number(get('--pid')) || process.pid,
    message,
    kind: 'call-me',
    requireVSCode: false,
    focus: !a.includes('--no-focus'),
    noIntro: a.includes('--no-intro'),
    maxIdleWaitMs: 60000,
  });
  console.log(JSON.stringify(rec, null, 1));
  return rec.spoke ? 0 : 1;
}

// ---- CLI ----
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await callCli(process.argv.slice(2)));
}
