// Session facts read from disk: transcript tail, title, and which VS Code window hosts it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');

/**
 * Claude Code's own registry: ~/.claude/sessions/<pid>.json = {pid, sessionId, entrypoint, kind, ...}.
 * Returns the live entry for this session (newest if several), or null.
 */
export function registryEntry(sessionId) {
  if (!sessionId) return null;
  const dir = path.join(os.homedir(), '.claude', 'sessions');
  let best = null;
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)); } catch { return null; }
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (j.sessionId !== sessionId) continue;
      if (!best || (j.updatedAt || 0) > (best.updatedAt || 0)) best = j;
    } catch {}
  }
  return best;
}

/** Registry entry for one claude.exe pid, or null. */
export function registryByPid(pid) {
  if (!pid) return null;
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'sessions', `${pid}.json`), 'utf8')); } catch { return null; }
}

export function findTranscript(sessionId, hint) {
  if (hint && fs.existsSync(hint)) return hint;
  if (!sessionId) return null;
  for (const d of fs.readdirSync(PROJECTS)) {
    const p = path.join(PROJECTS, d, `${sessionId}.jsonl`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** Last `bytes` of a file as parsed JSONL entries (big transcripts are slow to read whole). */
export function tailEntries(file, bytes = 400000) {
  if (!file) return [];
  let fd;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // first line is cut
    const out = [];
    for (const l of lines) {
      if (!l.trim()) continue;
      try { out.push(JSON.parse(l)); } catch {}
    }
    return out;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

export function sessionTitle(entries) {
  let ai = '', custom = '';
  for (const e of entries) {
    if (e.type === 'custom-title' && e.customTitle) custom = e.customTitle;
    if (e.type === 'ai-title' && e.aiTitle) ai = e.aiTitle;
  }
  return custom || ai || '';
}

function textOf(e) {
  const c = e?.message?.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
}

/** Is this a prompt you typed (not a tool result, not a hook/meta injection)? */
function isHumanPrompt(e) {
  if (e.type !== 'user' || e.isMeta || e.isSidechain) return false;
  const c = e.message?.content;
  if (Array.isArray(c) && c.some((x) => x.type === 'tool_result')) return false;
  const t = textOf(e);
  return !!t.trim() && !t.startsWith('<');
}

export function lastAssistantText(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === 'assistant' && !e.isSidechain) {
      const t = textOf(e);
      if (t.trim()) return t;
    }
  }
  return '';
}

/**
 * After the settle wait: is the turn still ended on this message, with no new prompt from you?
 * A Stop that another hook blocked makes the session keep working; that one must not call.
 */
export function stillWaiting(entries, message) {
  let lastAssistantIdx = -1, lastHumanIdx = -1;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.type === 'assistant' && !e.isSidechain) lastAssistantIdx = i;
    if (isHumanPrompt(e)) lastHumanIdx = i;
  }
  if (lastHumanIdx > lastAssistantIdx && lastAssistantIdx >= 0) return { waiting: false, why: 'you already replied' };
  if (!message) return { waiting: true, why: 'no message to compare' };
  const last = lastAssistantText(entries);
  if (!last) return { waiting: true, why: 'transcript tail has no assistant text' };
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  if (norm(last) !== norm(message)) return { waiting: false, why: 'session kept working after this message' };
  return { waiting: true, why: 'turn still ended here' };
}

/**
 * Background work the session started and that has not finished: background commands, async
 * subagents, Monitors. Launches show up as "...with ID: x" / "agentId: x"; every later report is a
 * <task-notification> with that <task-id>; the final one carries a <status>. A task id seen without
 * a final status, active in the last 3 hours, counts as still running. Works on the raw tail text
 * so format details (queue entries, user messages) do not matter.
 */
export function openBackgroundTasks(file, bytes = 2_000_000, now = Date.now()) {
  if (!file) return [];
  let raw = '';
  let fd;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, size - len);
    raw = buf.toString('utf8');
  } catch { return []; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return openTasksFromText(raw, now);
}

