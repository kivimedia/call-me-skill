// Flag, log, lock and de-dupe files for call-me-any (all under ~/.config/call-me-skill).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DIR = path.join(os.homedir(), '.config', 'call-me-skill');
export const FLAG = path.join(DIR, 'any-mode.json');
export const LOG = path.join(DIR, 'any.log');
const LOCK = path.join(DIR, 'any.lock');
const SEEN = path.join(DIR, 'any-seen.json');
// When the last call that spoke ended (the rules' gapSec counts from it). Tests point
// CALL_ME_ANY_LAST_CALL at a scratch file: the live one holds back real calls.
const LAST_CALL = process.env.CALL_ME_ANY_LAST_CALL || path.join(DIR, 'any-last-call-end.json');

const ensure = () => fs.mkdirSync(DIR, { recursive: true });

/** The user's first name from `call-me-skill setup` (config.json), or '' when not set up. */
export function userName() {
  try { return String(JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')).name || '').trim(); } catch { return ''; }
}

/** A name made safe to drop into a RegExp ('' when there is none). */
export const nameRe = (name = userName()) => String(name || '').trim().split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isOn() {
  try { return JSON.parse(fs.readFileSync(FLAG, 'utf8')).on === true; } catch { return false; }
}

export function setOn(on, by) {
  ensure();
  if (on) fs.writeFileSync(FLAG, JSON.stringify({ on: true, since: new Date().toISOString(), by: by || null }, null, 1));
  else try { fs.unlinkSync(FLAG); } catch {}
}

export function flagInfo() {
  try { return JSON.parse(fs.readFileSync(FLAG, 'utf8')); } catch { return null; }
}

export function log(rec) {
  try {
    ensure();
    try { if (fs.statSync(LOG).size > 1_000_000) fs.renameSync(LOG, LOG + '.old'); } catch {}
    fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n');
  } catch {}
}

export function tailLog(n = 10) {
  try { return fs.readFileSync(LOG, 'utf8').trim().split('\n').slice(-n); } catch { return []; }
}

/** A call spoke and is over: stamp the time, so the next one can keep the rules' gap. */
export function noteCallEnded(at = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(LAST_CALL), { recursive: true });
    fs.writeFileSync(LAST_CALL, JSON.stringify({ at }));
  } catch {}
}

/** When the last call that spoke ended (ms since epoch), or null. */
export function lastCallEnded() {
  try { const at = Number(JSON.parse(fs.readFileSync(LAST_CALL, 'utf8')).at); return Number.isFinite(at) ? at : null; } catch { return null; }
}

/**
 * One call at a time across all sessions. A held lock goes stale 4 minutes after it was taken
 * (a dead holder). A waiter keeps waiting up to 20 minutes: a burst of asks queues behind the
 * lock, and with a gap between calls (rules gapSec) a 4-minute wait would let the tail of the
 * queue give up and ring all at once.
 */
export async function withLock(fn, maxWaitMs = 20 * 60000) {
  ensure();
  const t0 = Date.now();
  for (;;) {
    try {
      fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
      break;
    } catch {
      try {
        const l = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
        if (Date.now() - l.at > 240000) { fs.unlinkSync(LOCK); continue; }
      } catch { try { fs.unlinkSync(LOCK); } catch {} continue; }
      if (Date.now() - t0 > maxWaitMs) break; // give up waiting, call anyway
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  try { return await fn(); } finally {
    try { const l = JSON.parse(fs.readFileSync(LOCK, 'utf8')); if (l.pid === process.pid) fs.unlinkSync(LOCK); } catch {}
  }
}

/** True if this exact ask was already called for in the last hour. Records it otherwise. */
export function alreadyCalled(sessionId, key) {
  ensure();
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(SEEN, 'utf8')); } catch {}
  const now = Date.now();
  for (const k of Object.keys(seen)) if (now - seen[k] > 6 * 3600 * 1000) delete seen[k];
  const id = `${sessionId}:${key}`;
  if (seen[id] && now - seen[id] < 3600 * 1000) return true;
  seen[id] = now;
  fs.writeFileSync(SEEN, JSON.stringify(seen));
  return false;
}
