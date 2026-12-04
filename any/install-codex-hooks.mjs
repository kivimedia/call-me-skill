#!/usr/bin/env node
/**
 * Puts /call-me-any into the ChatGPT app (Codex). Re-runnable; --dry shows only.
 * Run through `call-me-skill any install --codex`, or directly: node any/install-codex-hooks.mjs
 *
 * 1. Adds two hooks to ~/.codex/hooks.json: Stop (a chat ended its turn) and PermissionRequest
 *    (a command waits for your approval). Both run hook.mjs --app codex.
 *    Codex waits for its hooks (and starts each as powershell -Command "<command>"), so the
 *    command itself checks the mode's flag file first: with /call-me-any off, node never starts.
 * 2. Trusts exactly those two through the app server, the way the app's "Review hooks" screen
 *    does (Codex runs no hook it has not trusted).
 *    Trust is per hook definition: editing COMMAND or TIMEOUT below un-trusts them, re-run this.
 * 3. Reads hooks/list back and fails unless both say trusted.
 * Chats opened before the trust pick the hooks up too.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const HOOKS_FILE = path.join(CODEX_HOME, 'hooks.json');
const FLAG = path.join(os.homedir(), '.config', 'call-me-skill', 'any-mode.json').replace(/\\/g, '/');
const HOOK = path.join(path.dirname(SELF), 'hook.mjs').replace(/\\/g, '/');
// Single quotes only: Codex wraps this in powershell -Command "...".
export const COMMAND = `if (Test-Path '${FLAG}') { node '${HOOK}' --app codex }`;
const TIMEOUT_SEC = 30;
const EVENTS = ['Stop', 'PermissionRequest'];
// An earlier call-me-any Codex hook (another install path): replaced, never doubled.
const OLD = (cmd) => /any[\\/]hook\.mjs'? --app codex/.test(String(cmd || '')) && cmd !== COMMAND;

function codexBinary() {
  const root = path.join(process.env.LOCALAPPDATA || '', 'OpenAI', 'Codex', 'bin');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).map((d) => path.join(root, d, 'codex.exe')).filter((f) => fs.existsSync(f)) : [];
  dirs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!dirs[0]) throw new Error(`no codex.exe under ${root} (is the ChatGPT desktop app installed?)`);
  return dirs[0];
}

/** One JSON-RPC session with `codex app-server`: initialize, then each call in order. */
function appServer(calls) {
  return new Promise((resolve, reject) => {
    const child = spawn(codexBinary(), ['app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const results = [];
    let next = 0, buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('codex app-server did not answer in 60 s')); }, 60_000);
    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    const callNext = () => {
      if (next >= calls.length) { clearTimeout(timer); child.kill(); resolve(results); return; }
      const call = calls[next];
      send({ method: call.method, id: 100 + next, params: call.params ?? {} });
    };
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          if (msg.error) { clearTimeout(timer); child.kill(); return reject(new Error(`initialize: ${JSON.stringify(msg.error)}`)); }
          send({ method: 'initialized' });
          callNext();
        } else if (msg.id === 100 + next) {
          if (msg.error) { clearTimeout(timer); child.kill(); return reject(new Error(`${calls[next].method}: ${JSON.stringify(msg.error)}`)); }
          results.push(msg.result);
          next += 1;
          callNext();
        }
      }
    });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'call-me-any', title: 'call-me-any', version: '0.1.0' } } });
  });
}

const ours = (list) => (list?.data ?? []).flatMap((e) => e.hooks ?? []).filter((h) => h.command === COMMAND);

export async function installCodex({ dry = false } = {}) {
  // 1. hooks.json
  const config = fs.existsSync(HOOKS_FILE) ? JSON.parse(fs.readFileSync(HOOKS_FILE, 'utf8')) : { hooks: {} };
  config.hooks ??= {};
  const added = [];
  for (const ev of EVENTS) {
    config.hooks[ev] = (config.hooks[ev] ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !OLD(h.command)) }))
      .filter((g) => g.hooks.length);
    const present = config.hooks[ev].some((g) => (g.hooks ?? []).some((h) => h.command === COMMAND));
    if (!present) { config.hooks[ev].push({ hooks: [{ type: 'command', command: COMMAND, timeout: TIMEOUT_SEC }] }); added.push(ev); }
  }
  if (added.length) {
    if (dry) {
      console.log(`[dry] ChatGPT app: would add ${added.join(' + ')} to ${HOOKS_FILE}:\n  ${COMMAND}`);
      return;
    }
    fs.mkdirSync(CODEX_HOME, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    if (fs.existsSync(HOOKS_FILE)) fs.copyFileSync(HOOKS_FILE, `${HOOKS_FILE}.bak-${stamp}-before-call-me-any`);
    fs.writeFileSync(HOOKS_FILE, `${JSON.stringify(config, null, 2)}\n`);
    console.log(`ChatGPT app: added ${added.join(' + ')} to ${HOOKS_FILE}`);
  } else {
    console.log(`ChatGPT app: both hooks already in ${HOOKS_FILE}`);
  }
  if (dry) return;

  // 2. trust
  const configToml = path.join(CODEX_HOME, 'config.toml');
  const [before] = await appServer([{ method: 'hooks/list' }]);
  const mine = ours(before);
  if (mine.length !== EVENTS.length) throw new Error(`hooks/list shows ${mine.length} of our ${EVENTS.length} hooks after writing hooks.json`);
  const untrusted = mine.filter((h) => h.trustStatus !== 'trusted');
  for (const h of mine) console.log(`  ${h.eventName}: ${h.trustStatus}`);
  if (untrusted.length) {
    const stamp = new Date().toISOString().slice(0, 10);
    if (fs.existsSync(configToml) && !fs.existsSync(`${configToml}.bak-${stamp}-before-call-me-any`)) fs.copyFileSync(configToml, `${configToml}.bak-${stamp}-before-call-me-any`);
    await appServer(untrusted.map((h) => ({
      method: 'config/value/write',
      params: { keyPath: `hooks.state."${h.key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}".trusted_hash`, value: h.currentHash, mergeStrategy: 'upsert' },
    })));
  }

  // 3. read back
  const [after] = await appServer([{ method: 'hooks/list' }]);
  const check = ours(after);
  for (const h of check) console.log(`  now ${h.eventName}: ${h.trustStatus}, enabled ${h.enabled}, timeout ${h.timeoutSec}s`);
  if (check.length !== EVENTS.length || check.some((h) => h.trustStatus !== 'trusted')) throw new Error('the ChatGPT app did not trust both hooks');
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  try { await installCodex({ dry: process.argv.includes('--dry') }); } catch (e) { console.error(e.message); process.exit(1); }
}
