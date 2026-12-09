#!/usr/bin/env node
// call-me-skill any on|off|status|rules|install  (also: node any/toggle.mjs ...)
//   on/rules options: --quiet 23:00-07:00|off  --meetings on|off  --calendar primary|off  --tz Area/City
//                     --gap <seconds>|off (wait between back-to-back calls, max 60)
//   install options:  --codex (also the ChatGPT app hooks)  --no-skills  --dry
// Used by the /call-me-any and /call-me-off skills.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setOn, isOn, flagInfo, tailLog, LOG } from './lib/state.mjs';
import { RULES, readRules, writeRules, quietNow, calendarMeetings, calendarMeetingNow, hhmm, gapSecOf, MAX_GAP_SEC } from './lib/rules.mjs';
import { Win } from './lib/win.mjs';
import { ensureHelper } from './lib/helper.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function checks() {
  const out = [];
  const settings = path.join(os.homedir(), '.claude', 'settings.json');
  let s = '';
  try { s = fs.readFileSync(settings, 'utf8'); } catch {}
  const hooks = (s.match(/any\/hook\.mjs/g) || []).length;
  out.push(`hooks installed: ${hooks >= 2 ? 'yes (Stop + AskUserQuestion)' : hooks === 1 ? 'only one of two (run: call-me-skill any install)' : 'NO (run: call-me-skill any install)'}`);
  const vs = path.join(process.env.APPDATA || '', 'Code', 'User', 'settings.json');
  let v = '';
  try { v = fs.readFileSync(vs, 'utf8'); } catch {}
  out.push(`VS Code trusts the Claude Code link: ${/confirmedUriHandlerExtensionIds[^\]]*anthropic\.claude-code/.test(v) ? 'yes' : 'NO (run: call-me-skill any install)'}`);
  const cfg = path.join(os.homedir(), '.config', 'call-me-skill', 'config.json');
  out.push(`call-me-skill set up: ${fs.existsSync(cfg) ? 'yes' : 'NO (run: call-me-skill setup)'}`);
  // Cursor runs the Claude hooks above (its Stop arrives as "stop"); nothing of its own to install.
  const cursor = fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Programs', 'cursor', 'Cursor.exe'));
  out.push(`Cursor chats: ${cursor ? (hooks >= 1 ? 'yes (Cursor runs the Stop hook above)' : 'NO (needs the Stop hook above)') : 'Cursor not installed'}`);
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  if (fs.existsSync(codexHome)) {
    let cx = '';
    try { cx = fs.readFileSync(path.join(codexHome, 'hooks.json'), 'utf8'); } catch {}
    const cxn = (cx.match(/any\/hook\.mjs'? --app codex/g) || []).length;
    out.push(`ChatGPT app (Codex) chats: ${cxn >= 2 ? 'yes (Stop + PermissionRequest hooks)' : 'NO (run: call-me-skill any install --codex)'}`);
  }
  const exe = ensureHelper();
  out.push(`fast helper: ${exe ? 'built' : 'NO (csc.exe missing: Cursor/ChatGPT hooks fall back to PowerShell, a few seconds slower)'}`);
  return out;
}

function applyRuleArgs(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const r = structuredClone(readRules());
  let changed = !fs.existsSync(RULES);
  const qa = opt('--quiet');
  if (qa) {
    if (/^off$/i.test(qa)) r.quiet = { ...r.quiet, off: true };
    else {
      const m = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(qa);
      if (!m) throw new Error(`--quiet wants HH:MM-HH:MM or off, got "${qa}"`);
      r.quiet = { from: m[1].padStart(5, '0'), to: m[2].padStart(5, '0') };
    }
    changed = true;
  }
  const ma = opt('--meetings');
  if (ma) { r.meetings = { ...r.meetings, windows: !/^off$/i.test(ma) }; changed = true; }
  const ca = opt('--calendar');
  if (ca) { r.meetings = { ...r.meetings, calendars: /^off$/i.test(ca) ? [] : ca.split(',').map((x) => x.trim()).filter(Boolean) }; changed = true; }
  const tz = opt('--tz');
  if (tz) {
    try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); } catch { throw new Error(`--tz wants a time zone like Europe/London, got "${tz}"`); }
    r.tz = tz; changed = true;
  }
  const ga = opt('--gap');
  if (ga) {
    const g = /^off$/i.test(ga) ? 0 : Number(ga);
    if (!Number.isFinite(g) || g < 0 || g > MAX_GAP_SEC) throw new Error(`--gap wants seconds from 0 to ${MAX_GAP_SEC} or off, got "${ga}"`);
    r.gapSec = g; changed = true;
  }
  if (changed) writeRules(r);
}

