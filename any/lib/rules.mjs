// Standing rules for call-me-any, kept in their own file (any-rules.json) so turning the mode
// off and on again keeps them.
//   quiet hours  -> no call at all (no hold: a night of held asks would all ring in the morning)
//   meetings     -> hold until it ends (a Zoom / Meet window, or a meeting on your Google calendar)
//
// any-rules.json (every field optional):
//   { "tz": "Europe/London",                       default: this machine's time zone
//     "quiet": { "from": "23:00", "to": "07:00" }, { "off": true } turns quiet hours off
//     "gapSec": 10,                                 seconds between back-to-back calls (default 0, max 60)
//     "meetings": {
//       "windows": true,                           Zoom / Google Meet windows hold calls
//       "calendars": ["primary"],                  Google calendars to read (needs the gws CLI); [] = off
//       "titleWords": ["standup"],                 extra words that make an event a meeting
//       "names": ["Sammy"],                        nicknames used in titles like "Alex / Sammy"
//       "gws": ["node", "C:/path/to/run-gws.js"]   command that runs gws, when it is not found on its own
//     } }
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIR, log, nameRe } from './state.mjs';

// Tests point CALL_ME_ANY_RULES at a scratch file: held hooks poll the live one every 15 s, so
// editing it to test would hit real calls.
export const RULES = process.env.CALL_ME_ANY_RULES || path.join(DIR, 'any-rules.json');
const CAL_CACHE = path.join(DIR, 'any-calendar.json');
const CAL_TTL_MS = 10 * 60 * 1000;

const systemTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

export const DEFAULT_RULES = {
  tz: systemTz(),
  quiet: { from: '23:00', to: '07:00' },
  meetings: { windows: true, calendars: [] },
};

export function readRules() {
  try {
    const j = JSON.parse(fs.readFileSync(RULES, 'utf8'));
    return { ...DEFAULT_RULES, ...j, meetings: { ...DEFAULT_RULES.meetings, ...(j.meetings || {}) } };
  } catch {
    return DEFAULT_RULES;
  }
}

