// Cursor and ChatGPT (Codex) chats for call-me-any: which app sent a hook, what its transcript
// says, who started the hook (scope), the chat's title, and the link that opens that chat.
// Pure functions first (tested in test/apps.test.mjs), then the small disk readers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APPS = {
  cursor: { name: 'Cursor', exe: 'cursor.exe', window: /^Cursor Agents$/ },
  codex: { name: 'ChatGPT', exe: 'chatgpt.exe', window: /^ChatGPT$/ },
};

// ---------- routing ----------

/** Which app sent this hook? 'cursor' | 'codex' | null (Claude Code itself). */
export function appOf(input, argv = []) {
  const i = argv.indexOf('--app');
  if (i >= 0 && APPS[argv[i + 1]]) return argv[i + 1];
  // Cursor runs the Claude-format hooks in ~/.claude/settings.json and adds its own fields.
  if (input && typeof input.cursor_version === 'string' && input.cursor_version) return 'cursor';
  return null;
}

/** What the hook is about: { kind: 'stop' | 'approval' | null, sessionId, why }. */
export function eventOf(app, input) {
  const ev = String(input?.hook_event_name || '');
  if (app === 'cursor') {
    if (ev.toLowerCase() !== 'stop') return { kind: null, why: `Cursor event ${ev || 'unknown'}` };
    // "aborted" = you pressed stop, "error" = it broke: neither is a question for you.
    if (input.status && input.status !== 'completed') return { kind: null, why: `Cursor turn ${input.status}` };
    return { kind: 'stop', sessionId: input.conversation_id || input.session_id || null };
  }
  if (app === 'codex') {
    if (ev === 'Stop') return { kind: 'stop', sessionId: input.session_id || null };
    if (ev === 'PermissionRequest') return { kind: 'approval', sessionId: input.session_id || null };
    return { kind: null, why: `Codex event ${ev || 'unknown'}` };
  }
  return { kind: null, why: 'not an app hook' };
}

// ---------- scope: only chats inside the real apps call ----------

const SHELLS = new Set(['powershell.exe', 'pwsh.exe', 'cmd.exe', 'bash.exe', 'sh.exe', 'conhost.exe']);

/**
 * chain = the process tree above the hook, nearest first ({pid, ppid, name}); chain[0] is the
 * hook itself. Between the hook and the app only shells may sit (plus codex.exe for the ChatGPT
 * app), so a headless `codex exec`, Codex inside VS Code, `cursor-agent` in a terminal or a
 * script never calls. Returns { ok, mainPid, why, path }.
 */
export function scope(app, chain) {
  const a = APPS[app];
  const names = (chain || []).map((c) => String(c.name || '').toLowerCase());
  const pathStr = names.join(' < ');
  if (!a) return { ok: false, why: 'unknown app', path: pathStr };
  let sawCodex = false;
  for (let i = 1; i < names.length; i++) {
    const n = names[i];
    if (n === a.exe) {
      if (app === 'codex' && !sawCodex) return { ok: false, why: 'not a Codex chat', path: pathStr };
      // The app's main process (it owns the window) is the topmost one of a run of app processes.
      let j = i;
      while (j + 1 < names.length && names[j + 1] === a.exe) j++;
      return { ok: true, mainPid: chain[j].pid, path: pathStr };
    }
    if (SHELLS.has(n)) continue;
    if (app === 'codex' && n === 'codex.exe') { sawCodex = true; continue; }
    return { ok: false, why: `not inside ${a.name} (started by ${n})`, path: pathStr };
  }
  return { ok: false, why: `not inside ${a.name}`, path: pathStr };
}

// ---------- links ----------

const ID = /^[0-9a-zA-Z][0-9a-zA-Z-]{7,63}$/;

/** The link that opens this chat in its app, or null for an id that does not look like one. */
export function chatLink(app, id) {
  if (!ID.test(String(id || ''))) return null;
  if (app === 'cursor') return `cursor://anysphere.cursor-deeplink/background-agent?bcId=${encodeURIComponent(id)}`;
  if (app === 'codex') return `codex://threads/${encodeURIComponent(id)}`;
  return null;
}

/** What you hear after "<name>, <address>,". Stable per chat, so the voice clip is cached. */
export function appMessage(app, kind, label) {
  const where = APPS[app]?.name || 'another app';
  return kind === 'approval'
    ? `the ${label} chat in ${where} is waiting for your approval`
    : `the ${label} chat in ${where} needs your decision`;
}