function describeRules() {
  const r = readRules();
  const q = r.quiet && !r.quiet.off ? `no calls ${r.quiet.from}-${r.quiet.to} (${r.tz})` : 'no quiet hours';
  const parts = [];
  if (r.meetings?.windows !== false) parts.push('a Zoom or Google Meet window is open');
  if (r.meetings?.calendars?.length) parts.push(`your calendar (${r.meetings.calendars.join(', ')}) shows a meeting`);
  const m = parts.length ? `held while ${parts.join(' or ')}, then called` : 'meetings not checked';
  const g = gapSecOf(r);
  const gap = g ? `at least ${g} s after the previous call ends` : 'right after the previous call ends';
  return [`quiet hours: ${q}`, `meetings: ${m}`, `back-to-back calls: ${gap}`];
}

async function rightNow() {
  const r = readRules();
  const out = [];
  const q = quietNow(new Date(), r);
  out.push(`right now: ${q ? `inside ${q}, no calls` : 'outside quiet hours'}`);
  if (r.meetings?.calendars?.length) {
    const cal = calendarMeetings(new Date(), r);
    if (cal.error) out.push(`calendar: could not read it (${cal.error.slice(0, 120)})`);
    const ev = calendarMeetingNow(new Date(), r, cal.meetings || []);
    const next = (cal.meetings || []).filter((x) => new Date(x.start) > new Date()).sort((a, b) => new Date(a.start) - new Date(b.start))[0];
    out.push(`calendar now: ${ev ? `in "${ev.summary}" until ${hhmm(new Date(ev.end), r.tz)}` : 'no meeting'}${next ? `; next "${next.summary}" at ${hhmm(new Date(next.start), r.tz)}` : ''}${cal.stale ? ' (older read, gws failed)' : ''}`);
  }
  if (r.meetings?.windows !== false) {
    const win = new Win();
    try {
      const mt = await win.cmd({ op: 'meeting' });
      out.push(`meeting window now: ${mt.inMeeting ? `${mt.app} open` : 'none'}`);
    } finally { win.close(); }
  }
  return out;
}

/** The `call-me-skill any ...` command. Returns an exit code. */
export async function anyCli(argv) {
  const cmd = (argv[0] || 'status').toLowerCase();
  if (cmd === 'install') {
    const { install } = await import('./install.mjs');
    return install(argv.slice(1));
  }
  try {
    if (cmd === 'on') {
      setOn(true, process.env.CLAUDE_CODE_SESSION_ID || null);
      applyRuleArgs(argv);
      console.log('call-me-any is ON. Any VS Code session, Cursor chat or ChatGPT app chat that finishes and needs your decision will call you and come to the front.');
    } else if (cmd === 'off') {
      const was = isOn();
      setOn(false);
      console.log(was ? 'call-me-any is OFF. Sessions will not call you on their own any more.' : 'call-me-any was already off.');
    } else if (cmd === 'rules') {
      applyRuleArgs(argv);
      const f = flagInfo();
      console.log(f ? `call-me-any is ON since ${f.since}` : 'call-me-any is OFF (rules are kept for when it is on)');
    } else if (cmd === 'status') {
      const f = flagInfo();
      console.log(f ? `call-me-any is ON since ${f.since}` : 'call-me-any is OFF');
    } else {
      console.error('Usage: call-me-skill any on | off | status | rules | install');
      return 2;
    }
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  for (const c of describeRules()) console.log(`  ${c}`);
  if (cmd !== 'off') for (const c of await rightNow()) console.log(`  ${c}`);
  for (const c of checks()) console.log(`  ${c}`);
  const recent = tailLog(5);
  if (recent.length) {
    console.log(`  last entries in ${LOG}:`);
    for (const l of recent) console.log(`    ${l.slice(0, 220)}`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(HERE, 'toggle.mjs')) {
  process.exit(await anyCli(process.argv.slice(2)));
}