export function openTasksFromText(raw, now = Date.now()) {
  const tasks = new Map(); // id -> { last, done }
  const touch = (id, at, done) => {
    const t = tasks.get(id) || { last: 0, done: false };
    t.last = Math.max(t.last, at || 0);
    if (done) t.done = true;
    tasks.set(id, t);
  };
  for (const line of raw.split('\n')) {
    if (!line.includes('ID') && !line.includes('agentId') && !line.includes('task-id') && !line.includes('stopped task')) continue;
    const ts = Date.parse((/"timestamp":"([^"]+)"/.exec(line) || [])[1] || '') || 0;
    // Every pattern is anchored to the START of a JSON string ("content":" / "text":"), where
    // Claude Code writes these. Text merely quoted inside a tool output (a grep of another
    // transcript) does not count.
    const S = '"(?:content|text)":"';
    for (const m of line.matchAll(new RegExp(`${S}Command running in background with ID: ([a-z0-9]{6,})`, 'g'))) touch(m[1], ts, false);
    for (const m of line.matchAll(new RegExp(`${S}Command did not complete within [^"]{0,80}?moved to the background \\(ID: ([a-z0-9]{6,})\\)`, 'g'))) touch(m[1], ts, false);
    // Only BACKGROUND agents: a foreground agent's result also prints an agentId but is finished.
    for (const m of line.matchAll(new RegExp(`${S}Async agent launched successfully[^"]{0,400}?agentId: ([a-z0-9]{8,})`, 'g'))) touch(m[1], ts, false);
    for (const m of line.matchAll(new RegExp(`${S}\\{\\\\"message\\\\":\\\\"Successfully stopped task: ([a-z0-9]{6,})`, 'g'))) touch(m[1], ts, true);
    for (const m of line.matchAll(new RegExp(`${S}<task-notification>\\\\n<task-id>([a-z0-9]{6,})</task-id>(.*?)</task-notification>`, 'g'))) {
      // Finished = a final <status>, or a Monitor's own end event ("[Monitor expired after 30m ...]").
      touch(m[1], ts, /<status>[^<]+<\/status>|<event>\[Monitor (?:expired|exited|stopped|ended|finished|killed|was stopped|timed out|failed)/i.test(m[2]));
    }
  }
  const out = [];
  for (const [id, t] of tasks) if (!t.done && now - t.last < 3 * 3600 * 1000) out.push({ id, lastAt: new Date(t.last).toISOString() });
  return out;
}

/** AskUserQuestion: has it been answered (tool_result for that id) already? */
export function questionAnswered(entries, toolUseId) {
  if (!toolUseId) return false;
  return entries.some((e) => Array.isArray(e.message?.content) && e.message.content.some((x) => x.type === 'tool_result' && x.tool_use_id === toolUseId));
}

/**
 * VS Code logs "Started local extension host with pid N." in logs/<run>/window<ID>/renderer.log.
 * The window id is what vscode:// URLs route on (`windowId=`). Returns the id or 0.
 */
export function windowIdForExtHost(extPid, mainStartIso) {
  if (!extPid) return 0;
  const root = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Code', 'logs');
  let runs;
  try { runs = fs.readdirSync(root).sort().reverse(); } catch { return 0; }
  const mainStart = mainStartIso ? Date.parse(mainStartIso) : 0;
  const re = /Started local extension host with pid (\d+)\./g;
  let best = null;
  for (const run of runs) {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(run);
    if (!m) continue;
    const runAt = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    if (mainStart && runAt < mainStart - 10 * 60 * 1000) break; // older than this VS Code run
    let wins;
    try { wins = fs.readdirSync(path.join(root, run)).filter((w) => /^window\d+$/.test(w)); } catch { continue; }
    for (const w of wins) {
      const file = path.join(root, run, w, 'renderer.log');
      let txt;
      try { txt = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const pids = [...txt.matchAll(re)].map((x) => Number(x[1]));
      if (!pids.length) continue;
      // The window's CURRENT ext host is its last start line (a reload starts a new one).
      if (pids[pids.length - 1] === Number(extPid)) {
        const mtime = fs.statSync(file).mtimeMs;
        if (!best || mtime > best.mtime) best = { id: Number(w.slice(6)), mtime };
      }
    }
    if (best) break;
  }
  return best ? best.id : 0;
}

/** Does a VS Code window title show this session's tab? Tab titles get cut with an ellipsis. */
export function titleShows(winTitle, sessTitle) {
  // Tabs can carry a number prefix ("#3 Pricing page redesign…") and get cut with an ellipsis.
  const norm = (s) => String(s || '').toLowerCase().replace(/…|\.\.\./g, '').replace(/\s+/g, ' ').trim().replace(/^#\d+\s*/, '');
  const st = norm(sessTitle);
  if (st.length < 3) return false;
  const wt = norm(winTitle);
  if (wt.includes(st.slice(0, 30))) return true;
  return String(winTitle || '')
    .split(/\s[-–—|]\s|✦/)
    .map(norm)
    .some((seg) => seg.length >= 8 && st.startsWith(seg));
}

// Ids mean nothing out loud: a token that is an id, a
// number, a link or an address is never spoken.
function isIdToken(core) {
  if (!core) return false;
  if (/^[$€£₪]/.test(core) || /%$/.test(core)) return false;      // money and percents stay
  if (/@|:\/\/|^www\.|\\/i.test(core)) return true;                // emails, links, paths
  if (/^#\d+$/.test(core)) return true;                            // #432, #3
  if ((core.match(/\d/g) || []).length >= 3) return true;          // 123456789, 2026, v0.4.5
  if (/^[A-Za-z]{1,4}[-_][0-9A-Za-z]{3,}$/.test(core) && /\d/.test(core)) return true; // T-12345, d-1a2b3c4d5e
  if (/^[A-Z]{1,4}-[0-9a-f]{5,}$/.test(core)) return true;          // LG-abcdef
  return false;
}
const CONNECTOR = /\s+(?:for|to|of|on|in|at|with|from|by|and|or|via|re|about|is|the|a|an)$/i;

/** Drop ids, numbers, links and addresses from text that will be spoken. */
export function speakable(text) {
  const tokens = String(text || '').split(/\s+/).filter(Boolean);
  const kept = [];
  let droppedLast = false;
  for (const tok of tokens) {
    const m = tok.match(/^([(\[{"']*)(.*?)([)\]}"',.;:!?]*)$/);
    const [, , core, tail] = m;
    if (isIdToken(core)) {
      const punct = tail.replace(/[)\]}"']/g, '');
      if (punct && kept.length) kept[kept.length - 1] += punct;
      droppedLast = true;
    } else {
      kept.push(tok);
      droppedLast = false;
    }
  }
  let t = kept.join(' ')
    .replace(/[(\[{]\s*[)\]}]/g, '')
    .replace(/([,.;:!?])[,.;:!?]+/g, '$1')
    .replace(/(\s[-–|:])+(?=\s)/g, (s) => s.slice(0, 2))
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (droppedLast) while (CONNECTOR.test(t)) t = t.replace(CONNECTOR, '');
  return t.replace(/^[\s,;:\-–|]+|[\s,;:\-–|]+$/g, '').trim();
}

/** A short spoken label for the session: its tab title, without ids. */
export function spokenLabel(title, cwd) {
  let t = String(title || '').replace(/…|\.\.\./g, '').replace(/^#\d+\s*/, '');
  t = speakable(t).replace(/[`*_#]/g, '').trim();
  // Split on both separators: path.basename keeps a whole Windows path on Linux.
  if (!t) t = (cwd && String(cwd).split(/[\\/]+/).filter(Boolean).pop()) || 'a session';
  const words = t.split(/\s+/);
  return words.length > 7 ? words.slice(0, 7).join(' ') : t;
}