/** The app's window to bring forward: the one its name says (Cursor Agents), else the only one. */
export function pickWindow(app, windows) {
  const w = windows || [];
  const named = w.filter((x) => APPS[app]?.window.test(String(x.title || '')));
  if (named.length === 1) return named[0];
  if (w.length === 1) return w[0];
  return null;
}

// ---------- Cursor transcripts (.jsonl: {role, message:{content:[{type:'text',text}]}}) ----------

function textOfCursor(e) {
  const c = e?.message?.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('\n');
}

export function cursorLastAssistant(entries) {
  for (let i = (entries || []).length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e?.role === 'assistant') {
      const t = textOfCursor(e);
      if (t.trim()) return t;
    }
  }
  return '';
}

/** After the settle wait: is the chat still ended on this message, with nothing new from you? */
export function cursorStillWaiting(entries, message) {
  let lastA = -1, lastU = -1;
  (entries || []).forEach((e, i) => {
    if (e?.role === 'assistant' && textOfCursor(e).trim()) lastA = i;
    if (e?.role === 'user') lastU = i;
  });
  if (lastU > lastA && lastA >= 0) return { waiting: false, why: 'you already replied' };
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const last = cursorLastAssistant(entries);
  if (message && last && norm(last) !== norm(message)) return { waiting: false, why: 'chat kept working after this message' };
  return { waiting: true, why: 'turn still ended here' };
}

// ---------- Codex transcripts (rollout .jsonl: {timestamp, type, payload}) ----------

export function codexLastAssistant(entries) {
  for (let i = (entries || []).length - 1; i >= 0; i--) {
    const e = entries[i], p = e?.payload || {};
    if (e?.type === 'event_msg' && p.type === 'agent_message' && p.message) return String(p.message);
    if (e?.type === 'event_msg' && p.type === 'task_complete' && p.last_agent_message) return String(p.last_agent_message);
    if (e?.type === 'response_item' && p.type === 'message' && p.role === 'assistant' && Array.isArray(p.content)) {
      const t = p.content.filter((x) => x && (x.type === 'output_text' || x.type === 'text')).map((x) => x.text || '').join('\n');
      if (t.trim()) return t;
    }
  }
  return '';
}

const isNewTurn = (e) => {
  const p = e?.payload || {};
  if (e?.type === 'event_msg' && (p.type === 'user_message' || p.type === 'task_started' || p.type === 'turn_started')) return true;
  return e?.type === 'response_item' && p.type === 'message' && p.role === 'user';
};
// Lines Codex writes while it is still waiting on you (or that say nothing about progress).
const NOT_PROGRESS = /approval|token_count|rate_limit|warning|background_event|mcp_startup/i;
const isProgress = (e) => e?.type === 'response_item' || (e?.type === 'event_msg' && !NOT_PROGRESS.test(String(e.payload?.type || '')));

/**
 * After the settle wait. Stop: no new turn since the hook fired (you did not reply, nothing queued).
 * Approval: nothing at all happened since (an approved or denied command writes its result).
 */
export function codexStillWaiting(entries, kind, sinceMs) {
  const after = (entries || []).filter((e) => (Date.parse(e?.timestamp || '') || 0) > sinceMs);
  if (kind === 'approval') {
    return after.some(isProgress) ? { waiting: false, why: 'the approval was already answered' } : { waiting: true, why: 'still waiting for approval' };
  }
  return after.some(isNewTurn) ? { waiting: false, why: 'you already replied' } : { waiting: true, why: 'turn still ended here' };
}

// ---------- titles (read from the apps' own files, never fatal) ----------

/** Codex thread title from ~/.codex/session_index.jsonl ({id, thread_name}), newest wins. */
export function codexTitle(id, file = path.join(os.homedir(), '.codex', 'session_index.jsonl')) {
  if (!id) return '';
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes(id)) continue;
      try { const j = JSON.parse(lines[i]); if (j.id === id && j.thread_name) return String(j.thread_name); } catch {}
    }
  } catch {}
  return '';
}

/** Cursor chat title: state.vscdb, table cursorDiskKV, key composerData:<id>, field name. */
export async function cursorTitle(id, file = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'state.vscdb')) {
  if (!id || !fs.existsSync(file)) return '';
  try {
    process.removeAllListeners('warning'); // node:sqlite prints an ExperimentalWarning otherwise
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true, timeout: 3000 });
    try {
      const r = db.prepare("SELECT json_extract(value, '$.name') AS name FROM cursorDiskKV WHERE key = ?").get(`composerData:${id}`);
      return r?.name ? String(r.name) : '';
    } finally { db.close(); }
  } catch {
    return '';
  }
}