export function writeRules(r) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = `${RULES}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 1));
  fs.renameSync(tmp, RULES);
}

const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** Minutes since midnight in your time zone. */
export function localMinutes(now = new Date(), tz = DEFAULT_RULES.tz) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const h = Number(p.find((x) => x.type === 'hour').value);
  const m = Number(p.find((x) => x.type === 'minute').value);
  return h * 60 + m;
}

export const hhmm = (d, tz = DEFAULT_RULES.tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/** "quiet hours (23:00-07:00)" while inside them, else null. A window may cross midnight. */
export function quietNow(now = new Date(), rules = readRules()) {
  const q = rules.quiet;
  if (!q || q.off) return null;
  const from = toMin(q.from), to = toMin(q.to);
  if (from == null || to == null || from === to) return null;
  const m = localMinutes(now, rules.tz);
  const inside = from < to ? m >= from && m < to : m >= from || m < to;
  return inside ? `quiet hours (${q.from}-${q.to})` : null;
}

// ---- gap between back-to-back calls ----

export const MAX_GAP_SEC = 60; // gap + the 120 s idle wait must stay under the 240 s stale lock

/** The rules' gap in seconds: 0 when unset or not a number, at most MAX_GAP_SEC. */
export function gapSecOf(rules = readRules()) {
  const g = Number(rules?.gapSec);
  return Number.isFinite(g) && g > 0 ? Math.min(g, MAX_GAP_SEC) : 0;
}

/**
 * How long the next call still waits so that gapSec passes after the previous call ended
 * (lastEnd = ms since epoch, null = no call yet). Never more than the gap itself.
 */
export function gapWaitMs(lastEnd, now = Date.now(), rules = readRules()) {
  const gap = gapSecOf(rules) * 1000;
  if (!gap || lastEnd == null) return 0;
  return Math.max(0, Math.min(gap, lastEnd + gap - now));
}

// ---- calendar ----

const VIDEO = /zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com/i;
// Plain meeting words, English and Hebrew.
const MEETING_WORDS = ['meeting', 'call', 'session', 'lunch', 'zoom', 'interview', 'פגישה', 'ישיבה', 'שיחה', 'ראיון'];
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does this event title read like a meeting? Meeting words, your extra titleWords, and titles
 * that pair you with someone ("Sam / <you>", "<you> and Sam", "Sam and <you>").
 */
export function meetingTitle(summary, { name, names = [], extraWords = [] } = {}) {
  // name undefined = the name from `call-me-skill setup`; '' = no name. names = nicknames.
  const words = [...MEETING_WORDS, ...(extraWords || [])].filter(Boolean).map(escRe);
  // \b does not work around Hebrew letters, so those match anywhere.
  const parts = words.map((w) => (/^[\w ]+$/.test(w) ? `\\b${w}\\b` : w));
  for (const n of [nameRe(name), ...(names || []).map((x) => nameRe(x))].filter(Boolean)) {
    parts.push(`\\/\\s*${n}\\b`, `\\b${n}\\s+and\\b`, `\\band\\s+${n}\\b`);
  }
  return new RegExp(parts.join('|'), 'i').test(String(summary || ''));
}

/**
 * Is this Google Calendar event a meeting you are in (as opposed to a task block or a reminder)?
 * opts: { name, names, extraWords } feed meetingTitle(); name defaults to the one from setup.
 */
export function isMeeting(e, opts = {}) {
  if (!e || e.status === 'cancelled' || !e.start?.dateTime || !e.end?.dateTime) return false; // all-day = not a meeting
  if (e.transparency === 'transparent') return false; // marked "free"
  if (['workingLocation', 'focusTime', 'outOfOffice', 'birthday'].includes(e.eventType)) return false;
  if (new Date(e.end.dateTime) <= new Date(e.start.dateTime)) return false; // 0-length reminder
  const att = e.attendees || [];
  const me = att.find((a) => a.self);
  if (me && me.responseStatus === 'declined') return false;
  if (att.some((a) => !a.self && !a.resource)) return true;
  if (e.hangoutLink || e.conferenceData) return true;
  if (VIDEO.test(`${e.location || ''} ${e.description || ''}`)) return true;
  return meetingTitle(e.summary, { name: opts.name, names: opts.names, extraWords: opts.extraWords });
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(CAL_CACHE, 'utf8')); } catch { return null; }
}

/** How to run gws: the rules' own command, else the npm global install, else `gws` on PATH. */
export function gwsCommand(rules = readRules()) {
  const custom = rules.meetings?.gws;
  if (Array.isArray(custom) && custom.length) return { cmd: custom[0], pre: custom.slice(1) };
  const npmRoot = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@googleworkspace', 'cli', 'run-gws.js');
  if (fs.existsSync(npmRoot)) return { cmd: process.execPath, pre: [npmRoot] };
  return { cmd: 'gws', pre: [] };
}

function fetchMeetings(rules, now) {
  const timeMin = new Date(now.getTime() - 12 * 3600e3).toISOString();
  const timeMax = new Date(now.getTime() + 24 * 3600e3).toISOString();
  const { cmd, pre } = gwsCommand(rules);
  const out = [];
  for (const calendarId of rules.meetings.calendars) {
    const params = {
      calendarId, timeMin, timeMax, singleEvents: true, orderBy: 'startTime', maxResults: 250,
      fields: 'items(summary,start,end,status,transparency,eventType,attendees(self,resource,responseStatus),hangoutLink,conferenceData(entryPoints(uri)),location,description)',
    };
    // Read-only.
    const r = spawnSync(cmd, [...pre, 'calendar', 'events', 'list', '--params', JSON.stringify(params)], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    let j;
    try { j = JSON.parse(r.stdout); } catch { throw new Error(`gws calendar ${calendarId}: exit ${r.status} ${(r.error?.message || r.stderr || r.stdout || '').trim().slice(-160)}`); }
    if (j.error) throw new Error(`gws calendar ${calendarId}: ${j.error.message || JSON.stringify(j.error).slice(0, 160)}`);
    const opts = { extraWords: rules.meetings.titleWords, names: rules.meetings.names };
    for (const e of j.items || []) if (isMeeting(e, opts)) out.push({ start: e.start.dateTime, end: e.end.dateTime, summary: (e.summary || 'a meeting').trim() });
  }
  return { fetchedAt: now.toISOString(), from: timeMin, to: timeMax, calendars: rules.meetings.calendars, meetings: out };
}

/** Your meetings for the next day, from a 10-minute cache. Falls back to an older cache on error. */
export function calendarMeetings(now = new Date(), rules = readRules()) {
  const cals = rules.meetings?.calendars || [];
  if (!cals.length) return { meetings: [] };
  const c = readCache();
  const sameCals = c && JSON.stringify(c.calendars || []) === JSON.stringify(cals);
  const fresh = sameCals && now - new Date(c.fetchedAt) < CAL_TTL_MS && now >= new Date(c.from) && now < new Date(c.to);
  if (fresh) return c;
  try {
    const n = fetchMeetings(rules, now);
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = `${CAL_CACHE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(n));
    fs.renameSync(tmp, CAL_CACHE);
    return n;
  } catch (err) {
    log({ kind: 'calendar', result: `error: ${err.message}` });
    // An older read still knows today's meetings; only a cache that does not cover now is useless.
    if (sameCals && now >= new Date(c.from) && now < new Date(c.to)) return { ...c, stale: true };
    return { meetings: [], error: err.message };
  }
}

/** The calendar meeting you are in right now (latest end if several overlap), else null. */
export function calendarMeetingNow(now = new Date(), rules = readRules(), list = null) {
  const ms = list || calendarMeetings(now, rules).meetings || [];
  let best = null;
  for (const m of ms) {
    const s = new Date(m.start), e = new Date(m.end);
    if (s <= now && now < e && (!best || e > new Date(best.end))) best = m;
  }
  return best;
}
